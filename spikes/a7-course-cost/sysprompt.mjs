// How many prompt tokens one small structured query costs with Claude Code's
// default system prompt versus a short custom one. node sysprompt.mjs
import { query } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
delete env.ANTHROPIC_AUTH_TOKEN;
const Answer = z.object({ answer: z.string() });

async function once(label, systemPrompt) {
  let result, model;
  const t = Date.now();
  for await (const m of query({
    prompt: "In one sentence: why does sequential logic in Verilog use non-blocking assignments?",
    options: { env, model: "haiku", tools: [], maxTurns: 3, settingSources: [], permissionMode: "dontAsk", strictMcpConfig: true,
      settings: { disableClaudeAiConnectors: true }, outputFormat: { type: "json_schema", schema: z.toJSONSchema(Answer, { target: "draft-7" }) },
      ...(systemPrompt ? { systemPrompt } : {}) },
  })) {
    if (m.type === "system" && m.subtype === "init") model = m.model;
    if (m.type === "result") result = m;
  }
  const u = Object.values(result.modelUsage)[0];
  return { label, model, subtype: result.subtype, ok: Answer.safeParse(result.structured_output).success, turns: result.num_turns, ms: Date.now() - t,
    in: u.inputTokens, cacheRead: u.cacheReadInputTokens, cacheWrite: u.cacheCreationInputTokens, out: u.outputTokens, costUSD: +u.costUSD.toFixed(5), answer: result.structured_output?.answer };
}
console.log(JSON.stringify(await once("default", null), null, 1));
console.log(JSON.stringify(await once("custom", "You write course material for open-academy. Answer exactly what is asked, in the requested JSON format."), null, 1));
