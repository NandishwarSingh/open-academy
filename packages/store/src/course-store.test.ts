import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CourseInput } from "@open-academy/schema";
import { CourseStore } from "./course-store.ts";

const step = (id: string, prereqs: string[] = []) => ({
  id,
  title: `Step ${id}`,
  outcome: `Can do ${id}`,
  minutes: 30,
  prereqs,
});
const course = (...ids: string[]): CourseInput => ({
  schemaVersion: 1,
  id: "verilog-basics",
  title: "Verilog basics",
  source: "goal",
  steps: ids.map((id, i) => step(id, i ? [ids[i - 1] as string] : [])),
});
const titles = (c: { steps: { id: string }[] } | null) => c?.steps.map((s) => s.id).join(",");

function store(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "oa-store-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new CourseStore(dir);
}

test("write, read, history", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "agent:architect", message: "first draft" });
  s.write(course("s01", "s02"), { author: "me", message: "add s02" });
  assert.equal(titles(s.read("verilog-basics")), "s01,s02");
  assert.deepEqual(
    s.history("verilog-basics").map((v) => [v.n, v.parent, v.author, v.steps]),
    [
      [1, 0, "agent:architect", 1],
      [2, 1, "me", 2],
    ],
  );
  assert.deepEqual(s.list(), ["verilog-basics"]);
});

test("undo and redo walk the history and stop at the ends", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "me", message: "1" });
  s.write(course("s01", "s02"), { author: "me", message: "2" });
  s.write(course("s01", "s02", "s03"), { author: "me", message: "3" });
  assert.equal(titles(s.undo("verilog-basics")), "s01,s02");
  assert.equal(titles(s.undo("verilog-basics")), "s01");
  assert.equal(s.undo("verilog-basics"), null);
  assert.equal(titles(s.redo("verilog-basics")), "s01,s02");
  assert.equal(titles(s.redo("verilog-basics")), "s01,s02,s03");
  assert.equal(s.redo("verilog-basics"), null);
  assert.equal(titles(s.read("verilog-basics")), "s01,s02,s03");
});

test("a write after undo clears redo but keeps the undone version in history", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "me", message: "1" });
  s.write(course("s01", "s02"), { author: "me", message: "2" });
  s.undo("verilog-basics");
  const v3 = s.write(course("s01", "s09"), { author: "me", message: "branch" });
  assert.equal(v3.parent, 1);
  assert.equal(s.redo("verilog-basics"), null);
  assert.equal(titles(s.version("verilog-basics", 2)), "s01,s02");
  // Undo from the branch goes to its parent, not to the abandoned version 2.
  assert.equal(titles(s.undo("verilog-basics")), "s01");
});

test("restore version N adds a new version with N's content", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "me", message: "1" });
  s.write(course("s01", "s02"), { author: "me", message: "2" });
  s.write(course("s01", "s02", "s03"), { author: "me", message: "3" });
  const v = s.restore("verilog-basics", 1);
  assert.equal(v.n, 4);
  assert.equal(v.message, "restore version 1");
  assert.equal(titles(s.read("verilog-basics")), "s01");
  assert.equal(titles(s.undo("verilog-basics")), "s01,s02,s03");
  assert.equal(s.history("verilog-basics").length, 4);
});

test("an invalid course is refused and nothing changes", (t) => {
  const s = store(t);
  s.write(course("s01", "s02"), { author: "me", message: "ok" });
  const cyclic = course("s01", "s02");
  (cyclic.steps[0] as { prereqs: string[] }).prereqs = ["s02"];
  assert.throws(() => s.write(cyclic, { author: "agent:architect", message: "bad" }), /prerequisite cycle/);
  const dangling = course("s01");
  (dangling.steps[0] as { prereqs: string[] }).prereqs = ["s07"];
  assert.throws(() => s.write(dangling, { author: "me", message: "bad" }), /isn't in the course/);
  assert.equal(s.history("verilog-basics").length, 1);
  assert.equal(s.head("verilog-basics"), 1);
});

test("state survives a new store on the same folder, and stray temp files are ignored", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "me", message: "1" });
  s.write(course("s01", "s02"), { author: "me", message: "2" });
  s.undo("verilog-basics");
  // A crash between writing a temp file and renaming it leaves a .tmp behind.
  writeFileSync(join(s.root, "verilog-basics", "head.json.dead.tmp"), "{garbage");
  const again = new CourseStore(s.root);
  assert.equal(titles(again.read("verilog-basics")), "s01");
  assert.equal(titles(again.redo("verilog-basics")), "s01,s02");
  assert.ok(readdirSync(join(s.root, "verilog-basics", "versions")).every((f) => f.endsWith(".json.gz")));
});

test("20 edits then 20 undos give back the original", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "agent:architect", message: "draft" });
  const ids = ["s01"];
  for (let i = 2; i <= 21; i++) {
    ids.push(`s${String(i).padStart(2, "0")}`);
    s.write(course(...ids), { author: "me", message: `edit ${i}` });
  }
  for (let i = 0; i < 20; i++) assert.ok(s.undo("verilog-basics"));
  assert.equal(titles(s.read("verilog-basics")), "s01");
  assert.equal(s.undo("verilog-basics"), null);
});

test("a deleted course goes to the trash whole and comes back as it was", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "agent:architect", message: "first draft" });
  s.write(course("s01", "s02"), { author: "me", message: "add s02" });
  s.trash("verilog-basics");
  assert.deepEqual(s.list(), []);
  assert.equal(s.exists("verilog-basics"), false);
  assert.equal(s.taken("verilog-basics"), true, "its id stays taken while it's in the trash");
  assert.deepEqual(
    s.deleted().map((d) => [d.id, d.title]),
    [["verilog-basics", "Verilog basics"]],
  );
  assert.throws(() => s.trash("verilog-basics"), /no course/);
  s.untrash("verilog-basics");
  assert.deepEqual(s.list(), ["verilog-basics"]);
  assert.equal(titles(s.read("verilog-basics")), "s01,s02");
  assert.equal(s.history("verilog-basics").length, 2, "every version came back");
  assert.deepEqual(s.deleted(), []);
  assert.throws(() => s.untrash("verilog-basics"), /no deleted course/);
});

test("only a course in the trash can be erased, and then its id is free", (t) => {
  const s = store(t);
  s.write(course("s01"), { author: "me", message: "v1" });
  assert.throws(() => s.purge("verilog-basics"), /no deleted course/);
  assert.deepEqual(s.list(), ["verilog-basics"], "a live course is never erased");
  s.trash("verilog-basics");
  s.purge("verilog-basics");
  assert.deepEqual(s.deleted(), []);
  assert.equal(s.taken("verilog-basics"), false);
  assert.throws(() => s.untrash("verilog-basics"), /no deleted course/);
  assert.throws(() => s.purge("../escape"));
});
