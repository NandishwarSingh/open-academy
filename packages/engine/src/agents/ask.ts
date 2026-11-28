import { query } from "@anthropic-ai/claude-agent-sdk";
import { agentEnv } from "@open-academy/config";
import { z } from "zod";
import type { RateLimitInfo, UsageGate } from "../usage.ts";

export interface ModelUsage {
  model: string;
  in: number;
  cacheRead: number;
  cacheWrite: number;
  out: number;
  /** At list price, as Claude Code reports it; on my plan it's a measure, not a bill. */
  costUSD: number;
}

export interface AskResult<T> {
  value: T;
  usage: ModelUsage[];
  ms: number;
  turns: number;
  /** What the tools were asked and what they returned, for checking the answer against them. */
  trace: { toolUses: { name: string; input: unknown }[]; toolResults: string[] };
}

export interface AskOptions<S extends z.ZodType> {
  /** What this call is for, for logs and usage totals ("intake.segment", "architect"). */
  purpose: string;
  model: "haiku" | "sonnet" | "opus" | (string & {});
  schema: S;
  prompt: string;
  system?: string;
  signal?: AbortSignal;
  maxTurns?: number;
  /** Built-in Claude Code tools the agent may use, such as WebSearch and WebFetch. None by default. */
  tools?: string[];
}

export type Ask = <S extends z.ZodType>(opts: AskOptions<S>) => Promise<AskResult<z.infer<S>>>;

export class AskError extends Error {
  readonly detail: { purpose: string; subtype?: string; issues?: string };
  constructor(message: string, detail: { purpose: string; subtype?: string; issues?: string }) {
    super(message);
    this.name = "AskError";
    this.detail = detail;
  }
}

/**
 * One structured call to Claude through the Agent SDK, on my own Claude Code
 * login. No built-in tools, only our MCP servers (none here), no claude.ai
 * connectors, and an environment without any key we hold. Claude Code
 * enforces the JSON schema; zod checks it again. Every rate-limit status is
 * passed to the usage gate.
 */
export function createAsk(
  deps: { gate?: UsageGate; onUsage?: (purpose: string, usage: ModelUsage[]) => void } = {},
): Ask {
  return async (opts) => {
    const t0 = Date.now();
    const abort = new AbortController();
    const onAbort = () => abort.abort();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    let result: Record<string, unknown> | undefined;
    const trace: AskResult<unknown>["trace"] = { toolUses: [], toolResults: [] };
    try {
      for await (const m of query({
        prompt: opts.prompt,
        options: {
          env: agentEnv(),
          model: opts.model,
          tools: opts.tools ?? [],
          ...(opts.tools?.length ? { allowedTools: opts.tools } : {}),
          maxTurns: opts.maxTurns ?? 4,
          settingSources: [],
          permissionMode: "dontAsk",
          strictMcpConfig: true,
          settings: { disableClaudeAiConnectors: true },
          abortController: abort,
          ...(opts.system ? { systemPrompt: opts.system } : {}),
          // zod 4 stamps draft 2020-12 by default, which Claude Code's schema check rejects.
          outputFormat: {
            type: "json_schema",
            schema: z.toJSONSchema(opts.schema, { target: "draft-7" }) as Record<string, unknown>,
          },
        },
      })) {
        if (m.type === "rate_limit_event")
          deps.gate?.observe((m as unknown as { rate_limit_info: RateLimitInfo }).rate_limit_info);
        if (m.type === "result") result = m as unknown as Record<string, unknown>;
        if (m.type === "assistant" && !m.parent_tool_use_id) {
          for (const b of m.message.content as { type: string; name?: string; input?: unknown }[]) {
            if (b.type === "tool_use") trace.toolUses.push({ name: String(b.name), input: b.input });
          }
        }
        if (m.type === "user" && Array.isArray(m.message.content)) {
          for (const b of m.message.content as { type: string; content?: unknown }[]) {
            if (b.type !== "tool_result") continue;
            const c = b.content;
            trace.toolResults.push(
              typeof c === "string"
                ? c
                : Array.isArray(c)
                  ? c.map((x: { type?: string; text?: string }) => (x.type === "text" ? (x.text ?? "") : "")).join("\n")
                  : "",
            );
          }
        }
      }
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
    }
    const usage: ModelUsage[] = Object.entries(
      (result?.modelUsage as Record<string, Record<string, number>>) ?? {},
    ).map(([model, u]) => ({
      model,
      in: u.inputTokens ?? 0,
      cacheRead: u.cacheReadInputTokens ?? 0,
      cacheWrite: u.cacheCreationInputTokens ?? 0,
      out: u.outputTokens ?? 0,
      costUSD: u.costUSD ?? 0,
    }));
    deps.onUsage?.(opts.purpose, usage);
    if (result?.subtype !== "success") {
      throw new AskError(`${opts.purpose}: the model call ended with ${String(result?.subtype ?? "no result")}`, {
        purpose: opts.purpose,
        subtype: String(result?.subtype),
      });
    }
    const parsed = opts.schema.safeParse(result.structured_output);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new AskError(`${opts.purpose}: the answer didn't match its schema (${issues})`, {
        purpose: opts.purpose,
        issues,
      });
    }
    return { value: parsed.data, usage, ms: Date.now() - t0, turns: Number(result.num_turns ?? 0), trace };
  };
}
