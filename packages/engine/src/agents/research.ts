import type { Source } from "@open-academy/schema";
import { z } from "zod";
import type { Ask, AskResult, ModelUsage } from "./ask.ts";

const KINDS = ["university course", "syllabus", "textbook", "online course", "docs", "article", "other"] as const;

const Findings = z.object({
  sources: z
    .array(
      z.object({
        url: z.string(),
        title: z.string().min(2).max(300),
        kind: z.enum(KINDS),
        note: z.string().min(5).max(600),
      }),
    )
    .min(1)
    .max(15),
  essentials: z.array(z.object({ topic: z.string(), why: z.string(), sources: z.array(z.number().int()) })).max(40),
  order: z.array(z.string()).max(20),
});
type Findings = z.infer<typeof Findings>;

/** For comparing links: host in lower case, no fragment, no tracking parameters, no trailing slash. */
export function normalizeUrl(u: string): string {
  try {
    const url = new URL(u.trim());
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|ref$|fbclid$|gclid$)/.test(k)) url.searchParams.delete(k);
    return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return u.trim();
  }
}

/** Every link the tools actually saw: pages fetched, and links in search results and fetched text. */
export function seenUrls(trace: AskResult<unknown>["trace"]): Set<string> {
  const seen = new Set<string>();
  for (const t of trace.toolUses) {
    const url = (t.input as { url?: unknown } | null)?.url;
    if (typeof url === "string") seen.add(normalizeUrl(url));
  }
  for (const text of trace.toolResults) {
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>)\]}]+/g)) seen.add(normalizeUrl(m[0].replace(/[.,;:]+$/, "")));
  }
  return seen;
}

export interface ResearchResult {
  /** Sources whose link the tools really saw, numbered r1, r2, ... */
  sources: Source[];
  /** Links the model gave that no tool had shown it, left out. */
  dropped: string[];
  /** The findings as text for the architect. */
  notes: string;
  usage: ModelUsage[];
  searches: number;
  fetches: number;
}

const brief = (
  goal: string,
  feedback?: string,
) => `Research what a self-study course on this should cover, and in what order, the way the field teaches it:

${goal}

Use WebSearch and WebFetch. Find at least 6 good sources, mixing these kinds: university course pages or syllabi, textbooks (their tables of contents), well-known online courses, and the official documentation for any tool or board named above. Open the most useful ones.
For a development board, look for its user guide and its pin constraints file (for an FPGA, the XDC or UCF), and put the facts a beginner needs in that source's note: the clock pin and frequency, the LED and button pins, and how the UART reaches the PC.

Then return:
- sources: each with its url exactly as you found it, its title, its kind, and a note on what it treats as essential and in what order. List only pages you opened or saw in search results.
- essentials: the topics most sources agree a learner needs, each with why and the indexes (0-based) of the sources that include it.
- order: short notes on sequencing that the sources agree on.${feedback ? `\n\nLast time: ${feedback}` : ""}`;

/**
 * The researcher: finds what courses, syllabi, books and docs treat as
 * essential for a typed goal. A source counts only if its link appeared in
 * what the tools returned, so invented links are dropped.
 */
export async function research(
  goal: string,
  ask: Ask,
  opts: { model?: string; minSources?: number; signal?: AbortSignal } = {},
): Promise<ResearchResult> {
  const minSources = opts.minSources ?? 5;
  const usage: ModelUsage[] = [];
  let feedback: string | undefined;
  let best: ResearchResult | null = null;
  for (let round = 0; round < 2; round++) {
    const r: AskResult<Findings> = await ask({
      purpose: round ? "research.retry" : "research",
      model: opts.model ?? "sonnet",
      schema: Findings,
      prompt: brief(goal, feedback),
      tools: ["WebSearch", "WebFetch"],
      maxTurns: 30,
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    usage.push(...r.usage);
    const seen = seenUrls(r.trace);
    const kept = r.value.sources.map((s, i) => ({ s, i })).filter(({ s }) => seen.has(normalizeUrl(s.url)));
    const dropped = r.value.sources.filter((s) => !seen.has(normalizeUrl(s.url))).map((s) => s.url);
    const idOf = new Map(kept.map(({ i }, k) => [i, `r${k + 1}`]));
    const sources: Source[] = kept.map(({ s }, k) => ({
      id: `r${k + 1}`,
      url: s.url,
      title: s.title,
      kind: s.kind,
      note: s.note,
    }));
    const notes = [
      `SOURCES:\n${sources.map((s) => `${s.id} [${s.kind}] ${s.title}: ${s.note}`).join("\n")}`,
      `ESSENTIALS:\n${r.value.essentials
        .map(
          (e) =>
            `- ${e.topic}: ${e.why} (${
              e.sources
                .map((i) => idOf.get(i))
                .filter(Boolean)
                .join(", ") || "no checked source"
            })`,
        )
        .join("\n")}`,
      `ORDER:\n${r.value.order.map((o) => `- ${o}`).join("\n")}`,
    ].join("\n\n");
    const result: ResearchResult = {
      sources,
      dropped,
      notes,
      usage,
      searches: r.trace.toolUses.filter((t) => t.name === "WebSearch").length,
      fetches: r.trace.toolUses.filter((t) => t.name === "WebFetch").length,
    };
    if (!best || result.sources.length > best.sources.length) best = result;
    if (sources.length >= minSources) return result;
    feedback = `only ${sources.length} of your sources were links the tools had shown you${dropped.length ? ` (not found: ${dropped.join(", ")})` : ""}. Find more real pages and give their links exactly as the tools returned them.`;
  }
  return best as ResearchResult;
}
