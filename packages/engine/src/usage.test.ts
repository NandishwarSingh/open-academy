import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { type Clock, type JobEvent, JobRunner } from "./jobs.ts";
import { allowed, rejected, sevenDayWarning, warning } from "./testing/rate-limit-events.ts";
import { UsageGate } from "./usage.ts";

/** A clock that only moves when told to. */
function fakeClock(start: Date) {
  let now = start.getTime();
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  const clock: Clock = {
    now: () => new Date(now),
    setTimeout: (fn, ms) => {
      const t = { at: now + ms, fn, live: true };
      timers.push(t);
      return { cancel: () => (t.live = false) };
    },
  };
  const advanceTo = (d: Date) => {
    now = d.getTime();
    for (const t of timers) {
      if (!t.live || t.at > now) continue;
      t.live = false;
      t.fn();
    }
  };
  return { clock, advanceTo, pending: () => timers.filter((t) => t.live).length };
}

const at = (unix: number) => new Date(unix * 1000);
// Recorded at 23:29 IST on 2026-11-28; the 5-hour window reset at 00:10.
const recordedAt = new Date("2026-11-28T17:59:37Z");

function setup(event: object) {
  const gate = new UsageGate();
  const time = fakeClock(recordedAt);
  const runner = new JobRunner(openDatabase(":memory:"), { clock: time.clock, gate });
  const ran: string[] = [];
  // Stage one makes an "agent call" whose stream carries the event.
  runner.register({
    kind: "build",
    stages: ["architect", "critic", "assessor"].map((name, i) => ({
      name,
      run: async () => {
        ran.push(name);
        if (i === 0) gate.observe(event as never);
        return name;
      },
    })),
  });
  const id = runner.enqueue("build", null);
  const events: JobEvent[] = [];
  runner.subscribe(id, (e) => events.push(e));
  return { runner, id, events, ran, time };
}

test("a recorded 5-hour warning pauses the job after the current stage, and it resumes on its own at resetsAt", async () => {
  const { runner, id, events, ran, time } = setup(warning);
  await runner.idle();
  assert.deepEqual(ran, ["architect"], "the stage that saw the warning finished; the next didn't start");
  const job = runner.get(id);
  assert.equal(job?.status, "paused");
  assert.equal(job?.resumeAt, at(warning.resetsAt).toISOString());
  const paused = events.find((e) => e.type === "status" && e.status === "paused");
  assert.deepEqual(paused, {
    type: "status",
    status: "paused",
    resumeAt: "2026-11-28T18:40:00.000Z",
    reason: "five-hour window warning at 92%",
  });

  // A minute before the reset nothing happens; at the reset it carries on.
  time.advanceTo(new Date(at(warning.resetsAt).getTime() - 60_000));
  assert.equal(runner.get(id)?.status, "paused");
  time.advanceTo(at(warning.resetsAt));
  await runner.idle();
  assert.deepEqual(ran, ["architect", "critic", "assessor"], "architect didn't run twice");
  assert.equal(runner.get(id)?.status, "done");
});

test("a rejected window pauses the same way", async () => {
  const { runner, id, ran, time } = setup(rejected);
  await runner.idle();
  assert.equal(runner.get(id)?.status, "paused");
  assert.deepEqual(ran, ["architect"]);
  time.advanceTo(at(rejected.resetsAt));
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done");
});

test("an allowed event and a 7-day warning don't pause", async () => {
  for (const e of [allowed, sevenDayWarning]) {
    const { runner, id, ran } = setup(e);
    await runner.idle();
    assert.equal(runner.get(id)?.status, "done");
    assert.deepEqual(ran, ["architect", "critic", "assessor"]);
  }
});

test("stopping a paused job cancels its wake-up", async () => {
  const { runner, id, time } = setup(warning);
  await runner.idle();
  assert.equal(time.pending(), 1);
  assert.ok(runner.stop(id));
  assert.equal(time.pending(), 0);
  time.advanceTo(at(warning.resetsAt));
  await runner.idle();
  assert.equal(runner.get(id)?.status, "stopped");
});

test("after a restart, a paused job wakes at its reset", async () => {
  const db = openDatabase(":memory:");
  const first = fakeClock(recordedAt);
  const gate = new UsageGate();
  const ran: string[] = [];
  const kind = {
    kind: "build",
    stages: ["architect", "critic"].map((name, i) => ({
      name,
      run: async () => {
        ran.push(name);
        if (i === 0) gate.observe(warning as never);
        return name;
      },
    })),
  };
  const a = new JobRunner(db, { clock: first.clock, gate });
  a.register(kind);
  const id = a.enqueue("build", null);
  await a.idle();
  assert.equal(a.get(id)?.status, "paused");

  // A new process (new runner, fresh gate) starts before the reset.
  const later = fakeClock(new Date(at(warning.resetsAt).getTime() - 5 * 60_000));
  const b = new JobRunner(db, { clock: later.clock, gate: new UsageGate() });
  b.register(kind);
  b.recover();
  assert.equal(b.get(id)?.status, "paused");
  later.advanceTo(at(warning.resetsAt));
  await b.idle();
  assert.equal(b.get(id)?.status, "done");
  assert.deepEqual(ran, ["architect", "critic"]);
});

test("the gate clears once the reset has passed", () => {
  const gate = new UsageGate();
  gate.observe(warning);
  assert.ok(gate.check(recordedAt));
  assert.equal(gate.check(at(warning.resetsAt)), null);
  assert.equal(gate.check(recordedAt), null, "a cleared pause stays cleared");
});

test("a stage refused for the usage limit pauses the job instead of failing it, then runs again", async () => {
  const gate = new UsageGate();
  const time = fakeClock(recordedAt);
  const runner = new JobRunner(openDatabase(":memory:"), { clock: time.clock, gate });
  let tries = 0;
  runner.register({
    kind: "build",
    stages: [
      {
        name: "review",
        run: async () => {
          tries++;
          if (tries === 1)
            throw new Error("Claude Code returned an error result: You've hit your weekly limit · resets 12:30pm");
          return "ok";
        },
      },
    ],
  });
  const id = runner.enqueue("build", null);
  await runner.idle();
  const job = runner.get(id);
  assert.equal(job?.status, "paused");
  assert.equal(job?.error, null);
  time.advanceTo(new Date(recordedAt.getTime() + 30 * 60_000));
  await runner.idle();
  assert.equal(runner.get(id)?.status, "done");
  assert.equal(tries, 2);
});
