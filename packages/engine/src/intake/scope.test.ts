import assert from "node:assert/strict";
import { test } from "node:test";
import type { Ask } from "../agents/ask.ts";
import { leftOutBrief, leftOutSummary, scopeToGoal } from "./scope.ts";
import type { Topic, TopicList } from "./topics.ts";

const topic = (module: number, n: number, label: string): Topic => ({
  id: `m${module}.t${String(n).padStart(2, "0")}`,
  module,
  moduleTitle: ["", "HTML and CSS", "React", "Node JS"][module] ?? "",
  label,
  phrase: label,
  hours: 1,
});

const list = (goal: string | null): TopicList => ({
  source: goal ? "both" : "syllabus",
  goal,
  course: null,
  topics: [
    topic(1, 1, "HTML5"),
    topic(1, 2, "CSS box model"),
    topic(2, 1, "JSX"),
    topic(2, 2, "Redux"),
    topic(3, 1, "Node events"),
    topic(3, 2, "Express"),
  ],
  labs: [
    { n: 1, task: "Interactive pages in HTML5", hours: 2 },
    { n: 2, task: "Routing with Node and Express", hours: 2 },
  ],
  splits: [],
  usage: [],
});

function scripted(answer: unknown) {
  const prompts: string[] = [];
  const ask = (async (opts: { prompt: string; purpose: string }) => {
    prompts.push(opts.prompt);
    return { value: answer, usage: [], ms: 1, turns: 1 };
  }) as unknown as Ask;
  return { ask, prompts };
}

test("a goal that asks for only some modules takes the rest off the list", async () => {
  const { ask, prompts } = scripted({
    limits: true,
    leaveOut: ["m3"],
    leaveOutLabs: [2],
    reason: '"only first 2 modules"',
  });
  const scoped = await scopeToGoal(list("only first 2 modules, in detail, with projects"), ask);
  assert.deepEqual(
    scoped.topics.map((t) => t.id),
    ["m1.t01", "m1.t02", "m2.t01", "m2.t02"],
  );
  assert.deepEqual(
    scoped.labs.map((l) => l.n),
    [1],
  );
  assert.deepEqual(
    scoped.leftOut?.topics.map((t) => t.id),
    ["m3.t01", "m3.t02"],
  );
  assert.equal(leftOutSummary(scoped), "module 3");
  const brief = leftOutBrief(scoped) ?? "";
  assert.match(brief, /all of module 3: Node JS/);
  assert.match(brief, /lab 2: Routing with Node and Express/);
  // The model sees every module with its ids, and the labs.
  assert.match(prompts[0] ?? "", /m3 MODULE 3: Node JS\nm3\.t01 Node events/);
  assert.match(prompts[0] ?? "", /2\. Routing with Node and Express/);
});

test("single topics can be left out too, and ids that don't exist are ignored", async () => {
  const { ask } = scripted({ limits: true, leaveOut: ["m2.t02", "m9", "M3"], leaveOutLabs: [7], reason: "skip Redux" });
  const scoped = await scopeToGoal(list("skip Redux and the Node part"), ask);
  assert.deepEqual(
    scoped.leftOut?.topics.map((t) => t.id),
    ["m2.t02", "m3.t01", "m3.t02"],
  );
  assert.equal(scoped.labs.length, 2);
  assert.equal(leftOutSummary(scoped), "module 3, and 1 topic of the rest");
  assert.match(leftOutBrief(scoped) ?? "", /from module 2: Redux/);
});

test("a goal that only asks for depth leaves the syllabus whole", async () => {
  const { ask } = scripted({ limits: false, leaveOut: ["m3"], leaveOutLabs: [], reason: "" });
  const scoped = await scopeToGoal(list("every single thing in detail, nothing missed"), ask);
  assert.equal(scoped.topics.length, 6);
  assert.equal(scoped.leftOut, undefined);
  assert.equal(leftOutSummary(scoped), null);
  assert.equal(leftOutBrief(scoped), null);
});

test("no goal, or no syllabus, makes no model call", async () => {
  const ask = (async () => {
    throw new Error("no call expected");
  }) as unknown as Ask;
  assert.equal((await scopeToGoal(list(null), ask)).topics.length, 6);
  const goalOnly = { ...list("Verilog"), topics: [] };
  assert.equal(await scopeToGoal(goalOnly, ask), goalOnly);
});

test("a goal that would leave out everything fails with a reason instead of an empty course", async () => {
  const { ask } = scripted({ limits: true, leaveOut: ["m1", "m2", "m3"], leaveOutLabs: [], reason: '"only module 6"' });
  await assert.rejects(scopeToGoal(list("only module 6"), ask), /leaves out every topic in the syllabus/);
});
