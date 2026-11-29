// G2 in real Chrome: the step plays its video, my notes, hint and answers save,
// and marking a step done moves on and shows on the course page.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { serve } from "@hono/node-server";
import { openDatabase } from "@open-academy/db";
import { JobRunner } from "@open-academy/engine";
import { createApp } from "@open-academy/server";
import { CourseStore } from "@open-academy/store";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

const chrome =
  process.env.CHROME_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");
const why = "because of how the clock edge works";
let dir: string;
let base: string;
let browser: Browser;
let close: () => void;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "oa-player-"));
  const db = openDatabase(join(dir, "db.sqlite"));
  const store = new CourseStore(join(dir, "courses"));
  store.write(
    {
      schemaVersion: 1,
      id: "verilog-basics",
      title: "Verilog basics",
      source: "goal",
      steps: [
        {
          id: "s01",
          title: "Blocking vs non-blocking",
          outcome: "Explain why clocked blocks use <=.",
          minutes: 30,
          difficulty: 3,
          video: {
            videoId: "XI0K-HAxbO0",
            title: "Blocking vs Non-Blocking Assignments",
            channel: "C",
            durationSec: 224,
            language: "English",
            depth: 4,
            covers: [],
            note: "Shows a shift register both ways.",
          },
          questions: [
            {
              id: "s01q1",
              kind: "mcq",
              prompt: "Which assignment belongs in a clocked always block?",
              at: 95,
              options: [
                { text: "<=", correct: true, why },
                { text: "=", correct: false, why },
                { text: "assign", correct: false, why },
              ],
            },
          ],
        },
        {
          id: "s02",
          title: "Counters",
          outcome: "Write a 4-bit counter.",
          minutes: 30,
          difficulty: 2,
          prereqs: ["s01"],
        },
      ],
    },
    { author: "me", message: "fixture" },
  );
  // The app only lets its own origin in, and the port is only known once it listens.
  let app: ReturnType<typeof createApp> | undefined;
  const server = serve({
    fetch: (req) => (app as ReturnType<typeof createApp>).fetch(req),
    hostname: "127.0.0.1",
    port: 0,
  });
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  app = createApp({
    runner: new JobRunner(db),
    store,
    db,
    webRoot: join(import.meta.dirname, "..", "dist"),
    access: { hosts: [base.slice(7)], origins: [base] },
  });
  close = () => server.close();
  browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
});

after(async () => {
  await browser?.close();
  close?.();
  rmSync(dir, { recursive: true, force: true });
});

async function open(path: string): Promise<{ page: Page; errors: string[] }> {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    // The YouTube embed logs its own noise; only the app's errors count.
    if (m.type() === "error" && !m.location().url?.includes("youtube")) errors.push(m.text());
  });
  await page.goto(`${base}${path}`, { waitUntil: "networkidle2" });
  return { page, errors };
}

test("the step plays its video, and notes, hint and answers save", async () => {
  const { page, errors } = await open("/courses/verilog-basics/steps/s01");
  const src = await page.$eval("iframe", (f) => f.getAttribute("src") ?? "");
  assert.match(src, /^https:\/\/www\.youtube-nocookie\.com\/embed\/XI0K-HAxbO0/);

  const [notes, hint] = await page.$$("textarea");
  await notes?.type("Non-blocking updates together at the edge.");
  await hint?.type("Comes in every CAT");
  await page.waitForFunction(() => document.body.textContent.split("Saved").length - 1 >= 1, { timeout: 10000 });
  await page.waitForFunction(
    () => !document.body.textContent.includes("Not saved yet") && !document.body.textContent.includes("Saving"),
    {
      timeout: 10000,
    },
  );

  await page.click("[data-question=s01q1] label::-p-text(<=)");
  await page.click("[data-question=s01q1] button::-p-text(Check)");
  await page.waitForSelector("[data-question=s01q1].msui-mint");
  assert.match(await page.$eval("[data-question=s01q1]", (e) => e.textContent ?? ""), /Right\./);

  // "Watch where it's taught" starts the video at the question's second.
  await page.click("button::-p-text(Watch where it's taught)");
  await page.waitForFunction(() => document.querySelector("iframe")?.getAttribute("src")?.includes("start=95"));

  // All of it is still there after a reload.
  await page.reload({ waitUntil: "networkidle2" });
  const values = await page.$$eval("textarea", (els) => els.map((e) => (e as HTMLTextAreaElement).value));
  assert.deepEqual(values.slice(0, 2), ["Non-blocking updates together at the edge.", "Comes in every CAT"]);
  assert.ok(await page.$("[data-question=s01q1].msui-mint"), "the checked answer is kept");
  assert.deepEqual(errors, []);
  await page.close();
});

