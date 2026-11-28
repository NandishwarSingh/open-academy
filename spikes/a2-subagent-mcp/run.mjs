// Spike A2: one agent run that calls an open-academy MCP tool and hands work to
// a Haiku subagent, which answers with JSON we validate.
//   node run.mjs            writes work/events.jsonl and work/report.json
// The main agent runs on Sonnet and the scout on Haiku, so the model ids in the
// log show the subagent really ran on its own model.
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const work = join(here, "work");
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const log = (obj) => appendFileSync(join(work, "events.jsonl"), JSON.stringify(obj) + "\n");

const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
delete env.ANTHROPIC_AUTH_TOKEN;
// Claude Code runs Agent calls in the background by default (the tool result is a
// placeholder and the reply comes later as a task_notification). The agent
// definition's background: false doesn't change that; this does.
env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";

// What a scout must send back for one candidate video.
const Verdict = z.object({
  videoId: z.string().regex(/^[\w-]{11}$/),
  covers: z.array(z.string()).min(1).max(8),
  depth: z.number().int().min(1).max(5),
  verdict: z.enum(["use", "skip"]),
  reason: z.string().min(1).max(400),
});

const toolCalls = [];

async function ytdlp(args) {
  const { stdout } = await run("yt-dlp", ["--no-warnings", ...args], { maxBuffer: 64 << 20, timeout: 60_000 });
  return stdout.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

const searchVideos = tool(
  "search_videos",
  "Search YouTube for videos on a topic. Returns id, title, channel and duration in seconds for each result.",
  { query: z.string().min(2), limit: z.number().int().min(1).max(10).default(5) },
  async ({ query: q, limit }) => {
    const t = Date.now();
    const rows = (await ytdlp(["--flat-playlist", "--dump-json", `ytsearch${limit}:${q}`])).map((v) => ({
      id: v.id, title: v.title, channel: v.channel, duration: v.duration,
    }));
    toolCalls.push({ tool: "search_videos", query: q, results: rows.length, ms: Date.now() - t });
    return { content: [{ type: "text", text: JSON.stringify(rows) }] };
  },
);

const videoDetails = tool(
  "video_details",
  "Title, channel, duration, chapters and the first 1500 characters of the description for one YouTube video id.",
  { id: z.string().regex(/^[\w-]{11}$/) },
  async ({ id }) => {
    const t = Date.now();
    const [v] = await ytdlp(["--dump-json", "--skip-download", `https://www.youtube.com/watch?v=${id}`]);
    const out = {
      id, title: v.title, channel: v.channel, duration: v.duration,
      chapters: (v.chapters ?? []).map((c) => ({ start: c.start_time, title: c.title })),
      description: (v.description ?? "").slice(0, 1500),
    };
    toolCalls.push({ tool: "video_details", id, chapters: out.chapters.length, ms: Date.now() - t });
    return { content: [{ type: "text", text: JSON.stringify(out) }] };
  },
);

const server = createSdkMcpServer({ name: "open-academy", version: "0.0.1", tools: [searchVideos, videoDetails] });

const step = "Verilog: blocking (=) vs non-blocking (<=) assignments, and why sequential logic uses <=";
const prompt = `Course step: "${step}".
1. Call search_videos once for this step (limit 5).
2. Pick the 2 most promising results and send each one to the scout agent, one Agent call per video, giving it the video id and the step text.
3. Reply with only the two scout replies, as a JSON array, nothing else.`;

const scout = {
  description: "Judges one YouTube video for one course step and replies with a JSON verdict.",
  prompt: `You judge whether one YouTube video teaches one course step well.
Call video_details for the id you are given, then reply with only a JSON object, no prose and no code fences:
{"videoId": "<11 chars>", "covers": ["<subtopic>", ...], "depth": <1-5>, "verdict": "use" | "skip", "reason": "<one sentence>"}
depth 1 = name-drops the topic, 3 = explains it with an example, 5 = explains it with examples, pitfalls and simulation output.`,
  tools: ["mcp__open-academy__video_details"],
  model: "haiku",
  maxTurns: 4,
};

const models = { main: new Set(), subagent: new Set() };
const agentCalls = new Map(); // tool_use id -> input
const scoutReplies = [];
let result;
const started = Date.now();

for await (const m of query({
  prompt,
  options: {
    cwd: work,
    env,
    model: "sonnet",
    tools: ["Agent"], // the only built-in tool; [] would remove Agent too
    mcpServers: { "open-academy": server },
    strictMcpConfig: true,
    settings: { disableClaudeAiConnectors: true },
    agents: { scout },
    allowedTools: ["Agent", "mcp__open-academy__search_videos", "mcp__open-academy__video_details"],
    permissionMode: "dontAsk",
    maxTurns: 10,
    settingSources: [],
  },
})) {
  if (m.type === "system" && m.subtype === "init") {
    log({ kind: "init", model: m.model, apiKeySource: m.apiKeySource, tools: m.tools, mcp: m.mcp_servers, agents: m.agents });
  } else if (m.type === "assistant") {
    (m.parent_tool_use_id ? models.subagent : models.main).add(m.message.model);
    for (const b of m.message.content) {
      if (b.type === "tool_use") {
        log({ kind: "tool_use", in: m.parent_tool_use_id ? "subagent" : "main", model: m.message.model, name: b.name, input: b.input });
        if (b.name === "Agent" || b.name === "Task") agentCalls.set(b.id, b.input);
      }
    }
  } else if (m.type === "user" && Array.isArray(m.message.content)) {
    for (const b of m.message.content) {
      if (b.type !== "tool_result") continue;
      const text = typeof b.content === "string" ? b.content : (b.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
      log({ kind: "tool_result", in: m.parent_tool_use_id ? "subagent" : "main", id: b.tool_use_id, chars: text.length, error: !!b.is_error });
      if (!m.parent_tool_use_id && agentCalls.has(b.tool_use_id)) scoutReplies.push({ input: agentCalls.get(b.tool_use_id), text });
    }
  } else if (m.type === "rate_limit_event") {
    log({ kind: "rate_limit", ...m.rate_limit_info });
  } else if (m.type === "result") {
    result = m;
    log({ kind: "result", subtype: m.subtype, turns: m.num_turns, ms: m.duration_ms, usage: m.usage, modelUsage: m.modelUsage });
  }
}

// The scout's reply is free text from the model: pull out the JSON object and validate it.
function parseVerdict(text) {
  const body = text.replace(/```(?:json)?/g, "").trim();
  const start = body.indexOf("{"), end = body.lastIndexOf("}");
  if (start < 0 || end < start) return { ok: false, error: "no JSON object" };
  try {
    const r = Verdict.safeParse(JSON.parse(body.slice(start, end + 1)));
    return r.success ? { ok: true, value: r.data } : { ok: false, error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  } catch (e) {
    return { ok: false, error: String(e.message) };
  }
}

const verdicts = scoutReplies.map((r) => ({ ...parseVerdict(r.text), raw: r.text.slice(0, 600) }));
const report = {
  step,
  wallMs: Date.now() - started,
  models: { main: [...models.main], subagent: [...models.subagent] },
  mcpCalls: toolCalls,
  agentCalls: scoutReplies.length,
  verdicts,
  allValid: verdicts.length > 0 && verdicts.every((v) => v.ok),
  result: result && { subtype: result.subtype, turns: result.num_turns, ms: result.duration_ms, usage: result.usage, modelUsage: result.modelUsage },
};
writeFileSync(join(work, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ models: report.models, mcpCalls: report.mcpCalls, agentCalls: report.agentCalls, allValid: report.allValid, verdicts: verdicts.map((v) => v.ok ? v.value : v.error), wallMs: report.wallMs }, null, 2));
