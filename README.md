# open-academy

Type what you want to learn, or drop in a syllabus, and get a full course: a prerequisite graph you reshape by drag and drop, the right minutes of the right YouTube videos picked by reading their transcripts, practice that schedules itself, mock exams, and a generated lesson wherever no video is good enough. Runs locally on your own Claude Code.

Early days: there's no app to use yet. The build is planned step by step in [PLAN.md](PLAN.md), and each step is an issue. The spikes in `spikes/` are the experiments that settled the risky parts; their results are in the plan.

## Layout

```
apps/server       local HTTP API (Hono), binds to 127.0.0.1 only
packages/schema   course, step and id types (zod), shared by everything
packages/store    courses as versioned files: every change kept, undo, redo, restore
packages/engine   the job runner: a journal in SQLite, live progress, stop and resume, crash recovery
packages/config   keys loaded at runtime and scrubbed from everything written, JSON-lines logging
packages/db       SQLite (built into Node) for progress, reviews, attempts, ratings, caches and jobs, with timestamped migrations
spikes/           one-off experiments, each its own package
```

The agents, the MCP server and the web app join as their steps start.

## Working on it

Needs Node 22.18 or newer (it runs the TypeScript directly) and pnpm 10.

```sh
pnpm install
pnpm check        # lint, types and tests, the same as CI
pnpm --filter @open-academy/server start
```
