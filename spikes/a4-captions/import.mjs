// Put caption files fetched by hand (yt-dlp json3) into the transcript cache,
// in the same shape fetch.mjs writes. node import.mjs <file.json3> <videoId> <title>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const [file, id, title] = process.argv.slice(2);
const raw = JSON.parse(readFileSync(file, "utf8"));
const kind = (raw.events ?? []).some((e) => e.segs?.some((s) => "acAsrConf" in s)) ? "auto" : "manual";
const segments = [];
for (const ev of raw.events ?? []) {
  if (!ev.segs) continue;
  const text = ev.segs.map((s) => s.utf8 ?? "").join("").replace(/\s+/g, " ").trim();
  if (!text) continue;
  const start = ev.tStartMs / 1000;
  segments.push({ start, end: start + (ev.dDurationMs ?? 0) / 1000, text });
}
const dir = join(dirname(fileURLToPath(import.meta.url)), "cache/transcripts");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, `${id}.json`), JSON.stringify({ id, title, kind, lang: "en", segments }));
console.log(id, kind, segments.length, "segments");
