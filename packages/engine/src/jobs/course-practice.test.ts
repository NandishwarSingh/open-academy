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
import { coursePracticeJob, timestamped } from "./course-practice.ts";

const mcq = (n: number, at?: number) => ({
  kind: "mcq",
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
