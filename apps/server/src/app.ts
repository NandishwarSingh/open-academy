import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "@open-academy/config";
import type { JobEvent, JobRunner } from "@open-academy/engine";
import { CourseId } from "@open-academy/schema";
import type { CourseStore } from "@open-academy/store";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { localOnly } from "./guard.ts";
import { webApp } from "./static.ts";

const finished = new Set(["done", "failed", "stopped"]);

export interface AppDeps {
  runner: JobRunner;
  store?: CourseStore;
  db?: DatabaseSync;
  /** The built web app to serve, if any. */
  webRoot?: string;
  /** Hosts and origins allowed in (see guard.ts); hosts null skips the Host check, for tests. */
  access?: { hosts: string[] | null; origins: string[] };
  log?: Logger;
}

/** The HTTP API. Kept apart from main.ts so tests can call it without a socket. */
export function createApp(deps: AppDeps) {
  const { runner, log } = deps;
  const app = new Hono();

  // One line per request, refused ones included: method, path, status, time. Never headers or bodies.
  if (log) {
    app.use("*", async (c, next) => {
      const t = performance.now();
      await next();
      log("request", {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - t),
      });
    });
  }
  app.use("*", localOnly(deps.access ?? { hosts: null, origins: [] }));

  app.get("/api/health", (c) => c.json({ ok: true }));

  const progressOf = (courseId: string): Record<string, string> => {
    if (!deps.db) return {};
    const rows = deps.db.prepare("SELECT step_id, status FROM progress WHERE course_id = ?").all(courseId) as {
      step_id: string;
      status: string;
    }[];
    return Object.fromEntries(rows.map((r) => [r.step_id, r.status]));
  };

  app.get("/api/courses", (c) => {
    const store = deps.store;
    if (!store) return c.json([]);
    const list = store.list().map((id) => {
      const course = store.read(id);
      const progress = progressOf(id);
      const finished = (sid: string) => progress[sid] === "done" || progress[sid] === "skipped";
      const next = course.steps.find((s) => !finished(s.id));
      return {
        id,
        title: course.title,
        source: course.source,
        steps: course.steps.length,
        done: course.steps.filter((s) => progress[s.id] === "done").length,
        version: store.head(id),
        next: next ? { id: next.id, title: next.title } : null,
      };
    });
    return c.json(list);
  });

  app.get("/api/courses/:id", (c) => {
    const id = c.req.param("id");
    if (!CourseId.safeParse(id).success || !deps.store?.exists(id)) return c.json({ error: "no such course" }, 404);
    return c.json({ course: deps.store.read(id), version: deps.store.head(id), progress: progressOf(id) });
  });

  app.get("/api/jobs/:id", (c) => {
    const job = runner.get(c.req.param("id"));
    return job ? c.json(job) : c.json({ error: "no such job" }, 404);
  });

  // Live progress as Server-Sent Events: a snapshot first, then each event.
  // The stream ends when the job finishes, fails or stops.
  app.get("/api/jobs/:id/events", (c) => {
    const id = c.req.param("id");
    if (!runner.get(id)) return c.json({ error: "no such job" }, 404);
    return streamSSE(c, async (stream) => {
      const queue: JobEvent[] = [];
      let wake: (() => void) | undefined;
      let open = true;
      const unsubscribe = runner.subscribe(id, (e) => {
        queue.push(e);
        wake?.();
      });
      stream.onAbort(() => {
        open = false;
        wake?.();
      });
      let n = 0;
      try {
        while (open) {
          for (let e = queue.shift(); e; e = queue.shift()) {
            await stream.writeSSE({ id: String(n++), event: e.type, data: JSON.stringify(e) });
            const status = e.type === "snapshot" ? e.job.status : e.type === "status" ? e.status : undefined;
            if (status && finished.has(status)) open = false;
          }
          if (!open) break;
          // Sleep until the next event, with a ping every 15 s so proxies keep the stream.
          const pinged = await new Promise<boolean>((resolve) => {
            const t = setTimeout(() => resolve(true), 15_000);
            wake = () => {
              clearTimeout(t);
              resolve(false);
            };
          });
          wake = undefined;
          if (pinged && open) await stream.writeSSE({ event: "ping", data: "" });
        }
      } finally {
        unsubscribe();
      }
    });
  });

  app.post("/api/jobs/:id/stop", (c) => {
    const id = c.req.param("id");
    if (!runner.get(id)) return c.json({ error: "no such job" }, 404);
    return runner.stop(id) ? c.json({ ok: true }, 202) : c.json({ error: "the job isn't running or queued" }, 409);
  });

  app.post("/api/jobs/:id/resume", (c) => {
    const id = c.req.param("id");
    if (!runner.get(id)) return c.json({ error: "no such job" }, 404);
    return runner.resume(id)
      ? c.json({ ok: true }, 202)
      : c.json({ error: "only a stopped, failed or paused job can resume" }, 409);
  });

  if (deps.webRoot) app.use("*", webApp(deps.webRoot));

  return app;
}
