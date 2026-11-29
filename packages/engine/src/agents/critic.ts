import type { Course, Source } from "@open-academy/schema";
import { z } from "zod";
import { leftOutBrief } from "../intake/scope.ts";
import type { TopicList } from "../intake/topics.ts";
import { architect, toGraph } from "./architect.ts";
import type { Ask, AskResult, ModelUsage } from "./ask.ts";

export const RUBRIC = ["coverage", "order", "granularity", "outcomes", "practice"] as const;
export type RubricKey = (typeof RUBRIC)[number];

const Review = z.object({
  scores: z.object(
    Object.fromEntries(RUBRIC.map((k) => [k, z.number().int().min(1).max(5)])) as Record<RubricKey, z.ZodNumber>,
  ),
  issues: z
    .array(
      z.object({
        stepId: z.string().optional(),
        severity: z.enum(["major", "minor"]),
        problem: z.string().min(5).max(400),
        fix: z.string().min(5).max(400),
      }),
    )
    .max(15),
});
export type Review = z.infer<typeof Review>;

/** Passes when every rubric score is 4 or more and nothing major is wrong. */
export const passes = (r: Review) =>
  RUBRIC.every((k) => r.scores[k] >= 4) && !r.issues.some((i) => i.severity === "major");

const RUBRIC_TEXT = `Score each 1 (poor) to 5 (excellent), strictly:
- coverage: everything the syllabus, goal or sources need is there, nothing important missing, nothing off-topic.
- order: prerequisites are real and complete; nothing needs a step that comes later; the path builds up sensibly.
- granularity: each step is one coherent idea of 15 to 90 minutes; nothing crammed, nothing trivial on its own.
- outcomes: every outcome is one measurable sentence a test or task could check.
- practice: there's enough doing, not just watching: for a hands-on subject, work on real tools or hardware; for an exam subject, the problem types the exam will ask.
List concrete issues (at most 12), each major (it would hurt the learner) or minor, with a fix. Don't invent issues to fill the list.
Judge the roadmap's structure. Hardware or tool details that a step's video or the vendor docs will supply (exact pin numbers, menu names) aren't issues unless a step can't be done without them and no source covers them.`;

const FOLLOW_UP = `This is a revision of a roadmap you reviewed before; your last review is below.
First re-check each of your earlier issues against this version, and keep an issue only if it's still there.
Then raise a new major issue only if it would really stop the learner. Don't move the goalposts: a roadmap that fixed what you asked for should score at least as well as before, unless the revision broke something.`;

function describe(course: Course, list: TopicList, sources: Source[]): string {
  const parts: string[] = [];
  if (list.goal) parts.push(`GOAL: ${list.goal}`);
  if (list.setup) {
    parts.push(
      `THE LEARNER'S SETUP (checked by them on their own machine and board; where a source disagrees, the setup is right):\n${list.setup}`,
    );
  }
  if (list.course) {
    parts.push(
      `SYLLABUS: ${list.course.title} (${list.course.code ?? "no code"}), ${list.course.totalHours ?? "?"} lecture hours`,
    );
    if (list.course.outcomes.length)
      parts.push(`COURSE OUTCOMES:\n${list.course.outcomes.map((o) => `- ${o}`).join("\n")}`);
    parts.push(`SYLLABUS TOPICS:\n${list.topics.map((t) => `${t.id} ${t.label}`).join("\n")}`);
    const skipped = leftOutBrief(list);
    if (skipped) parts.push(skipped);
  }
  if (sources.length) parts.push(`SOURCES:\n${sources.map((s) => `${s.id} ${s.title}: ${s.note ?? ""}`).join("\n")}`);
  parts.push(`ROADMAP:\n${JSON.stringify(toGraph(course))}`);
  return parts.join("\n\n");
}

/** One review. With `previous`, the critic first re-checks its own last review. */
export async function review(
  course: Course,
  list: TopicList,
  ask: Ask,
  opts: { model?: string; signal?: AbortSignal; previous?: Review } = {},
): Promise<AskResult<Review>> {
  const earlier = opts.previous ? `\n\n${FOLLOW_UP}\n\nYOUR LAST REVIEW:\n${JSON.stringify(opts.previous)}` : "";
  return ask({
    purpose: "critic",
    model: opts.model ?? "sonnet",
    schema: Review,
    prompt: `You are a strict reviewer of self-study course roadmaps. Review this one for a student who will follow it alone.\n\n${RUBRIC_TEXT}${earlier}\n\n${describe(course, list, course.sources)}`,
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
}

export interface CriticRound {
  round: number;
  scores: Review["scores"];
  issues: Review["issues"];
  pass: boolean;
}

/** How good a reviewed version is: passing first, then its lowest score, its total, and fewest majors. */
export function rank(r: CriticRound): number[] {
  const scores = RUBRIC.map((k) => r.scores[k]);
  return [
    r.pass ? 1 : 0,
    Math.min(...scores),
    scores.reduce((a, b) => a + b, 0),
    -r.issues.filter((i) => i.severity === "major").length,
  ];
}

function better(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

/**
 * Review, and while it doesn't pass, have the architect revise and review
 * again: at most `maxRounds` reviews. The critic sees its own last review,
 * so it checks its earlier issues instead of starting over. A revision can
 * come out worse, so the best-reviewed version is returned, not the last.
 * `onRevision` gets each revised course, so the caller can save it.
 */
export async function reviewLoop(
  course: Course,
  list: TopicList,
  ask: Ask,
  opts: {
    maxRounds?: number;
    model?: string;
    signal?: AbortSignal;
    onRevision?: (c: Course, round: number) => void;
  } = {},
): Promise<{ course: Course; best: CriticRound; rounds: CriticRound[]; usage: ModelUsage[] }> {
  const usage: ModelUsage[] = [];
  const rounds: CriticRound[] = [];
  const maxRounds = opts.maxRounds ?? 3;
  let current = course;
  let last: Review | undefined;
  let best: { course: Course; round: CriticRound } | undefined;
  for (let round = 1; round <= maxRounds; round++) {
    const r = await review(current, list, ask, {
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
      ...(last ? { previous: last } : {}),
    });
    usage.push(...r.usage);
    last = r.value;
    const thisRound: CriticRound = { round, scores: r.value.scores, issues: r.value.issues, pass: passes(r.value) };
    rounds.push(thisRound);
    if (!best || better(rank(thisRound), rank(best.round))) best = { course: current, round: thisRound };
    if (thisRound.pass || round === maxRounds) break;
    const revised = await architect(list, ask, {
      previous: current,
      critique: r.value.issues.map(
        (i) => `${i.severity}${i.stepId ? ` (${i.stepId})` : ""}: ${i.problem} Fix: ${i.fix}`,
      ),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    usage.push(...revised.usage);
    current = revised.course;
    opts.onRevision?.(current, round);
  }
  const chosen = best as { course: Course; round: CriticRound };
  return { course: chosen.course, best: chosen.round, rounds, usage };
}
