// Opens the spike page in headless Chrome, clicks Run, and waits for the stream to end.
import puppeteer from "puppeteer-core";
const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await browser.newPage();
await page.goto("http://127.0.0.1:4810/");
await page.click("#go");
await page.waitForFunction(() => [...document.querySelectorAll("#log li")].some((li) => li.textContent.includes('"kind":"check"')), { timeout: 180000 });
const lines = await page.$$eval("#log li", (lis) => lis.map((li) => li.textContent));
console.log(lines.join("\n"));
await browser.close();
