-- What I add to a step myself: my professor stressed it, their hint, and my notes.
CREATE TABLE step_marks (
  course_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  stressed INTEGER NOT NULL DEFAULT 0 CHECK (stressed IN (0, 1)),
  hint TEXT,
  notes TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (course_id, step_id)
) STRICT;
