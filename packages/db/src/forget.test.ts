import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { forgetCourse } from "./forget.ts";
import { openDatabase } from "./open.ts";

const at = "2026-11-29T12:00:00.000Z";

function seed(db: DatabaseSync, course: string) {
  db.prepare("INSERT INTO progress VALUES (?, 's01', 'done', ?)").run(course, at);
  db.prepare(
    "INSERT INTO attempts (course_id, step_id, question_id, answer, score, graded_by, at) VALUES (?, 's01', 's01q1', '1', 1, 'auto', ?)",
  ).run(course, at);
  db.prepare(
    "INSERT INTO step_marks (course_id, step_id, stressed, notes, updated_at) VALUES (?, 's01', 1, 'n', ?)",
  ).run(course, at);
  const card = db
    .prepare(
      "INSERT INTO cards (course_id, step_id, question_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state) VALUES (?, 's01', 's01q1', ?, 1, 1, 0, 0, 0, 0, 0)",
    )
    .run(course, at).lastInsertRowid;
  db.prepare(
    "INSERT INTO review_log (card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at) VALUES (?, 3, 0, ?, 1, 1, 0, 0, ?)",
  ).run(card, at, at);
  db.prepare(
    "INSERT INTO jobs (id, kind, course_id, input, status, created_at, updated_at) VALUES (?, 'course.videos', ?, '{}', 'failed', ?, ?)",
  ).run(`job-${course}`, course, at, at);
  db.prepare(
    "INSERT INTO stage_attempts (job_id, stage, attempt, pid, started_at) VALUES (?, 'shortlist', 1, 1, ?)",
  ).run(`job-${course}`, at);
}

const count = (db: DatabaseSync, table: string) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

test("forgetting a course erases everything kept about it, and nothing about any other", () => {
  const db = openDatabase(":memory:");
  seed(db, "gone");
  seed(db, "kept");
  const counts = forgetCourse(db, "gone");
  assert.deepEqual(counts, { progress: 1, attempts: 1, step_marks: 1, cards: 1, jobs: 1 });
  for (const table of ["progress", "attempts", "step_marks", "cards", "review_log", "jobs", "stage_attempts"]) {
    assert.equal(count(db, table), 1, `${table} keeps only the other course's row`);
  }
  assert.deepEqual(forgetCourse(db, "gone"), { progress: 0, attempts: 0, step_marks: 0, cards: 0, jobs: 0 });
});

test("every table with a course_id column is one forgetCourse clears", () => {
  // A new table keyed by course would otherwise outlive a course deleted for good.
  const db = openDatabase(":memory:");
  const keyed = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[])
    .map((t) => t.name)
    .filter((name) =>
      (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).some((c) => c.name === "course_id"),
    )
    .sort();
  assert.deepEqual(keyed, Object.keys(forgetCourse(db, "none")).sort());
});
