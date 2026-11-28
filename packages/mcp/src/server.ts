// The open-academy MCP server, over stdio, for any Claude Code session:
//   claude mcp add open-academy -- node --no-warnings=ExperimentalWarning <repo>/packages/mcp/src/server.ts
// Data lives in OPEN_ACADEMY_DATA (default ~/.open-academy). Keys load at runtime from the
// environment or ~/.config/open-academy/env and are scrubbed from every tool result.
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadKeys } from "@open-academy/config";
import { openRouterEmbed, SegmentIndex, TranscriptStore, VideoSearch } from "@open-academy/engine";
import { CourseStore } from "@open-academy/store";
import { createTools } from "./tools.ts";

const dataDir = process.env.OPEN_ACADEMY_DATA ?? join(homedir(), ".open-academy");
const keys = loadKeys();
const openRouter = keys.get("OPENROUTER_API_KEY");
const tokens = (["APIFY_TOKEN", "APIFY_TOKEN_2", "APIFY_TOKEN_3", "APIFY_TOKEN_4"] as const).flatMap(
  (k) => keys.get(k) ?? [],
);

const tools = createTools({
  store: new CourseStore(join(dataDir, "courses"), { redact: keys.redact }),
  transcripts: new TranscriptStore({ dir: join(dataDir, "cache", "transcripts"), tokens }),
  index: new SegmentIndex({
    file: join(dataDir, "index.db"),
    embed: openRouter
      ? openRouterEmbed(openRouter)
      : async () => {
          throw new Error("no OPENROUTER_API_KEY: set it or put it in ~/.config/open-academy/env");
        },
  }),
  search: new VideoSearch({ dir: join(dataDir, "cache", "search") }),
  redact: keys.redact,
});

const server = new McpServer({ name: "open-academy", version: "0.1.0" });
for (const t of tools) {
  server.registerTool(t.name, { description: t.description, inputSchema: t.inputSchema }, (args) =>
    t.handler(args as Record<string, unknown>),
  );
}
await server.connect(new StdioServerTransport());
