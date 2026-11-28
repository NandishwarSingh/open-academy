// Spike A6: transcript segments embedded through OpenRouter into sqlite-vec,
// then timed top-5 queries.
//   node embed.mjs [--limit 1000] [--model openai/text-embedding-3-small] [--dims 768]
// --dims 0 keeps the model's own size. Reads the transcripts A4 cached. The key
// comes from OPENROUTER_API_KEY or ~/.config/open-academy/env at runtime and is
// never printed or stored.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import * as vec from "sqlite-vec";

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: {
  limit: { type: "string", default: "1000" },
  model: { type: "string", default: "openai/text-embedding-3-small" },
  dims: { type: "string", default: "768" },
} });
const LIMIT = Number(args.limit);
const MODEL = args.model;
let DIMS = Number(args.dims); // 0 = the model's own size, read from the first vector
const WINDOW_S = 45;

function apiKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  const file = join(homedir(), ".config/open-academy/env");
  const line = existsSync(file) && readFileSync(file, "utf8").split("\n").find((l) => l.startsWith("OPENROUTER_API_KEY="));
  if (!line) throw new Error("set OPENROUTER_API_KEY, or put it in ~/.config/open-academy/env");
  return line.slice("OPENROUTER_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
}
const KEY = apiKey();

// Caption events are 2-5 s each; retrieval wants windows of about 45 s.
function windows(t) {
  const out = [];
  let cur = null;
  for (const s of t.segments) {
    if (!cur) cur = { video: t.id, start: s.start, end: s.end, parts: [] };
    cur.parts.push(s.text);
    cur.end = Math.max(cur.end, s.end);
    if (cur.end - cur.start >= WINDOW_S) { out.push({ ...cur, text: cur.parts.join(" ") }); cur = null; }
  }
  if (cur && cur.parts.length) out.push({ ...cur, text: cur.parts.join(" ") });
  return out.map(({ parts, ...w }) => w);
}

const tdir = join(here, "../a4-captions/cache/transcripts");
const transcripts = readdirSync(tdir).sort().map((f) => JSON.parse(readFileSync(join(tdir, f), "utf8")));
const all = transcripts.flatMap(windows);
// Take segments round-robin across videos so the 1,000 cover every video, not just the first few.
const byVideo = Object.values(Object.groupBy(all, (w) => w.video));
const segs = [];
for (let i = 0; segs.length < LIMIT && byVideo.some((v) => i < v.length); i++) for (const v of byVideo) if (i < v.length && segs.length < LIMIT) segs.push(v[i]);
console.log(`${transcripts.length} transcripts, ${all.length} windows of ~${WINDOW_S} s, embedding ${segs.length}`);

// Embedding cache, keyed by model, dims and text, so a rerun costs nothing.
const cacheFile = join(here, `work-embed-cache-${MODEL.replace(/\W+/g, "_")}.json`);
const cache = existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};
const ck = (text) => createHash("sha256").update(`${MODEL}|${DIMS}|${text}`).digest("hex");

