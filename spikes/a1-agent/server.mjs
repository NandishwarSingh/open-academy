// Spike A1: drive Claude Code from a local server through the Agent SDK, on the
// machine's own Claude Code login, and stream what it does to a page.
//   node server.mjs            then open http://127.0.0.1:4810
// The run writes work/hello.md. No API key is passed: the init message's
// apiKeySource says where the credential came from ('none' = claude.ai login).
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";

const here = dirname(fileURLToPath(import.meta.url));
const work = join(here, "work");
const PORT = Number(process.env.PORT ?? 4810);

// The agent's environment: ours, minus any API key, so only the login can be used.
const env = { ...process.env };
delete env.ANTHROPIC_API_KEY;
delete env.ANTHROPIC_AUTH_TOKEN;

const page = `<!doctype html><meta charset="utf-8"><title>A1 spike</title>
<style>body{font:14px ui-monospace,monospace;background:#050506;color:#f4f4f6;padding:24px}li{margin:4px 0}</style>
<h1>A1: agent run</h1><button id="go">Run</button><ol id="log"></ol>
<script>
document.getElementById("go").onclick = () => {
  const log = document.getElementById("log");
  const es = new EventSource("/run");
  es.onmessage = (e) => { const li = document.createElement("li"); li.textContent = e.data; log.append(li); };
  es.addEventListener("end", () => es.close());
};
</script>`;

/** One line per SDK message: what the page needs to show progress. */
function summarize(m) {
  if (m.type === "system" && m.subtype === "init") return { kind: "init", model: m.model, apiKeySource: m.apiKeySource, tools: m.tools.length, cc: m.claude_code_version };
  if (m.type === "assistant") {
    const tools = m.message.content.filter((b) => b.type === "tool_use").map((b) => b.name);
    const text = m.message.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").slice(0, 80);
    return { kind: "assistant", tools, text };
  }
  if (m.type === "user") {
    const results = Array.isArray(m.message.content) ? m.message.content.filter((b) => b.type === "tool_result").length : 0;
    return { kind: "tool_result", results };
  }
  if (m.type === "rate_limit_event") {
    const r = m.rate_limit_info;
    return { kind: "rate_limit", status: r.status, type: r.rateLimitType, utilization: r.utilization, resetsAt: r.resetsAt };
  }
  if (m.type === "result") return { kind: "result", subtype: m.subtype, turns: m.num_turns, ms: m.duration_ms, usage: m.usage && { in: m.usage.input_tokens, out: m.usage.output_tokens, cacheRead: m.usage.cache_read_input_tokens } };
  return { kind: m.type, subtype: m.subtype };
}

async function run(res) {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const send = (obj, event) => res.write(`${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(obj)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());
  try {
    for await (const m of query({
      prompt: "Create a file named hello.md containing exactly one line: open-academy spike ok. Then read it back and reply with its contents only.",
      options: {
        cwd: work,
        env,
        model: "haiku",
        allowedTools: ["Write", "Read"],
        permissionMode: "acceptEdits",
        maxTurns: 6,
        settingSources: [],
        abortController: abort,
      },
    })) {
      send(summarize(m));
    }
    const file = join(work, "hello.md");
    send({ kind: "check", fileWritten: existsSync(file), contents: existsSync(file) ? readFileSync(file, "utf8").trim() : null });
  } catch (err) {
    send({ kind: "error", message: String(err?.message ?? err) });
  }
  send({}, "end");
  res.end();
}

createServer((req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page);
  if (req.url === "/run") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    return void run(res);
  }
  res.writeHead(404).end();
}).listen(PORT, "127.0.0.1", () => console.log(`A1 spike on http://127.0.0.1:${PORT}`));
