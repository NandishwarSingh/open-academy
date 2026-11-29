import { z } from "zod";
import type { Ask, ModelUsage } from "../agents/ask.ts";
import type { Lab, Syllabus } from "./syllabus.ts";

export interface Topic {
  /** "m2.t03": module 2, topic 3. Stable for one syllabus, used to check coverage later. */
  id: string;
  module: number;
  moduleTitle: string;
  /** A short clean name. */
  label: string;
  /** The topic's words exactly as the syllabus has them. */
  phrase: string;
  /** The module's hours shared out by how much text each topic has: an estimate. */
  hours: number;
}

export interface ModuleSplit {
  module: number;
  method: "model" | "model-retry" | "rules";
  /** Share of the module's text the topics cover, 0 to 1. */
  coverage: number;
}

export interface TopicList {
  source: "goal" | "syllabus" | "both";
  goal: string | null;
  /** Facts I've checked about my own setup; they win over any source. */
  setup?: string | null;
  course:
    | (Pick<Syllabus, "code" | "title" | "credits" | "totalHours" | "objectives" | "outcomes"> & {
        modules: { n: number; title: string; hours: number; studyable: boolean }[];
      })
    | null;
  topics: Topic[];
  labs: Lab[];
  /** What the goal asked to skip, taken off `topics` and `labs` (see scopeToGoal). */
  leftOut?: { reason: string; topics: Topic[]; labs: Lab[] };
  splits: ModuleSplit[];
  usage: ModelUsage[];
}

/** For comparing a topic with the syllabus: case, dashes, quotes and spacing don't count. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s*[-–—]\s*/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** Are all phrases in the text, and how much of the text do they cover? */
export function checkSplit(body: string, phrases: string[]): { missing: string[]; coverage: number } {
  const text = normalizeForMatch(body);
  const covered = new Uint8Array(text.length);
  const missing: string[] = [];
  for (const p of phrases) {
    // Separator punctuation at the ends doesn't matter.
    const needle = normalizeForMatch(p).replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, "");
    const at = needle ? text.indexOf(needle) : -1;
    if (at < 0) missing.push(p);
    else covered.fill(1, at, at + needle.length);
  }
  let total = 0;
  let hit = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[a-z0-9]/.test(text[i] ?? "")) continue;
    total++;
    hit += covered[i] ?? 0;
  }
  return { missing, coverage: total ? hit / total : 1 };
}

/** The fallback: split on the separators syllabi use (" - ", dashes, semicolons, sentence ends). */
export function splitByRules(body: string): { phrase: string; label: string }[] {
  return body
    .split(/\s+[-–—]+\s+|(?<=[\w)])[-–—]+\s+|\s+[-–—]+(?=\w)|[–—]|;\s*|\.\s+(?=[A-Z])/)
    .map((p) => p.replace(/^[\s.,:-]+|[\s.,:-]+$/g, ""))
    .filter((p) => /[A-Za-z]{2}/.test(p))
    .map((phrase) => ({ phrase, label: phrase.length > 80 ? `${phrase.slice(0, 77)}...` : phrase }));
}

const Split = z.object({
  modules: z.array(
    z.object({
      n: z.number().int(),
      topics: z.array(z.object({ phrase: z.string().min(2), label: z.string().min(2).max(100) })).min(1),
    }),
  ),
});

const MIN_COVERAGE = 0.85;

function prompt(modules: Syllabus["modules"], feedback?: Map<number, string>) {
  return `Split each syllabus module's text into its topics, in order.

For each topic give:
- phrase: words copied exactly from the module text, in the same order (leave out the separator punctuation at either end). A topic keeps its listed sub-items with it: "Sorting - Insertion sort, Shell sort, Merge sort" is one topic, "Sorting", not four.
- label: a short clean name for it, at most 80 characters, in plain words.

The phrases of a module must cover all of its text together; don't skip any part, and don't add words that aren't there.
${modules
  .map(
    (m) => `
MODULE ${m.n}: ${m.title}
${feedback?.get(m.n) ? `Last time: ${feedback.get(m.n)}\n` : ""}TEXT: ${m.body}`,
  )
  .join("\n")}`;
}

