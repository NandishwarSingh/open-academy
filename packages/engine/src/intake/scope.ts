import { z } from "zod";
import type { Ask } from "../agents/ask.ts";
import type { TopicList } from "./topics.ts";

const Scope = z.object({
  limits: z.boolean(),
  leaveOut: z.array(z.string()),
  leaveOutLabs: z.array(z.number().int()),
  reason: z.string(),
});

function prompt(list: TopicList): string {
  const modules = [...new Set(list.topics.map((t) => t.module))].map((n) => {
    const topics = list.topics.filter((t) => t.module === n);
    return `m${n} MODULE ${n}: ${topics[0]?.moduleTitle ?? ""}\n${topics.map((t) => `${t.id} ${t.label}`).join("\n")}`;
  });
  return `A student gave a syllabus and wrote what they want from it. Decide whether what they wrote limits which parts of the syllabus to study.

Leave a part out only when they plainly ask for that: "only modules 1 and 2", "skip Angular", "I already know HTML, start from React", "just the first half". Wanting more depth, more detail, projects or a certain pace leaves nothing out. If in doubt, keep it.

Answer:
- limits: true if they ask to leave any part out.
- leaveOut: what to leave out: a whole module as "m3", or single topics by id like "m2.t04". Empty if nothing.
- leaveOutLabs: the numbers of the labs that only practise left-out parts. Empty if nothing.
- reason: one short sentence quoting their words that say so. Empty if nothing is left out.

WHAT THEY WROTE: ${list.goal}

SYLLABUS:
${modules.join("\n\n")}${list.labs.length ? `\n\nLABS:\n${list.labs.map((l) => `${l.n}. ${l.task}`).join("\n")}` : ""}`;
}

/**
 * When I give a syllabus and a goal, the goal can narrow the syllabus ("only the
 * first 2 modules", "skip Angular"). The topics and labs it leaves out are taken
 * off the list, so the roadmap isn't asked to teach them, and kept under
 * `leftOut` so the architect and the reviewer know they were left out on purpose.
 */
export async function scopeToGoal(
  list: TopicList,
  ask: Ask,
  opts: { model?: string; signal?: AbortSignal } = {},
): Promise<TopicList> {
  if (!list.goal || !list.topics.length) return list;
  const r = await ask({
    purpose: "intake.scope",
    model: opts.model ?? "haiku",
    schema: Scope,
    prompt: prompt(list),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  const usage = [...list.usage, ...r.usage];
  const s = { ...r.value, reason: r.value.reason.trim().slice(0, 300) };
  const named = new Set(s.leaveOut.map((x) => x.trim().toLowerCase()));
  const out = s.limits ? list.topics.filter((t) => named.has(t.id) || named.has(`m${t.module}`)) : [];
  const labs = s.limits ? list.labs.filter((l) => s.leaveOutLabs.includes(l.n)) : [];
  if (!out.length && !labs.length) return { ...list, usage };
  if (out.length === list.topics.length) {
    throw new Error(
      `your goal leaves out every topic in the syllabus (${s.reason || "as I read it"}); check the module numbers, or change the goal`,
    );
  }
  const gone = new Set(out.map((t) => t.id));
  return {
    ...list,
    topics: list.topics.filter((t) => !gone.has(t.id)),
    labs: list.labs.filter((l) => !labs.includes(l)),
    leftOut: { reason: s.reason, topics: out, labs },
    usage,
  };
}

/** "modules 3, 4 and 5" or "modules 3 and 4, and 2 topics of module 2": what the goal left out, in a few words. */
export function leftOutSummary(list: TopicList): string | null {
  const out = list.leftOut;
  if (!out?.topics.length) return null;
  const whole = [...new Set(out.topics.map((t) => t.module))].filter((m) => !list.topics.some((t) => t.module === m));
  const partial = out.topics.filter((t) => !whole.includes(t.module));
  const and = (xs: (string | number)[]) =>
    xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`;
  const parts: string[] = [];
  if (whole.length) parts.push(`module${whole.length > 1 ? "s" : ""} ${and(whole)}`);
  if (partial.length) parts.push(`${partial.length} topic${partial.length > 1 ? "s" : ""} of the rest`);
  return parts.join(", and ");
}

/** The left-out parts as a prompt section, for the architect and the reviewer. */
export function leftOutBrief(list: TopicList): string | null {
  const out = list.leftOut;
  if (!out?.topics.length && !out?.labs.length) return null;
  const lines = [
    `LEFT OUT ON PURPOSE (the goal asks to skip these${out.reason ? `: ${out.reason}` : ""}; they aren't missing, so don't teach them, and a short prerequisite step with no topic ids is fine where a kept topic needs one of them):`,
  ];
  const byModule = new Map<number, string[]>();
  for (const t of out.topics) byModule.set(t.module, [...(byModule.get(t.module) ?? []), t.label]);
  for (const [m, labels] of byModule) {
    const title = out.topics.find((t) => t.module === m)?.moduleTitle ?? "";
    const whole = !list.topics.some((t) => t.module === m);
    lines.push(whole ? `- all of module ${m}: ${title}` : `- from module ${m}: ${labels.join("; ")}`);
  }
  for (const l of out.labs) lines.push(`- lab ${l.n}: ${l.task}`);
  return lines.join("\n");
}
