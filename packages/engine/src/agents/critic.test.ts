import assert from "node:assert/strict";
import { test } from "node:test";
import { Course } from "@open-academy/schema";
import type { TopicList } from "../intake/topics.ts";
import { toGraph } from "./architect.ts";
import type { Ask } from "./ask.ts";
import { passes, type Review, rank, reviewLoop } from "./critic.ts";

const goal: TopicList = {
  source: "goal",
  goal: "Verilog on an FPGA",
  course: null,
  topics: [],
  labs: [],
  splits: [],
  usage: [],
};
const course = (n: number, title = "Verilog") =>
  Course.parse({
    schemaVersion: 1,
    id: "verilog",
    title,
    goal: "Verilog on an FPGA",
    source: "goal",
    steps: Array.from({ length: n }, (_, i) => ({
      id: `s${String(i + 1).padStart(2, "0")}`,
      title: `Step ${i + 1}`,
      outcome: `Write module ${i + 1} and test it.`,
      prereqs: i ? [`s${String(i).padStart(2, "0")}`] : [],
      minutes: 40,
      searchQuery: `verilog ${i + 1}`,
    })),
  });
const score = (n: number, major = false): Review => ({
  scores: { coverage: n, order: n, granularity: n, outcomes: n, practice: n },
  issues: major
    ? [
        {
          severity: "major",
          stepId: "s03",
          problem: "No board work until step 9.",
          fix: "Program the board in step 3.",
        },
      ]
    : [],
});

/** Critic answers come from `reviews`; every architect call returns a course one step longer. */
function fake(reviews: Review[]) {
  const calls: { purpose: string; prompt: string }[] = [];
  let size = 8;
  const ask = (async (opts: { purpose: string; prompt: string }) => {
    calls.push(opts);
    const value = opts.purpose === "critic" ? reviews.shift() : toGraph(course(++size));
    return {
      value,
      usage: [{ model: "m", in: 1, cacheRead: 0, cacheWrite: 0, out: 1, costUSD: 0.01 }],
      ms: 1,
      turns: 2,
      trace: { toolUses: [], toolResults: [] },
    };
  }) as unknown as Ask;
  return { ask, calls };
}

test("passes needs every score at 4 or more and no major issue", () => {
  assert.ok(passes(score(4)));
  assert.ok(!passes(score(5, true)));
  assert.ok(!passes({ ...score(5), scores: { ...score(5).scores, practice: 3 } }));
});

test("a roadmap that passes the first review isn't revised", async () => {
  const { ask, calls } = fake([score(5)]);
  const r = await reviewLoop(course(8), goal, ask);
  assert.deepEqual(
    calls.map((c) => c.purpose),
    ["critic"],
  );
  assert.deepEqual(
    r.rounds.map((x) => [x.round, x.pass]),
    [[1, true]],
  );
  assert.equal(r.course.steps.length, 8);
});

test("a failing review is sent to the architect, and the revision is reviewed again", async () => {
  const saved: number[] = [];
  const { ask, calls } = fake([score(3, true), score(4)]);
  const r = await reviewLoop(course(8), goal, ask, { onRevision: (c) => saved.push(c.steps.length) });
  assert.deepEqual(
    calls.map((c) => c.purpose),
    ["critic", "architect.revise", "critic"],
  );
  assert.match(
    calls[1]?.prompt ?? "",
    /major \(s03\): No board work until step 9\. Fix: Program the board in step 3\./,
  );
  assert.match(calls[1]?.prompt ?? "", /YOUR LAST GRAPH/);
  assert.deepEqual(saved, [9]);
  assert.deepEqual(
    r.rounds.map((x) => [x.round, x.scores.order, x.pass]),
    [
      [1, 3, false],
      [2, 4, true],
    ],
  );
  assert.equal(r.course.id, "verilog", "the revision keeps the course id");
});

test("it stops after 3 reviews even if the last still fails", async () => {
  const { ask, calls } = fake([score(2, true), score(3, true), score(3)]);
  const r = await reviewLoop(course(8), goal, ask);
  assert.deepEqual(
    calls.map((c) => c.purpose),
    ["critic", "architect.revise", "critic", "architect.revise", "critic"],
  );
  assert.equal(r.rounds.length, 3);
  assert.equal(r.rounds.at(-1)?.pass, false);
});

test("the critic's follow-up review sees its last one", async () => {
  const { ask, calls } = fake([score(3, true), score(4)]);
  await reviewLoop(course(8), goal, ask);
  assert.ok(!calls[0]?.prompt.includes("YOUR LAST REVIEW"));
  assert.match(calls[2]?.prompt ?? "", /YOUR LAST REVIEW:[\s\S]*No board work until step 9/);
});

test("a revision that reviews worse doesn't replace the better version", async () => {
  // Round 1: 4s with one major. Round 2 (9 steps): 3s. Round 3 (10 steps): 2s.
  const { ask } = fake([score(4, true), score(3, true), score(2, true)]);
  const r = await reviewLoop(course(8), goal, ask);
  assert.equal(r.best.round, 1);
  assert.equal(r.course.steps.length, 8, "the course reviewed in round 1 is returned");
  assert.ok(rank(r.rounds[0] as never) > rank(r.rounds[1] as never));
});

test("my setup reaches the critic and the architect, and is stored with the course", async () => {
  const { ask, calls } = fake([score(3, true), score(5)]);
  const withSetup: TopicList = { ...goal, setup: "UART is the on-board FT2232H channel A on M16/N16." };
  const r = await reviewLoop(course(8), withSetup, ask);
  assert.match(calls[0]?.prompt ?? "", /THE LEARNER'S SETUP[\s\S]*channel A on M16\/N16/);
  assert.match(calls[1]?.prompt ?? "", /MY SETUP[\s\S]*channel A on M16\/N16/);
  assert.equal(r.course.setup, "UART is the on-board FT2232H channel A on M16/N16.");
});
