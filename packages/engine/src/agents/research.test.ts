import assert from "node:assert/strict";
import { test } from "node:test";
import type { TopicList } from "../intake/topics.ts";
import { type ArchitectGraph, graphCheck } from "./architect.ts";
import type { Ask } from "./ask.ts";
import { normalizeUrl, research, seenUrls } from "./research.ts";

const src = (n: number) => ({
  url: `https://example.edu/course-${n}/`,
  title: `Course ${n}`,
  kind: "university course",
  note: `Covers part ${n}.`,
});

function scripted(
  answers: { value: unknown; trace: { toolUses: { name: string; input: unknown }[]; toolResults: string[] } }[],
) {
  const prompts: { prompt: string; tools?: string[] }[] = [];
  const ask = (async (opts: { prompt: string; tools?: string[] }) => {
    prompts.push(opts);
    const a = answers.shift();
    return { ...a, usage: [], ms: 1, turns: 5 };
  }) as unknown as Ask;
  return { ask, prompts };
}
const searched = (urls: string[]) => ({
  toolUses: [
    { name: "WebSearch", input: { query: "verilog course" } },
    { name: "WebFetch", input: { url: urls[0] } },
  ],
  toolResults: [
    `Results:\n${urls
      .slice(1)
      .map((u) => `- Title (${u}).`)
      .join("\n")}`,
  ],
});

test("links are compared without fragments, tracking parameters or trailing slashes", () => {
  assert.equal(normalizeUrl("https://Example.EDU/a/b/?utm_source=x&id=3#top"), "https://example.edu/a/b?id=3");
  const seen = seenUrls(searched(["https://a.edu/x", "https://b.org/y/", "https://c.com/z."]));
  assert.deepEqual([...seen].sort(), ["https://a.edu/x", "https://b.org/y", "https://c.com/z"]);
});

test("only sources whose links the tools showed are kept, renumbered r1..", async () => {
  const urls = [1, 2, 3, 4, 5].map((n) => src(n).url);
  const findings = {
    sources: [src(1), src(99), src(2), src(3), src(4), src(5)],
    essentials: [{ topic: "FSMs", why: "everyone has them", sources: [0, 1, 2] }],
    order: ["basics first"],
  };
  const { ask, prompts } = scripted([{ value: findings, trace: searched(urls) }]);
  const r = await research("Verilog on an FPGA", ask);
  assert.deepEqual(prompts[0]?.tools, ["WebSearch", "WebFetch"]);
  assert.deepEqual(
    r.sources.map((s) => [s.id, s.title]),
    [
      ["r1", "Course 1"],
      ["r2", "Course 2"],
      ["r3", "Course 3"],
      ["r4", "Course 4"],
      ["r5", "Course 5"],
    ],
  );
  assert.deepEqual(r.dropped, ["https://example.edu/course-99/"]);
  assert.match(r.notes, /FSMs: everyone has them \(r1, r2\)/, "an essential keeps only its checked sources");
  assert.deepEqual([r.searches, r.fetches], [1, 1]);
});

test("too few real sources: it tries again, saying which links weren't found", async () => {
  const few = { sources: [src(1), src(98), src(99)], essentials: [], order: [] };
  const enough = { sources: [1, 2, 3, 4, 5, 6].map(src), essentials: [], order: [] };
  const { ask, prompts } = scripted([
    { value: few, trace: searched([src(1).url, "https://other.org"]) },
    { value: enough, trace: searched([1, 2, 3, 4, 5, 6].map((n) => src(n).url)) },
  ]);
  const r = await research("Verilog", ask);
  assert.equal(prompts.length, 2);
  assert.match(
    prompts[1]?.prompt ?? "",
    /only 1 of your sources were links the tools had shown you \(not found: https:\/\/example.edu\/course-98\/, https:\/\/example.edu\/course-99\/\)/,
  );
  assert.equal(r.sources.length, 6);
});

test("the architect has to cite at least 5 of the research sources, and only real ones", () => {
  const sources = [1, 2, 3, 4, 5, 6].map((n) => ({
    id: `r${n}`,
    url: `https://example.edu/${n}`,
    title: `S${n}`,
    kind: "textbook" as const,
  }));
  const goal: TopicList = {
    source: "goal",
    goal: "Verilog",
    course: null,
    topics: [],
    labs: [],
    splits: [],
    usage: [],
  };
  const steps = (cites: string[][]): ArchitectGraph => ({
    title: "Verilog",
    steps: cites.map((c, i) => ({
      id: `s0${i + 1}`,
      title: `Step ${i}`,
      outcome: "Explain the thing well.",
      topics: [],
      prereqs: [],
      minutes: 30,
      difficulty: 3,
      searchQuery: "q",
      sources: c,
    })),
  });
  assert.deepEqual(graphCheck(steps([["r1"], ["r2", "r3"], ["r4"], ["r5"]]), goal, sources), []);
  assert.deepEqual(graphCheck(steps([["r1"], ["r2"], ["r9"]]), goal, sources), [
    "these source ids aren't in the research: r9",
    "the steps cite 2 different sources; cite at least 5, on the steps each one supports",
  ]);
});
