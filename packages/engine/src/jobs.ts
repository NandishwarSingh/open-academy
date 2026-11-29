import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { DatabaseSync } from "node:sqlite";
import type { UsageGate } from "./usage.ts";

export type JobStatus = "queued" | "running" | "paused" | "done" | "failed" | "stopped";

export interface JobRow {
  id: string;
  kind: string;
  courseId: string | null;
  status: JobStatus;
  input: unknown;
  output: unknown;
  error: string | null;
  resumeAt: string | null;
  /** The job this one waits for, if any. */
  after: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AttemptRow {
  stage: string;
  attempt: number;
  pid: number;
  startedAt: string;
  finishedAt: string | null;
  outcome: "done" | "failed" | null;
  error: string | null;
}

export type JobEvent =
  | { type: "snapshot"; job: JobRow; attempts: AttemptRow[] }
  | {
      type: "stage";
      stage: string;
      event: "skip" | "start" | "done" | "failed" | "stopped";
      attempt?: number;
      error?: string;
    }
  | { type: "progress"; stage: string; message: string; done?: number; total?: number }
  | { type: "status"; status: JobStatus; error?: string; resumeAt?: string; reason?: string };

export interface StageContext {
  jobId: string;
  attempt: number;
  /** Aborted when the job is stopped; a stage should give up promptly when it fires. */
  signal: AbortSignal;
  progress(p: { message: string; done?: number; total?: number }): void;
}

/**
 * One stage of a job. It gets the previous stage's output (the job input for
 * the first) and changes the world only through what it returns, or
 * idempotently, so a stage cut off halfway can simply run again.
 */
export interface Stage {
  name: string;
  run(input: unknown, ctx: StageContext): Promise<unknown>;
}

export interface JobKind {
  kind: string;
  stages: Stage[];
}

/** Time, injectable so tests can move it. */
export interface Clock {
  now(): Date;
  setTimeout(fn: () => void, ms: number): { cancel(): void };
}
export const realClock: Clock = {
  now: () => new Date(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  },
};

export class StoppedError extends Error {
  constructor() {
    super("stopped");
    this.name = "StoppedError";
  }
}

type Row = Record<string, unknown>;
const toJob = (r: Row): JobRow => ({
  id: r.id as string,
  kind: r.kind as string,
  courseId: (r.course_id as string | null) ?? null,
  status: r.status as JobStatus,
  input: JSON.parse(r.input as string),
  output: r.output == null ? null : JSON.parse(r.output as string),
  error: (r.error as string | null) ?? null,
  resumeAt: (r.resume_at as string | null) ?? null,
  after: (r.after_job as string | null) ?? null,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});
const toAttempt = (r: Row): AttemptRow => ({
  stage: r.stage as string,
  attempt: r.attempt as number,
  pid: r.pid as number,
  startedAt: r.started_at as string,
  finishedAt: (r.finished_at as string | null) ?? null,
  outcome: (r.outcome as "done" | "failed" | null) ?? null,
  error: (r.error as string | null) ?? null,
});

/**
 * Runs jobs from the journal in SQLite (tables jobs and stage_attempts).
 *
 * Before a stage runs, an attempt is recorded; its output and its "done" mark
 * are committed together when it finishes, and the database allows only one
 * finished attempt per stage. So after a stop or a crash, running the job
 * again skips every finished stage, hands their stored output on, and reruns
 * only the stage that was cut off.
 */
export class JobRunner {
  readonly #db: DatabaseSync;
  readonly #kinds = new Map<string, JobKind>();
  readonly #running = new Map<string, AbortController>();
  readonly #events = new EventEmitter();
  readonly #concurrency: number;
  readonly #clock: Clock;
  readonly #gate: UsageGate | undefined;
  readonly #wakeups = new Map<string, { cancel(): void }>();
  readonly #redact: (text: string) => string;
  #idle: Array<() => void> = [];

