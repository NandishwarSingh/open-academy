// Spike A4: English captions for a whole course, paced and cached.
//   node fetch.mjs [--concurrency 1] [--gap 3000] [--per-step 3]
//   node fetch.mjs --source apify [--actor scrape-creators|supreme_coder]
//     transcripts through an Apify actor, so no caption request leaves this Mac.
//     scrape-creators (default) was the reliable one; supreme_coder knows human
//     from generated tracks but its proxies were failing with 502s on 2026-11-29.
// For every step: a YouTube search (cached), the first 3 results between 4 and
// 60 minutes, the video's caption track list, then one English track (human
// if there is one, else speech recognition) parsed into timed segments.
// Transcripts land in cache/, keyed by query or video id, so a rerun makes no
// network calls. 429s are counted and waited out.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: { concurrency: { type: "string", default: "1" }, "per-step": { type: "string", default: "3" }, gap: { type: "string", default: "3000" }, source: { type: "string", default: "youtube" }, actor: { type: "string", default: "scrape-creators" } } });
const concurrency = Number(args.concurrency);
// Pause between caption requests. Three at once got 429 within the first
// minute on 2026-11-28 and the block lifted about 60 s later, so the gap
// starts small and widens by 2 s after every 429.
let gapMs = Number(args.gap);
// Caption requests and the time spent waiting out 429s.
const perStep = Number(args["per-step"]);
const cache = join(here, "cache");
for (const d of ["search", "transcripts", "none"]) mkdirSync(join(cache, d), { recursive: true });

const stats = { searches: { hit: 0, miss: 0 }, captions: { hit: 0, miss: 0 }, captionRequests: 0, http429: 0, retries: 0, blockedMs: 0, fetchMs: [], log: [] };
const note = (e) => { stats.log.push({ t: Date.now(), ...e }); if (e.kind !== "ok") console.log(JSON.stringify(e)); };

