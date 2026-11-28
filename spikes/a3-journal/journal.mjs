// Spike A3: a job journal in SQLite that survives the process being killed.
//
// A job is a fixed list of stages. Before a stage runs, the journal records an
// attempt; the stage's output and its "done" mark are written in one
// transaction when it finishes. On resume, finished stages are skipped and
// their stored output is handed to the next stage, and an attempt that was
// never finished (the process died) is run again from its start. A stage only
// changes the world through its return value, so a stage that died halfway
// left nothing behind, and no finished stage ever runs twice.
import { DatabaseSync } from "node:sqlite";

export function openJournal(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      input TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
      output TEXT,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stage_attempts (
      job_id TEXT NOT NULL REFERENCES jobs(id),
      stage TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      pid INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      outcome TEXT CHECK (outcome IN ('done', 'failed')),
      output TEXT,
      error TEXT,
      PRIMARY KEY (job_id, stage, attempt)
    );
    -- at most one finished attempt per stage, enforced by the database
    CREATE UNIQUE INDEX IF NOT EXISTS one_done_per_stage
      ON stage_attempts (job_id, stage) WHERE outcome = 'done';
  `);
  return db;
}

export function createJob(db, { id, kind, input }) {
  const now = Date.now();
  db.prepare("INSERT INTO jobs (id, kind, input, status, created_at, updated_at) VALUES (?, ?, ?, 'queued', ?, ?)")
    .run(id, kind, JSON.stringify(input), now, now);
}

function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Run a job to the end, resuming from its journal.
 * stages: [{ name, run: async (prev, ctx) => output }] where prev is the
 * previous stage's output (the job input for the first stage).
 * hooks.onStage(event) is called with { stage, event: 'skip' | 'start' | 'done' | 'failed', attempt }.
 */
export async function runJob(db, jobId, stages, hooks = {}) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw new Error(`no job ${jobId}`);
  if (job.status === "done") return JSON.parse(job.output);
  db.prepare("UPDATE jobs SET status = 'running', error = NULL, updated_at = ? WHERE id = ?").run(Date.now(), jobId);

  const doneRow = db.prepare("SELECT output FROM stage_attempts WHERE job_id = ? AND stage = ? AND outcome = 'done'");
  const lastAttempt = db.prepare("SELECT COALESCE(MAX(attempt), 0) AS n FROM stage_attempts WHERE job_id = ? AND stage = ?");
  let prev = JSON.parse(job.input);

  for (const stage of stages) {
    const done = doneRow.get(jobId, stage.name);
    if (done) {
      prev = JSON.parse(done.output);
      hooks.onStage?.({ stage: stage.name, event: "skip" });
      continue;
    }
    const attempt = lastAttempt.get(jobId, stage.name).n + 1;
    db.prepare("INSERT INTO stage_attempts (job_id, stage, attempt, pid, started_at) VALUES (?, ?, ?, ?, ?)")
      .run(jobId, stage.name, attempt, process.pid, Date.now());
    hooks.onStage?.({ stage: stage.name, event: "start", attempt });
    let out;
    try {
      out = await stage.run(prev, { jobId, attempt });
    } catch (e) {
      const now = Date.now();
      tx(db, () => {
        db.prepare("UPDATE stage_attempts SET finished_at = ?, outcome = 'failed', error = ? WHERE job_id = ? AND stage = ? AND attempt = ?")
          .run(now, String(e?.message ?? e), jobId, stage.name, attempt);
        db.prepare("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE id = ?").run(`${stage.name}: ${e?.message ?? e}`, now, jobId);
      });
      hooks.onStage?.({ stage: stage.name, event: "failed", attempt });
      throw e;
    }
    tx(db, () => {
      db.prepare("UPDATE stage_attempts SET finished_at = ?, outcome = 'done', output = ? WHERE job_id = ? AND stage = ? AND attempt = ?")
        .run(Date.now(), JSON.stringify(out), jobId, stage.name, attempt);
      db.prepare("UPDATE jobs SET updated_at = ? WHERE id = ?").run(Date.now(), jobId);
    });
    hooks.onStage?.({ stage: stage.name, event: "done", attempt });
    prev = out;
  }

  db.prepare("UPDATE jobs SET status = 'done', output = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(prev), Date.now(), jobId);
  return prev;
}

export function attempts(db, jobId) {
  return db.prepare("SELECT stage, attempt, pid, outcome FROM stage_attempts WHERE job_id = ? ORDER BY rowid").all(jobId);
}