  /**
   * `redact` scrubs key values from everything the runner stores or sends:
   * stage outputs, errors and progress messages.
   */
  constructor(
    db: DatabaseSync,
    opts: { concurrency?: number; clock?: Clock; gate?: UsageGate; redact?: (text: string) => string } = {},
  ) {
    this.#db = db;
    this.#redact = opts.redact ?? ((t) => t);
    this.#concurrency = opts.concurrency ?? 2;
    this.#clock = opts.clock ?? realClock;
    this.#gate = opts.gate;
    this.#events.setMaxListeners(0);
  }

  register(kind: JobKind): void {
    const names = kind.stages.map((s) => s.name);
    if (new Set(names).size !== names.length) throw new Error(`${kind.kind} has two stages with the same name`);
    this.#kinds.set(kind.kind, kind);
  }

  /** Adds a job to the queue and starts it when a slot is free. */
  /** `after` names a job that has to finish first; until it's done this one stays queued. */
  enqueue(kind: string, input: unknown, opts: { courseId?: string; id?: string; after?: string } = {}): string {
    if (!this.#kinds.has(kind)) throw new Error(`no job kind ${kind}`);
    const id = opts.id ?? randomUUID();
    const at = this.#stamp();
    this.#db
      .prepare(
        "INSERT INTO jobs (id, kind, course_id, input, status, after_job, created_at, updated_at) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)",
      )
      .run(id, kind, opts.courseId ?? null, this.#json(input), opts.after ?? null, at, at);
    this.#schedule();
    return id;
  }

  get(id: string): (JobRow & { attempts: AttemptRow[] }) | null {
    const row = this.#db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;
    if (!row) return null;
    const attempts = (
      this.#db.prepare("SELECT * FROM stage_attempts WHERE job_id = ? ORDER BY rowid").all(id) as Row[]
    ).map(toAttempt);
    return { ...toJob(row), attempts };
  }

  /** Recent jobs, newest first, optionally of one kind. */
  list(opts: { kind?: string; courseId?: string; limit?: number } = {}): JobRow[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (opts.kind) {
      where.push("kind = ?");
      args.push(opts.kind);
    }
    if (opts.courseId) {
      where.push("course_id = ?");
      args.push(opts.courseId);
    }
    const sql = `SELECT * FROM jobs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
    return (this.#db.prepare(sql).all(...args, opts.limit ?? 20) as Row[]).map(toJob);
  }

  /** Stops a running job at once (its stage's signal fires) or takes a queued one off the queue. */
  stop(id: string): boolean {
    const job = this.get(id);
    if (!job) return false;
    const running = this.#running.get(id);
    if (running) {
      running.abort();
      return true;
    }
    if (job.status === "queued" || job.status === "paused") {
      this.#wakeups.get(id)?.cancel();
      this.#wakeups.delete(id);
      this.#setStatus(id, "stopped");
      return true;
    }
    return false;
  }

  /** Puts a stopped, failed or paused job back on the queue; finished stages won't run again. */
  resume(id: string): boolean {
    const job = this.get(id);
    if (!job || !["stopped", "failed", "paused"].includes(job.status)) return false;
    this.#wakeups.get(id)?.cancel();
    this.#wakeups.delete(id);
    this.#db
      .prepare("UPDATE jobs SET status = 'queued', error = NULL, resume_at = NULL, updated_at = ? WHERE id = ?")
      .run(this.#stamp(), id);
    this.#emit(id, { type: "status", status: "queued" });
    this.#schedule();
    return true;
  }

  /**
   * At startup: jobs still marked running belonged to a process that died.
   * They go back on the queue and pick up from their last finished stage.
   */
  recover(): string[] {
    const ids = (
      this.#db.prepare("SELECT id FROM jobs WHERE status = 'running' ORDER BY created_at").all() as { id: string }[]
    ).map((r) => r.id);
    for (const id of ids)
      this.#db.prepare("UPDATE jobs SET status = 'queued', updated_at = ? WHERE id = ?").run(this.#stamp(), id);
    // Jobs paused for the usage limit wake at their reset, or now if it has passed.
    const paused = this.#db
      .prepare("SELECT id, resume_at FROM jobs WHERE status = 'paused' AND resume_at IS NOT NULL")
      .all() as {
      id: string;
      resume_at: string;
    }[];
    for (const p of paused) this.#wakeAt(p.id, new Date(p.resume_at));
    this.#schedule();
    return ids;
  }

  /**
   * Live events for one job. The listener gets a snapshot first (the job and
   * its attempts so far), then every event as it happens.
   */
  subscribe(id: string, listener: (e: JobEvent) => void): () => void {
    const job = this.get(id);
    if (!job) throw new Error(`no job ${id}`);
    const { attempts, ...row } = job;
    listener({ type: "snapshot", job: row, attempts });
    this.#events.on(id, listener);
    return () => this.#events.off(id, listener);
  }

  /** Puts a paused job back on the queue at `at`. */
  #wakeAt(id: string, at: Date) {
    this.#wakeups.get(id)?.cancel();
    const ms = Math.max(0, at.getTime() - this.#clock.now().getTime());
    this.#wakeups.set(
      id,
      this.#clock.setTimeout(() => {
        this.#wakeups.delete(id);
        this.resume(id);
      }, ms),
    );
  }

  /** Resolves when nothing is running or queued. */
  idle(): Promise<void> {
    if (!this.#running.size && !this.#nextQueued()) return Promise.resolve();
    return new Promise((resolve) => this.#idle.push(resolve));
  }

  #stamp() {
    return this.#clock.now().toISOString();
  }

  #emit(id: string, e: JobEvent) {
    this.#events.emit(id, JSON.parse(this.#redact(JSON.stringify(e))) as JobEvent);
  }

  /** JSON for the journal, with key values scrubbed. */
  #json(value: unknown): string {
    return this.#redact(JSON.stringify(value ?? null));
  }

  #setStatus(id: string, status: JobStatus, extra: { error?: string; output?: unknown } = {}) {
    this.#db
      .prepare("UPDATE jobs SET status = ?, error = ?, output = COALESCE(?, output), updated_at = ? WHERE id = ?")
      .run(
        status,
        extra.error === undefined ? null : this.#redact(extra.error),
        extra.output === undefined ? null : this.#json(extra.output),
        this.#stamp(),
        id,
      );
    this.#emit(id, { type: "status", status, ...(extra.error ? { error: extra.error } : {}) });
  }

  #nextQueued(): string | undefined {
    const row = this.#db
      .prepare(
        `SELECT id FROM jobs WHERE status = 'queued'
           AND (after_job IS NULL OR after_job IN (SELECT id FROM jobs WHERE status = 'done'))
         ORDER BY created_at, rowid LIMIT 1`,
      )
      .get() as { id: string } | undefined;
    return row?.id;
  }

  #schedule() {
    while (this.#running.size < this.#concurrency) {
      const id = this.#nextQueued();
      if (!id) break;
      const abort = new AbortController();
      this.#running.set(id, abort);
      this.#setStatus(id, "running");
      // Stages start on the next turn, so a caller can subscribe right after
      // enqueue() or recover() and still see every event.
      setImmediate(() => {
        void this.#execute(id, abort.signal).finally(() => {
          this.#running.delete(id);
          this.#schedule();
          if (!this.#running.size && !this.#nextQueued()) for (const done of this.#idle.splice(0)) done();
        });
      });
    }
  }

  #tx(fn: () => void) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  async #execute(id: string, signal: AbortSignal) {
    const job = this.get(id);
    if (!job) return;
    const kind = this.#kinds.get(job.kind);
    if (!kind) {
      this.#setStatus(id, "failed", { error: `no job kind ${job.kind} in this process` });
      return;
    }
    const doneOutput = this.#db.prepare(
      "SELECT output FROM stage_attempts WHERE job_id = ? AND stage = ? AND outcome = 'done'",
    );
    const lastAttempt = this.#db.prepare(
      "SELECT COALESCE(MAX(attempt), 0) AS n FROM stage_attempts WHERE job_id = ? AND stage = ?",
    );
    let prev: unknown = job.input;

    for (const stage of kind.stages) {
      const done = doneOutput.get(id, stage.name) as { output: string } | undefined;
      if (done) {
        prev = JSON.parse(done.output);
        this.#emit(id, { type: "stage", stage: stage.name, event: "skip" });
        continue;
      }
      if (signal.aborted) {
        this.#setStatus(id, "stopped");
        return;
      }
      // Between stages: if the usage window is nearly used up, wait for its reset.
      const pause = this.#gate?.check(this.#clock.now());
      if (pause) {
        const resumeAt = pause.until.toISOString();
        this.#db
          .prepare("UPDATE jobs SET status = 'paused', resume_at = ?, updated_at = ? WHERE id = ?")
          .run(resumeAt, this.#stamp(), id);
        this.#emit(id, { type: "status", status: "paused", resumeAt, reason: pause.reason });
        this.#wakeAt(id, pause.until);
        return;
      }
      const attempt = (lastAttempt.get(id, stage.name) as { n: number }).n + 1;
      this.#db
        .prepare("INSERT INTO stage_attempts (job_id, stage, attempt, pid, started_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, stage.name, attempt, process.pid, this.#stamp());
      this.#emit(id, { type: "stage", stage: stage.name, event: "start", attempt });
      const ctx: StageContext = {
        jobId: id,
        attempt,
        signal,
        progress: (p) => this.#emit(id, { type: "progress", stage: stage.name, ...p }),
      };
      let out: unknown;
      try {
        out = await stage.run(prev, ctx);
        if (signal.aborted) throw new StoppedError();
      } catch (e) {
        const stopped = signal.aborted || e instanceof StoppedError;
        const message = stopped ? "stopped" : this.#redact(String((e as Error)?.message ?? e));
        this.#tx(() => {
          this.#db
            .prepare(
              "UPDATE stage_attempts SET finished_at = ?, outcome = ?, error = ? WHERE job_id = ? AND stage = ? AND attempt = ?",
            )
            .run(this.#stamp(), stopped ? null : "failed", message, id, stage.name, attempt);
        });
        this.#emit(id, {
          type: "stage",
          stage: stage.name,
          event: stopped ? "stopped" : "failed",
          attempt,
          error: message,
        });
        if (stopped) {
          this.#setStatus(id, "stopped");
          return;
        }
        // A model call refused for my usage limit isn't a failure: wait for the reset and run the stage again.
        const pause =
          this.#gate?.check(this.#clock.now()) ??
          (/hit your (weekly |session |usage |5-hour )?limit|rate limit|usage limit/i.test(message)
            ? { until: new Date(this.#clock.now().getTime() + 30 * 60_000), reason: "a usage limit was hit" }
            : null);
        if (pause) {
          const resumeAt = pause.until.toISOString();
          this.#db
            .prepare("UPDATE jobs SET status = 'paused', resume_at = ?, error = NULL, updated_at = ? WHERE id = ?")
            .run(resumeAt, this.#stamp(), id);
          this.#emit(id, { type: "status", status: "paused", resumeAt, reason: pause.reason });
          this.#wakeAt(id, pause.until);
          return;
        }
        this.#setStatus(id, "failed", { error: `${stage.name}: ${message}` });
        return;
      }
      this.#tx(() => {
        this.#db
          .prepare(
            "UPDATE stage_attempts SET finished_at = ?, outcome = 'done', output = ? WHERE job_id = ? AND stage = ? AND attempt = ?",
          )
          .run(this.#stamp(), this.#json(out), id, stage.name, attempt);
        this.#db.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").run(this.#stamp(), id);
      });
      this.#emit(id, { type: "stage", stage: stage.name, event: "done", attempt });
      prev = out;
    }
    this.#setStatus(id, "done", { output: prev ?? null });
  }
}

/** Waits ms, or throws StoppedError as soon as the signal fires. For stages that wait. */
export function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new StoppedError());
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new StoppedError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
