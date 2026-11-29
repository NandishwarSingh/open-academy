// Make a course through the app in real Chrome, as I would: open New course,
// drop in a PDF and/or type a goal and setup, start it, watch the line saying
// what's running, and wait until the app lands on the finished course.
//   node scripts/new-course.mjs <base url> [--pdf file] [--goal "..."] [--setup "..."] [--out dir] [--timeout-min 20]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    pdf: { type: "string" },
    goal: { type: "string" },
    setup: { type: "string" },
    out: { type: "string", default: "new-course-check" },
    "timeout-min": { type: "string", default: "20" },
  },
});
const base = positionals[0] ?? "http://127.0.0.1:4800";
const chrome =
  process.env.CHROME_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");
mkdirSync(values.out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-first-run"] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
const t0 = Date.now();
const log = (msg) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s  ${msg}`);

await page.goto(`${base}/new`, { waitUntil: "networkidle0" });
if (values.pdf) await (await page.$("input[type=file]")).uploadFile(values.pdf);
const boxes = await page.$$("textarea");
if (values.goal) await boxes[0].type(values.goal);
if (values.setup) await boxes[1].type(values.setup);
await page.screenshot({ path: join(values.out, "1-form.png") });
await page.click("button:not([disabled])::-p-text(Start the course)");
await page.waitForFunction(() => location.pathname.startsWith("/builds/"), { timeout: 15000 });
log(`build page ${await page.evaluate(() => location.pathname)}`);

const lines = new Set();
const deadline = Date.now() + Number(values["timeout-min"]) * 60_000;
let shot = 2;
while (Date.now() < deadline) {
  const path = await page.evaluate(() => location.pathname);
  if (path.startsWith("/courses/")) break;
  const line = await page.evaluate(
    () =>
      document.querySelector(".oa-status-text")?.textContent ??
      document.querySelector("[role=alert]")?.textContent ??
      "",
  );
  if (line && !lines.has(line)) {
    lines.add(line);
    log(`status: ${line}`);
    if (shot < 6) await page.screenshot({ path: join(values.out, `${shot++}-building.png`) });
  }
  if (/The build stopped/.test(line)) break;
  await new Promise((r) => setTimeout(r, 2000));
}
const final = await page.evaluate(() => location.pathname);
await page.waitForNetworkIdle({ idleTime: 500, timeout: 10000 }).catch(() => {});
await page.screenshot({ path: join(values.out, "9-course.png"), fullPage: false });
log(`ended on ${final}`);
writeFileSync(
  join(values.out, "result.json"),
  JSON.stringify({ final, lines: [...lines], errors, seconds: Math.round((Date.now() - t0) / 1000) }, null, 2),
);
console.log(JSON.stringify({ final, statusLines: lines.size, consoleErrors: errors.length }));
await browser.close();
process.exit(final.startsWith("/courses/") && !errors.length ? 0 : 1);
