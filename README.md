# open-academy

Drop in a syllabus PDF or type what you want to learn, and get a course: a roadmap of steps in prerequisite order, the right YouTube video for each step (picked by reading the candidates' transcripts, Hindi or English), and practice questions that link to the second in the video where each answer is taught. Runs locally on your own Claude Code.

Version 0.1 works end to end but is early. You can make a course, approve its roadmap, and study it step by step with notes, your professor's hints and checked answers. Editing the roadmap, spaced review, exam mode and generated lessons for steps with no good video are still to come; the order is in [PLAN.md](PLAN.md), one issue per step.

## Run it

You need Node 22.18 or newer, pnpm 10, Claude Code signed in (the agents run on it), `pdftotext` from poppler (`brew install poppler`) for PDFs, and `yt-dlp` for YouTube search.

Transcripts come through an Apify actor, so put `APIFY_TOKEN` in `~/.config/open-academy/env` (and `chmod 600` it). `APIFY_TOKEN_2` to `_4` are optional extra accounts; runs take them in turn.

```sh
pnpm install
pnpm start        # builds the web app and serves it on http://127.0.0.1:4800
```

Courses, your progress and the caches live in `~/.open-academy`, or wherever `OPEN_ACADEMY_DATA` points. The server only listens on 127.0.0.1.

## How a course gets made

1. New course: a PDF, a goal, or both, plus anything true about your setup (your board, your tools). The roadmap is researched, drawn and reviewed until it passes; a 34-step Verilog course took under 4 minutes.
2. Approve the roadmap. For every step it searches YouTube, reads the top transcripts, and picks one whole video, or reads the next few and then says why none is good enough. On a 40-step Cloud Computing course it found a video for 39 steps, 7 of them in Hindi.
3. Practice is written from each step's video, checked by a second model, and topped up where too few survive: 255 questions for that course, at least 5 per step, each linked to the second in the video that teaches its answer where the video covers it.

Next up on the course page ranks the steps you can start now, and marking a step as stressed by your professor moves it up.

## Layout

```text
apps/web          the app (React, on hosanna-ui and MorphScreenUI)
apps/server       local HTTP API (Hono), binds to 127.0.0.1 only
packages/schema   course, step, video and question types (zod), shared by everything
packages/store    courses as versioned files: every change kept, undo, redo, restore
packages/engine   the job runner (journal, live progress, stop, resume, pause at usage limits),
                  syllabus intake, the agents, video search, transcripts, priority
packages/mcp      the open-academy MCP server: courses, videos, transcripts and search as tools
packages/config   keys loaded at runtime and scrubbed from everything written, JSON-lines logging
packages/db       SQLite (built into Node) for progress, answers, marks and jobs, with timestamped migrations
spikes/           one-off experiments, each its own package
```

## Working on it

```sh
pnpm check        # lint, types and tests, the same as CI
pnpm dev          # server plus Vite on http://127.0.0.1:5173
```

The web app's tests drive real Chrome; set `CHROME_PATH` if it isn't in the usual place.

## Use it from Claude Code

The MCP server gives any Claude Code session the course store, video search, transcripts and search inside transcripts:

```sh
claude mcp add open-academy -- node --no-warnings=ExperimentalWarning "$PWD/packages/mcp/src/server.ts"
```

Search inside transcripts uses OpenRouter embeddings, so that part also needs `OPENROUTER_API_KEY`.

Fetching YouTube transcripts goes against YouTube's terms of service. This is a personal study tool; use it for your own learning.
