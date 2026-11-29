import type { DatabaseSync } from "node:sqlite";

/** Every table that keeps something about a course, by its course_id column. */
const BY_COURSE = ["progress", "attempts", "step_marks", "cards", "jobs"] as const;

/**
 * Erases everything kept about one course: progress, answers, marks and notes,
 * review cards (their review log goes with them) and its jobs (their journal
 * goes with them). For deleting a course for good, so a later course that gets
 * the same id starts clean. Returns how many rows went from each table.
 */
export function forgetCourse(db: DatabaseSync, courseId: string): Record<(typeof BY_COURSE)[number], number> {
  const counts = {} as Record<(typeof BY_COURSE)[number], number>;
  db.exec("BEGIN");
  try {
    for (const table of BY_COURSE) {
      counts[table] = Number(db.prepare(`DELETE FROM ${table} WHERE course_id = ?`).run(courseId).changes);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return counts;
}
