import { Course, courseIdFrom, graphProblems, type Source } from "@open-academy/schema";
import { z } from "zod";
import { leftOutBrief } from "../intake/scope.ts";
import type { TopicList } from "../intake/topics.ts";
import type { Ask, AskResult, ModelUsage } from "./ask.ts";

const ArchitectStep = z.object({
  id: z.string().regex(/^s\d{2,3}$/),
  title: z.string().min(3).max(120),
  outcome: z.string().min(10).max(300),
  module: z.number().int().min(1).optional(),
  topics: z.array(z.string()),
  prereqs: z.array(z.string()),
  minutes: z.number().int().min(10).max(120),
  difficulty: z.number().int().min(1).max(5),
  searchQuery: z.string().min(3).max(120),
  sources: z.array(z.string()).default([]),
});
const ArchitectGraph = z.object({ title: z.string().min(3).max(150), steps: z.array(ArchitectStep).min(8).max(60) });
export type ArchitectGraph = z.infer<typeof ArchitectGraph>;

/**
 * Everything wrong with a graph, checked in code: the course schema's own
 * checks (duplicate ids, prerequisites that point nowhere, cycles), plus, in
 * syllabus mode, topics no step teaches and topic ids that don't exist.
 */
export function graphCheck(graph: ArchitectGraph, list: TopicList, sources: Source[] = []): string[] {
  const problems = graphProblems(graph.steps);
  const ids = new Set(sources.map((s) => s.id));
  const cited = new Set(graph.steps.flatMap((s) => s.sources));
  const unknown = [...cited].filter((r) => !ids.has(r));
  if (unknown.length) {
    problems.push(
      sources.length
        ? `these source ids aren't in the research: ${unknown.join(", ")}`
        : `this course has no research sources, so leave every step's sources empty (found: ${unknown.slice(0, 5).join(", ")})`,
    );
  }
  if (sources.length) {
    const need = Math.min(5, sources.length);
    const real = [...cited].filter((r) => ids.has(r)).length;
    if (real < need)
      problems.push(`the steps cite ${real} different sources; cite at least ${need}, on the steps each one supports`);
  }
  const known = new Set(list.topics.map((t) => t.id));
  if (known.size) {
    const taught = new Set(graph.steps.flatMap((s) => s.topics));
    const unknown = [...taught].filter((t) => !known.has(t));
    if (unknown.length) problems.push(`these topic ids aren't in the syllabus: ${unknown.join(", ")}`);
    const missing = [...known].filter((t) => !taught.has(t));
    if (missing.length) problems.push(`no step teaches these syllabus topics: ${missing.join(", ")}`);
  }
  return problems;
}