test("marking a step done moves to the next step and shows on the course page", async () => {
  const { page, errors } = await open("/courses/verilog-basics/steps/s01");
  await page.click("button::-p-text(Mark done)");
  await page.waitForFunction(() => location.pathname.endsWith("/steps/s02"));
  await page.goto(`${base}/courses/verilog-basics`, { waitUntil: "networkidle2" });
  assert.match(await page.$eval(".oa-head", (e) => e.textContent ?? ""), /1 done/);
  const nextUp = await page.$$eval("section[aria-labelledby=next-up] .oa-step-id", (els) =>
    els.map((e) => e.textContent),
  );
  assert.deepEqual(nextUp, ["s02"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("deleting a course offers Undo, keeps it under Deleted, and Restore brings it back", async () => {
  const { page, errors } = await open("/courses/verilog-basics");
  await page.click("button::-p-text(Delete course)");
  await page.waitForFunction(() => location.pathname === "/");
  await page.waitForSelector("button::-p-text(Undo)");
  await page.waitForSelector("section[aria-labelledby=deleted]");
  const rows = await page.$$eval(".oa-row-title", (els) => els.map((e) => e.textContent));
  assert.deepEqual(rows, ["Verilog basics"], "it's only under Deleted now");

  // Undo from the toast opens the course again, with its progress.
  await page.click("button::-p-text(Undo)");
  await page.waitForFunction(() => location.pathname === "/courses/verilog-basics");
  await page.waitForSelector(".oa-head");
  assert.match(await page.$eval(".oa-head", (e) => e.textContent ?? ""), /1 done/);

  // Delete again, and restore from the list.
  await page.click("button::-p-text(Delete course)");
  await page.waitForSelector("section[aria-labelledby=deleted] button::-p-text(Restore)");
  await page.click("section[aria-labelledby=deleted] button::-p-text(Restore)");
  await page.waitForFunction(() => location.pathname === "/courses/verilog-basics");
  assert.deepEqual(errors, []);
  await page.close();
});

test("Delete permanently hides the course at once, Undo stops it, and otherwise it's erased", async () => {
  const { page, errors } = await open("/courses/verilog-basics");
  await page.click("button::-p-text(Delete course)");
  await page.waitForSelector("section[aria-labelledby=deleted] button::-p-text(Delete permanently)");

  // Undo inside the window: nothing is erased, the row comes back.
  await page.click("section[aria-labelledby=deleted] button::-p-text(Delete permanently)");
  await page.waitForFunction(() => !document.querySelector("section[aria-labelledby=deleted]"));
  // The Undo in this toast, not the one still showing from the first delete.
  await page.evaluate(() => {
    const toast = [...document.querySelectorAll(".hos-toast")].find((t) => t.textContent?.includes("permanently"));
    const undo = toast?.querySelector<HTMLButtonElement>(".hos-toast__action");
    if (!undo) throw new Error("no Undo on the Delete permanently toast");
    undo.click();
  });
  await page.waitForSelector("section[aria-labelledby=deleted] button::-p-text(Delete permanently)");

  // Let it run out: the course is erased, and stays gone after a reload.
  await page.click("section[aria-labelledby=deleted] button::-p-text(Delete permanently)");
  await page.waitForFunction(
    async () => ((await (await fetch("/api/courses/deleted")).json()) as unknown[]).length === 0,
    { timeout: 15000, polling: 500 },
  );
  await page.reload({ waitUntil: "networkidle2" });
  assert.equal(await page.$("section[aria-labelledby=deleted]"), null);
  assert.equal((await fetch(`${base}/api/courses/verilog-basics`)).status, 404);
  assert.deepEqual(errors, []);
  await page.close();
});