function ytdlp(args) {
  return new Promise((resolve) => {
    execFile("yt-dlp", ["--no-warnings", ...args], { maxBuffer: 64 << 20, timeout: 120_000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (err.code ?? 1) : 0, stdout, stderr: String(stderr) });
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

async function search(q) {
  const file = join(cache, "search", `${key(q)}.json`);
  if (existsSync(file)) { stats.searches.hit++; return JSON.parse(readFileSync(file, "utf8")); }
  stats.searches.miss++;
  const r = await ytdlp(["--flat-playlist", "--dump-json", `ytsearch12:${q}`]);
  const rows = r.stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    .map((v) => ({ id: v.id, title: v.title, channel: v.channel, duration: v.duration }));
  writeFileSync(file, JSON.stringify({ q, rows }));
  return { q, rows };
}

// json3 events -> segments with word times where YouTube gives them.
function parseJson3(j) {
  const segments = [];
  for (const ev of j.events ?? []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s) => s.utf8 ?? "").join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const start = ev.tStartMs / 1000;
    const words = ev.segs.length > 1 ? ev.segs.filter((s) => (s.utf8 ?? "").trim()).map((s) => ({ w: s.utf8.trim(), t: (ev.tStartMs + (s.tOffsetMs ?? 0)) / 1000 })) : undefined;
    segments.push({ start, end: start + (ev.dDurationMs ?? 0) / 1000, text, ...(words ? { words } : {}) });
  }
  return segments;
}

// Which caption track to take, from the player response (no caption request
// yet). Human English first: its key can be "en", "en-US" or a named track like
// "en-j3PyPqV-e1s", which --sub-langs en silently skips in favour of speech
// recognition. Then the original-language recognition track "en-orig", then
// "en", which may be a machine translation when the video isn't in English.
function chooseTrack(info) {
  const manual = Object.keys(info.subtitles ?? {}).filter((k) => k === "en" || k.startsWith("en-"));
  const auto = Object.keys(info.automatic_captions ?? {});
  const pick = (k, kind) => ({ key: k, kind, url: (kind === "manual" ? info.subtitles : info.automatic_captions)[k].find((f) => f.ext === "json3")?.url });
  if (manual.length) return pick(manual.includes("en") ? "en" : manual[0], "manual");
  if (auto.includes("en-orig")) return pick("en-orig", "auto");
  if (auto.includes("en")) return pick("en", info.language && !info.language.startsWith("en") ? "auto-translated" : "auto");
  return null;
}

async function meta(video) {
  const r = await ytdlp(["--dump-json", "--skip-download", `https://www.youtube.com/watch?v=${video.id}`]);
  if (r.code !== 0) return { error: r.stderr.split("\n").find((l) => l.startsWith("ERROR")) ?? `exit ${r.code}` };
  const info = JSON.parse(r.stdout);
  return { track: chooseTrack(info), language: info.language };
}

async function captions(video) {
  const out = join(cache, "transcripts", `${video.id}.json`);
  const none = join(cache, "none", `${video.id}.json`);
  if (existsSync(out)) { stats.captions.hit++; return { id: video.id, status: "cached" }; }
  if (existsSync(none)) { stats.captions.hit++; return { id: video.id, status: "cached-none" }; }
  stats.captions.miss++;
  const t0 = Date.now();
  const m = video.meta;
  if (m.error || !m.track?.url) {
    const reason = m.error ?? "no English captions";
    writeFileSync(none, JSON.stringify({ id: video.id, reason }));
    note({ kind: "none", id: video.id, reason });
    return { id: video.id, status: "none", reason };
  }
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(m.track.url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" } });
    stats.captionRequests++;
    if (res.status === 429) {
      stats.http429++; stats.retries++;
      const wait = Math.min(60_000 * 2 ** attempt, 300_000);
      gapMs += 2000;
      note({ kind: "429", id: video.id, attempt, waitMs: wait, gapMs });
      stats.blockedMs += wait;
      await sleep(wait);
      continue;
    }
    if (!res.ok) {
      const reason = `caption HTTP ${res.status}`;
      writeFileSync(none, JSON.stringify({ id: video.id, reason }));
      note({ kind: "none", id: video.id, reason });
      await sleep(gapMs);
      return { id: video.id, status: "none", reason };
    }
    const raw = await res.json();
    const segments = parseJson3(raw);
    writeFileSync(out, JSON.stringify({ id: video.id, title: video.title, channel: video.channel, duration: video.duration, lang: m.track.key, kind: m.track.kind, segments }));
    stats.fetchMs.push(Date.now() - t0);
    note({ kind: "ok", id: video.id, track: m.track.key, trackKind: m.track.kind, segments: segments.length });
    await sleep(gapMs);
    return { id: video.id, status: "fetched", kind: m.track.kind, segments: segments.length };
  }
  note({ kind: "gave-up", id: video.id });
  return { id: video.id, status: "gave-up" };
}

// ---- Apify -------------------------------------------------------------
// APIFY_TOKEN from the environment or ~/.config/open-academy/env; never printed.
function apifyToken() {
  if (process.env.APIFY_TOKEN) return process.env.APIFY_TOKEN;
  const file = join(homedir(), ".config/open-academy/env");
  const line = existsSync(file) && readFileSync(file, "utf8").split("\n").find((l) => l.startsWith("APIFY_TOKEN="));
  if (!line) throw new Error("set APIFY_TOKEN, or put it in ~/.config/open-academy/env");
  return line.slice("APIFY_TOKEN=".length).trim();
}
const entities = (t) => t.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

// One actor run for every video still missing; each result is written to the cache like fetch.mjs's own.
async function viaApify(videos) {
  const token = apifyToken();
  const api = (path, init) => fetch(`https://api.apify.com/v2/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const need = videos.filter((v) => !existsSync(join(cache, "transcripts", `${v.id}.json`)) && !existsSync(join(cache, "none", `${v.id}.json`)));
  stats.captions.hit += videos.length - need.length;
  stats.captions.miss += need.length;
  const cachedStatus = (v) => existsSync(join(cache, "none", `${v.id}.json`)) ? "cached-none" : "cached";
  if (!need.length) return { results: videos.map((v) => ({ id: v.id, status: cachedStatus(v) })), run: null };
  const urls = need.map((v) => `https://www.youtube.com/watch?v=${v.id}`);
  const actor = args.actor === "supreme_coder"
    ? { id: "supreme_coder~youtube-transcript-scraper", input: { urls: urls.map((url) => ({ url })), outputFormat: "json" } }
    : { id: "scrape-creators~best-youtube-transcripts-scraper", input: { videoUrls: urls } };
  let run = (await (await api(`acts/${actor.id}/runs?timeout=900&memory=1024`, { method: "POST", body: JSON.stringify(actor.input) })).json()).data;
  while (!["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"].includes(run.status)) {
    await sleep(5000);
    run = (await (await api(`actor-runs/${run.id}`)).json()).data;
  }
  const items = await (await api(`datasets/${run.defaultDatasetId}/items?clean=true`)).json();
  await sleep(8000); // per-result charges land a few seconds after the run
  run = (await (await api(`actor-runs/${run.id}`)).json()).data;
  const byId = new Map(items.map((it) => [it.id ?? (it.videoUrl ?? it.inputUrl ?? "").match(/[\w-]{11}$/)?.[0], it]));
  const results = videos.map((v) => {
    if (!need.includes(v)) return { id: v.id, status: cachedStatus(v) };
    const it = byId.get(v.id);
    // Both actors return the video's own track, so its language is the spoken language.
    const lang = it?.languageCode ?? it?.language ?? "";
    const english = /^en|^english/i.test(lang);
    if (!it?.transcript?.length || !english) {
      const reason = !it ? "no result" : it.error ? `actor error: ${String(it.error).slice(0, 60)}` : !it.transcript?.length ? "no transcript" : `spoken language ${lang}`;
      writeFileSync(join(cache, "none", `${v.id}.json`), JSON.stringify({ id: v.id, reason }));
      note({ kind: "none", id: v.id, reason });
      return { id: v.id, status: "none", reason };
    }
    const kind = it.isGenerated === undefined || it.isGenerated === null ? "unknown" : it.isGenerated ? "auto" : "manual";
    const segments = it.transcript.map((x) => x.startMs !== undefined
      ? { start: Number(x.startMs) / 1000, end: Number(x.endMs) / 1000, text: entities(x.text).replace(/\s+/g, " ").trim() }
      : { start: x.start, end: x.start + x.duration, text: entities(x.text).replace(/\s+/g, " ").trim() }).filter((x) => x.text);
    writeFileSync(join(cache, "transcripts", `${v.id}.json`), JSON.stringify({ id: v.id, title: v.title, channel: v.channel, duration: v.duration, lang: it.languageCode, kind, source: "apify", segments }));
    return { id: v.id, status: "fetched", kind, segments: segments.length };
  });
  return { results, run: { actor: actor.id, status: run.status, runSecs: run.stats?.runTimeSecs, costUSD: run.usageTotalUsd, charged: run.chargedEventCounts } };
}

async function pool(items, n, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i], i); }
  }));
  return results;
}

