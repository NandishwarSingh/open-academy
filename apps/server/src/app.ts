import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Logger } from "@open-academy/config";
import { forgetCourse } from "@open-academy/db";
import { type JobEvent, type JobRunner, rankNext } from "@open-academy/engine";
import { CourseId } from "@open-academy/schema";
import type { CourseStore } from "@open-academy/store";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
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
  /** Where uploaded syllabus PDFs are kept. */
  uploadsDir?: string;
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

  // Deleted courses wait in the trash, whole, with my progress and notes kept, until restored.
  app.get("/api/courses/deleted", (c) => c.json(deps.store?.deleted() ?? []));

  app.delete("/api/courses/:id", (c) => {
    const id = c.req.param("id");
    if (!CourseId.safeParse(id).success || !deps.store?.exists(id)) return c.json({ error: "no such course" }, 404);
    // A job still making its videos or practice would write it back.
    const busy = runner
      .list({ courseId: id, limit: 10 })
      .some((j) => ["queued", "running", "paused"].includes(j.status));
    if (busy)
      return c.json({ error: "Its videos or practice are still being made. Wait for them, or stop them first." }, 409);
    const title = deps.store.read(id).title;
    deps.store.trash(id);
    log?.("course.deleted", { courseId: id });
    return c.json({ id, title });
  });

  app.post("/api/courses/:id/restore", (c) => {
    const id = c.req.param("id");
    const store = deps.store;
    if (!CourseId.safeParse(id).success || !store?.deleted().some((d) => d.id === id)) {
      return c.json({ error: "no such deleted course" }, 404);
    }
    if (store.exists(id)) return c.json({ error: "a course with this id exists again" }, 409);
    store.untrash(id);
    log?.("course.restored", { courseId: id });
    return c.json({ id, title: store.read(id).title });
  });

  // Deleting for good: only a course already in the trash, and with it everything kept about it
  // (progress, answers, notes, its jobs), so a later course that gets the same id starts clean.
  app.delete("/api/courses/deleted/:id", (c) => {
    const id = c.req.param("id");
    const store = deps.store;
    const gone = CourseId.safeParse(id).success ? store?.deleted().find((d) => d.id === id) : undefined;
    if (!store || !gone) return c.json({ error: "no such deleted course" }, 404);
    // Its progress rows would be the live course's now; leave both alone.
    if (store.exists(id)) return c.json({ error: "a course with this id exists again" }, 409);
    const rows = deps.db ? forgetCourse(deps.db, id) : null;
    store.purge(id);
    log?.("course.purged", { courseId: id, ...(rows ?? {}) });
    return c.json({ id, title: gone.title });
  });

  // New course: a syllabus PDF, a goal, or both, and my setup. Starts the course.build job.
  const MAX_PDF = 10 * 1024 * 1024;
  app.post(
    "/api/courses",
    bodyLimit({ maxSize: MAX_PDF + 64 * 1024, onError: (c) => c.json({ error: "the upload is over 10 MB" }, 413) }),
    async (c) => {
      if (!deps.uploadsDir) return c.json({ error: "this server doesn't take uploads" }, 500);
      let form: Record<string, string | File | (string | File)[]>;
      try {
        form = await c.req.parseBody();
      } catch {
        return c.json({ error: "send the form as multipart/form-data" }, 400);
      }
      const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
      const goal = text(form.goal);
      const setup = text(form.setup);
      const file = form.file instanceof File && form.file.size > 0 ? form.file : null;
      if (!file && goal.length < 4) return c.json({ error: "give a syllabus PDF, a goal, or both" }, 400);
      if (goal.length > 2000 || setup.length > 3000) return c.json({ error: "the goal or the setup is too long" }, 400);
      let pdf: { pdfPath: string; pdfName: string } | null = null;
      if (file) {
        if (file.size > MAX_PDF) return c.json({ error: "the PDF is over 10 MB" }, 413);
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-")
          return c.json({ error: "that file isn't a PDF" }, 400);
        mkdirSync(deps.uploadsDir, { recursive: true });
        const pdfPath = join(deps.uploadsDir, `${randomUUID()}.pdf`);
        writeFileSync(pdfPath, bytes);
        pdf = { pdfPath, pdfName: file.name.replace(/[^\w .()-]/g, "").slice(0, 120) || "syllabus.pdf" };
      }
      const jobId = runner.enqueue("course.build", {
        ...(pdf ?? {}),
        ...(goal ? { goal } : {}),
        ...(setup ? { setup } : {}),
      });
      return c.json({ jobId }, 202);
    },
  );

  // Recent jobs, for showing builds in progress. The input is summed up, never returned whole.
  // Approving a roadmap starts its content: the videos job, then the practice job, which waits for it.
  app.post("/api/courses/:id/approve", (c) => {
    const id = c.req.param("id");
    if (!CourseId.safeParse(id).success || !deps.store?.exists(id)) return c.json({ error: "no such course" }, 404);
    const busy = runner
      .list({ courseId: id, limit: 10 })
      .some((j) => ["queued", "running", "paused"].includes(j.status));
    if (busy) return c.json({ error: "videos and practice are already being made for this course" }, 409);
    const videos = runner.enqueue("course.videos", { courseId: id }, { courseId: id });
    const practice = runner.enqueue("course.practice", { courseId: id }, { courseId: id, after: videos });
    return c.json({ videos, practice }, 202);
  });

  app.get("/api/jobs", (c) => {
    const kind = c.req.query("kind");
    const courseId = c.req.query("courseId");
    const limit = Math.min(50, Math.max(1, Number(c.req.query("limit")) || 10));
    return c.json(
      runner.list({ ...(kind ? { kind } : {}), ...(courseId ? { courseId } : {}), limit }).map((j) => {
        const input = (j.input ?? {}) as { pdfName?: string; goal?: string };
        const open = runner
          .get(j.id)
          ?.attempts.filter((a) => !a.finishedAt)
          .at(-1);
        return {
          id: j.id,
          kind: j.kind,
          status: j.status,
          after: j.after,
          label: input.pdfName ?? input.goal?.slice(0, 120) ?? j.kind,
          stage: open?.stage ?? null,
          // Only the course a build made; a job's output can hold anything.
          courseId: (j.output as { courseId?: unknown } | null)?.courseId ?? null,
          error: j.error,
          createdAt: j.createdAt,
          updatedAt: j.updatedAt,
        };
      }),
    );
  });

  const marksOf = (
    courseId: string,
  ): Record<string, { stressed: boolean; hint: string | null; notes: string | null }> => {
    if (!deps.db) return {};
    const rows = deps.db
      .prepare("SELECT step_id, stressed, hint, notes FROM step_marks WHERE course_id = ?")
      .all(courseId) as {
      step_id: string;
      stressed: number;
      hint: string | null;
      notes: string | null;
    }[];
    return Object.fromEntries(
      rows.map((r) => [r.step_id, { stressed: r.stressed === 1, hint: r.hint, notes: r.notes }]),
    );
  };

  app.get("/api/courses/:id", (c) => {
    const id = c.req.param("id");
    if (!CourseId.safeParse(id).success || !deps.store?.exists(id)) return c.json({ error: "no such course" }, 404);
    const course = deps.store.read(id);
    const progress = progressOf(id);
    const marks = marksOf(id);
    return c.json({
      course,
      version: deps.store.head(id),
      progress,
      marks,
      answers: answersOf(id),
      nextUp: rankNext(course.steps, progress, marks),
    });
  });

  const answersOf = (courseId: string): Record<string, { answer: unknown; score: number | null; at: string }> => {
    if (!deps.db) return {};
    // The latest attempt per question.
    const rows = deps.db
      .prepare(
        `SELECT question_id, answer, score, at FROM attempts a WHERE course_id = ?
           AND at = (SELECT MAX(at) FROM attempts b WHERE b.course_id = a.course_id AND b.question_id = a.question_id)`,
      )
      .all(courseId) as { question_id: string; answer: string; score: number | null; at: string }[];
    return Object.fromEntries(
      rows.map((r) => [r.question_id, { answer: JSON.parse(r.answer), score: r.score, at: r.at }]),
    );
  };

  const stepOf = (id: string, stepId: string) => {
    if (!CourseId.safeParse(id).success || !deps.store?.exists(id)) return null;
    return deps.store.read(id).steps.find((s) => s.id === stepId) ?? null;
  };

  // An answer to a practice question. Multiple choice and numerical answers are graded here,
  // from the course's own key; short answers are kept for grading against the rubric (G6).
  app.post("/api/courses/:id/steps/:step/attempts", async (c) => {
    const id = c.req.param("id");
    const step = stepOf(id, c.req.param("step"));
    if (!deps.db || !step) return c.json({ error: "no such step" }, 404);
    const body = (await c.req.json().catch(() => null)) as { questionId?: unknown; answer?: unknown } | null;
    const q = step.questions.find((x) => x.id === body?.questionId);
    if (!q) return c.json({ error: "no such question" }, 404);
    let score: number | null = null;
    let gradedBy: "auto" | null = null;
    if (q.kind === "mcq") {
      if (typeof body?.answer !== "number" || !q.options[body.answer])
        return c.json({ error: "answer with the option's number" }, 400);
      score = q.options[body.answer]?.correct ? 1 : 0;
      gradedBy = "auto";
    } else if (q.kind === "numerical") {
      if (typeof body?.answer !== "number" || !Number.isFinite(body.answer))
        return c.json({ error: "answer with a number" }, 400);
      score = Math.abs(body.answer - q.answer) <= q.tolerance ? 1 : 0;
      gradedBy = "auto";
    } else if (typeof body?.answer !== "string" || !body.answer.trim() || body.answer.length > 10000) {
      return c.json({ error: "answer in words" }, 400);
    }
    deps.db
      .prepare(
        "INSERT INTO attempts (course_id, step_id, question_id, answer, score, graded_by, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(id, step.id, q.id, JSON.stringify(body?.answer), score, gradedBy, new Date().toISOString());
    return c.json({ questionId: q.id, score, correct: score === null ? null : score === 1 });
  });

  // Where I am with a step: todo, doing, done or skipped.
  app.put("/api/courses/:id/steps/:step/progress", async (c) => {
    const id = c.req.param("id");
    const step = stepOf(id, c.req.param("step"));
    if (!deps.db || !step) return c.json({ error: "no such step" }, 404);
    const body = (await c.req.json().catch(() => null)) as { status?: unknown } | null;
    const status = body?.status;
    if (status !== "todo" && status !== "doing" && status !== "done" && status !== "skipped") {
      return c.json({ error: "status is todo, doing, done or skipped" }, 400);
    }
    deps.db
      .prepare(
        "INSERT INTO progress (course_id, step_id, status, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (course_id, step_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at",
      )
      .run(id, step.id, status, new Date().toISOString());
    return c.json({ stepId: step.id, status });
  });

  // My own marks on a step: my professor stressed it, their hint, my notes. Only the fields sent change.
  app.put("/api/courses/:id/steps/:step/marks", async (c) => {
    const id = c.req.param("id");
    const stepId = c.req.param("step");
    if (!deps.db || !CourseId.safeParse(id).success || !deps.store?.exists(id))
      return c.json({ error: "no such course" }, 404);
    if (!deps.store.read(id).steps.some((s) => s.id === stepId)) return c.json({ error: "no such step" }, 404);
    const body = (await c.req.json().catch(() => null)) as {
      stressed?: unknown;
      hint?: unknown;
      notes?: unknown;
    } | null;
    if (!body || typeof body !== "object") return c.json({ error: "send JSON" }, 400);
    const bad =
      (body.stressed !== undefined && typeof body.stressed !== "boolean") ||
      (body.hint !== undefined && body.hint !== null && (typeof body.hint !== "string" || body.hint.length > 4000)) ||
      (body.notes !== undefined &&
        body.notes !== null &&
        (typeof body.notes !== "string" || body.notes.length > 20000));
    if (bad) return c.json({ error: "stressed is true or false; hint and notes are text" }, 400);
    const now = new Date().toISOString();
    deps.db
      .prepare("INSERT INTO step_marks (course_id, step_id, updated_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
      .run(id, stepId, now);
    if (body.stressed !== undefined)
      deps.db
        .prepare("UPDATE step_marks SET stressed = ?, updated_at = ? WHERE course_id = ? AND step_id = ?")
        .run(body.stressed ? 1 : 0, now, id, stepId);
    if (body.hint !== undefined)
      deps.db
        .prepare("UPDATE step_marks SET hint = ?, updated_at = ? WHERE course_id = ? AND step_id = ?")
        .run((body.hint as string | null) || null, now, id, stepId);
    if (body.notes !== undefined)
      deps.db
        .prepare("UPDATE step_marks SET notes = ?, updated_at = ? WHERE course_id = ? AND step_id = ?")
        .run((body.notes as string | null) || null, now, id, stepId);
    return c.json(marksOf(id)[stepId]);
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
