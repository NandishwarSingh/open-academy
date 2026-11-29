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

test("answers are graded from the course's own key, kept, and marking a step done moves Next up", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-play-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  const store = new CourseStore(join(dir, "courses"));
  const why = "because that is how it works";
  store.write(
    {
      schemaVersion: 1,
      id: "fsm-basics",
      title: "FSM basics",
      source: "goal",
      steps: [
        {
          id: "s01",
          title: "States",
          outcome: "Count the states.",
          minutes: 20,
          questions: [
            {
              id: "s01q1",
              kind: "mcq",
              prompt: "Which is a Moore output?",
              options: [
                { text: "A", correct: false, why },
                { text: "B", correct: true, why },
                { text: "C", correct: false, why },
              ],
            },
            {
              id: "s01q2",
              kind: "numerical",
              prompt: "How many states for 3 bits?",
              answer: 8,
              tolerance: 0,
              working: "2 to the 3",
            },
            {
              id: "s01q3",
              kind: "short",
              prompt: "Explain a state.",
              rubric: ["remembers the past", "drives the outputs"],
              model: "A state remembers...",
            },
          ],
        },
        { id: "s02", title: "Moore vs Mealy", outcome: "Compare the two.", minutes: 30, prereqs: ["s01"] },
      ],
    },
    { author: "me", message: "test" },
  );
  const app = createApp({ runner: new JobRunner(db), store, db });
  const answer = (questionId: string, value: unknown) =>
    app.request("/api/courses/fsm-basics/steps/s01/attempts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ questionId, answer: value }),
    });
  assert.deepEqual(await (await answer("s01q1", 0)).json(), { questionId: "s01q1", score: 0, correct: false });
  assert.deepEqual(await (await answer("s01q1", 1)).json(), { questionId: "s01q1", score: 1, correct: true });
  assert.equal(((await (await answer("s01q2", 8)).json()) as { correct: boolean }).correct, true);
  assert.equal(((await (await answer("s01q2", 9)).json()) as { correct: boolean }).correct, false);
  assert.equal(((await (await answer("s01q3", "It remembers what happened")).json()) as { score: null }).score, null);
  assert.equal((await answer("s01q1", 7)).status, 400, "no such option");
  assert.equal((await answer("s01q2", "eight")).status, 400);
  assert.equal((await answer("s01q9", 1)).status, 404);
  type View = {
    answers: Record<string, { answer: unknown; score: number | null; at: string }>;
    nextUp: { stepId: string }[];
  };
  const view = (await (await app.request("/api/courses/fsm-basics")).json()) as View;
  assert.deepEqual(
    view.answers.s01q1,
    { answer: 1, score: 1, at: view.answers.s01q1?.at },
    "the latest answer is kept",
  );
  assert.deepEqual(
    view.nextUp.map((p) => p.stepId),
    ["s01"],
  );
  const done = await app.request("/api/courses/fsm-basics/steps/s01/progress", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done" }),
  });
  assert.equal(done.status, 200);
  const after = (await (await app.request("/api/courses/fsm-basics")).json()) as View;
  assert.deepEqual(
    after.nextUp.map((p) => p.stepId),
    ["s02"],
  );
  const bad = await app.request("/api/courses/fsm-basics/steps/s01/progress", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "finished" }),
  });
  assert.equal(bad.status, 400);
});

test("deleting a course trashes it with my progress kept, and restoring brings it all back", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-delete-"));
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
  const runner = new JobRunner(db);
  let release: () => void = () => {};
  const hold = new Promise<void>((r) => {
    release = r;
  });
  runner.register({ kind: "course.videos", stages: [{ name: "pick", run: async () => hold }] });
  runner.register({ kind: "course.practice", stages: [{ name: "write", run: async () => "ok" }] });
  const app = createApp({ runner, store, db });
  const json = (body: unknown) => ({
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  await app.request("/api/courses/fsm-basics/steps/s01/progress", json({ status: "done" }));

  // Not while its videos are being made.
  await app.request("/api/courses/fsm-basics/approve", { method: "POST" });
  assert.equal((await app.request("/api/courses/fsm-basics", { method: "DELETE" })).status, 409);
  release();
  await runner.idle();

  const del = await app.request("/api/courses/fsm-basics", { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), { id: "fsm-basics", title: "FSM basics" });
  assert.deepEqual(await (await app.request("/api/courses")).json(), []);
  assert.equal((await app.request("/api/courses/fsm-basics")).status, 404);
  const deleted = (await (await app.request("/api/courses/deleted")).json()) as { id: string; title: string }[];
  assert.deepEqual(
    deleted.map((d) => [d.id, d.title]),
    [["fsm-basics", "FSM basics"]],
  );

  assert.equal((await app.request("/api/courses/fsm-basics/restore", { method: "POST" })).status, 200);
  const back = (await (await app.request("/api/courses/fsm-basics")).json()) as { progress: Record<string, string> };
  assert.deepEqual(back.progress, { s01: "done" }, "my progress came back with it");
  assert.equal((await app.request("/api/courses/fsm-basics/restore", { method: "POST" })).status, 404);
  assert.equal((await app.request("/api/courses/nope", { method: "DELETE" })).status, 404);
});

test("deleting for good works only from the trash, and takes my progress and its jobs with it", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-purge-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(":memory:");
  const store = new CourseStore(join(dir, "courses"));
  const course = {
    schemaVersion: 1 as const,
    id: "fsm-basics",
    title: "FSM basics",
    source: "goal" as const,
    steps: [{ id: "s01", title: "States", outcome: "Draw one.", minutes: 20 }],
  };
  store.write(course, { author: "me", message: "test" });
  const runner = new JobRunner(db);
  runner.register({ kind: "course.videos", stages: [{ name: "pick", run: async () => "ok" }] });
  runner.register({ kind: "course.practice", stages: [{ name: "write", run: async () => "ok" }] });
  const app = createApp({ runner, store, db });
  await app.request("/api/courses/fsm-basics/steps/s01/progress", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ status: "done" }),
  });
  await app.request("/api/courses/fsm-basics/approve", { method: "POST" });
  await runner.idle();

  // A live course can't be erased; it goes to Deleted first.
  assert.equal((await app.request("/api/courses/deleted/fsm-basics", { method: "DELETE" })).status, 404);
  assert.equal((await app.request("/api/courses/fsm-basics", { method: "DELETE" })).status, 200);
  const purge = await app.request("/api/courses/deleted/fsm-basics", { method: "DELETE" });
  assert.equal(purge.status, 200);
  assert.deepEqual(await purge.json(), { id: "fsm-basics", title: "FSM basics" });
  assert.deepEqual(await (await app.request("/api/courses/deleted")).json(), []);
  assert.equal((await app.request("/api/courses/fsm-basics/restore", { method: "POST" })).status, 404);
  assert.equal(store.taken("fsm-basics"), false, "the id is free again");
  assert.deepEqual(await (await app.request("/api/jobs?courseId=fsm-basics")).json(), [], "its jobs went too");

  // A new course under the same id starts clean, not with the old progress.
  store.write(course, { author: "me", message: "again" });
  const fresh = (await (await app.request("/api/courses/fsm-basics")).json()) as { progress: Record<string, string> };
  assert.deepEqual(fresh.progress, {});
  assert.equal((await app.request("/api/courses/deleted/nope", { method: "DELETE" })).status, 404);
  assert.equal((await app.request("/api/courses/deleted/..", { method: "DELETE" })).status, 404);
});
