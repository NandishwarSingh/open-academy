import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { CourseStore } from "@open-academy/store";
import type { Ask } from "../agents/ask.ts";
import { JobRunner } from "../jobs.ts";
import type { Transcript } from "../video/transcripts.ts";
import { coursePracticeJob, shuffled, timestamped } from "./course-practice.ts";

const mcq = (n: number, at?: number) => ({
  kind: "mcq" as const,
  prompt: `Question ${n} about state machines?`,
  ...(at !== undefined ? { at } : {}),
  options: [
    { text: "Right", correct: true, why: "Because the output depends only on the state." },
    { text: "Wrong", correct: false, why: "That describes a Mealy machine." },
    { text: "Also wrong", correct: false, why: "Outputs don't wait a cycle." },
  ],
});

test("questions are written from the video, checked, topped up and saved with their second in the video", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-practice-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CourseStore(join(dir, "c"));
  const video = { videoId: "MooreVidEn1", title: "Moore machines", durationSec: 600, depth: 4 };
  store.write(
    {
      schemaVersion: 1,
      id: "fsm",
      title: "FSMs",
      source: "goal",
      steps: [
        { id: "s01", title: "Moore machines", outcome: "Draw a Moore machine.", minutes: 30, video },
        { id: "s02", title: "Mealy machines", outcome: "Draw a Mealy machine.", minutes: 30, noVideo: "none good" },
      ],
    },
    { author: "me", message: "draft" },
  );
  const tr: Transcript = {
    videoId: "MooreVidEn1",
    language: "English",
    english: true,
    source: "apify",
    fetchedAt: "",
    segments: [
      { start: 0, end: 5, text: "Today, Moore machines." },
      { start: 95, end: 100, text: "The output depends only on the state." },
    ],
  };
  const prompts: { purpose: string; prompt: string }[] = [];
  let writes = 0;
  const ask = (async (opts: { purpose: string; prompt: string }) => {
    prompts.push(opts);
    let value: unknown;
    if (opts.purpose === "practice.write") {
      writes++;
      value =
        writes === 1
          ? {
              steps: [
                { stepId: "s01", questions: [1, 2, 3, 4, 5].map((n) => mcq(n, 95)) },
                { stepId: "s02", questions: [1, 2, 3, 4, 5].map((n) => mcq(n)) },
              ],
            }
          : { steps: [{ stepId: "s02", questions: [6, 7].map((n) => mcq(n)) }] };
    } else {
      // The checker drops two of s02's questions, leaving it short of 5.
      value = {
        verdicts: [
          { id: "s02q1", keep: false, reason: "key is wrong" },
          { id: "s02q2", keep: false, reason: "ambiguous" },
        ],
      };
    }
    return { value, usage: [], ms: 1, turns: 1, trace: { toolUses: [], toolResults: [] } };
  }) as unknown as Ask;
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register(coursePracticeJob({ ask, store, transcripts: { get: async () => new Map([["MooreVidEn1", tr]]) } }));
  const id = runner.enqueue("course.practice", { courseId: "fsm" });
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done", runner.get(id)?.error ?? "");
  assert.match(prompts[0]?.prompt ?? "", /\[95s\] The output depends only on the state/);
  assert.match(prompts[0]?.prompt ?? "", /No video: write from the outcome/);
  const course = store.read("fsm");
  assert.equal(course.steps[0]?.questions.length, 5);
  assert.equal(course.steps[0]?.questions[0]?.at, 95);
  assert.deepEqual(
    course.steps[1]?.questions.map((q) => q.id),
    ["s02q1", "s02q2", "s02q3", "s02q4", "s02q5"],
  );
  assert.equal(writes, 2, "s02 was rewritten once");
  assert.equal(store.history("fsm").at(-1)?.message, "practice: 10 questions");
});

test("a multiple-choice question with two right options never reaches the course", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-practice-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CourseStore(join(dir, "c"));
  store.write(
    {
      schemaVersion: 1,
      id: "xyz",
      title: "XYZ",
      source: "goal",
      steps: [{ id: "s01", title: "T", outcome: "Do it.", minutes: 20 }],
    },
    { author: "me", message: "d" },
  );
  const bad = { ...mcq(1), options: mcq(1).options.map((o) => ({ ...o, correct: true })) };
  const ask = (async (opts: { purpose: string }) => ({
    value:
      opts.purpose === "practice.write"
        ? { steps: [{ stepId: "s01", questions: [bad, mcq(2), mcq(3), mcq(4), mcq(5), mcq(6)] }] }
        : { verdicts: [] },
    usage: [],
    ms: 1,
    turns: 1,
    trace: { toolUses: [], toolResults: [] },
  })) as unknown as Ask;
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register(coursePracticeJob({ ask, store, transcripts: { get: async () => new Map() } }));
  runner.enqueue("course.practice", { courseId: "xyz" });
  await runner.idle();
  assert.equal(store.read("xyz").steps[0]?.questions.length, 5);
});