const started = Date.now();
const steps = JSON.parse(readFileSync(join(here, "steps.json"), "utf8"));
const queries = [...steps.cloud, ...steps.verilog];
const seen = new Set();
const picks = [];
for (const q of queries) {
  const { rows } = await search(q);
  const chosen = rows.filter((v) => v.duration >= 240 && v.duration <= 3600 && !seen.has(v.id)).slice(0, perStep);
  for (const v of chosen) { seen.add(v.id); picks.push({ step: q, ...v }); }
}
const searchMs = Date.now() - started;
console.log(`${queries.length} steps, ${picks.length} videos picked in ${(searchMs / 1000).toFixed(1)} s`);

let results, apifyRun = null, metaMs = 0;
if (args.source === "apify") {
  ({ results, run: apifyRun } = await viaApify(picks));
} else {
  // Track lists come from the player response, which wasn't rate limited at
  // first, so those run three at a time; the caption requests themselves run
  // one at a time with a gap.
  const metaStart = Date.now();
  const need = picks.filter((v) => !existsSync(join(cache, "transcripts", `${v.id}.json`)) && !existsSync(join(cache, "none", `${v.id}.json`)));
  await pool(need, 3, async (v) => { v.meta = await meta(v); });
  metaMs = Date.now() - metaStart;
  console.log(`track lists for ${need.length} videos in ${(metaMs / 1000).toFixed(1)} s`);
  results = await pool(picks, concurrency, (v) => captions(v));
}
const wallMs = Date.now() - started;
const by = (s) => results.filter((r) => r.status === s).length;
const sorted = [...stats.fetchMs].sort((a, b) => a - b);
const pct = (p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
const segCount = readdirSync(join(cache, "transcripts")).reduce((n, f) => n + JSON.parse(readFileSync(join(cache, "transcripts", f), "utf8")).segments.length, 0);
const report = {
  at: new Date().toISOString(), source: args.source, apifyRun, concurrency, startGapMs: Number(args.gap), endGapMs: gapMs, steps: queries.length, videos: picks.length,
  withTranscript: by("fetched") + by("cached"), fetched: by("fetched"), cached: by("cached"), none: by("none") + by("cached-none"), gaveUp: by("gave-up"),
  searches: stats.searches, captionCalls: stats.captions, captionRequests: stats.captionRequests, http429: stats.http429, retries: stats.retries, blockedMs: stats.blockedMs,
  kinds: Object.fromEntries(["manual", "auto", "auto-translated", "unknown"].map((k) => [k, results.filter((r) => r.kind === k).length])),
  fetchMs: { p50: pct(0.5), p95: pct(0.95) }, searchMs, metaMs, wallMs, segmentsInCache: segCount,
  noCaptions: results.filter((r) => r.status === "none").map((r) => ({ id: r.id, reason: r.reason })),
};
writeFileSync(join(here, `report-${Date.now()}.json`), JSON.stringify({ ...report, log: stats.log }, null, 2));
console.log(JSON.stringify(report, null, 2));
