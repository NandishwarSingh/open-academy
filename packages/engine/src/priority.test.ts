import assert from "node:assert/strict";
import { test } from "node:test";
import type { Step } from "@open-academy/schema";
import { rankNext } from "./priority.ts";

const step = (id: string, difficulty: number, prereqs: string[] = []): Step =>
  ({
    id,
    title: id,
    outcome: "x",
    minutes: 30,
    difficulty,
    prereqs,
    syllabusTopics: [],
    sources: [],
    questions: [],
  }) as unknown as Step;
// s01 is the root; s02 (easy) and s03 (hard) need it; s04 needs s02.
const steps = [step("s01", 2), step("s02", 1, ["s01"]), step("s03", 4, ["s01"]), step("s04", 2, ["s02"])];

test("only steps I can start now are ranked, harder ones first", () => {
  assert.deepEqual(
    rankNext(steps, {}, {}).map((p) => p.stepId),
    ["s01"],
  );
  const r = rankNext(steps, { s01: "done" }, {});
  assert.deepEqual(
    r.map((p) => p.stepId),
    ["s03", "s02"],
  );
  assert.deepEqual(r[0]?.reasons, ["Hard (4 of 5)"]);
});

test("a step my professor stressed moves up, and so does the step that unlocks it", () => {
  const r = rankNext(steps, { s01: "done" }, { s02: { stressed: true }, s04: { stressed: true } });
  assert.deepEqual(
    r.map((p) => [p.stepId, p.score]),
    [
      ["s02", 1 + 3 + 1],
      ["s03", 4],
    ],
  );
  assert.deepEqual(r[0]?.reasons, [
    "Your professor stressed it",
    "Unlocks s04, which your professor stressed",
    "Easy (1 of 5)",
  ]);
});

test("past-paper frequency counts when it's known", () => {
  const r = rankNext(steps, { s01: "done" }, {}, { s02: 1 });
  assert.equal(r[0]?.stepId, "s02");
  assert.match(r[0]?.reasons[0] ?? "", /100% of past papers/);
});

test("nothing is dropped: every unfinished step gets ranked once its prerequisites are done", () => {
  const all = { s01: "done", s02: "done", s03: "done" };
  assert.deepEqual(
    rankNext(steps, all, {}).map((p) => p.stepId),
    ["s04"],
  );
  assert.deepEqual(rankNext(steps, { ...all, s04: "skipped" }, {}), []);
});

test("a step with nothing else to say still says why it's there", () => {
  const plain = [{ ...step("s01", 2), difficulty: undefined }] as unknown as Parameters<typeof rankNext>[0];
  assert.deepEqual(rankNext(plain, {}, {})[0]?.reasons, ["Next in the roadmap's order"]);
});