test("timestamped marks the transcript about every 30 seconds", () => {
  const t = {
    videoId: "v",
    language: "English",
    english: true,
    source: "apify" as const,
    fetchedAt: "",
    segments: [0, 10, 31, 70].map((s) => ({ start: s, end: s + 5, text: `at ${s}` })),
  };
  assert.equal(timestamped(t), "[0s] at 0 at 10 \n[31s] at 31 \n[70s] at 70");
});

test("a step whose video came after its questions gets them linked and is topped up from the video", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-practice-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CourseStore(join(dir, "c"));
  const video = {
    videoId: "MooreVideo1",
    title: "Moore machines",
    channel: "c",
    durationSec: 300,
    language: "English",
    depth: 3,
    covers: [],
    note: "",
  };
  const fromOutcome = [1, 2, 3, 4, 5].map((n) => ({ ...mcq(n), id: `s01q${n}` }));
  store.write(
    {
      schemaVersion: 1,
      id: "xyz",
      title: "XYZ",
      source: "goal",
      setup: "Clock on N11.",
      steps: [
        { id: "s01", title: "Moore", outcome: "Draw one.", minutes: 20, video, questions: fromOutcome },
        {
          id: "s02",
          title: "No video",
          outcome: "Do it.",
          minutes: 20,
          questions: fromOutcome.map((q) => ({ ...q, id: q.id.replace("s01", "s02") })),
        },
      ],
    },
    { author: "me", message: "d" },
  );
  const transcript: Transcript = {
    videoId: "MooreVideo1",
    language: "English",
    english: true,
    source: "apify",
    fetchedAt: "",
    segments: [
      { start: 0, end: 60, text: "Moore outputs depend on the state." },
      { start: 60, end: 300, text: "Now an example." },
    ],
  };
  const prompts: { purpose: string; prompt: string }[] = [];
  const ask = (async (opts: { purpose: string; prompt: string }) => {
    prompts.push(opts);
    const value =
      opts.purpose === "practice.write"
        ? { steps: [{ stepId: "s01", questions: [mcq(6, 30), mcq(7, 70), mcq(8, 90), mcq(9, 120), mcq(10, 200)] }] }
        : opts.purpose === "practice.check"
          ? { verdicts: [] }
          : {
              places: [
                { id: "s01q1", at: 12.6 },
                { id: "s01q2", at: null },
                { id: "s01q3", at: 9999 },
                { id: "s09q9", at: 5 },
              ],
            };
    return { value, usage: [], ms: 1, turns: 1, trace: { toolUses: [], toolResults: [] } };
  }) as unknown as Ask;
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register(
    coursePracticeJob({ ask, store, transcripts: { get: async () => new Map([["MooreVideo1", transcript]]) } }),
  );
  const id = runner.enqueue("course.practice", { courseId: "xyz" });
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done", runner.get(id)?.error ?? "");
  const write = prompts.find((p) => p.purpose === "practice.write")?.prompt ?? "";
  assert.match(write, /WRITE 5 NEW QUESTIONS/);
  assert.match(write, /THE STUDENT'S SETUP[^\n]*\nClock on N11/, "the writer knows my board");
  assert.match(
    prompts.find((p) => p.purpose === "practice.check")?.prompt ?? "",
    /Clock on N11/,
    "so does the checker",
  );
  assert.ok(!write.includes("STEP s02"), "a step without a video isn't topped up");
  const locate = prompts.find((p) => p.purpose === "practice.locate")?.prompt ?? "";
  assert.ok(locate.includes("s01q5") && !locate.includes("s01q6"), "only the unlinked questions are located");
  const qs = store.read("xyz").steps[0]?.questions ?? [];
  assert.deepEqual(
    qs.map((q) => [q.id, q.at]),
    [
      ["s01q1", 12],
      ["s01q2", undefined],
      ["s01q3", undefined],
      ["s01q4", undefined],
      ["s01q5", undefined],
      ["s01q6", 30],
      ["s01q7", 70],
      ["s01q8", 90],
      ["s01q9", 120],
      ["s01q10", 200],
    ],
    "old ids kept, new ones numbered after them; a second past the video's end gets no link",
  );

  // Run again: it has 6 linked now, so nothing is written, and nothing new means no new version.
  const versions = store.history("xyz").length;
  prompts.length = 0;
  const again = runner.enqueue("course.practice", { courseId: "xyz" });
  await runner.idle();
  assert.equal(runner.get(again)?.status, "done", runner.get(again)?.error ?? "");
  assert.equal(store.history("xyz").length, versions);
  assert.deepEqual(
    prompts.map((p) => p.purpose),
    ["practice.locate"],
  );
});

test("options are stored in an order that doesn't give the answer away, the same every time", () => {
  const positions = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => {
    const q = mcq(n);
    return shuffled(q.options, q.prompt).findIndex((o) => o.correct);
  });
  assert.ok(new Set(positions).size > 1, `right answer always at ${positions[0]}`);
  const q = mcq(1);
  assert.deepEqual(shuffled(q.options, q.prompt), shuffled(q.options, q.prompt));
});
