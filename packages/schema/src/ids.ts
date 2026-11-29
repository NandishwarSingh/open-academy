import { z } from "zod";

/** A step inside one course: "s01" to "s999". */
export const StepId = z.string().regex(/^s\d{2,3}$/, "step ids look like s01");
export type StepId = z.infer<typeof StepId>;

/** A course: lowercase words joined by hyphens, as in "cloud-computing-pamca601". */
export const CourseId = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "course ids are lowercase words joined by hyphens");
export type CourseId = z.infer<typeof CourseId>;

/** An 11-character YouTube video id. */
export const VideoId = z.string().regex(/^[\w-]{11}$/, "not a YouTube video id");
export type VideoId = z.infer<typeof VideoId>;

/** Turns a title into a course id: "Cloud Computing (PAMCA601)" -> "cloud-computing-pamca601". */
export function courseIdFrom(title: string): CourseId {
  let id = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Long titles stop at a word boundary, so an id never ends in half a word.
  if (id.length > 48) id = id.slice(0, 48).replace(/-[^-]*$/, "");
  return CourseId.parse(id);
}
