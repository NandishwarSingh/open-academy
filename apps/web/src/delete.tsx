import { Button, useToast } from "hosanna-ui";
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { useRouter } from "./router.tsx";

/** Brings a deleted course back, with its progress and notes, and opens it. */
export function useRestore() {
  const { go } = useRouter();
  const { toast } = useToast();
  return async (id: string) => {
    cancelPurge(id);
    try {
      const c = await api<{ id: string; title: string }>(`/api/courses/${id}/restore`, { method: "POST" });
      go(`/courses/${c.id}`);
    } catch (e) {
      toast({ title: "Couldn't restore it", description: (e as Error).message, tone: "danger" });
    }
  };
}

/**
 * Delete, with a way back: the course goes to Deleted on the courses page with my
 * progress and notes, and the toast offers Undo straight away.
 */
export function DeleteCourse({ courseId }: { courseId: string }) {
  const { go } = useRouter();
  const { toast } = useToast();
  const restore = useRestore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const c = await api<{ id: string; title: string }>(`/api/courses/${courseId}`, { method: "DELETE" });
      go("/");
      toast({
        title: `Deleted ${c.title}`,
        description: "It's under Deleted, with your progress and notes.",
        duration: 10000,
        action: { label: "Undo", onClick: () => restore(c.id) },
      });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="oa-section oa-delete" aria-label="Delete this course">
      <div>
        <Button variant="secondary" size="sm" loading={busy} loadingLabel="Deleting" onClick={remove}>
          Delete course
        </Button>
      </div>
      <p className="oa-muted msui-small">
        {error ?? "It moves to Deleted on your courses page, with your progress and notes, until you restore it."}
      </p>
    </section>
  );
}

/** How long Delete permanently waits, with Undo on screen, before anything is erased. */
export const UNDO_MS = 8000;

/**
 * Courses being deleted for good: "waiting" while Undo can still stop it, then
 * "gone" once the server has been asked. It lives outside any page, so moving
 * around the app doesn't cancel or hurry a deletion.
 */
const purging = new Map<string, { state: "waiting" | "gone"; timer?: ReturnType<typeof setTimeout> }>();
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};

/** Stops a deletion that's still waiting; true if there was one to stop. */
function cancelPurge(id: string): boolean {
  const p = purging.get(id);
  if (p?.state !== "waiting") return false;
  clearTimeout(p.timer);
  purging.delete(id);
  changed();
  return true;
}

// Closing the tab inside the Undo window still deletes, as the click asked.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    for (const [id, p] of purging) {
      if (p.state !== "waiting") continue;
      clearTimeout(p.timer);
      void fetch(`/api/courses/deleted/${id}`, { method: "DELETE", keepalive: true });
    }
  });
}

/**
 * Delete permanently, from Deleted. The row goes at once and a toast offers Undo;
 * only when that runs out is the course erased, every version with my progress and notes.
 */
export function usePurge() {
  const { toast } = useToast();
  const [hidden, setHidden] = useState(() => new Set(purging.keys()));
  useEffect(() => {
    const update = () => setHidden(new Set(purging.keys()));
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);
  const purge = (id: string, title: string) => {
    if (purging.has(id)) return;
    const timer = setTimeout(async () => {
      purging.set(id, { state: "gone" });
      try {
        await api(`/api/courses/deleted/${id}`, { method: "DELETE" });
      } catch (e) {
        purging.delete(id);
        toast({ title: `Couldn't delete ${title}`, description: (e as Error).message, tone: "danger" });
      }
      changed();
    }, UNDO_MS);
    purging.set(id, { state: "waiting", timer });
    changed();
    toast({
      title: `Deleting ${title} permanently`,
      description: "Every version goes, with your progress and notes.",
      duration: UNDO_MS,
      action: {
        label: "Undo",
        onClick: () => {
          cancelPurge(id);
        },
      },
    });
  };
  return { hidden, purge };
}
