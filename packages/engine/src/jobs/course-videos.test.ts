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
import type { VideoHit } from "../video/youtube.ts";
import { clip, courseVideosJob, sayHindiOrEnglish, shortlist, widerQueries } from "./course-videos.ts";

const hit = (id: string, title: string, duration: number): VideoHit => ({ id, title, channel: "ch", duration });

test("the shortlist keeps 2 to 60 minute videos in Hindi or English, once each", () => {
  const got = shortlist([
    hit("AAAAAAAAAA1", "Moore vs Mealy machines", 600),
    hit("AAAAAAAAAA1", "Moore vs Mealy machines", 600),
    hit("AAAAAAAAAA2", "FSM #shorts", 50),
    hit("AAAAAAAAAA3", "Full course, 5 hours", 18000),
    hit("AAAAAAAAAA4", "மூர் இயந்திரம் FSM", 700),
    hit("AAAAAAAAAA5", "Mealy machine in Tamil", 700),
    hit("AAAAAAAAAA6", "मूर मशीन हिंदी में", 900),
  ]);
  assert.deepEqual(
    got.map((v) => v.id),
    ["AAAAAAAAAA1", "AAAAAAAAAA6"],
  );
  assert.ok(sayHindiOrEnglish("Hindi") && sayHindiOrEnglish("English") && !sayHindiOrEnglish("Arabic"));
});

test("long reasons are cut at a word to fit the schema", () => {
  const long = "None of these covers the toolchain check. ".repeat(20);
  const cut = clip(long, 400);
  assert.ok(cut.length <= 400 && cut.endsWith("toolchain check."), cut.slice(-30));
  assert.equal(clip("short", 400), "short");
  assert.equal(clip(`${"word ".repeat(100)}`, 40).length <= 40, true, "no sentence to stop at: cut at a word");
});

test("thin searches are retried shorter: no labels, asides, board names or minus words", () => {
  assert.deepEqual(
    widerQueries("Optional: ROM and block RAM inference", "Verilog block RAM inference Vivado ROM readmemh"),
    ["ROM and block RAM inference", "Verilog block RAM inference"],
  );
  assert.deepEqual(
    widerQueries("XDC pin constraints for the Mimas A7 Mini", "Vivado XDC constraints PACKAGE_PIN IOSTANDARD tutorial"),
    ["XDC pin constraints", "Vivado XDC constraints PACKAGE_PIN"],
  );
  assert.deepEqual(widerQueries("Verilator linting", "Verilator lint-only -Wall tutorial"), ["Verilator linting"]);
  assert.deepEqual(widerQueries("Hypervisors (with lab)", "hypervisors"), [], "nothing new to try");
});

test("videos are searched, transcripts read, picked by the scout and saved, or a reason is kept", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-videos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CourseStore(join(dir, "c"));
  store.write(
    {
      schemaVersion: 1,
      id: "fsm",
      title: "FSMs",
      source: "goal",
      steps: [
        {
          id: "s01",
          title: "Moore machines",
          outcome: "Draw a Moore machine.",
          minutes: 30,
          searchQuery: "moore machine",
        },
        {
          id: "s02",
          title: "Mealy machines",
          outcome: "Draw a Mealy machine.",
          minutes: 30,
          searchQuery: "mealy machine",
        },
      ],
    },
    { author: "me", message: "draft" },
  );
  const searches: string[] = [];
  const search = {
    search: async (q: string) => {
      searches.push(q);
      return q.toLowerCase().startsWith("moore")
        ? [hit("MooreVidEn1", "Moore machine explained", 600), hit("MooreVidAr1", "Moore machine", 600)]
        : [hit("MealyVidHi1", "Mealy machine", 900)];
    },
  };
  const tr = (videoId: string, language: string): Transcript => ({
    videoId,
    language,
    english: language === "English",
    source: "apify",
    fetchedAt: "",
    segments: [{ start: 0, end: 5, text: `${videoId} talks about state machines` }],
  });
  const transcripts = {
    get: async (ids: string[]) =>
      new Map(ids.map((id) => [id, tr(id, id.endsWith("Ar1") ? "Arabic" : id.endsWith("Hi1") ? "Hindi" : "English")])),
  };
  const prompts: string[] = [];
  const ask = (async (opts: { prompt: string }) => {
    prompts.push(opts.prompt);
    const value = opts.prompt.includes("STEP: Moore")
      ? { pick: 1, depth: 4, covers: ["Moore outputs"], note: "Shows a worked Moore example." }
      : { pick: 0, depth: 1, covers: [], note: "Only names Mealy machines." };
    return { value, usage: [], ms: 1, turns: 1, trace: { toolUses: [], toolResults: [] } };
  }) as unknown as Ask;
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register(courseVideosJob({ ask, store, search, transcripts }));
  const id = runner.enqueue("course.videos", { courseId: "fsm" });
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done", runner.get(id)?.error ?? "");
  assert.deepEqual(
    searches,
    ["moore machine", "Moore machines", "mealy machine", "Mealy machines"],
    "thin results are searched once more, wider",
  );
  assert.ok(!prompts.some((p) => p.includes("MooreVidAr1")), "the Arabic transcript never reaches the scout");
  assert.ok(
    prompts.some((p) => p.includes("Hindi")),
    "a Hindi video is judged like any other",
  );
  const course = store.read("fsm");
  assert.equal(course.steps[0]?.video?.videoId, "MooreVidEn1");
  assert.equal(course.steps[0]?.video?.depth, 4);
  assert.equal(course.steps[1]?.video, undefined);
  assert.equal(course.steps[1]?.noVideo, "Only names Mealy machines.");
  assert.equal(store.history("fsm").at(-1)?.message, "videos picked for 1 of 2 steps");
});

