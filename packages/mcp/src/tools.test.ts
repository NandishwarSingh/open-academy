import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SegmentIndex, TranscriptStore, VideoSearch } from "@open-academy/engine";
import { CourseStore } from "@open-academy/store";
import { createTools } from "./tools.ts";

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "oa-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secret = `sk-or-v1-${"ab".repeat(20)}`;
  const tools = createTools({
    store: new CourseStore(join(dir, "courses")),
    transcripts: new TranscriptStore({
      dir: join(dir, "t"),
      tokens: ["tok"],
      runActor: async () => ({
        status: 201,
        items: [
          {
            id: "XI0K-HAxbO0",
            language: "English",
            transcript: [{ text: "blocking updates in order", startMs: "0", endMs: "4000" }],
          },
        ],
      }),
    }),
    index: new SegmentIndex({ file: join(dir, "i.db"), dims: 2, embed: async (xs) => xs.map(() => [1, 0]) }),
    search: new VideoSearch({
      dir: join(dir, "s"),
      minGapMs: 0,
      run: async () => `{"id":"XI0K-HAxbO0","title":"t","channel":"c","duration":200}`,
    }),
    redact: (s) => s.split(secret).join("[redacted]"),
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const tool = tools.find((x) => x.name === name);
    assert.ok(tool, name);
    const r = await tool.handler(args);
    return { error: !!r.isError, text: r.content[0]?.text ?? "", json: () => JSON.parse(r.content[0]?.text ?? "null") };
  };
  return { call, secret, tools };
}

const course = (steps: unknown[]) => ({
  schemaVersion: 1,
  id: "fsm-basics",
  title: "FSM basics",
  source: "goal",
  steps,
});
const step = (id: string, prereqs: string[] = []) => ({
  id,
  title: `Step ${id}`,
  outcome: "Explain it.",
  minutes: 20,
  prereqs,
});

test("write_course refuses a broken course with the problems to fix, and saves a good one", async (t) => {
  const { call } = setup(t);
  const bad = await call("write_course", {
    course: course([step("s01", ["s02"]), step("s02", ["s01"])]),
    message: "first try",
  });
  assert.ok(bad.error);
  assert.match(bad.text, /Not saved[\s\S]*prerequisite cycle: s01 -> s02 -> s01/);
  const good = await call("write_course", {
    course: course([step("s01"), step("s02", ["s01"])]),
    message: "first draft",
  });
  assert.deepEqual(good.json(), { saved: "fsm-basics", version: 1, steps: 2 });
  assert.deepEqual((await call("list_courses")).json(), [
    { id: "fsm-basics", title: "FSM basics", version: 1, steps: 2 },
  ]);
});

test("read, history, undo and restore", async (t) => {
  const { call } = setup(t);
  await call("write_course", { course: course([step("s01")]), message: "one step" });
  await call("write_course", { course: course([step("s01"), step("s02", ["s01"])]), message: "two steps" });
  assert.equal((await call("read_course", { courseId: "fsm-basics" })).json().steps.length, 2);
  assert.equal((await call("read_course", { courseId: "fsm-basics", version: 1 })).json().steps.length, 1);
  assert.deepEqual(
    (await call("course_history", { courseId: "fsm-basics" })).json().map((v: { author: string }) => v.author),
    ["agent:mcp", "agent:mcp"],
  );
  assert.deepEqual((await call("undo_course", { courseId: "fsm-basics" })).json(), {
    courseId: "fsm-basics",
    version: 1,
  });
  assert.ok((await call("undo_course", { courseId: "fsm-basics" })).error, "nothing before version 1");
  assert.deepEqual((await call("restore_course", { courseId: "fsm-basics", version: 2 })).json(), {
    courseId: "fsm-basics",
    version: 3,
  });
  assert.ok((await call("read_course", { courseId: "Not A Valid Id" })).error);
});

test("videos: search, transcripts with timestamps, then search inside them", async (t) => {
  const { call } = setup(t);
  assert.equal((await call("search_videos", { query: "verilog blocking", limit: 5 })).json()[0].id, "XI0K-HAxbO0");
  const [tr] = (await call("get_transcripts", { videoIds: ["XI0K-HAxbO0"] })).json();
  assert.equal(tr.english, true);
  assert.match(tr.transcript, /^\[0:00\] blocking updates in order/);
  const [hit] = (await call("search_transcripts", { query: "blocking", k: 3 })).json();
  assert.equal(hit.videoId, "XI0K-HAxbO0");
});

test("a long transcript says where it stopped, and reading can go on from there", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-mcp-long-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const long = Array.from({ length: 400 }, (_, i) => ({
    text: `line ${i} about state machines and their outputs`,
    startMs: String(i * 5000),
    endMs: String(i * 5000 + 5000),
  }));
  const tools = createTools({
    store: new CourseStore(join(dir, "c")),
    transcripts: new TranscriptStore({
      dir: join(dir, "t"),
      tokens: ["x"],
      runActor: async () => ({ status: 201, items: [{ id: "LongVideo01", language: "English", transcript: long }] }),
    }),
    index: new SegmentIndex({ file: join(dir, "i.db"), dims: 2, embed: async (xs) => xs.map(() => [1, 0]) }),
    search: new VideoSearch({ dir: join(dir, "s"), minGapMs: 0, run: async () => "" }),
    redact: (x) => x,
  });
  const get = tools.find((x) => x.name === "get_transcripts");
  const first = JSON.parse((await get?.handler({ videoIds: ["LongVideo01"] }))?.content[0]?.text ?? "")[0];
  assert.ok(first.continuesAt > 0);
  assert.ok(first.transcript.length < 6200);
  const next = JSON.parse(
    (await get?.handler({ videoIds: ["LongVideo01"], from: first.continuesAt }))?.content[0]?.text ?? "",
  )[0];
  assert.match(next.transcript, new RegExp(`^\\[${Math.floor(first.continuesAt / 60)}:`));
});

test("a key that ends up in an error is scrubbed from the result", async (t) => {
  const { call, secret } = setup(t);
  const r = await call("read_course", { courseId: `x-${secret}` });
  assert.ok(r.error);
  assert.ok(!r.text.includes(secret));
});

test("the real server over stdio lists the tools and writes a course", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-mcp-stdio-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--no-warnings=ExperimentalWarning", new URL("./server.ts", import.meta.url).pathname],
    env: { PATH: process.env.PATH ?? "", HOME: dir, OPEN_ACADEMY_DATA: join(dir, "data") },
  });
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(transport);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), [
    "course_history",
    "get_transcripts",
    "list_courses",
    "read_course",
    "restore_course",
    "search_transcripts",
    "search_videos",
    "undo_course",
    "write_course",
  ]);
  const r = await client.callTool({
    name: "write_course",
    arguments: { course: course([step("s01")]), message: "over stdio" },
  });
  assert.equal(r.isError, undefined);
  assert.match(JSON.stringify(r.content), /"version\\": 1/);
});
