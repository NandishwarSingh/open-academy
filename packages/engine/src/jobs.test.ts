import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { type JobEvent, JobRunner, wait } from "./jobs.ts";
import { demoJob } from "./testing/demo-job.ts";

const expected = {
  n: 3,
  steps: ["step-1", "step-2", "step-3"],
  clips: ["step-1:clip", "step-2:clip", "step-3:clip"],
  questions: 15,
};

function setup(t: { after: (fn: () => void) => void }, stageMs = 60) {
  const dir = mkdtempSync(join(tmpdir(), "oa-jobs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "open-academy.db");
  const runner = new JobRunner(openDatabase(file));
  runner.register(demoJob(stageMs));
  return { runner, file };
}

const until = (events: JobEvent[], pred: (e: JobEvent) => boolean) =>
  new Promise<void>((resolve) => {
    const tick = () => (events.some(pred) ? resolve() : setTimeout(tick, 5));
    tick();
  });

test("start and stream: snapshot, stage and progress events, then done", async (t) => {
  const { runner } = setup(t);
  const id = runner.enqueue("demo", { n: 3 });
  const events: JobEvent[] = [];
  runner.subscribe(id, (e) => events.push(e));
  await runner.idle();
  assert.equal(events[0]?.type, "snapshot");
  const stages = events.filter((e) => e.type === "stage").map((e) => `${e.stage}:${e.event}`);
  assert.deepEqual(stages, [
    "outline:start",
    "outline:done",
    "videos:start",
    "videos:done",
    "practice:start",
    "practice:done",
  ]);
  assert.equal(events.filter((e) => e.type === "progress").length, 3);
  assert.deepEqual(events.at(-1), { type: "status", status: "done" });
  assert.deepEqual(runner.get(id)?.output, expected);
});

test("stop cuts the running stage off, and resume skips what finished", async (t) => {
  const { runner } = setup(t, 400);
  const id = runner.enqueue("demo", { n: 2 });
  const events: JobEvent[] = [];
  runner.subscribe(id, (e) => events.push(e));
  await until(events, (e) => e.type === "stage" && e.stage === "videos" && e.event === "start");
  const t0 = Date.now();
  assert.ok(runner.stop(id));
  await runner.idle();
  assert.ok(Date.now() - t0 < 200, "the stage stopped at once, not at the end of its wait");
  assert.equal(runner.get(id)?.status, "stopped");

  const after: JobEvent[] = [];
  runner.subscribe(id, (e) => after.push(e));
  assert.ok(runner.resume(id));
  await runner.idle();
  const stages = after.filter((e) => e.type === "stage").map((e) => `${e.stage}:${e.event}`);
  assert.deepEqual(stages, ["outline:skip", "videos:start", "videos:done", "practice:start", "practice:done"]);
  const job = runner.get(id);
  assert.equal(job?.status, "done");
  assert.deepEqual(
    job?.attempts.map((a) => [a.stage, a.attempt, a.outcome, a.error]),
    [
      ["outline", 1, "done", null],
      ["videos", 1, null, "stopped"],
      ["videos", 2, "done", null],
      ["practice", 1, "done", null],
    ],
  );
});

test("a failing stage fails the job; resume retries only that stage", async (t) => {
  const { runner } = setup(t);
  let fail = true;
  let firstRuns = 0;
  runner.register({
    kind: "flaky",
    stages: [
      { name: "first", run: async () => ++firstRuns },
      {
        name: "second",
        run: async (prev) => {
          if (fail) throw new Error("caption fetch 429");
          return { prev };
        },
      },
    ],
  });
  const id = runner.enqueue("flaky", null);
  await runner.idle();
  assert.equal(runner.get(id)?.status, "failed");
  assert.equal(runner.get(id)?.error, "second: caption fetch 429");
  fail = false;
  runner.resume(id);
  await runner.idle();
  assert.deepEqual(runner.get(id)?.output, { prev: 1 });
  assert.equal(firstRuns, 1);
});

test("the queue keeps to its concurrency, and stopping a queued job drops it", async (t) => {
  const { runner } = setup(t, 120);
  const ids = [runner.enqueue("demo", { n: 1 }), runner.enqueue("demo", { n: 1 }), runner.enqueue("demo", { n: 1 })];
  assert.deepEqual(
    ids.map((id) => runner.get(id)?.status),
    ["running", "running", "queued"],
  );
  assert.ok(runner.stop(ids[2] as string));
  await runner.idle();
  assert.deepEqual(
    ids.map((id) => runner.get(id)?.status),
    ["done", "done", "stopped"],
  );
});

test("wait gives up as soon as the signal fires", async () => {
  const c = new AbortController();
  setTimeout(() => c.abort(), 10);
  const t0 = Date.now();
  await assert.rejects(wait(5_000, c.signal), /stopped/);
  assert.ok(Date.now() - t0 < 500);
});

// A separate process runs the job; kill -9 it mid-stage (or just after a
// commit), then a fresh process recovers it.
const worker = new URL("./testing/crash-worker.ts", import.meta.url).pathname;
function startWorker(file: string, jobId: string) {
  const child = spawn(process.execPath, ["--no-warnings=ExperimentalWarning", worker, file, jobId, "450"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const events: Array<JobEvent | { type: "exit"; recovered: string[] }> = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      events.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const exit = new Promise<{ code: number | null; signal: string | null }>((r) =>
    child.on("exit", (code, signal) => r({ code, signal })),
  );
  return { child, events, exit };
}

for (const kp of [
  {
    name: "mid outline",
    at: (e: JobEvent) => e.type === "stage" && e.stage === "outline" && e.event === "start",
    delay: 150,
  },
  {
    name: "mid videos",
    at: (e: JobEvent) => e.type === "stage" && e.stage === "videos" && e.event === "start",
    delay: 150,
  },
  {
    name: "mid practice",
    at: (e: JobEvent) => e.type === "stage" && e.stage === "practice" && e.event === "start",
    delay: 150,
  },
  {
    name: "just after videos committed",
    at: (e: JobEvent) => e.type === "stage" && e.stage === "videos" && e.event === "done",
    delay: 0,
  },
]) {
  test(`kill -9 ${kp.name}: a new process resumes without repeating a finished stage`, async (t) => {
    const { file } = setup(t);
    const first = startWorker(file, "job-1");
    await until(first.events as JobEvent[], kp.at);
    if (kp.delay) await new Promise((r) => setTimeout(r, kp.delay));
    first.child.kill("SIGKILL");
    assert.equal((await first.exit).signal, "SIGKILL");
    const finishedBefore = (first.events as JobEvent[])
      .filter((e) => e.type === "stage" && e.event === "done")
      .map((e) => (e as { stage: string }).stage);

    const second = startWorker(file, "job-1");
    assert.equal((await second.exit).code, 0);
    const exit = second.events.at(-1) as { type: string; recovered: string[] };
    assert.deepEqual(exit, { type: "exit", recovered: ["job-1"] });
    const evs = second.events as JobEvent[];
    assert.deepEqual(
      evs.filter((e) => e.type === "stage" && e.event === "skip").map((e) => (e as { stage: string }).stage),
      finishedBefore,
    );
    for (const s of finishedBefore)
      assert.ok(!evs.some((e) => e.type === "stage" && e.event === "start" && e.stage === s), `${s} ran again`);

    const job = new JobRunner(openDatabase(file)).get("job-1");
    assert.equal(job?.status, "done");
    assert.deepEqual(job?.output, expected);
    for (const s of ["outline", "videos", "practice"])
      assert.equal(job?.attempts.filter((a) => a.stage === s && a.outcome === "done").length, 1, `${s} finished once`);
  });
}

test("a job that waits for another starts only when that one is done", async (t) => {
  const { runner } = setup(t, 60);
  const first = runner.enqueue("demo", { n: 1 });
  const second = runner.enqueue("demo", { n: 1 }, { after: first });
  assert.equal(runner.get(second)?.status, "queued");
  assert.equal(runner.get(second)?.after, first);
  await runner.idle();
  assert.equal(runner.get(second)?.status, "done");
  const s1 = runner.get(first)?.updatedAt ?? "";
  const s2 = runner.get(second)?.attempts[0]?.startedAt ?? "";
  assert.ok(s2 >= s1, "the second started after the first finished");
});

test("a job waiting for one that failed stays queued", async (t) => {
  const { runner } = setup(t, 10);
  runner.register({
    kind: "boom",
    stages: [
      {
        name: "x",
        run: async () => {
          throw new Error("no");
        },
      },
    ],
  });
  const first = runner.enqueue("boom", null);
  const second = runner.enqueue("demo", { n: 1 }, { after: first });
  await runner.idle();
  assert.equal(runner.get(first)?.status, "failed");
  assert.equal(runner.get(second)?.status, "queued");
  runner.register({ kind: "boom", stages: [{ name: "x", run: async () => "fine" }] });
  runner.resume(first);
  await runner.idle();
  assert.equal(runner.get(second)?.status, "done");
});