const usage = { requests: 0, tokens: 0, costUSD: 0, ms: 0, cached: 0 };
async function embed(texts) {
  const t0 = Date.now();
  const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, input: texts, ...(DIMS ? { dimensions: DIMS } : {}) }),
  });
  if (!res.ok) throw new Error(`embeddings HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  usage.requests++;
  usage.ms += Date.now() - t0;
  usage.tokens += j.usage?.prompt_tokens ?? j.usage?.total_tokens ?? 0;
  usage.costUSD += j.usage?.cost ?? 0;
  return j.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

const vectors = new Array(segs.length);
const todo = [];
segs.forEach((s, i) => { const hit = cache[ck(s.text)]; if (hit) { vectors[i] = hit; usage.cached++; } else todo.push(i); });
const embedStart = Date.now();
for (let b = 0; b < todo.length; b += 100) {
  const idx = todo.slice(b, b + 100);
  const embs = await embed(idx.map((i) => segs[i].text));
  idx.forEach((i, k) => { vectors[i] = embs[k]; cache[ck(segs[i].text)] = embs[k]; });
}
const embedWallMs = Date.now() - embedStart;
DIMS ||= vectors[0].length;
writeFileSync(cacheFile, JSON.stringify(cache));

const dbFile = join(here, MODEL === "openai/text-embedding-3-small" ? "work-index.db" : `work-index-${MODEL.replace(/\W+/g, "_")}.db`);
rmSync(dbFile, { force: true });
const db = new DatabaseSync(dbFile, { allowExtension: true });
vec.load(db);
db.exec(`
  CREATE TABLE segments (id INTEGER PRIMARY KEY, video TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL, text TEXT NOT NULL);
  CREATE VIRTUAL TABLE segment_vec USING vec0(embedding float[${DIMS}] distance_metric=cosine);
`);
const indexStart = Date.now();
const insS = db.prepare("INSERT INTO segments (id, video, start, end, text) VALUES (?, ?, ?, ?, ?)");
const insV = db.prepare("INSERT INTO segment_vec (rowid, embedding) VALUES (?, ?)");
db.exec("BEGIN");
segs.forEach((s, i) => { insS.run(i + 1, s.video, s.start, s.end, s.text); insV.run(BigInt(i + 1), new Float32Array(vectors[i])); });
db.exec("COMMIT");
const indexMs = Date.now() - indexStart;

const titles = Object.fromEntries(transcripts.map((t) => [t.id, t.title]));
const knn = db.prepare(`
  SELECT s.video, s.start, s.text, v.distance FROM segment_vec v JOIN segments s ON s.id = v.rowid
  WHERE v.embedding MATCH ? AND k = 5 ORDER BY v.distance`);
// Each query paraphrases one A4 step; the right answer is any of the videos
// A4 picked for that step (same rule as fetch.mjs). The last is a control
// whose topic no video in the corpus covers.
const a4 = join(here, "../a4-captions");
const stepsDef = JSON.parse(readFileSync(join(a4, "steps.json"), "utf8"));
const picksFor = {};
{
  const seen = new Set();
  for (const q of [...stepsDef.cloud, ...stepsDef.verilog]) {
    const f = join(a4, "cache/search", `${createHash("sha256").update(q).digest("hex").slice(0, 16)}.json`);
    const rows = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).rows : [];
    picksFor[q] = rows.filter((v) => v.duration >= 240 && v.duration <= 3600 && !seen.has(v.id)).slice(0, 3).map((v) => v.id);
    picksFor[q].forEach((id) => seen.add(id));
  }
}
const probes = [
  ["why sequential logic should use non-blocking assignments", "Verilog blocking vs non-blocking assignments"],
  ["a type 1 hypervisor runs directly on the hardware", "types of virtualization and hypervisors type 1 type 2"],
  ["a CDN serves cached copies from edge servers close to the user", "content delivery network how it works"],
  ["the map phase emits key value pairs and the reduce phase aggregates them", "MapReduce and HDFS explained"],
  ["a Moore machine's output depends only on its current state", "Verilog finite state machine Moore Mealy"],
  ["proving the eight puzzle can't swap two tiles with an invariant", null],
];
const queries = probes.map(([q]) => q);
const qEmb = await embed(queries);
const results = queries.map((q, i) => {
  const v = new Float32Array(qEmb[i]);
  const times = [];
  let rows;
  for (let r = 0; r < 50; r++) { const t = performance.now(); rows = knn.all(v); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  return { q, p50ms: +times[25].toFixed(2), p95ms: +times[47].toFixed(2), maxMs: +times[49].toFixed(2),
    top5: rows.map((r) => ({ video: titles[r.video]?.slice(0, 60), at: Math.round(r.start), sim: +(1 - r.distance).toFixed(3), text: r.text.slice(0, 90) })) };
});

// Brute-force KNN time depends only on how many vectors there are and their
// size, so larger indexes are timed with random unit vectors (synthetic, not
// transcript data) to see where 50 ms would break.
function synthetic(n) {
  const sdb = new DatabaseSync(":memory:", { allowExtension: true });
  vec.load(sdb);
  sdb.exec(`CREATE VIRTUAL TABLE v USING vec0(embedding float[${DIMS}] distance_metric=cosine)`);
  const ins = sdb.prepare("INSERT INTO v (rowid, embedding) VALUES (?, ?)");
  const unit = () => { const a = new Float32Array(DIMS); let norm = 0; for (let i = 0; i < DIMS; i++) { a[i] = Math.random() - 0.5; norm += a[i] * a[i]; } norm = Math.sqrt(norm); for (let i = 0; i < DIMS; i++) a[i] /= norm; return a; };
  sdb.exec("BEGIN");
  for (let i = 1; i <= n; i++) ins.run(BigInt(i), unit());
  sdb.exec("COMMIT");
  const q = sdb.prepare("SELECT rowid, distance FROM v WHERE embedding MATCH ? AND k = 5");
  const times = [];
  for (let r = 0; r < 30; r++) { const v = unit(); const t = performance.now(); q.all(v); times.push(performance.now() - t); }
  times.sort((a, b) => a - b);
  return { n, p50ms: +times[15].toFixed(2), p95ms: +times[28].toFixed(2) };
}
const scaling = [1000, 10000, 50000].map(synthetic);

const inCorpus = new Set(segs.map((x) => x.video));
const quality = { probes: [] };
probes.forEach(([q, step], i) => {
  const rows = knn.all(new Float32Array(qEmb[i]));
  const want = step ? picksFor[step].filter((id) => inCorpus.has(id)) : [];
  quality.probes.push({ q, top1Sim: +(1 - rows[0].distance).toFixed(3), top1Right: step ? want.includes(rows[0].video) : null, inTop5: step ? rows.some((r) => want.includes(r.video)) : null, answerable: step ? want.length > 0 : false });
});
const rel = quality.probes.filter((p) => p.answerable);
quality.top1Right = `${rel.filter((p) => p.top1Right).length} of ${rel.length}`;
quality.inTop5 = `${rel.filter((p) => p.inTop5).length} of ${rel.length}`;
quality.weakestRelevant = Math.min(...rel.map((p) => p.top1Sim));
quality.control = quality.probes.at(-1).top1Sim;
quality.margin = +(quality.weakestRelevant - quality.control).toFixed(3);

const report = {
  at: new Date().toISOString(), model: MODEL, dims: DIMS, quality, segments: segs.length, videos: new Set(segs.map((s) => s.video)).size,
  embed: { ...usage, wallMs: embedWallMs, costUSDAt002PerM: +(usage.tokens * 0.02 / 1e6).toFixed(5) },
  indexMs, dbBytes: readFileSync(dbFile).length,
  queries: results,
  syntheticScaling: scaling,
};
writeFileSync(join(here, `report-${Date.now()}.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
