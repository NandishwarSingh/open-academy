// Check K4 in real Chrome: mark a step "my professor stressed this" from its page
// and see it move to the top of Next up on the course page, with the reason.
//   node scripts/priority-check.mjs <base url> <course id> [--out dir]
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string", default: "priority-check" } },
});
const [base, courseId] = positionals;
const chrome =
  process.env.CHROME_PATH ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");
mkdirSync(values.out, { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 900 });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const nextUp = () =>
  page.$$eval("section[aria-labelledby=next-up] .oa-step", (rows) =>
    rows.map((r) => ({
      id: r.querySelector(".oa-step-id")?.textContent,
      why: r.querySelector(".oa-step-why")?.textContent ?? "",
    })),
  );

await page.goto(`${base}/courses/${courseId}`, { waitUntil: "networkidle0" });
const before = await nextUp();
await page.screenshot({ path: join(values.out, "1-before.png") });
const target = before.at(-1);
await page.goto(`${base}/courses/${courseId}/steps/${target.id}`, { waitUntil: "networkidle0" });
await page.click("button::-p-text(Mark as stressed by my professor)");
await page.waitForSelector("button[aria-pressed=true]");
await page.screenshot({ path: join(values.out, "2-marked.png") });
await page.goto(`${base}/courses/${courseId}`, { waitUntil: "networkidle0" });
const after = await nextUp();
await page.screenshot({ path: join(values.out, "3-after.png") });
// Put it back as it was.
await page.goto(`${base}/courses/${courseId}/steps/${target.id}`, { waitUntil: "networkidle0" });
await page.click("button[aria-pressed=true]");
await page.waitForSelector("button[aria-pressed=false]");
await browser.close();
const ok =
  after[0]?.id === target.id && /professor stressed/.test(after[0]?.why ?? "") && before.length === after.length;
console.log(
  JSON.stringify(
    {
      marked: target.id,
      before: before.map((r) => r.id),
      after: after.map((r) => r.id),
      topReason: after[0]?.why,
      consoleErrors: errors.length,
      ok,
    },
    null,
    1,
  ),
);
process.exit(ok && !errors.length ? 0 : 1);
