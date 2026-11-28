// Spike A7: a rough end-to-end course build, to measure what one course costs
// on my plan. Stages: architect (Sonnet) -> critic (Sonnet) -> revise (Sonnet)
// -> one Haiku scout per step over retrieved transcript segments -> assessor
// (Sonnet, five steps per call). Tokens, list-price dollars and time are
// recorded per stage, plus the 5-hour window's utilization before and after.
//   node build.mjs [--syllabus <pdf>] [--scout-concurrency 4]
//   node build.mjs --scouts-only     scouts for the roadmap saved in work/course.json
// The scouts need A4's transcript cache and A6's index
// (spikes/a6-embeddings/work-index.db); without the index the first run skips
// them, and --scouts-only adds them later.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { query } from "@anthropic-ai/claude-agent-sdk";
import * as vec from "sqlite-vec";
import { z } from "zod";

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: {
  syllabus: { type: "string", default: join(homedir(), "Desktop/MCA Syllabus/Cloud Computing.pdf") },
  "scout-concurrency": { type: "string", default: "4" },
  "scouts-only": { type: "boolean", default: false },
} });
const work = join(here, "work");
mkdirSync(work, { recursive: true });

const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
delete env.ANTHROPIC_AUTH_TOKEN;
env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";

// ---- accounting ----------------------------------------------------------
const stages = {};
const windows = []; // every rate_limit_event seen, in order
function account(stage, result, ms) {
  const s = (stages[stage] ??= { calls: 0, failed: 0, ms: 0, models: {} });
  s.calls++;
  s.ms += ms;
  if (result?.subtype !== "success") s.failed++;
  for (const [model, u] of Object.entries(result?.modelUsage ?? {})) {
    const m = (s.models[model] ??= { in: 0, cacheRead: 0, cacheWrite: 0, out: 0, costUSD: 0 });
    m.in += u.inputTokens; m.cacheRead += u.cacheReadInputTokens; m.cacheWrite += u.cacheCreationInputTokens;
    m.out += u.outputTokens; m.costUSD += u.costUSD;
  }
}

/** One structured call with no built-in tools. Returns the parsed object or throws. */
async function ask(stage, model, schema, prompt, { maxTurns = 4 } = {}) {
  const t = Date.now();
  let result;
  for await (const m of query({
    prompt,
    options: {
      env, model, tools: [], maxTurns, settingSources: [], permissionMode: "dontAsk",
      strictMcpConfig: true, settings: { disableClaudeAiConnectors: true },
      outputFormat: { type: "json_schema", schema: z.toJSONSchema(schema, { target: "draft-7" }) },
    },
  })) {
    if (m.type === "rate_limit_event") windows.push({ t: Date.now(), stage, ...pickWindow(m.rate_limit_info) });
    if (m.type === "result") result = m;
  }
  account(stage, result, Date.now() - t);
  const parsed = schema.safeParse(result?.structured_output);
  if (!parsed.success) throw new Error(`${stage}: ${result?.subtype} ${parsed.error?.issues?.[0]?.message ?? ""}`);
  return parsed.data;
}
const pickWindow = (r) => ({ status: r.status, type: r.rateLimitType, five: r.unifiedWindows?.five_hour?.utilization ?? (r.rateLimitType === "five_hour" ? r.utilization : undefined), seven: r.unifiedWindows?.seven_day?.utilization, resetsAt: r.resetsAt });

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } }));
  return out;
}

// ---- schemas -------------------------------------------------------------
const Step = z.object({
  id: z.string().regex(/^s\d{2}$/),
  title: z.string(),
  outcome: z.string(),
  module: z.number().int().min(1).max(8),
  syllabusTopics: z.array(z.string()).min(1),
  prereqs: z.array(z.string()),
  minutes: z.number().int().min(10).max(120),
  searchQuery: z.string(),
});
const Graph = z.object({ title: z.string(), steps: z.array(Step).min(15).max(45) });
const Critique = z.object({
  scores: z.object({ coverage: z.number().min(1).max(5), order: z.number().min(1).max(5), granularity: z.number().min(1).max(5), outcomes: z.number().min(1).max(5) }),
  issues: z.array(z.object({ stepId: z.string().optional(), problem: z.string(), fix: z.string() })).max(20),
});
const Pick = z.object({
  picks: z.array(z.object({ videoId: z.string(), start: z.number(), end: z.number(), depth: z.number().int().min(1).max(5), covers: z.array(z.string()) })).max(3),
  gap: z.boolean(),
  note: z.string(),
});
const Question = z.object({
  kind: z.enum(["mcq", "numerical", "short"]),
  prompt: z.string(),
  options: z.array(z.object({ text: z.string(), correct: z.boolean(), why: z.string() })).optional(),
  answer: z.string().optional(),
  rubric: z.array(z.string()).optional(),
  clip: z.object({ videoId: z.string(), at: z.number() }).optional(),
});
const Practice = z.object({ steps: z.array(z.object({ id: z.string(), questions: z.array(Question).min(5).max(6) })) });