/** Splits each studyable module into topics: the model first, a retry with feedback, rules last. */
export async function splitModules(
  syllabus: Syllabus,
  ask: Ask,
  opts: { model?: string; signal?: AbortSignal } = {},
): Promise<{ byModule: Map<number, { phrase: string; label: string }[]>; splits: ModuleSplit[]; usage: ModelUsage[] }> {
  const studyable = syllabus.modules.filter((m) => m.studyable && m.body);
  const byModule = new Map<number, { phrase: string; label: string }[]>();
  const splits: ModuleSplit[] = [];
  const usage: ModelUsage[] = [];
  let pending = studyable;
  const feedback = new Map<number, string>();

  for (const method of ["model", "model-retry"] as const) {
    if (!pending.length) break;
    let answer: z.infer<typeof Split> = { modules: [] };
    try {
      const r = await ask({
        purpose: "intake.split",
        model: opts.model ?? "haiku",
        schema: Split,
        prompt: prompt(pending, feedback),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
      answer = r.value;
      usage.push(...r.usage);
    } catch (e) {
      if (opts.signal?.aborted) throw e;
    }
    const still: typeof pending = [];
    for (const m of pending) {
      const topics = answer.modules.find((x) => x.n === m.n)?.topics ?? [];
      const check = checkSplit(
        m.body,
        topics.map((t) => t.phrase),
      );
      if (topics.length && !check.missing.length && check.coverage >= MIN_COVERAGE) {
        byModule.set(m.n, topics);
        splits.push({ module: m.n, method, coverage: +check.coverage.toFixed(3) });
      } else {
        still.push(m);
        feedback.set(
          m.n,
          !topics.length
            ? "no topics came back for this module."
            : `${check.missing.length ? `these phrases aren't in the text word for word: ${check.missing.map((p) => JSON.stringify(p)).join(", ")}. ` : ""}${check.coverage < MIN_COVERAGE ? `the phrases covered only ${Math.round(check.coverage * 100)}% of the text.` : ""}`,
        );
      }
    }
    pending = still;
  }
  for (const m of pending) {
    const topics = splitByRules(m.body);
    byModule.set(m.n, topics);
    splits.push({
      module: m.n,
      method: "rules",
      coverage: +checkSplit(
        m.body,
        topics.map((t) => t.phrase),
      ).coverage.toFixed(3),
    });
  }
  splits.sort((a, b) => a.module - b.module);
  return { byModule, splits, usage };
}

/** A syllabus (and optionally what I typed) as a normalized topic list. */
export async function topicList(
  input: { syllabus?: Syllabus; goal?: string },
  ask: Ask,
  opts: { model?: string; signal?: AbortSignal } = {},
): Promise<TopicList> {
  const goal = input.goal?.trim() || null;
  const s = input.syllabus;
  if (!s?.modules.length) {
    if (!goal) throw new Error("give a goal, a syllabus, or both");
    return { source: "goal", goal, course: null, topics: [], labs: [], splits: [], usage: [] };
  }
  const { byModule, splits, usage } = await splitModules(s, ask, opts);
  const topics: Topic[] = [];
  for (const m of s.modules) {
    const parts = byModule.get(m.n) ?? [];
    const weight = parts.map((p) => normalizeForMatch(p.phrase).replace(/[^a-z0-9]/g, "").length || 1);
    const sum = weight.reduce((a, b) => a + b, 0);
    parts.forEach((p, i) => {
      topics.push({
        id: `m${m.n}.t${String(i + 1).padStart(2, "0")}`,
        module: m.n,
        moduleTitle: m.title,
        label: p.label.trim(),
        phrase: p.phrase.trim(),
        hours: +((m.hours * (weight[i] ?? 1)) / sum).toFixed(2),
      });
    });
  }
  return {
    source: goal ? "both" : "syllabus",
    goal,
    course: {
      code: s.code,
      title: s.title,
      credits: s.credits,
      totalHours: s.totalHours,
      objectives: s.objectives,
      outcomes: s.outcomes,
      modules: s.modules.map(({ n, title, hours, studyable }) => ({ n, title, hours, studyable })),
    },
    topics,
    labs: s.labs,
    splits,
    usage,
  };
}
