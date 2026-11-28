-- Spaced-repetition cards in the FSRS model (ts-fsrs field names), and every review.
CREATE TABLE cards (
  id INTEGER PRIMARY KEY,
  course_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  due TEXT NOT NULL,
  stability REAL NOT NULL,
  difficulty REAL NOT NULL,
  elapsed_days INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  reps INTEGER NOT NULL,
  lapses INTEGER NOT NULL,
  state INTEGER NOT NULL CHECK (state BETWEEN 0 AND 3),
  last_review TEXT,
  UNIQUE (course_id, question_id)
) STRICT;
CREATE INDEX cards_due ON cards (due);

CREATE TABLE review_log (
  id INTEGER PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards (id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 4),
  state INTEGER NOT NULL,
  due TEXT NOT NULL,
  stability REAL NOT NULL,
  difficulty REAL NOT NULL,
  elapsed_days INTEGER NOT NULL,
  scheduled_days INTEGER NOT NULL,
  reviewed_at TEXT NOT NULL
) STRICT;
