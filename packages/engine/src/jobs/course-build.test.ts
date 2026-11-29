import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { CourseStore } from "@open-academy/store";
import type { Ask } from "../agents/ask.ts";
import { type JobEvent, JobRunner } from "../jobs.ts";
import { type CourseBuildOutput, courseBuildJob } from "./course-build.ts";

const steps = (n: number, topics: string[] = []) =>
  Array.from({ length: n }, (_, i) => ({
    id: `s${String(i + 1).padStart(2, "0")}`,
    title: `Step ${i + 1}`,
    outcome: `Explain part ${i + 1} clearly.`,
    module: 1,
    topics: topics.filter((_, k) => k % n === i),
    prereqs: i ? [`s${String(i).padStart(2, "0")}`] : [],
    minutes: 30,
    difficulty: 1 + (i % 5),
    searchQuery: `part ${i + 1}`,
    sources: [] as string[],
  }));
const pass = { scores: { coverage: 5, order: 5, granularity: 4, outcomes: 4, practice: 4 }, issues: [] };

/** A fake model that answers by what each call is for, and records the order of calls. */
function fake(answers: Record<string, () => unknown>) {
  const calls: string[] = [];
  const ask = (async (opts: { purpose: string }) => {
    calls.push(opts.purpose);
    const a = answers[opts.purpose];
    if (!a) throw new Error(`unexpected call ${opts.purpose}`);
    return {
      value: a(),
      usage: [],
      ms: 1,
      turns: 1,
      trace: {
        toolUses: [{ name: "WebSearch", input: {} }],
        toolResults: ["https://a.edu/1 https://b.edu/2 https://c.edu/3 https://d.edu/4 https://e.edu/5"],
      },
    };
  }) as unknown as Ask;
  return { ask, calls };
}

