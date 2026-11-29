import assert from "node:assert/strict";
import { test } from "node:test";
import type { TopicList } from "../intake/topics.ts";
import { type ArchitectGraph, architect, graphCheck } from "./architect.ts";
import type { Ask } from "./ask.ts";

const topic = (id: string, module: number) => ({
  id,
  module,
  moduleTitle: `M${module}`,
  label: `Topic ${id}`,
  phrase: `Topic ${id}`,
  hours: 1,
});
const list: TopicList = {
  source: "syllabus",
  goal: null,
  course: {
    code: "XYZ101",
    title: "Digital Systems",
    credits: null,
    totalHours: 10,
    objectives: [],
    outcomes: ["Write synthesizable Verilog."],
    modules: [
      { n: 1, title: "Basics", hours: 5, studyable: true },
      { n: 2, title: "Sequential", hours: 5, studyable: true },
    ],
  },
  topics: ["m1.t01", "m1.t02", "m1.t03", "m2.t01", "m2.t02", "m2.t03"].map((id) => topic(id, Number(id[1]))),
  labs: [],
  splits: [],
  usage: [],
};

/** A chain of n steps; `topics` spreads the given topic ids over them. */
function graph(n: number, topics: string[], edit: (steps: ArchitectGraph["steps"]) => void = () => {}): ArchitectGraph {
  const steps = Array.from({ length: n }, (_, i) => ({
    id: `s${String(i + 1).padStart(2, "0")}`,
    title: `Step ${i + 1}`,
    outcome: `Explain part ${i + 1} of the course.`,
    module: i < n / 2 ? 1 : 2,
    topics: topics.filter((_, k) => k % n === i),
    prereqs: i ? [`s${String(i).padStart(2, "0")}`] : [],
    minutes: 30,
    difficulty: 3,
    searchQuery: `part ${i + 1}`,
    sources: [] as string[],
  }));
  edit(steps);
  return { title: "Digital Systems", steps };
}

function scripted(answers: ArchitectGraph[]) {
  const prompts: string[] = [];
  const ask = (async (opts: { prompt: string }) => {
    prompts.push(opts.prompt);
    return {
      value: answers.shift(),
      usage: [{ model: "claude-sonnet-5-5", in: 1, cacheRead: 0, cacheWrite: 0, out: 1, costUSD: 0.01 }],
      ms: 1,
      turns: 2,
    };
  }) as unknown as Ask;
  return { ask, prompts };
}
const all = list.topics.map((t) => t.id);

test("a graph that passes the checks becomes a course", async () => {
  const { ask, prompts } = scripted([graph(8, all)]);
  const r = await architect(list, ask);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? "", /m2\.t03 Topic m2\.t03/);
  assert.equal(r.course.id, "digital-systems-xyz101");
  assert.equal(r.course.source, "syllabus");
  assert.deepEqual(r.course.steps[0]?.syllabusTopics, ["m1.t01"]);
  assert.deepEqual(r.rounds, [{ problems: [] }]);
});

test("a cycle is sent back with the problem, and the fixed graph is taken", async () => {
  const cyclic = graph(8, all, (s) => {
    (s[0] as { prereqs: string[] }).prereqs = ["s08"];
  });
  const { ask, prompts } = scripted([cyclic, graph(8, all)]);
  const r = await architect(list, ask);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1] ?? "", /prerequisite cycle: s01 -> s08 -> s07/);
  assert.match(prompts[1] ?? "", /YOUR LAST GRAPH/);
  assert.equal(r.rounds.length, 2);
});

test("untaught topics and made-up topic ids are both caught", () => {
  const g = graph(8, ["m1.t01", "m1.t02", "m9.t01"]);
  assert.deepEqual(graphCheck(g, list), [
    "these topic ids aren't in the syllabus: m9.t01",
    "no step teaches these syllabus topics: m1.t03, m2.t01, m2.t02, m2.t03",
  ]);
});

test("still broken after the revisions: it fails and says why", async () => {
  const bad = () => graph(8, ["m1.t01"]);
  const { ask } = scripted([bad(), bad(), bad()]);
  await assert.rejects(
    architect(list, ask),
    /still has problems after 2 revisions: no step teaches these syllabus topics/,
  );
});

test("a rebuild keeps the course's id whatever title comes back", async () => {
  const { ask } = scripted([{ ...graph(8, all), title: "A Different Title" }]);
  const r = await architect(list, ask, { courseId: "digital-systems-xyz101" });
  assert.equal(r.course.id, "digital-systems-xyz101");
});

test("with only a goal there are no topics to cover", async () => {
  const goal: TopicList = { ...list, source: "goal", goal: "Verilog on my FPGA board", course: null, topics: [] };
  const { ask, prompts } = scripted([graph(10, [])]);
  const r = await architect(goal, ask);
  assert.match(prompts[0] ?? "", /WHAT I WANT TO LEARN: Verilog on my FPGA board/);
  assert.equal(r.course.goal, "Verilog on my FPGA board");
  assert.equal(r.course.id, "digital-systems");
});

test("steps citing sources a course doesn't have are sent back, not crashed on", async () => {
  const withUrls = graph(8, all, (st) => {
    (st[3] as { sources: string[] }).sources = ["https://csrc.nist.gov/pubs/sp/500/292/final"];
  });
  const { ask, prompts } = scripted([withUrls, graph(8, all)]);
  const r = await architect(list, ask);
  assert.equal(prompts.length, 2);
  assert.match(
    prompts[1] ?? "",
    /no research sources, so leave every step's sources empty \(found: https:\/\/csrc\.nist\.gov/,
  );
  assert.equal(r.rounds.length, 2);
});