test("when the scout turns the first candidates down, it reads the next ones before giving up", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-videos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CourseStore(join(dir, "c"));
  const step = (id: string, title: string) => ({
    id,
    title,
    outcome: `Explain ${title}.`,
    minutes: 20,
    searchQuery: title,
  });
  store.write(
    { schemaVersion: 1, id: "fsm", title: "FSMs", source: "goal", steps: [step("s01", "moore"), step("s02", "mealy")] },
    { author: "me", message: "draft" },
  );
  const lists: Record<string, VideoHit[]> = {
    moore: Array.from({ length: 8 }, (_, i) => hit(`MooreVid0${i}a`, `Moore ${i}`, 600)),
    mealy: Array.from({ length: 8 }, (_, i) => hit(`MealyVid0${i}a`, `Mealy ${i}`, 600)),
  };
  const search = { search: async (q: string) => lists[q] ?? [] };
  const fetched: string[][] = [];
  const transcripts = {
    get: async (ids: string[]) => {
      fetched.push(ids);
      return new Map(
        ids.map((id) => [
          id,
          {
            videoId: id,
            language: "English",
            english: true,
            source: "apify" as const,
            fetchedAt: "",
            segments: [{ start: 0, end: 5, text: id }],
          },
        ]),
      );
    },
  };
  const prompts: string[] = [];
  const ask = (async (opts: { prompt: string }) => {
    prompts.push(opts.prompt);
    // Moore: the second candidate of the second batch teaches it. Mealy: nothing does.
    const value = opts.prompt.includes("MooreVid03a")
      ? { pick: 2, depth: 3, covers: ["outputs"], note: "Works an example." }
      : {
          pick: 0,
          depth: 1,
          covers: [],
          note: opts.prompt.includes("more candidates") ? "Still only names it." : "Too shallow.",
        };
    return { value, usage: [], ms: 1, turns: 1, trace: { toolUses: [], toolResults: [] } };
  }) as unknown as Ask;
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register(courseVideosJob({ ask, store, search, transcripts, perStep: 2 }));
  const id = runner.enqueue("course.videos", { courseId: "fsm" });
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done", runner.get(id)?.error ?? "");
  const course = store.read("fsm");
  assert.equal(course.steps[0]?.video?.videoId, "MooreVid03a");
  assert.equal(course.steps[1]?.noVideo, "Too shallow. The next candidates didn't either: Still only names it.");
  assert.ok(
    prompts.some((p) => p.includes("turned down because: Too shallow.")),
    "the second look knows why the first ones failed",
  );
  assert.equal(prompts.length, 4, "two looks per step, no more");
  assert.ok(
    fetched.some((ids) => ids.join() === "MooreVid02a,MooreVid03a"),
    "the reserve is the next 2",
  );
});
