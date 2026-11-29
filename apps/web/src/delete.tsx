import { Button, useToast } from "hosanna-ui";
import { useState } from "react";
import { api } from "./api.ts";
import { useRouter } from "./router.tsx";

/** Brings a deleted course back, with its progress and notes, and opens it. */
export function useRestore() {
  const { go } = useRouter();
  const { toast } = useToast();
  return async (id: string) => {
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