// ---- graph checks (no model) --------------------------------------------
function checkGraph(g) {
  const ids = new Set(g.steps.map((s) => s.id));
  const dangling = g.steps.flatMap((s) => s.prereqs.filter((p) => !ids.has(p)).map((p) => `${s.id}->${p}`));
  const state = {};
  let cycle = null;
  const visit = (id, path) => {
    if (state[id] === 2 || cycle) return;
    if (state[id] === 1) { cycle = [...path, id].join(" > "); return; }
    state[id] = 1;
    for (const p of g.steps.find((s) => s.id === id)?.prereqs ?? []) if (ids.has(p)) visit(p, [...path, id]);
    state[id] = 2;
  };
  for (const id of ids) visit(id, []);
  return { steps: g.steps.length, dangling, cycle, minutes: g.steps.reduce((n, s) => n + s.minutes, 0) };
}

// ---- retrieval over A6's index -------------------------------------------
const a6 = join(here, "../a6-embeddings");
const indexFile = join(a6, "work-index.db");
let knn;
function openIndex() {
  const db = new DatabaseSync(indexFile, { allowExtension: true, readOnly: true });
  vec.load(db);
  knn = db.prepare(`SELECT s.video, s.start, s.end, s.text, v.distance FROM segment_vec v JOIN segments s ON s.id = v.rowid WHERE v.embedding MATCH ? AND k = 15 ORDER BY v.distance`);
}
const tdir = join(here, "../a4-captions/cache/transcripts");
const titleOf = (id) => { try { return JSON.parse(readFileSync(join(tdir, `${id}.json`), "utf8")).title; } catch { return id; } };
// OPENROUTER_API_KEY from the environment, else ~/.config/open-academy/env; never printed.
const orKey = (() => {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  const file = join(homedir(), ".config/open-academy/env");
  const line = existsSync(file) && readFileSync(file, "utf8").split("\n").find((l) => l.startsWith("OPENROUTER_API_KEY="));
  if (!line) throw new Error("set OPENROUTER_API_KEY");
  return line.slice("OPENROUTER_API_KEY=".length).trim().replace(/^["']|["']$/g, "");
})();
async function embed(texts) {
  const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
    method: "POST", headers: { authorization: `Bearer ${orKey}`, "content-type": "application/json" },
    body: JSON.stringify({ model: "openai/text-embedding-3-small", input: texts, dimensions: 768 }),
  });
  if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`);
  return (await res.json()).data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}
function candidates(vecRow) {
  const rows = knn.all(new Float32Array(vecRow));
  const byVideo = new Map();
  for (const r of rows) { if (!byVideo.has(r.video)) byVideo.set(r.video, []); if (byVideo.get(r.video).length < 3) byVideo.get(r.video).push(r); }
  return [...byVideo.entries()].slice(0, 3).map(([video, segs]) => ({ video, title: titleOf(video), segs }));
}

// ---- the build -----------------------------------------------------------
const started = Date.now();
const syllabus = execFileSync("pdftotext", ["-layout", args.syllabus, "-"], { encoding: "utf8" });
const fmtMin = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const saved = join(work, "course.json");

async function runScouts(graph) {
  openIndex();
  console.log(`scouts for ${graph.steps.length} steps`);
  const stepVecs = await embed(graph.steps.map((s) => `${s.title}. ${s.outcome}`));
  return pool(graph.steps, Number(args["scout-concurrency"]), async (s, i) => {
    const cands = candidates(stepVecs[i]);
    const text = cands.map((c, k) => `Candidate ${k + 1}: video ${c.video} "${c.title}"\n${c.segs.map((g) => `  [${fmtMin(g.start)}-${fmtMin(g.end)}] ${g.text}`).join("\n")}`).join("\n\n");
    try {
      return { id: s.id, ...(await ask("scout", "haiku", Pick, `Course step: "${s.title}". Outcome: ${s.outcome}
Below are transcript excerpts from up to 3 candidate videos. Pick up to 3 clips (video id, start and end in seconds) that teach this step, with depth 1-5 (1 = mentions it, 3 = explains with an example, 5 = examples and pitfalls) and what each covers. If nothing teaches the step, return no picks and gap true.
${text}`)) };
    } catch (e) {
      return { id: s.id, error: String(e.message) };
    }
  });
}

let graph, critique, check1, check2, picks = [], practice = [];
if (args["scouts-only"]) {
  ({ graph, critique } = JSON.parse(readFileSync(saved, "utf8")));
  picks = await runScouts(graph);
} else {
  console.log("architect");
  const architectPrompt = (extra = "") => `You are the architect for a self-study course built from this university syllabus.
Design a prerequisite graph of 25 to 35 steps that covers every topic in the syllabus modules, in an order a student can follow.
Each step: id "s01".."s35", a short title, one measurable outcome sentence, its module number, the syllabus topics it covers (copy the topic phrases from the syllabus), prereqs as step ids, minutes of study (15 to 60), and one YouTube search query.
${extra}
SYLLABUS:
${syllabus}`;
  graph = await ask("architect", "sonnet", Graph, architectPrompt());
  check1 = checkGraph(graph);

  console.log("critic");
  critique = await ask("critic", "sonnet", Critique, `You are a strict reviewer of course roadmaps. Score this roadmap 1-5 on coverage of the syllabus, prerequisite order, step granularity, and measurable outcomes, and list the concrete issues with a fix for each (at most 12).
SYLLABUS:
${syllabus}
ROADMAP:
${JSON.stringify(graph)}`);

  console.log("revise");
  graph = await ask("revise", "sonnet", Graph, architectPrompt(`Revise your earlier roadmap to fix these reviewer issues, keeping what works:
${JSON.stringify(critique.issues)}
EARLIER ROADMAP:
${JSON.stringify(graph)}`));
  check2 = checkGraph(graph);

  if (existsSync(indexFile)) picks = await runScouts(graph);
  else console.log("no A6 index yet: scouts skipped, run --scouts-only later");

  console.log("assessor");
  const pickById = Object.fromEntries(picks.map((p) => [p.id, p]));
  const batches = [];
  for (let i = 0; i < graph.steps.length; i += 5) batches.push(graph.steps.slice(i, i + 5));
  practice = await pool(batches, 3, async (batch) => {
    try {
      return await ask("assessor", "sonnet", Practice, `Write practice for these course steps: 5 questions per step, mixing multiple choice (each wrong option with a one-line reason it's wrong), numericals with the answer where the topic allows, and short answers with a 3-point rubric. Where a clip is given, cite the video id and the second the answer is taught.
${batch.map((s) => `${s.id} ${s.title}: ${s.outcome}\nclips: ${JSON.stringify(pickById[s.id]?.picks ?? [])}`).join("\n\n")}`, { maxTurns: 4 });
    } catch (e) {
      return { error: String(e.message), ids: batch.map((s) => s.id) };
    }
  });
}

// ---- report ----------------------------------------------------------------
const total = { calls: 0, ms: 0, costUSD: 0, in: 0, cacheRead: 0, cacheWrite: 0, out: 0 };
for (const s of Object.values(stages)) {
  total.calls += s.calls;
  for (const m of Object.values(s.models)) { total.costUSD += m.costUSD; total.in += m.in; total.cacheRead += m.cacheRead; total.cacheWrite += m.cacheWrite; total.out += m.out; }
}
const fives = windows.map((w) => w.five).filter((x) => x !== undefined);
const report = {
  at: new Date().toISOString(),
  wallMs: Date.now() - started,
  mode: args["scouts-only"] ? "scouts-only" : "build",
  graph: { before: check1, after: check2, critic: critique.scores, issues: critique.issues.length },
  scouts: { steps: picks.length, withPick: picks.filter((p) => p.picks?.length).length, gaps: picks.filter((p) => p.gap).length, errors: picks.filter((p) => p.error).length },
  practice: { batches: practice.length, questions: practice.reduce((n, b) => n + (b.steps ?? []).reduce((k, s) => k + s.questions.length, 0), 0), errors: practice.filter((b) => b.error).length },
  stages,
  total: { ...total, costUSD: +total.costUSD.toFixed(4) },
  fiveHour: { first: fives[0], last: fives.at(-1), events: windows.length, resetsAt: windows.at(-1)?.resetsAt },
  sevenDay: { first: windows.find((w) => w.seven !== undefined)?.seven, last: [...windows].reverse().find((w) => w.seven !== undefined)?.seven },
};
if (!args["scouts-only"]) writeFileSync(saved, JSON.stringify({ graph, critique, picks, practice }, null, 2));
else writeFileSync(join(work, "scouts.json"), JSON.stringify(picks, null, 2));
writeFileSync(join(here, `report-${Date.now()}.json`), JSON.stringify({ ...report, windows }, null, 2));
console.log(JSON.stringify(report, null, 2));
