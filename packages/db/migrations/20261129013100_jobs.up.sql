-- The job journal from spike A3: a finished stage's output and its done mark
-- are written together, and the database allows one finished attempt per stage.
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  course_id TEXT,
  input TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'paused', 'done', 'failed', 'stopped')),
  output TEXT,
  error TEXT,
  -- Set when the job waits for the usage window to reset (step C6).
  resume_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE INDEX jobs_by_status ON jobs (status, updated_at);

CREATE TABLE stage_attempts (
  job_id TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  pid INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  outcome TEXT CHECK (outcome IN ('done', 'failed')),
  output TEXT,
  error TEXT,
  PRIMARY KEY (job_id, stage, attempt)
) STRICT;
CREATE UNIQUE INDEX one_done_per_stage ON stage_attempts (job_id, stage) WHERE outcome = 'done';