function setup(t: { after: (fn: () => void) => void }, ask: Ask, pdfText = (_: string) => "") {
  const dir = mkdtempSync(join(tmpdir(), "oa-build-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new CourseStore(join(dir, "courses"));
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register(courseBuildJob({ ask, store, pdfText }));
  return { runner, store };
}

test("a goal: research, architect, review, save; progress names each stage", async (t) => {
  const src = (n: number) => ({
    url: `https://${"abcde"[n]}.edu/${n + 1}`,
    title: `Source ${n + 1}`,
    kind: "syllabus",
    note: "Covers the basics.",
  });
  const { ask, calls } = fake({
    research: () => ({ sources: [0, 1, 2, 3, 4].map(src), essentials: [], order: [] }),
    architect: () => ({ title: "Verilog", steps: steps(10).map((s, i) => ({ ...s, sources: [`r${(i % 5) + 1}`] })) }),
    critic: () => pass,
  });
  const { runner, store } = setup(t, ask);
  const id = runner.enqueue("course.build", { goal: "Verilog on my FPGA", setup: "Mimas A7, UART on M16/N16" });
  const events: JobEvent[] = [];
  runner.subscribe(id, (e) => events.push(e));
  await runner.idle();
  const job = runner.get(id);
  assert.equal(job?.status, "done", job?.error ?? "");
  assert.deepEqual(calls, ["research", "architect", "critic"]);
  const out = job?.output as CourseBuildOutput;
  assert.equal(out.courseId, "verilog");
  assert.equal(out.steps, 10);
  const course = store.read("verilog");
  assert.equal(course.setup, "Mimas A7, UART on M16/N16");
  assert.equal(course.sources.length, 5);
  assert.equal(course.steps[2]?.difficulty, 3);
  assert.equal(store.history("verilog").at(-1)?.message, "built and passed review in round 1");
  assert.deepEqual(
    events.filter((e) => e.type === "stage" && e.event === "start").map((e) => (e as { stage: string }).stage),
    ["intake", "research", "scope", "architect", "review", "save"],
  );
  assert.ok(events.some((e) => e.type === "progress" && /Found 5 sources/.test(e.message)));

  // The same goal again makes a second course; the first one is left alone.
  const again = runner.enqueue("course.build", { goal: "Verilog on my FPGA" });
  await runner.idle();
  assert.equal((runner.get(again)?.output as CourseBuildOutput | undefined)?.courseId, "verilog-2");
  assert.equal(store.history("verilog").length, 1);
  assert.equal(store.read("verilog-2").id, "verilog-2");
});

test("a syllabus: no research, and every topic must be taught", async (t) => {
  const syllabus = `Course Code Course Title L T P C
XYZ101 Digital Systems 3 0 0 3
Module:1 Basics 6 hours
Modules and ports - wire vs reg - Operators.
Total Lecture Hours: 6 hours`;
  const topics = ["m1.t01", "m1.t02", "m1.t03"];
  const { ask, calls } = fake({
    "intake.split": () => ({
      modules: [
        { n: 1, topics: ["Modules and ports", "wire vs reg", "Operators"].map((p) => ({ phrase: p, label: p })) },
      ],
    }),
    architect: () => ({ title: "Digital Systems", steps: steps(8, topics) }),
    critic: () => pass,
  });
  const { runner, store } = setup(t, ask, () => syllabus);
  const id = runner.enqueue("course.build", { pdfPath: "/uploads/x.pdf", pdfName: "Digital Systems.pdf" });
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done", runner.get(id)?.error ?? "");
  assert.deepEqual(calls, ["intake.split", "architect", "critic"]);
  assert.deepEqual(store.read("digital-systems-xyz101").steps[0]?.syllabusTopics, ["m1.t01"]);
});

test("a syllabus with a goal that asks for only some modules builds just those", async (t) => {
  const syllabus = `Course Code Course Title L T P C
XYZ101 Digital Systems 3 0 0 3
Module:1 Basics 6 hours
Modules and ports - wire vs reg - Operators.
Module:2 Sequential Logic 6 hours
Always blocks - Counters.
Total Lecture Hours: 12 hours`;
  const prompts: Record<string, string[]> = {};
  const { ask: base, calls } = fake({
    "intake.split": () => ({
      modules: [
        { n: 1, topics: ["Modules and ports", "wire vs reg", "Operators"].map((p) => ({ phrase: p, label: p })) },
        { n: 2, topics: ["Always blocks", "Counters"].map((p) => ({ phrase: p, label: p })) },
      ],
    }),
    "intake.scope": () => ({ limits: true, leaveOut: ["m2"], leaveOutLabs: [], reason: '"only module 1"' }),
    // It teaches module 1 only, as asked. Before the scope stage, this failed every revision with
    // "no step teaches these syllabus topics: m2.t01, m2.t02".
    architect: () => ({ title: "Digital Systems", steps: steps(8, ["m1.t01", "m1.t02", "m1.t03"]) }),
    "architect.revise": () => ({ title: "Digital Systems", steps: steps(8, ["m1.t01", "m1.t02", "m1.t03"]) }),
    critic: () => pass,
  });
  const ask = (async (opts: { purpose: string; prompt: string }) => {
    prompts[opts.purpose] = [...(prompts[opts.purpose] ?? []), opts.prompt];
    return base(opts as Parameters<Ask>[0]);
  }) as unknown as Ask;
  const { runner, store } = setup(t, ask, () => syllabus);
  const id = runner.enqueue("course.build", { pdfPath: "/uploads/x.pdf", goal: "only module 1, in detail" });
  const events: JobEvent[] = [];
  runner.subscribe(id, (e) => events.push(e));
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done", runner.get(id)?.error ?? "");
  assert.deepEqual(calls, ["intake.split", "intake.scope", "architect", "critic"]);
  assert.equal(store.read("digital-systems-xyz101").steps.length, 8);
  assert.ok(
    events.some((e) => e.type === "progress" && /Leaving out module 2, as your goal asks: 3 topics/.test(e.message)),
  );
  // The architect and the reviewer are told module 2 was left out on purpose, and aren't shown its topics.
  for (const purpose of ["architect", "critic"]) {
    const p = prompts[purpose]?.[0] ?? "";
    assert.match(p, /LEFT OUT ON PURPOSE/, purpose);
    assert.match(p, /all of module 2: Sequential Logic/, purpose);
    assert.doesNotMatch(p, /m2\.t01/, purpose);
  }
});

test("a PDF that isn't a syllabus, with no goal, fails with a reason", async (t) => {
  const { ask } = fake({});
  const { runner } = setup(t, ask, () => "Some lecture notes, no modules.");
  const id = runner.enqueue("course.build", { pdfPath: "/uploads/x.pdf" });
  await runner.idle();
  assert.equal(runner.get(id)?.status, "failed");
  assert.match(runner.get(id)?.error ?? "", /couldn't find any modules in that PDF/);
});
