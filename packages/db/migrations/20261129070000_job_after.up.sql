-- A job can wait for another to finish first, as practice waits for a course's videos.
-- A plain column, no REFERENCES: SQLite can't drop a column that's in a foreign key, so the down migration couldn't run.
ALTER TABLE jobs ADD COLUMN after_job TEXT;
