import { z } from "zod";
import { CourseId, StepId, VideoId } from "./ids.ts";

/** A stretch of one video that teaches (part of) a step. */
export const Clip = z
  .object({
    videoId: VideoId,
    start: z.number().min(0),
    end: z.number().positive(),
    /** 1 = mentions it, 3 = explains it with an example, 5 = examples, pitfalls and output. */
    depth: z.number().int().min(1).max(5),
    covers: z.array(z.string()).default([]),
    note: z.string().optional(),
  })
  .refine((c) => c.end > c.start, { message: "a clip ends after it starts", path: ["end"] });
export type Clip = z.infer<typeof Clip>;

/** Where the course's structure comes from: a syllabus, a textbook, a well-known course, docs. */
export const Source = z.object({
  id: z.string().regex(/^r\d{1,3}$/, "source ids look like r1"),
  url: z.url({ protocol: /^https?$/ }),
  title: z.string().min(2).max(300),
  kind: z.enum(["university course", "syllabus", "textbook", "online course", "docs", "article", "other"]),
  /** What it says about the topic: what's essential, or in what order. */
  note: z.string().max(600).optional(),
});
export type Source = z.infer<typeof Source>;

export const Step = z.object({
  id: StepId,
  title: z.string().min(1).max(200),
  /** One measurable sentence: what I can do after this step. */
  outcome: z.string().min(1).max(500),
  module: z.number().int().min(1).optional(),
  /** Intake topic ids this step teaches ("m2.t03"), so syllabus coverage can be checked in code. */
  syllabusTopics: z.array(z.string().regex(/^m\d+\.t\d{2,3}$/, "topic ids look like m2.t03")).default([]),
  prereqs: z.array(StepId).default([]),
  minutes: z.number().int().min(5).max(240),
  /** How hard the step is for a learner at this point, 1 (easy) to 5 (hard). One input to its priority. */
  difficulty: z.number().int().min(1).max(5).optional(),
  searchQuery: z.string().optional(),
  clips: z.array(Clip).default([]),
  /** Ids of the course's sources that put this step in the course, or in this place. */
  sources: z.array(z.string()).default([]),
});
export type Step = z.infer<typeof Step>;

/**
 * Problems with the graph as a whole: duplicate ids, prerequisites that point
 * nowhere, and cycles (a step can't depend on itself, directly or not).
 */
export function graphProblems(steps: readonly Pick<Step, "id" | "prereqs">[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of steps) {
    if (ids.has(s.id)) problems.push(`duplicate step id ${s.id}`);
    ids.add(s.id);
  }
  for (const s of steps) {
    for (const p of s.prereqs) if (!ids.has(p)) problems.push(`${s.id} needs ${p}, which isn't in the course`);
  }
  // Depth-first search; a step met again while still on the path closes a cycle.
  const prereqsOf = new Map(steps.map((s) => [s.id, s.prereqs.filter((p) => ids.has(p))]));
  const state = new Map<string, "open" | "done">();
  const path: string[] = [];
  const visit = (id: string): string | null => {
    if (state.get(id) === "done") return null;
    if (state.get(id) === "open") return [...path.slice(path.indexOf(id)), id].join(" -> ");
    state.set(id, "open");
    path.push(id);
    for (const p of prereqsOf.get(id) ?? []) {
      const cycle = visit(p);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(id, "done");
    return null;
  };
  for (const s of steps) {
    const cycle = visit(s.id);
    if (cycle) {
      problems.push(`prerequisite cycle: ${cycle}`);
      break;
    }
  }
  return problems;
}

export const Course = z
  .object({
    schemaVersion: z.literal(1),
    id: CourseId,
    title: z.string().min(1).max(200),
    /** What I typed, if anything. */
    goal: z.string().optional(),
    /** Where the topics came from. */
    source: z.enum(["goal", "syllabus", "both"]),
    /** Facts I've checked about my own machine and board. They win over any source. */
    setup: z.string().max(3000).optional(),
    steps: z.array(Step).min(1).max(200),
    sources: z.array(Source).default([]),
  })
  .superRefine((course, ctx) => {
    for (const message of graphProblems(course.steps)) ctx.addIssue({ code: "custom", message, path: ["steps"] });
    const ids = new Set(course.sources.map((s) => s.id));
    if (ids.size !== course.sources.length)
      ctx.addIssue({ code: "custom", message: "duplicate source id", path: ["sources"] });
    for (const step of course.steps) {
      for (const r of step.sources) {
        if (!ids.has(r))
          ctx.addIssue({
            code: "custom",
            message: `${step.id} cites ${r}, which isn't in the course's sources`,
            path: ["steps"],
          });
      }
    }
  });
export type Course = z.infer<typeof Course>;
export type CourseInput = z.input<typeof Course>;
