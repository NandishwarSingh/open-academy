// Spike A2, second half: the engine runs a scout itself as its own query on
// Haiku with outputFormat json_schema, instead of the model delegating via the
// Agent tool. node direct.mjs <videoId>
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const run = promisify(execFile);
const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
delete env.ANTHROPIC_AUTH_TOKEN;

const Verdict = z.object({
  videoId: z.string().regex(/^[\w-]{11}$/),
  covers: z.array(z.string()).min(1).max(8),
  depth: z.number().int().min(1).max(5),
  verdict: z.enum(["use", "skip"]),
  reason: z.string().min(1).max(400),
});

const videoDetails = tool("video_details", "Title, channel, duration, chapters and the first 1500 characters of the description for one YouTube video id.",
  { id: z.string().regex(/^[\w-]{11}$/) },
  async ({ id }) => {
    const { stdout } = await run("yt-dlp", ["--no-warnings", "--dump-json", "--skip-download", `https://www.youtube.com/watch?v=${id}`], { maxBuffer: 64 << 20 });
    const v = JSON.parse(stdout);
    return { content: [{ type: "text", text: JSON.stringify({ id, title: v.title, channel: v.channel, duration: v.duration,
      chapters: (v.chapters ?? []).map((c) => ({ start: c.start_time, title: c.title })), description: (v.description ?? "").slice(0, 1500) }) }] };
  });

const id = process.argv[2] ?? "XI0K-HAxbO0";
const step = "Verilog: blocking (=) vs non-blocking (<=) assignments, and why sequential logic uses <=";
const t = Date.now();
let result, model;
for await (const m of query({
  prompt: `Video id: ${id}\nCourse step: "${step}"\nCall video_details, then judge whether this video teaches the step well. depth 1 = name-drops the topic, 3 = explains it with an example, 5 = examples, pitfalls and simulation output.`,
  options: {
    env, model: "haiku", tools: [], maxTurns: 4, settingSources: [], permissionMode: "dontAsk",
    mcpServers: { "open-academy": createSdkMcpServer({ name: "open-academy", tools: [videoDetails] }) },
    strictMcpConfig: true, settings: { disableClaudeAiConnectors: true },
    allowedTools: ["mcp__open-academy__video_details"],
    // zod 4 stamps draft 2020-12 by default, which Claude Code's --json-schema check rejects.
    outputFormat: { type: "json_schema", schema: z.toJSONSchema(Verdict, { target: "draft-7" }) },
  },
})) {
  if (m.type === "assistant") model = m.message.model;
  if (m.type === "result") result = m;
}
const parsed = Verdict.safeParse(result.structured_output);
console.log(JSON.stringify({ model, subtype: result.subtype, valid: parsed.success, verdict: result.structured_output, ms: Date.now() - t, turns: result.num_turns,
  usage: Object.fromEntries(Object.entries(result.modelUsage).map(([k, v]) => [k, { in: v.inputTokens, out: v.outputTokens, cacheRead: v.cacheReadInputTokens, cacheWrite: v.cacheCreationInputTokens }])) }, null, 2));
