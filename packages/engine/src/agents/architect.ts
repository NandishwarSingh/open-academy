import { Course, courseIdFrom, graphProblems, type Source } from "@open-academy/schema";
import { z } from "zod";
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
  if (sources.length) {
    const ids = new Set(sources.map((s) => s.id));
    const cited = new Set(graph.steps.flatMap((s) => s.sources));
    const unknown = [...cited].filter((r) => !ids.has(r));
    if (unknown.length) problems.push(`these source ids aren't in the research: ${unknown.join(", ")}`);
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
  const c = list.course;
  if (c) {
    parts.push(
      `SYLLABUS: ${c.title ?? "untitled"}${c.code ? ` (${c.code})` : ""}, ${c.totalHours ?? "?"} lecture hours.`,
    );
    if (c.outcomes.length) parts.push(`COURSE OUTCOMES:\n${c.outcomes.map((o, i) => `${i + 1}. ${o}`).join("\n")}`);
    for (const m of c.modules.filter((x) => x.studyable)) {
      parts.push(
        `MODULE ${m.n}: ${m.title} (${m.hours} h)\n${list.topics
          .filter((t) => t.module === m.n)
          .map((t) => `${t.id} ${t.label}${t.label.toLowerCase() === t.phrase.toLowerCase() ? "" : ` [${t.phrase}]`}`)
          .join("\n")}`,
      );
    }
    if (list.labs.length) parts.push(`LABS:\n${list.labs.map((l) => `${l.n}. ${l.task}`).join("\n")}`);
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
- searchQuery: a YouTube search that would find a 5 to 20 minute explanation of exactly this step.
- sources: when research sources are given, the ids (r1, r2, ...) of the sources that include this step or put it in this place. Most steps should cite at least one.`;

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
    signal?: AbortSignal;
  } = {},
): Promise<ArchitectResult> {
  const usage: ModelUsage[] = [];
  const rounds: { problems: string[] }[] = [];
  let graph: ArchitectGraph | null = null;
  const maxRevisions = opts.maxRevisions ?? 2;
  for (let round = 0; round <= maxRevisions; round++) {
    const prompt: string =
      graph === null
        ? `${RULES}\n\n${brief(list)}${opts.notes ? `\n\nRESEARCH NOTES:\n${opts.notes}` : ""}`
        : `${RULES}\n\n${brief(list)}\n\nYOUR LAST GRAPH:\n${JSON.stringify(graph)}\n\nIt has these problems, checked by code:\n${rounds
            .at(-1)
            ?.problems.map((p) => `- ${p}`)
            .join("\n")}\nFix them and return the whole graph again.`;
    const r: AskResult<ArchitectGraph> = await ask({
      purpose: round ? "architect.revise" : "architect",
      model: opts.model ?? "sonnet",
      schema: ArchitectGraph,
      prompt,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    usage.push(...r.usage);
    const current = r.value;
    graph = current;
    const problems = graphCheck(current, list, opts.sources);
    rounds.push({ problems });
    if (!problems.length) {
      const title = list.course?.title ?? current.title;
      const course = Course.parse({
        schemaVersion: 1,
        id: opts.courseId ?? courseIdFrom(list.course?.code ? `${title} ${list.course.code}` : title),
        title,
        ...(list.goal ? { goal: list.goal } : {}),
        source: list.source,
        steps: current.steps.map(({ topics, ...s }) => ({ ...s, syllabusTopics: topics })),
        sources: opts.sources ?? [],
      });
      return { course, rounds, usage };
    }
  }
  throw new Error(
    `the architect's graph still has problems after ${maxRevisions} revisions: ${rounds.at(-1)?.problems.join("; ")}`,
  );
}