function brief(list: TopicList): string {
  const parts: string[] = [];
  if (list.goal) parts.push(`WHAT I WANT TO LEARN: ${list.goal}`);
  if (list.setup)
    parts.push(
      `MY SETUP (I've checked these on my own machine and board; they override anything a source says):\n${list.setup}`,
    );
  const c = list.course;
  if (c) {
    parts.push(
      `SYLLABUS: ${c.title ?? "untitled"}${c.code ? ` (${c.code})` : ""}, ${c.totalHours ?? "?"} lecture hours.`,
    );
    if (c.outcomes.length) parts.push(`COURSE OUTCOMES:\n${c.outcomes.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
    // A module the goal left out whole has no topics on the list any more.
    for (const m of c.modules.filter((x) => x.studyable && list.topics.some((t) => t.module === x.n))) {
      parts.push(
        `MODULE ${m.n}: ${m.title} (${m.hours} h)\n${list.topics
          .filter((t) => t.module === m.n)
          .map((t) => `${t.id} ${t.label}${t.label.toLowerCase() === t.phrase.toLowerCase() ? "" : ` [${t.phrase}]`}`)
          .join("\n")}`,
      );
    }
    if (list.labs.length) parts.push(`LABS:\n${list.labs.map((l) => `${l.n}. ${l.task}`).join("\n")}`);
    const skipped = leftOutBrief(list);
    if (skipped) parts.push(skipped);
  }
  return parts.join("\n\n");
}

const RULES = `You are the architect of a self-study course: a prerequisite graph of steps that one student works through, each step one or two short videos plus practice.

Rules:
- 20 to 40 steps, each 15 to 90 minutes of study.
- id: s01, s02, ... in a sensible study order, so a step's prerequisites come before it.
- title: short and plain.
- outcome: one sentence that a test could check, starting with a verb (Explain, Compute, Write, Compare, Design...).
- module: the syllabus module the step belongs to, if there's a syllabus.
- topics: the syllabus topic ids (like m2.t03) the step teaches. With a syllabus, every topic id listed must be taught by at least one step; group small related topics into one step, and use only ids from the list. With no syllabus, leave it empty.
- prereqs: ids of steps whose content this step really builds on. Real dependencies only, not just "comes earlier". No cycles.
- minutes: realistic study time for the step.
- difficulty: how hard this step is for a learner who has done its prerequisites, 1 (easy) to 5 (hard).
- searchQuery: a YouTube search that would find a 5 to 20 minute explanation of exactly this step.
- sources: when research sources are given, the ids (r1, r2, ...) of the sources that include this step or put it in this place. Most steps should cite at least one.`;

/** A stored course as the architect's own format, for revising it. */
export function toGraph(course: Course): ArchitectGraph {
  return {
    title: course.title,
    steps: course.steps.map((s) => ({
      id: s.id,
      title: s.title,
      outcome: s.outcome,
      ...(s.module ? { module: s.module } : {}),
      topics: s.syllabusTopics,
      prereqs: s.prereqs,
      minutes: s.minutes,
      difficulty: s.difficulty ?? 3,
      searchQuery: s.searchQuery ?? s.title,
      sources: s.sources,
    })),
  };
}

export interface ArchitectResult {
  course: Course;
  rounds: { problems: string[] }[];
  usage: ModelUsage[];
}

/**
 * Builds the course graph from a topic list, then checks it in code and sends
 * it back with the problems listed until it passes (at most `maxRevisions`).
 */
export async function architect(
  list: TopicList,
  ask: Ask,
  opts: {
    model?: string;
    maxRevisions?: number;
    notes?: string;
    sources?: Source[];
    /** The course's id when it already exists, so a rebuild becomes its next version. */
    courseId?: string;
    /** Revise this course instead of starting from nothing... */
    previous?: Course;
    /** ...to fix these reviewer issues. */
    critique?: string[];
    signal?: AbortSignal;
  } = {},
): Promise<ArchitectResult> {
  const usage: ModelUsage[] = [];
  const rounds: { problems: string[] }[] = [];
  let graph: ArchitectGraph | null = opts.previous ? toGraph(opts.previous) : null;
  // A revision keeps the sources the course was built from.
  const sources = opts.sources ?? opts.previous?.sources ?? [];
  const notes = opts.notes ? `\n\nRESEARCH NOTES:\n${opts.notes}` : "";
  let feedback = opts.critique?.length
    ? `A strict reviewer found these issues:\n${opts.critique.map((i) => `- ${i}`).join("\n")}\nFix them, keep what works, and return the whole graph again. Keep the number of steps within 20% of the last graph unless an issue asks for a split.`
    : "Improve it and return the whole graph again.";
  const maxRevisions = opts.maxRevisions ?? 2;
  for (let round = 0; round <= maxRevisions; round++) {
    const prompt: string =
      graph === null
        ? `${RULES}\n\n${brief(list)}${notes}`
        : `${RULES}\n\n${brief(list)}${notes}\n\nYOUR LAST GRAPH:\n${JSON.stringify(graph)}\n\n${feedback}`;
    const r: AskResult<ArchitectGraph> = await ask({
      purpose: round || opts.previous ? "architect.revise" : "architect",
      model: opts.model ?? "sonnet",
      schema: ArchitectGraph,
      prompt,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    usage.push(...r.usage);
    const current = r.value;
    graph = current;
    const problems = graphCheck(current, list, sources);
    rounds.push({ problems });
    feedback = `It has these problems, checked by code:\n${problems.map((p) => `- ${p}`).join("\n")}\nFix them and return the whole graph again.`;
    if (!problems.length) {
      const title = list.course?.title ?? current.title;
      // The schema is the last word; anything it still refuses goes back to the architect like any other problem.
      const parsed = Course.safeParse({
        schemaVersion: 1,
        id:
          opts.courseId ??
          opts.previous?.id ??
          courseIdFrom(list.course?.code ? `${title} ${list.course.code}` : title),
        title,
        ...(list.goal ? { goal: list.goal } : {}),
        ...(list.setup ? { setup: list.setup } : {}),
        source: list.source,
        steps: current.steps.map(({ topics, ...s }) => ({ ...s, syllabusTopics: topics })),
        sources,
      });
      if (parsed.success) return { course: parsed.data, rounds, usage };
      problems.push(...parsed.error.issues.map((i) => i.message));
      feedback = `It has these problems, checked by code:\n${problems.map((p) => `- ${p}`).join("\n")}\nFix them and return the whole graph again.`;
    }
  }
  throw new Error(
    `the architect's graph still has problems after ${maxRevisions} revisions: ${rounds.at(-1)?.problems.join("; ")}`,
  );
}
