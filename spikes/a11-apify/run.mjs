// Spike A11: YouTube transcripts through Apify actors, so the requests come
// from Apify's proxies instead of this Mac.
//   node run.mjs <actor> <videoId>...      actor: scrape-creators | supreme_coder
// Token: APIFY_TOKEN, or the file named by APIFY_TOKEN_FILE (never printed).
// Raw output goes to work/ (git-ignored): it's YouTube's text, not ours.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [which, ...ids] = process.argv.slice(2);
const token = process.env.APIFY_TOKEN ?? readFileSync(process.env.APIFY_TOKEN_FILE, "utf8").trim();
const actors = {
  "scrape-creators": { id: "scrape-creators~best-youtube-transcripts-scraper", input: (urls) => ({ videoUrls: urls }) },
  supreme_coder: { id: "supreme_coder~youtube-transcript-scraper", input: (urls) => ({ urls: urls.map((url) => ({ url })), outputFormat: "json" }) },
};
const actor = actors[which];
const urls = ids.map((id) => `https://www.youtube.com/watch?v=${id}`);
const api = (path, init) => fetch(`https://api.apify.com/v2/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });

const t0 = Date.now();
const start = await (await api(`acts/${actor.id}/runs?timeout=300&memory=1024`, { method: "POST", body: JSON.stringify(actor.input(urls)) })).json();
let run = start.data;
while (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(run.status)) {
  await new Promise((r) => setTimeout(r, 3000));
  run = (await (await api(`actor-runs/${run.id}`)).json()).data;
}
const items = await (await api(`datasets/${run.defaultDatasetId}/items?clean=true`)).json();
// Per-result charges land a few seconds after the run ends.
await new Promise((r) => setTimeout(r, 8000));
run = (await (await api(`actor-runs/${run.id}`)).json()).data;
mkdirSync(join(here, "work"), { recursive: true });
writeFileSync(join(here, "work", `${which}.json`), JSON.stringify(items, null, 2));
console.log(JSON.stringify({
  actor: actor.id, status: run.status, wallMs: Date.now() - t0, runSecs: run.stats?.runTimeSecs,
  costUSD: run.usageTotalUsd, chargedEvents: run.chargedEventCounts, items: items.length,
  fields: items[0] ? Object.keys(items[0]) : [],
}, null, 2));
