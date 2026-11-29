import assert from "node:assert/strict";
import { test } from "node:test";
import { Course, type CourseInput, graphProblems } from "./course.ts";

const step = (id: string, prereqs: string[] = []) => ({
  id,
  title: `Step ${id}`,
  outcome: `Can do ${id}`,
  minutes: 30,
  prereqs,
});
const course = (steps: CourseInput["steps"]): CourseInput => ({
  schemaVersion: 1,
  id: "verilog-basics",
  title: "Verilog basics",
  source: "goal",
  steps,
});
const messages = (input: CourseInput) => {
  const r = Course.safeParse(input);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};

test("a valid graph parses, with defaults filled in", () => {
  const c = Course.parse(course([step("s01"), step("s02", ["s01"]), step("s03", ["s01", "s02"])]));
  assert.deepEqual(c.steps[2]?.prereqs, ["s01", "s02"]);
  assert.deepEqual(c.steps[0]?.questions, []);
  assert.deepEqual(c.steps[0]?.syllabusTopics, []);
});

test("a cycle is rejected, with its path", () => {
  const m = messages(course([step("s01", ["s03"]), step("s02", ["s01"]), step("s03", ["s02"])]));
  assert.equal(m.length, 1);
  assert.match(m[0] ?? "", /prerequisite cycle: s01 -> s03 -> s02 -> s01/);
});

test("a step that needs itself is a cycle", () => {
  assert.match(messages(course([step("s01", ["s01"])]))[0] ?? "", /cycle: s01 -> s01/);
});

test("a dangling prerequisite is rejected", () => {
  assert.deepEqual(messages(course([step("s01"), step("s02", ["s09"])])), ["s02 needs s09, which isn't in the course"]);
});

test("duplicate step ids are rejected", () => {
  assert.deepEqual(messages(course([step("s01"), step("s01")])), ["duplicate step id s01"]);
});

test("a multiple-choice question needs exactly one right option", () => {
  const q = (correct: boolean[]) => ({
    id: "s01q1",
    kind: "mcq" as const,
    prompt: "Which assignment does a clocked always block use?",
    options: correct.map((c, i) => ({ text: `option ${i}`, correct: c, why: "because of the clock" })),
  });
  assert.deepEqual(messages(course([{ ...step("s01"), questions: [q([true, false, false])] }])), []);
  assert.ok(
    messages(course([{ ...step("s01"), questions: [q([true, true, false])] }])).some((m) =>
      /exactly one right option/.test(m),
    ),
  );
});

test("a picked video needs a real id and a depth from 1 to 5", () => {
  const video = { videoId: "XI0K-HAxbO0", title: "Blocking vs non-blocking", durationSec: 224, depth: 4 };
  assert.deepEqual(messages(course([{ ...step("s01"), video }])), []);
  assert.ok(messages(course([{ ...step("s01"), video: { ...video, depth: 7 } }])).length > 0);
});

test("a long chain has no false cycles", () => {
  const steps = Array.from({ length: 150 }, (_, i) =>
    step(`s${String(i + 1).padStart(3, "0")}`, i ? [`s${String(i).padStart(3, "0")}`] : []),
  );
  assert.deepEqual(graphProblems(steps), []);
});

test("sources: a step can only cite a source the course has", () => {
  const withSources = (sources: CourseInput["sources"], cites: string[]): CourseInput => ({
    ...course([{ ...step("s01"), sources: cites }]),
    sources,
  });
  const r1 = {
    id: "r1",
    url: "https://example.edu/ece/verilog-syllabus",
    title: "Digital design syllabus",
    kind: "syllabus" as const,
  };
  assert.deepEqual(messages(withSources([r1], ["r1"])), []);
  assert.deepEqual(messages(withSources([r1], ["r2"])), ["s01 cites r2, which isn't in the course's sources"]);
  assert.ok(messages(withSources([{ ...r1, url: "javascript:alert(1)" }], [])).length > 0, "only http and https links");
});
