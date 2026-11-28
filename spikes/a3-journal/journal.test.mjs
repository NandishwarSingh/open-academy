import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attempts, createJob, openJournal, runJob } from "./journal.mjs";

const worker = new URL("./worker.mjs", import.meta.url).pathname;
const expected = { topic: "fsm", n: 3, steps: ["step-1", "step-2", "step-3"], clips: ["step-1:clip", "step-2:clip", "step-3:clip"], questions: 15 };

function start(db, jobId, ms = 400) {
  const child = spawn(process.execPath, ["--no-warnings=ExperimentalWarning", worker, db, jobId, String(ms)], { stdio: ["ignore", "pipe", "inherit"] });
  const events = [];
  let buf = "";
  const waiters = [];
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const e = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      events.push(e);
      for (const w of [...waiters]) if (w.match(e)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e); }
    }
  });
  const exit = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const waitFor = (match) => new Promise((resolve) => waiters.push({ match, resolve }));
  return { child, events, exit, waitFor };
}

function tmpDb(t) {
  const dir = mkdtempSync(join(tmpdir(), "a3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "journal.db");
}

// Kill points: in the middle of each stage, and in the gap just after a stage committed.
const killPoints = [
  { name: "mid outline", at: (e) => e.stage === "outline" && e.event === "start", delay: 150 },
  { name: "mid videos", at: (e) => e.stage === "videos" && e.event === "start", delay: 150 },
  { name: "mid practice", at: (e) => e.stage === "practice" && e.event === "start", delay: 150 },
  { name: "just after videos committed", at: (e) => e.stage === "videos" && e.event === "done", delay: 0 },
];

for (const kp of killPoints) {
  test(`kill -9 ${kp.name}: resumes without running a finished stage twice`, async (t) => {
    const db = tmpDb(t);
    const first = start(db, "job-1");
    await first.waitFor(kp.at);
    if (kp.delay) await new Promise((r) => setTimeout(r, kp.delay));
    first.child.kill("SIGKILL");
    const { signal } = await first.exit;
    assert.equal(signal, "SIGKILL");
    const finishedBefore = first.events.filter((e) => e.event === "done").map((e) => e.stage);

    const second = start(db, "job-1");
    const { code } = await second.exit;
    assert.equal(code, 0);
    const doneEvent = second.events.find((e) => e.event === "job-done");
    assert.deepEqual(doneEvent.out, expected);

    // Stages finished before the kill are skipped, never started again.
    const startedAgain = second.events.filter((e) => e.event === "start").map((e) => e.stage);
    for (const s of finishedBefore) assert.ok(!startedAgain.includes(s), `${s} ran again`);
    assert.deepEqual(second.events.filter((e) => e.event === "skip").map((e) => e.stage), finishedBefore);

    // Across both processes, every stage finished exactly once.
    const j = openJournal(db);
    const rows = attempts(j, "job-1");
    for (const s of ["outline", "videos", "practice"]) {
      assert.equal(rows.filter((r) => r.stage === s && r.outcome === "done").length, 1, `${s} done once`);
    }
    // The killed attempt is still in the journal, unfinished, from the first pid.
    // At most one attempt is left unfinished: the one the kill interrupted, from
    // the first process, for a stage that hadn't finished. (Killed "just after a
    // commit", the worker may already have started the next stage.)
    const unfinished = rows.filter((r) => r.outcome === null);
    assert.ok(unfinished.length <= 1);
    if (kp.delay) assert.equal(unfinished.length, 1);
    for (const r of unfinished) {
      assert.equal(r.pid, first.child.pid);
      assert.ok(!finishedBefore.includes(r.stage));
    }
    t.diagnostic(JSON.stringify(rows));
  });
}

test("a stage that throws marks the job failed, and a rerun retries only that stage", async (t) => {
  const db = tmpDb(t);
  const j = openJournal(db);
  createJob(j, { id: "job-2", kind: "demo", input: { n: 1 } });
  let runs = { a: 0, b: 0 };
  let failB = true;
  const stages = [
    { name: "a", run: async (x) => { runs.a++; return { ...x, a: true }; } },
    { name: "b", run: async (x) => { runs.b++; if (failB) throw new Error("caption fetch 429"); return { ...x, b: true }; } },
  ];
  await assert.rejects(runJob(j, "job-2", stages), /429/);
  assert.equal(j.prepare("SELECT status, error FROM jobs WHERE id = 'job-2'").get().status, "failed");
  failB = false;
  assert.deepEqual(await runJob(j, "job-2", stages), { n: 1, a: true, b: true });
  assert.deepEqual(runs, { a: 1, b: 2 });
});

test("the database refuses a second finished attempt for the same stage", (t) => {
  const j = openJournal(tmpDb(t));
  createJob(j, { id: "job-3", kind: "demo", input: {} });
  const ins = j.prepare("INSERT INTO stage_attempts (job_id, stage, attempt, pid, started_at, outcome) VALUES ('job-3', 'a', ?, 1, 0, 'done')");
  ins.run(1);
  assert.throws(() => ins.run(2), /UNIQUE/);
});
