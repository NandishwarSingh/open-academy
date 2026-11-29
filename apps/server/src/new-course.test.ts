import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { JobRunner } from "@open-academy/engine";
import { createApp } from "./app.ts";

function setup(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), "oa-new-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runner = new JobRunner(openDatabase(":memory:"));
  // The real job needs a model; here it only records its input.
  const seen: unknown[] = [];
  runner.register({
    kind: "course.build",
    stages: [
      {
        name: "intake",
        run: async (input) => {
          seen.push(input);
          return { courseId: "recorded" };
        },
      },
    ],
  });
  const uploads = join(dir, "uploads");
  return { app: createApp({ runner, uploadsDir: uploads }), runner, seen, uploads };
}
const post = (app: ReturnType<typeof createApp>, form: FormData) =>
  app.request("/api/courses", { method: "POST", body: form });
const pdf = (bytes: string, name = "Cloud Computing.pdf") => new File([bytes], name, { type: "application/pdf" });

test("a goal alone starts a build", async (t) => {
  const { app, runner, seen } = setup(t);
  const form = new FormData();
  form.append("goal", "Verilog on my FPGA");
  form.append("setup", "Mimas A7");
  const res = await post(app, form);
  assert.equal(res.status, 202);
  const { jobId } = (await res.json()) as { jobId: string };
  await runner.idle();
  assert.deepEqual(seen, [{ goal: "Verilog on my FPGA", setup: "Mimas A7" }]);
  assert.equal(runner.get(jobId)?.status, "done");
});

test("a PDF is checked, saved under a random name, and passed to the build", async (t) => {
  const { app, runner, seen, uploads } = setup(t);
  const form = new FormData();
  form.append("file", pdf("%PDF-1.7 the syllabus"));
  assert.equal((await post(app, form)).status, 202);
  await runner.idle();
  const input = seen[0] as { pdfPath: string; pdfName: string };
  assert.equal(input.pdfName, "Cloud Computing.pdf");
  assert.ok(input.pdfPath.startsWith(uploads) && existsSync(input.pdfPath));
  assert.match(readdirSync(uploads)[0] ?? "", /^[0-9a-f-]{36}\.pdf$/);
});

test("nothing, a file that isn't a PDF, and an oversized file are refused", async (t) => {
  const { app, seen } = setup(t);
  assert.equal((await post(app, new FormData())).status, 400);
  const fake = new FormData();
  fake.append("file", pdf("MZ not a pdf at all", "syllabus.pdf"));
  const r = await post(app, fake);
  assert.equal(r.status, 400);
  assert.match(((await r.json()) as { error: string }).error, /isn't a PDF/);
  const big = new FormData();
  big.append("file", pdf(`%PDF-${"x".repeat(11 * 1024 * 1024)}`));
  assert.equal((await post(app, big)).status, 413);
  assert.deepEqual(seen, []);
});

test("builds in progress are listed with a label, never their file path", async (t) => {
  const { app, runner } = setup(t);
  const form = new FormData();
  form.append("file", pdf("%PDF-1.7 x"));
  await post(app, form);
  await runner.idle();
  const jobs = (await (await app.request("/api/jobs?kind=course.build")).json()) as { label: string }[];
  assert.equal(jobs[0]?.label, "Cloud Computing.pdf");
  assert.ok(!JSON.stringify(jobs).includes("uploads"));
});
