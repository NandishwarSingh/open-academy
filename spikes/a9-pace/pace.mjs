// Spike A9: the request pattern F2 will use from this Mac, at a fixed hourly
// budget, to find a rate YouTube tolerates. One unit = a step search plus one
// audio download (the lowest-bitrate original-language track, deleted after),
// one at a time with jittered spacing. Stops at the first 429 or bot check.
//   node pace.mjs --per-hour 40 --hours 2
import { execFile } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: { "per-hour": { type: "string", default: "40" }, hours: { type: "string", default: "2" } } });
const perHour = Number(args["per-hour"]);
const until = Date.now() + Number(args.hours) * 3600_000;
const work = join(here, "work");
mkdirSync(work, { recursive: true });
const logFile = join(work, `pace-${perHour}.jsonl`);
const log = (e) => { const line = JSON.stringify({ t: new Date().toISOString(), ...e }); appendFileSync(logFile, line + "\n"); console.log(line); };

const a4 = join(here, "../a4-captions");
const steps = JSON.parse(readFileSync(join(a4, "steps.json"), "utf8"));
const queries = [...steps.cloud, ...steps.verilog];
const videos = readdirSync(join(a4, "cache/transcripts")).map((f) => f.slice(0, -5));

function ytdlp(argv) {
  return new Promise((resolve) => {
    const t = Date.now();
    execFile("yt-dlp", ["--no-warnings", ...argv], { maxBuffer: 64 << 20, timeout: 300_000 }, (err, stdout, stderr) => {
      const text = String(stderr) + String(stdout);
      resolve({ ok: !err, ms: Date.now() - t, blocked: /HTTP Error 429|Too Many Requests/i.test(text) ? "429" : /confirm you.re not a bot/i.test(text) ? "bot-check" : null, error: err ? (String(stderr).split("\n").find((l) => l.startsWith("ERROR")) ?? `exit ${err.code}`) : null });
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const interval = 3600_000 / perHour;
let n = 0, bytes = 0;
log({ kind: "start", perHour, hours: Number(args.hours), videos: videos.length });
while (Date.now() < until) {
  const unitStart = Date.now();
  const q = queries[n % queries.length];
  const id = videos[n % videos.length];
  const s = await ytdlp(["--flat-playlist", "--print", "id", `ytsearch5:${q}`]);
  log({ kind: "search", n, ok: s.ok, ms: s.ms, blocked: s.blocked, error: s.error });
  if (s.blocked) break;
  await sleep(5000 + Math.random() * 10_000);
  const out = join(work, `audio-${id}`);
  const d = await ytdlp(["-f", "ba", "-S", "lang,+abr", "-o", `${out}.%(ext)s`, `https://www.youtube.com/watch?v=${id}`]);
  const file = readdirSync(work).find((f) => f.startsWith(`audio-${id}.`) && !f.endsWith(".part"));
  const size = file ? statSync(join(work, file)).size : 0;
  bytes += size;
  for (const f of readdirSync(work)) if (f.startsWith(`audio-${id}.`)) rmSync(join(work, f));
  log({ kind: "audio", n, id, ok: d.ok, ms: d.ms, mb: +(size / 1e6).toFixed(1), blocked: d.blocked, error: d.error });
  if (d.blocked) break;
  n++;
  // Next unit at the budget's pace, jittered by up to 30% either way.
  const wait = interval * (0.7 + Math.random() * 0.6) - (Date.now() - unitStart);
  if (wait > 0 && Date.now() + wait < until) await sleep(wait);
}
log({ kind: "end", units: n, mb: +(bytes / 1e6).toFixed(0) });
