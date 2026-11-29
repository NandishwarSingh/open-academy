import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { JobRunner } from "@open-academy/engine";
import { CourseStore } from "@open-academy/store";
import { createApp } from "./app.ts";

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "oa-courses-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  const store = new CourseStore(join(dir, "courses"));
  store.write(
    {
      schemaVersion: 1,
      id: "fsm-basics",
      title: "FSM basics",
      source: "goal",
      steps: [
        { id: "s01", title: "States", outcome: "Draw a state diagram.", minutes: 20 },
        { id: "s02", title: "Moore vs Mealy", outcome: "Compare the two.", minutes: 30, prereqs: ["s01"] },
      ],
    },
    { author: "me", message: "test" },
  );
  db.prepare("INSERT INTO progress VALUES ('fsm-basics', 's01', 'done', '2026-11-29')").run();
  const web = join(dir, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  writeFileSync(join(web, "index.html"), "<!doctype html><title>open-academy</title>");
  writeFileSync(join(web, "assets", "index-abc123.js"), "console.log(1)");
  writeFileSync(join(dir, "secret.txt"), "not for the web");
  return createApp({ runner: new JobRunner(db), store, db, webRoot: web });
}

test("the course list carries progress and the next step", async (t) => {
  const app = setup(t);
  assert.deepEqual(await (await app.request("/api/courses")).json(), [
    {
      id: "fsm-basics",
      title: "FSM basics",
      source: "goal",
      steps: 2,
      done: 1,
      version: 1,
      next: { id: "s02", title: "Moore vs Mealy" },
    },
  ]);
});

test("one course with its progress; unknown and malformed ids are 404", async (t) => {
  const app = setup(t);
  const view = (await (await app.request("/api/courses/fsm-basics")).json()) as {
    course: { steps: unknown[] };
    progress: object;
  };
  assert.equal(view.course.steps.length, 2);
  assert.deepEqual(view.progress, { s01: "done" });
  assert.equal((await app.request("/api/courses/nope")).status, 404);
  assert.equal((await app.request("/api/courses/Not%20Valid")).status, 404);
});

test("the web app is served, any page falls back to it, and paths can't climb out", async (t) => {
  const app = setup(t);
  const page = await app.request("/courses/fsm-basics/steps/s02");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-cache");
  const asset = await app.request("/assets/index-abc123.js");
  assert.match(asset.headers.get("content-type") ?? "", /javascript/);
  assert.match(asset.headers.get("cache-control") ?? "", /immutable/);
  const climb = await app.request("/..%2Fsecret.txt");
  assert.ok(!(await climb.text()).includes("not for the web"));
  assert.equal((await app.request("/api/nope")).status, 404, "API paths never fall back to the page");
});

test("marking a step stressed moves it up in Next up, and bad marks are refused", async (t) => {
  const app = setup(t);
  const put = (step: string, body: unknown) =>
    app.request(`/api/courses/fsm-basics/steps/${step}/marks`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  type View = {
    nextUp: { stepId: string; reasons: string[] }[];
    marks: Record<string, { stressed: boolean; hint: string | null }>;
  };
  const before = (await (await app.request("/api/courses/fsm-basics")).json()) as View;
  assert.deepEqual(
    before.nextUp.map((p) => p.stepId),
    ["s02"],
  );
  assert.equal((await put("s02", { stressed: true, hint: "Comes in every CAT" })).status, 200);
  const after = (await (await app.request("/api/courses/fsm-basics")).json()) as View;
  assert.deepEqual(after.marks.s02, { stressed: true, hint: "Comes in every CAT", notes: null });
  assert.equal(after.nextUp[0]?.reasons[0], "Your professor stressed it");
  assert.equal((await put("s02", { stressed: "yes" })).status, 400);
  assert.equal((await put("s99", { stressed: true })).status, 404);
  assert.equal((await put("s02", { hint: null })).status, 200, "a hint can be cleared");
});

test("approving queues the videos job and the practice job after it, once", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-approve-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  const store = new CourseStore(join(dir, "courses"));
  store.write(
    {
      schemaVersion: 1,
      id: "fsm-basics",
      title: "FSM basics",
      source: "goal",
      steps: [{ id: "s01", title: "States", outcome: "Draw one.", minutes: 20 }],
    },
    { author: "me", message: "test" },
  );
  const runner = new JobRunner(db, { concurrency: 1 });
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => {
    release = r;
  });
  runner.register({ kind: "course.videos", stages: [{ name: "pick", run: async () => gate }] });
  runner.register({ kind: "course.practice", stages: [{ name: "write", run: async () => "ok" }] });
  const app = createApp({ runner, store, db });
  const res = await app.request("/api/courses/fsm-basics/approve", { method: "POST" });
  assert.equal(res.status, 202);
  const { videos, practice } = (await res.json()) as { videos: string; practice: string };
  assert.equal(runner.get(practice)?.after, videos);
  assert.equal((await app.request("/api/courses/fsm-basics/approve", { method: "POST" })).status, 409);
  const listed = (await (await app.request("/api/jobs?courseId=fsm-basics")).json()) as { id: string }[];
  assert.deepEqual(listed.map((j) => j.id).sort(), [videos, practice].sort());
  release();
  await runner.idle();
  assert.equal(runner.get(practice)?.status, "done");
  assert.equal((await app.request("/api/courses/nope/approve", { method: "POST" })).status, 404);
});
