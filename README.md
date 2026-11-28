# open-academy

Type what you want to learn, or drop in a syllabus, and get a full course: a prerequisite graph you reshape by drag and drop, the right minutes of the right YouTube videos picked by reading their transcripts, practice that schedules itself, mock exams, and a generated lesson wherever no video is good enough. Runs locally on your own Claude Code.

Early days: there's no app to use yet. The build is planned step by step in [PLAN.md](PLAN.md), and each step is an issue. The spikes in `spikes/` are the experiments that settled the risky parts; their results are in the plan.

## Layout

```
apps/server       local HTTP API (Hono), binds to 127.0.0.1 only
packages/schema   course, step and id types (zod), shared by everything
packages/store    courses as versioned files: every change kept, undo, redo, restore
packages/engine   the job runner (journal, live progress, stop, resume, crash recovery), syllabus intake,
                  the architect, researcher and critic agents, video search, transcripts and transcript search
packages/mcp      the open-academy MCP server: courses, videos, transcripts and search as tools
packages/config   keys loaded at runtime and scrubbed from everything written, JSON-lines logging
packages/db       SQLite (built into Node) for progress, reviews, attempts, ratings, caches and jobs, with timestamped migrations
spikes/           one-off experiments, each its own package
```

The web app joins in the roadmap editor phase.

## Working on it

Needs Node 22.18 or newer (it runs the TypeScript directly) and pnpm 10.

```sh
pnpm install
pnpm check        # lint, types and tests, the same as CI
pnpm --filter @open-academy/server start
```

## Use it from Claude Code

The MCP server gives any Claude Code session the course store, video search, transcripts and search inside transcripts:

```sh
claude mcp add open-academy -- node --no-warnings=ExperimentalWarning "$PWD/packages/mcp/src/server.ts"
```

Transcripts come through an Apify actor and transcript search uses OpenRouter embeddings, so it needs `APIFY_TOKEN` and `OPENROUTER_API_KEY`, in the environment or in `~/.config/open-academy/env` (keep that file `chmod 600`). Courses and caches live in `~/.open-academy`, or wherever `OPEN_ACADEMY_DATA` points.

Fetching YouTube transcripts and audio goes against YouTube's terms of service. This is a personal study tool; use it for your own learning.
