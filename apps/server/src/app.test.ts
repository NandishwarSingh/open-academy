import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { type JobEvent, JobRunner, wait } from "@open-academy/engine";
import { createApp } from "./app.ts";

function setup(stageMs = 300) {
  const runner = new JobRunner(openDatabase(":memory:"));
  runner.register({
    kind: "demo",
    stages: ["outline", "videos", "practice"].map((name) => ({
      name,
      run: async (prev: unknown, ctx) => {
        await wait(stageMs, ctx.signal);
        ctx.progress({ message: `${name} half way` });
        return [...((prev as string[] | null) ?? []), name];
      },
    })),
  });
  return { runner, app: createApp({ runner }) };
}

/** Reads an SSE response until it ends, calling onEvent for each event. */
async function readEvents(res: Response, onEvent: (e: JobEvent) => void = () => {}) {
  assert.equal(res.headers.get("content-type"), "text/event-stream");
  const events: JobEvent[] = [];
  const reader = (res.body as ReadableStream<Uint8Array>).pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
      const data = buf
        .slice(0, i)
        .split("\n")
        .find((l) => l.startsWith("data: "))
        ?.slice(6);
      buf = buf.slice(i + 2);
      if (data) {
        const e = JSON.parse(data) as JobEvent;
        events.push(e);
        onEvent(e);
      }
    }
  }
  return events;
}
const stageEvents = (events: JobEvent[]) =>
  events.filter((e) => e.type === "stage").map((e) => `${e.stage}:${e.event}`);

test("health answers, unknown routes and jobs are 404", async () => {
  const { app } = setup();
  assert.deepEqual(await (await app.request("/api/health")).json(), { ok: true });
  assert.equal((await app.request("/api/nope")).status, 404);
  assert.equal((await app.request("/api/jobs/nope")).status, 404);
  assert.equal((await app.request("/api/jobs/nope/events")).status, 404);
  assert.equal((await app.request("/api/jobs/nope/stop", { method: "POST" })).status, 404);
});

test("start, stream to the end, then the job reads as done", async () => {
  const { runner, app } = setup(30);
  const id = runner.enqueue("demo", null);
  const events = await readEvents(await app.request(`/api/jobs/${id}/events`));
  assert.equal(events[0]?.type, "snapshot");
  assert.deepEqual(stageEvents(events), [
    "outline:start",
    "outline:done",
    "videos:start",
    "videos:done",
    "practice:start",
    "practice:done",
  ]);
  assert.equal(events.filter((e) => e.type === "progress").length, 3);
  assert.deepEqual(events.at(-1), { type: "status", status: "done" });
  const job = (await (await app.request(`/api/jobs/${id}`)).json()) as { status: string; output: string[] };
  assert.equal(job.status, "done");
  assert.deepEqual(job.output, ["outline", "videos", "practice"]);
});

test("stop over HTTP while streaming, then resume and stream the rest", async () => {
  const { runner, app } = setup(300);
  const id = runner.enqueue("demo", null);
  let stopAt = 0;
  const first = await readEvents(await app.request(`/api/jobs/${id}/events`), (e) => {
    if (e.type === "stage" && e.stage === "videos" && e.event === "start") {
      stopAt = Date.now();
      void Promise.resolve(app.request(`/api/jobs/${id}/stop`, { method: "POST" })).then((r) =>
        assert.equal(r.status, 202),
      );
    }
  });
  assert.ok(Date.now() - stopAt < 250, "stopped within 250 ms");
  assert.deepEqual(first.at(-1), { type: "status", status: "stopped" });
  assert.equal((await app.request(`/api/jobs/${id}/stop`, { method: "POST" })).status, 409);

  assert.equal((await app.request(`/api/jobs/${id}/resume`, { method: "POST" })).status, 202);
  const second = await readEvents(await app.request(`/api/jobs/${id}/events`));
  assert.deepEqual(stageEvents(second), [
    "outline:skip",
    "videos:start",
    "videos:done",
    "practice:start",
    "practice:done",
  ]);
  assert.deepEqual(second.at(-1), { type: "status", status: "done" });
  assert.equal((await app.request(`/api/jobs/${id}/resume`, { method: "POST" })).status, 409);
});

test("streaming a finished job sends its snapshot and ends", async () => {
  const { runner, app } = setup(10);
  const id = runner.enqueue("demo", null);
  await runner.idle();
  const events = await readEvents(await app.request(`/api/jobs/${id}/events`));
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type === "snapshot" && events[0].job.status, "done");
});
