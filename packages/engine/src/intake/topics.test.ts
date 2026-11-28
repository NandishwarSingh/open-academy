import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ask } from "../agents/ask.ts";
import { parseSyllabus } from "./syllabus.ts";
import { checkSplit, splitByRules, topicList } from "./topics.ts";

const syllabus = parseSyllabus(`Course Code Course Title L T P C
XYZ101 Digital Systems with Verilog 3 0 2 4
Module:1 Basics 6 hours
Modules and ports - wire vs reg - Operators – arithmetic, logical and bitwise.
Module:2 Sequential Logic 8 hours
Always blocks - Blocking and non-blocking assignments - Counters; Shift registers.
Module:3 Contemporary Issues 2 hours
Guest Lecture from Industry and R & D organizations
Total Lecture Hours: 16 hours`);

/** A fake model: each call returns the next scripted answer and records the prompt. */
function scripted(answers: unknown[]) {
  const prompts: string[] = [];
  const ask = (async (opts: { prompt: string }) => {
    prompts.push(opts.prompt);
    const value = answers.shift();
    if (value instanceof Error) throw value;
    return {
      value,
      usage: [{ model: "claude-haiku-5-5", in: 10, cacheRead: 0, cacheWrite: 0, out: 5, costUSD: 0.0001 }],
      ms: 1,
      turns: 2,
    };
  }) as unknown as Ask;
  return { ask, prompts };
}

const good1 = [
  { phrase: "Modules and ports", label: "Modules and ports" },
  { phrase: "wire vs reg", label: "wire vs reg" },
  { phrase: "Operators – arithmetic, logical and bitwise", label: "Operators" },
];
const good2 = [
  { phrase: "Always blocks", label: "Always blocks" },
  { phrase: "Blocking and non-blocking assignments", label: "Blocking vs non-blocking" },
  { phrase: "Counters; Shift registers", label: "Counters and shift registers" },
];

test("checkSplit ignores case, dash style and spacing, and finds what's missing", () => {
  const body = "Searching - Linear Search, Binary Search - Hashing";
  assert.deepEqual(checkSplit(body, ["searching", "Linear Search, Binary Search", "Hashing"]), {
    missing: [],
    coverage: 1,
  });
  const r = checkSplit(body, ["Searching", "Interpolation Search"]);
  assert.deepEqual(r.missing, ["Interpolation Search"]);
  assert.ok(r.coverage < 0.5);
});

test("a good split is taken as is; the guest-lecture module gets no topics", async () => {
  const { ask, prompts } = scripted([
    {
      modules: [
        { n: 1, topics: good1 },
        { n: 2, topics: good2 },
      ],
    },
  ]);
  const list = await topicList({ syllabus }, ask);
  assert.equal(prompts.length, 1);
  assert.ok(!prompts[0]?.includes("Guest Lecture"));
  assert.equal(list.source, "syllabus");
  assert.deepEqual(
    list.topics.map((t) => t.id),
    ["m1.t01", "m1.t02", "m1.t03", "m2.t01", "m2.t02", "m2.t03"],
  );
  assert.deepEqual(
    list.splits.map((s) => [s.module, s.method]),
    [
      [1, "model"],
      [2, "model"],
    ],
  );
  for (const m of [1, 2]) {
    const sum = list.topics.filter((t) => t.module === m).reduce((n, t) => n + t.hours, 0);
    assert.ok(Math.abs(sum - (m === 1 ? 6 : 8)) < 0.05, `module ${m} hours add up`);
  }
  assert.equal(list.course?.code, "XYZ101");
  assert.equal(list.usage.length, 1);
});

test("a module whose phrases aren't word for word is retried with feedback, then accepted", async () => {
  const invented = [{ phrase: "Modules, ports and wires", label: "x" }];
  const { ask, prompts } = scripted([
    {
      modules: [
        { n: 1, topics: invented },
        { n: 2, topics: good2 },
      ],
    },
    { modules: [{ n: 1, topics: good1 }] },
  ]);
  const list = await topicList({ syllabus }, ask);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1] ?? "", /aren't in the text word for word: "Modules, ports and wires"/);
  assert.ok(!prompts[1]?.includes("MODULE 2"), "the retry only asks about the module that failed");
  assert.deepEqual(
    list.splits.map((s) => [s.module, s.method]),
    [
      [1, "model-retry"],
      [2, "model"],
    ],
  );
});

test("too little coverage twice, or a failed call, falls back to the rules", async () => {
  const partial = [{ phrase: "wire vs reg", label: "wire vs reg" }];
  const { ask } = scripted([
    {
      modules: [
        { n: 1, topics: partial },
        { n: 2, topics: good2 },
      ],
    },
    new Error("model down"),
  ]);
  const list = await topicList({ syllabus }, ask);
  const m1 = list.splits.find((s) => s.module === 1);
  assert.equal(m1?.method, "rules");
  assert.ok((m1?.coverage ?? 0) > 0.95);
  assert.deepEqual(
    list.topics.filter((t) => t.module === 1).map((t) => t.phrase),
    ["Modules and ports", "wire vs reg", "Operators", "arithmetic, logical and bitwise"],
  );
});

test("a typed goal alone, and a goal with a syllabus", async () => {
  const { ask } = scripted([
    {
      modules: [
        { n: 1, topics: good1 },
        { n: 2, topics: good2 },
      ],
    },
  ]);
  const goalOnly = await topicList({ goal: "  Verilog on my Mimas A7 board " }, ask);
  assert.deepEqual(
    [goalOnly.source, goalOnly.goal, goalOnly.topics.length],
    ["goal", "Verilog on my Mimas A7 board", 0],
  );
  const both = await topicList({ goal: "focus on FSMs", syllabus }, ask);
  assert.deepEqual([both.source, both.goal, both.topics.length], ["both", "focus on FSMs", 6]);
  await assert.rejects(topicList({}, ask), /give a goal, a syllabus, or both/);
});

test("splitByRules splits on the usual separators", () => {
  assert.deepEqual(
    splitByRules(
      "Overview of Computing Paradigm- Convergence of technologies -Evolution of cloud; Benefits. NIST Architecture",
    ).map((t) => t.phrase),
    [
      "Overview of Computing Paradigm",
      "Convergence of technologies",
      "Evolution of cloud",
      "Benefits",
      "NIST Architecture",
    ],
  );
});
