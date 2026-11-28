import type { JobEvent, JobRunner } from "@open-academy/engine";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

const finished = new Set(["done", "failed", "stopped"]);

/** The HTTP API. Kept apart from main.ts so tests can call it without a socket. */
export function createApp(deps: { runner: JobRunner }) {
  const { runner } = deps;
  const app = new Hono();

  app.get("/api/health", (c) => c.json({ ok: true }));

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

  return app;
}
