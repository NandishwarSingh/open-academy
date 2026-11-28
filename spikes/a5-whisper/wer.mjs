// Word error rate of a transcript against the video's human captions, over
// one stretch of the lecture.
//   node wer.mjs <reference.json3> <hypothesis: whisper -oj JSON or json3> <fromSec> <toSec>
// The reference is every caption line inside the stretch. The hypothesis is
// everything from 15 s before the first line to 15 s after the last (the
// OCW captions run about 9 s behind the audio); extra words at either end are
// free (semi-global alignment), so neither the offset nor the window edges
// count as errors.
import { readFileSync } from "node:fs";

const [capFile, whFile, from, to] = process.argv.slice(2);
const norm = (s) => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);

const cap = JSON.parse(readFileSync(capFile, "utf8"));
const lines = (cap.events ?? []).filter((e) => e.segs).map((e) => ({ start: e.tStartMs / 1000, end: (e.tStartMs + (e.dDurationMs ?? 0)) / 1000, text: e.segs.map((s) => s.utf8 ?? "").join("") }))
  .filter((l) => l.start >= Number(from) && l.end <= Number(to) && l.text.trim());
// Speaker labels ("AUDIENCE:", "ERIK DEMAINE:") are in the captions but never spoken.
const ref = norm(lines.map((l) => l.text).join(" ").replace(/\b[A-Z][A-Z.'-]+(?: [A-Z][A-Z.'-]+)*:/g, " "));
const lo = lines[0].start - 15, hi = lines.at(-1).end + 15;

const h = JSON.parse(readFileSync(whFile, "utf8"));
const hypParts = h.transcription
  ? h.transcription.filter((s) => s.offsets.from / 1000 >= lo && s.offsets.to / 1000 <= hi).map((s) => s.text)
  : (h.events ?? []).filter((e) => e.segs && e.tStartMs / 1000 >= lo && e.tStartMs / 1000 <= hi).map((e) => e.segs.map((s) => s.utf8 ?? "").join(""));
const hyp = norm(hypParts.join(" "));

// Levenshtein over words, free to skip hypothesis words before the start and after the end.
const n = ref.length, m = hyp.length;
let prev = new Array(m + 1).fill(0); // row 0: skipping leading hyp words is free
let best = { cost: Infinity };
const ops = [];
for (let i = 1; i <= n; i++) {
  const cur = new Array(m + 1);
  cur[0] = i;
  for (let j = 1; j <= m; j++) {
    cur[j] = Math.min(prev[j - 1] + (ref[i - 1] === hyp[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1);
  }
  prev = cur;
}
const cost = Math.min(...prev); // free trailing hyp words
console.log(JSON.stringify({ window: [Number(from), Number(to)], captionLines: lines.length, refWords: n, hypWords: m, errors: cost, wer: +(cost / n).toFixed(4) }));
