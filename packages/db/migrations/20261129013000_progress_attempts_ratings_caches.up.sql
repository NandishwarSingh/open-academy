-- Where I am in each course, what I answered, what I rated, and cache entries.
CREATE TABLE progress (
  course_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('todo', 'doing', 'done', 'skipped')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (course_id, step_id)
) STRICT;

CREATE TABLE attempts (
  id INTEGER PRIMARY KEY,
  course_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  answer TEXT NOT NULL,
  -- 0 to 1; NULL until graded.
  score REAL CHECK (score IS NULL OR (score >= 0 AND score <= 1)),
  graded_by TEXT CHECK (graded_by IN ('auto', 'rubric', 'override')),
  at TEXT NOT NULL
) STRICT;
CREATE INDEX attempts_by_question ON attempts (course_id, question_id, at);

-- My 1-5 ratings: roadmaps, clips, lessons, mock papers, screens in usability rounds.
CREATE TABLE ratings (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('roadmap', 'clip', 'lesson', 'exam', 'screen')),
  target TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  note TEXT,
  at TEXT NOT NULL
) STRICT;

-- Index of cached things (searches, transcripts, embeddings) by content key.
CREATE TABLE cache_entries (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  path TEXT,
  value TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT
) STRICT;
