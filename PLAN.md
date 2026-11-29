# open-academy: plan

open-academy turns what you want to learn (typed, a syllabus PDF, or both) into a full course. A local agent built on the Claude Agent SDK draws a prerequisite graph you reshape by drag and drop. It finds the right YouTube video for each step by reading candidates' transcripts, writes practice that schedules itself with FSRS, builds mock exams, and makes its own narrated lesson when no video is good enough. v1 is finished when I've studied one university subject and a Verilog course through it and the success numbers in Phase J hold.
Written 2026-11-28. Since 2026-11-29 estimates are hours of agent work, from how long A, C and D really took; my own time is listed separately on the steps that need me.

Rules for this file:

- It is the source of truth. Every step is also a GitHub issue; after any change here, run the sync and the issues follow. Never change an issue by hand instead of this file.
- A step is done only when its "Done when" holds as written, with the evidence in its status. If it holds only in part, its status says which part.
- Step IDs never change once given. A new step takes the next free number in its phase, wherever it sits in the table; a dropped step stays, marked dropped.

## Decisions

- 2026-11-28: Runs locally on my Mac and uses my own Claude Code, so there's no hosted service and no API key for the agent. People who use the public repo run it with their own Claude Code, or with an API key once that mode exists.
- 2026-11-28: v1 scope is the base app (intake, practice, player) plus six upgrades: the concept graph, the multi-agent durable engine, video intelligence, the mastery model, exam mode and generated lessons. Sandboxed code and SQL labs, the hardware lab, the full smart player, the Rust core and CI evals wait for v2.
- 2026-11-28: The UI goes through its own design-thinking phase (journeys, jobs to be done, clickable prototypes, timed usability tasks) before the real screens are built.
- 2026-11-28: Courses are versioned files plus SQLite for progress and caches. The server binds to 127.0.0.1, so v1 has no sign-in.
- 2026-11-28: Fetching YouTube captions and audio with yt-dlp goes against YouTube's terms. It's for personal use, the audio download for whisper.cpp is off by default, and the README says so.
- 2026-11-28: A1 showed the Agent SDK runs on my claude.ai login (apiKeySource none) and streams rate-limit status (five_hour or seven_day, resetsAt). Added C6 so jobs pause before the limit and resume at the reset instead of failing.
- 2026-11-28: Embeddings go through OpenRouter (text-embedding-3-small at 768 dims) instead of a local model. Measured: 1.5 s for 3 sentences, $0.02 per million tokens, so about $0.01 per course; Moore vs Mealy similarity 0.70, Moore vs normalization 0.15.
- 2026-11-28: Lesson narration uses ElevenLabs across my two Starter accounts, with a monthly character cap because both are shared with my Shorts. On 2026-11-28 the second account had 24,851 of 40,000 characters left (resets 2026-12-19) and the first had 49 (resets 2026-12-10). Kokoro narrates whenever both are out.
- 2026-11-28: A2 go. The engine runs scouts and other narrow agents itself, each as its own Haiku query with outputFormat json_schema, so Claude Code enforces the schema and our job runner owns parallelism and the journal. The Agent tool path also works (Sonnet delegating to a Haiku subagent) and stays for open-ended work like research, with background tasks turned off. Every run sets strictMcpConfig and disableClaudeAiConnectors so only our MCP tools load.
- 2026-11-29: A5 go. The whisper.cpp fallback uses small.en (466 MB, already on this Mac): 40x real time on the M5 GPU and the lowest error rate in A5, below YouTube's automatic captions. 90 videos of about 15 minutes would take about 35 minutes of GPU time. Audio picks the original-language track by id, never plain bestaudio.
- 2026-11-29: A4 no-go as written. Caption fetching from this Mac without a sign-in got rate limited and then bot-flagged within an hour, so a course can't fetch its captions in one burst. F2 becomes a background job that spends a fixed hourly budget (A9 measures it), asks for one exact track per video, and fetches transcripts only for the top 2 candidates per step after the metadata shortlist: about 70 per course instead of 90 to 450. The course is usable while they fill in.
- 2026-11-29: A6 go on the method: OpenRouter embeddings cost about $0.0000023 a segment, and brute-force sqlite-vec stays under 25 ms up to 50,000 vectors, so v1 needs no approximate index.
- 2026-11-29: A7 go. A whole course costs about $0.69 at list price and under 6% of a 5-hour window, so several courses fit in one window and C6's pause is a safety net, not the normal path.
- 2026-11-29: Transcripts come from whisper.cpp small.en on each video's audio (my call, A10), and the video's human caption track is used instead when it has one. YouTube's automatic captions are never used: in A5 they had 8% and 25% word error against whisper's 4 to 5%. This replaces the 2026-11-28 line that kept audio download off: for my own use it's on, and it can be switched off in settings; the README still says it goes against YouTube's terms. Whisper skips the caption endpoint that was refused first, but every video still needs one player request, so A9's budget still applies.
- 2026-11-29: Embedding models compared on the 110 A6 segments: text-embedding-3-small, nvidia/nemotron-3.5-embed-1b:free and perplexity/pplx-embed-v1-0.6b all put the right video first on 4 of 4 queries; the gap between the weakest relevant query and an unrelated control was 0.104, 0.038 and 0.058. Staying with text-embedding-3-small at about $0.0023 per 1,000 segments, since it separates best; the free model is the fallback if credit runs out. That was only 4 queries over 3 videos, so F4 checks again on 20 labelled pairs.
- 2026-11-29: The YouTube load is split (my idea, A11). Candidates' transcripts come through Apify's scrape-creators actor at $0.001 a video on two of my free accounts, not the one outreacher uses, so this Mac only sends YouTube the searches and the picked clips' requests. Those transcripts are only used to judge candidates and may be speech recognition; a picked clip's transcript is still its human caption track or whisper, as A10 says. Fetching the top 5 candidates per step costs about $0.18 a course, so one free account's $5 a month covers about 28 courses and two cover 56.
- 2026-11-29: All four of my free Apify accounts serve open-academy (my call), $20 a month, about 110 courses at $0.18 each. Two of them are also used by my other projects (outreacher and collegerank), so they share that credit.
- 2026-11-29: Work goes shortest doable phase first (my call): A9 runs in the background while C starts, since nothing in C waits on YouTube. B runs once I've done the B1 walkthrough.
- 2026-11-29: The stack for C: a pnpm workspace on Node 22, which runs TypeScript directly (type stripping), so the server and engine have no build step; TypeScript 7 for type checks, Biome for lint and format, node:test for tests. The web app joins in B6 or E1.
- 2026-11-29: Phase C gate holds (CI green on cae1cfa, 57 tests; foreign origins refused). It was estimated at 2.25 days and took about an hour of focused agent time, so the C estimates were far too high for code without UI or model calls; the estimates for phases with agents, UI and my own checks stay as they are until D shows how those go.
- 2026-11-29: The engine uses @anthropic-ai/claude-agent-sdk 0.3.332, newer than the two-week rule I use for other packages, because every spike measured its behaviour on that version and it matches my installed Claude Code 2.1.332.
- 2026-11-29: A9 go. Requests from this Mac to YouTube stay at 40 an hour, one at a time with jittered gaps; at that pace 2 hours brought no 429 or bot check. A course's picked clips (about 35) then take under an hour, run as a background job.
- 2026-11-29: Re-sequenced so the app is usable first and features are added on top (my call). Phases B and E to J are replaced by K (usable v0.1: make a course, see it as a list, a clip per step, practice and the player), L (a week of real use, then FSRS reviews, mastery and short-answer grading), M (the drag-and-drop editor and the full usability rounds), N (whisper accuracy, hybrid retrieval and the blind test), O (exam mode), P (the pre-test and generated lessons) and Q (release). Steps keep their ids and issues. B1, B2 and B6 come first in K because they shape the first screens. B4's separate prototype is dropped: the real app is tested instead. F4 moves to N, since v0.1 can use the embedding search D5 already has.
- 2026-11-29: No clips (my call): each step gets the right whole video, judged by reading candidates' transcripts for coverage and depth, which was the original idea. Cutting a start and end out of a video saved scrubbing only in long lectures, and cost fragile cut points and more moving parts. F4 (finding the right minutes) is dropped, F5 picks whole videos, the player plays the video, and questions still point to the second in the video that teaches their answer. The schema's clips become one picked video per step in F5.
- 2026-11-29: New estimates from what A, C and D really took (git history): A was estimated at 3 days and took about 3 h, much of it waiting out YouTube; C took about 30 min against 2.25 days, D about 50 min against 3. A backend step estimated at half a day took 4 to 16 min, about 10 on average. There's no UI data yet, so UI steps are put at three times that until K1 measures it. What's left comes to about 29 h of agent work. The limits now are my 5-hour usage windows (about 2 to 2.5 h of agent work each at this conversation's size), YouTube's 40-an-hour pace for real courses, and my own time on the steps that need me, most of all the week of real use in L.
- 2026-11-28: API keys already on the machine may be used (OpenRouter for embeddings, ElevenLabs for narration). They load from the environment or a git-ignored local config, never from the repo, logs or course files.

## Phases

The order since 2026-11-29: the app becomes usable first (K), I start studying with it, and everything after that is added on top, so what real use shows can change the order of L to P.

| Phase | Name | Time | Starts after | Gate |
|---|---|---|---|---|
| A | Spikes: prove the risky parts | 3 days estimated, took about 3 h | now | Every spike has a measured result and a go or no-go under Decisions; each no-go has a replacement step |
| C | Foundation | 2 days estimated, took about 30 min | A | CI green; course store, migrations and job runner tests pass; the server refuses requests from any origin but its own |
| D | Engine: intake, concept graph, agents | 3 days estimated, about 50 min so far | C | Both test-case graphs (one university subject, Verilog) pass validation, and I rate both 4 of 5 or better |
| K | Usable v0.1: make a course, watch the right video, practise | about 10 h, plus 2 h in the background and 1.5 h of mine | C (D's checks finish alongside) | In the app I turn my Cloud Computing PDF and the Verilog goal into courses and study 5 steps of each end to end (each step plays the video picked for it, answers save, steps get marked done); I start a course and study a step unaided, each in under 60 s; the browser check shows 0 console errors at 390 and 1280 px |
| L | Make it stick: a week of real use, reviews and mastery | 2.5 h, plus a week of my study | K | A week of real study is logged as issues; FSRS and mastery tests pass with a mocked clock; tonight's view lists exactly the due cards |
| M | Make it mine: the roadmap editor and the UI, tested | 6.5 h, plus 1.5 h of mine | L | I do all 5 usability tasks unaided, none over 60 s, and rate every screen 4 of 5 or better for "obvious what to do next"; the editor's browser tests pass |
| N | Better videos | 1 h, plus 30 min of mine | K | In a blind test on 10 Verilog steps I prefer our video over YouTube's first result on 7 or more |
| O | Exam mode | 3 h, plus a mock paper of mine | L | A mock paper in the university's pattern is generated and graded; I rate its realism 4 of 5 or better |
| P | Extras: pre-test and generated lessons | 4.75 h, plus 30 min of mine | N | For 3 steps with no good video, I rate the generated lesson 4 of 5 or better; the pre-test marks known steps skipped, undoably |
| Q | Release | 1.5 h | M, N | 70% or more of steps finished across both courses, the blind video test still holds, and v0.1.0 is tagged with a README showing real screenshots |

## Where it stands on 2026-11-29

| Phase | State |
|---|---|
| A | Done 2026-11-29, gate holds: every spike has its result and a go or no-go below |
| C | Done 2026-11-29, gate holds: CI green on cae1cfa, 57 tests |
| D | D2, D3 and D5 done; D1 and D4 wait on my checks, and so does the gate (I rate both roadmaps) |
| K | Not started; B1 needs my walkthrough first |
| L | Not started |
| M | Not started |
| N | Not started |
| O | Not started |
| P | Not started |
| Q | Not started |

## Phase A: Spikes: prove the risky parts (3 days estimated, took about 3 h)

### A.1 Engine

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| A1 | Drive Claude Code from a local Node server through the Agent SDK, on my own login, streaming events to a page | A run started from a test page streams at least one event per tool call, writes a file, and works with no API key in the environment (falls back to `claude -p --output-format stream-json` if the SDK can't) | 0.5 day | done 2026-11-28: spikes/a1-agent, run from the page in headless Chrome (check-page.mjs). Init said apiKeySource "none" (claude.ai login, no key in env), model claude-haiku-5-5, Claude Code 2.1.332. Write and Read each streamed a tool event and a result, hello.md written, 3 turns in 4.1 s, 278 output tokens plus about 30-46k cached prompt tokens read per run. The stream also carries rate_limit_event (status, five_hour or seven_day, resetsAt) | engine | |
| A2 | Call a Haiku subagent and an open-academy MCP tool from that run | The log shows the MCP tool called and a Haiku subagent returning schema-valid JSON, with the model ids recorded | 0.5 day | done 2026-11-28: spikes/a2-subagent-mcp. run.mjs: the main agent (claude-sonnet-5-5) called mcp__open-academy__search_videos, then sent 2 videos to the scout subagent; the scout ran on claude-haiku-5-5, called video_details, and both replies passed the zod schema (use at depth 4, skip at depth 2). 4 turns, 14.5 s, $0.028 Sonnet plus $0.0006 Haiku at list price. direct.mjs: the same scout run by our code as its own Haiku query with outputFormat json_schema, valid on 2 of 2, 11-13 s each. Gotchas: Agent calls run in the background unless CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1; tools: [] also removes Agent; claude.ai connectors load unless disableClaudeAiConnectors; zod 4 schemas need target draft-7 | engine | |
| A3 | A journaled job that survives a crash | A 3-stage job killed with `kill -9` mid-stage resumes from the last finished stage with no stage run twice, in an automated test | 0.5 day | done 2026-11-28: spikes/a3-journal, `pnpm test`, 6 of 6 passing, 5 runs in a row. A worker process running a 3-stage job is killed with SIGKILL mid-outline, mid-videos, mid-practice and just after videos committed; each time a fresh process resumes, skips every stage finished before the kill, reruns only the interrupted attempt, and returns the same output, and the journal holds exactly one finished attempt per stage (a partial unique index makes a second one impossible). A thrown stage marks the job failed and a rerun retries only that stage. Built-in node:sqlite (SQLite 3.51.2), WAL, synchronous FULL, no dependencies. Rule it sets for the engine: a stage changes the world only through its returned output, or idempotently | engine | |

### A.2 Video pipeline

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| A4 | Captions at course scale, paced and cached | 30 steps x 3 videos: at least 85 of 90 transcripts fetched in under 10 min, a rerun is 100% cache hits, and the number of HTTP 429s is logged | 0.5 day | done 2026-11-29: through Apify (A11), spikes/a4-captions `node fetch.mjs --source apify`. All 90 videos in one actor run: 50 s, $0.09, 0 requests from this Mac, so 0 429s; 88 returned the video's own transcript (65 English; 18 Hindi, 3 Arabic, 2 Tamil, which F1's language filter drops) and 2 returned nothing. A rerun was 90 of 90 cache hits with no network, in 2 ms. Before that: Requests from this Mac without a sign-in got blocked within the hour, so 85 of 90 in 10 min didn't happen. Run 1, 3 at a time: 3 transcripts, then 429 inside the first minute. One 429 cleared after about 60 s, but after a few more requests the caption endpoint answered 429 for about 25 min (23:46 to roughly 00:10) even at one request every 3 s. Fetching 90 track lists in 82 s brought the 429 back, and at 00:25 the player itself answered "Sign in to confirm you're not a bot", so all YouTube traffic stopped. About 10 caption downloads worked in 50 min. Also found: `--sub-langs en` silently takes speech recognition when the human track has an id like en-j3PyPqV-e1s, so fetch.mjs now reads the track list and asks for exactly one track; search results include other-language videos (a Tamil one for IaaS). A9 measures a rate that works, A10 is my call on the source | video | |
| A5 | whisper.cpp on the Mac's GPU (Metal) with word timestamps, opt-in | A 30-minute lecture transcribed with the real-time factor measured on this Mac, and a 2-minute stretch compared with the captions by word error rate | 0.25 day | done 2026-11-29: spikes/a5-whisper. The first 30 min of MIT OCW 6.1200 lecture 4 (gVdrFsnOo_s), from its original English audio track (the video also has AI-dubbed tracks, so plain bestaudio is unsafe). whisper.cpp 1.8.4 on the M5 GPU (Metal): small.en took 45.5 s, real-time factor 0.025 (40x); large-v3-turbo-q5_0 took 72.3 s, 0.040 (25x); word timestamps add 2 to 5 s. Word error rate against the human captions at 10:00-12:00 and 25:00-27:00: small.en 4.7% and 3.6%, turbo 6.3% and 17.9% (it writes "Q n" for "qn"), YouTube's own automatic captions 25.1% and 7.6%. With yt-dlp 2026.11.23 the 81 min audio (28 MB) downloaded in 18 s; 2026.10.26 failed the n challenge and crawled at about 24 KB/s | video | |
| A6 | Embeddings through OpenRouter (text-embedding-3-small, 768 dims) into sqlite-vec from Node | 1,000 transcript segments embedded and indexed, time and cost measured, top-5 query under 50 ms | 0.25 day | done 2026-11-29: 1,000 real segments (45 s windows from the 65 English transcripts of A4) embedded in 18 s, 11 requests, 131,510 tokens, $0.0026; index built in 42 ms, 3.9 MB. Top-5 queries 0.7 to 1.3 ms p50, under 2.5 ms p95. On 4 answerable probes the top hit came from a video A4 picked for that step, 4 of 4, at similarity 0.57 to 0.78; an unrelated control scored 0.38. Before that: the method holds; the 1,000 real segments wait on A4. 110 real segments (45 s windows from 3 videos, 82 min) embedded through OpenRouter in 2.9 s, 12,754 tokens, $0.00026, so 116 tokens a segment and about $0.0023 for 1,000. Top-5 queries took 0.3 to 0.75 ms; relevant queries scored 0.60 to 0.68 on the right video, and a control query with nothing in the corpus scored 0.29. Random vectors (synthetic): 0.46 ms at 1,000, 4.6 ms at 10,000, 23 ms at 50,000 (p50). sqlite-vec 0.1.7 loads into node:sqlite with allowExtension | video | |
| A9 | Find a request rate YouTube tolerates from this Mac, once the block clears | A fixed hourly budget of single requests (one player request and one audio or caption download per video, never parallel) runs for 2 hours with 0 429s and no bot check, at the highest budget tried; F2 paces to it | 0.25 day | done 2026-11-29: spikes/a9-pace at 40 units an hour (a step search plus one low-bitrate audio download, one at a time, jittered), 19:33 to 21:33 UTC: 82 units, 0 429s, no bot check; 80 of 82 searches and 79 of 82 downloads worked, 400 MB in all. The 5 failures were 4 dropouts of my own network (no route to host) and 1 refused audio file (403) for one video. Only 40 an hour was tried | video | |
| A10 | Decide where transcripts come from: YouTube captions, whisper on the audio, cookies from a secondary Google account, or a paid transcript API | My choice is under Decisions | 0.1 day | done 2026-11-29: my call, whisper.cpp on the audio, with the video's human caption track used instead when it has one; YouTube's automatic captions are never used. Recorded under Decisions | video | owner |
| A11 | Transcripts through Apify actors, so YouTube requests come from Apify's proxies instead of this Mac | For the same test videos, success, time, cost, timestamps and track kind measured for 2 actors, and the one picked is under Decisions | 0.25 day | done 2026-11-29: spikes/a11-apify. scrape-creators/best-youtube-transcripts-scraper: 4 of 4 test videos, then 4 English plus 1 Hindi of 6 misses, then 88 of 90 in A4; $0.001 a video, timestamps in ms, the video's own language, but no human or generated flag (it gave the MIT lecture's speech recognition, not its human track). supreme_coder/youtube-transcript-scraper: found the human track and flags generated ones, but in A4 46 of 90 came back and a retry of 6 failed with proxy 502s, still charged at $0.001 each. Total spent about $0.20 of one free account's $5 | video | |

### A.3 Budget and voice

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| A7 | Usage cost of one whole course on my plan | Tokens per stage recorded for one subject course built by a rough end-to-end script; either it fits in one 5-hour usage window, or the plan changes and the change is under Decisions | 0.25 day | done 2026-11-29: spikes/a7-course-cost on Cloud Computing (PAMCA601). Architect, critic and revise on Sonnet gave 35 steps (1,515 min, acyclic, no dangling prereqs; the critic scored 5/4/4/4 and its 12 issues were fixed), the assessor wrote 175 questions in 7 calls, and 35 Haiku scouts ran over the A6 index. List price per stage: architect $0.063, critic $0.051, revise $0.141, assessor $0.401, scouts $0.033, so about $0.69 a course; 55k Sonnet and 24k Haiku output tokens; 3.5 min plus 44 s for the scouts. The 5-hour window went from 7% to 13% during the build, which includes other use on the account (it rose another 6 points in the next minutes with no open-academy run going), so a course takes under 6% of a window. Narrow calls run with `tools: []`, about 2,300 prompt tokens each | engine | |
| A8 | Pick the narration voice for generated lessons | Key names found on the machine are listed (never values); 30 s of the same script from local Kokoro and from one key-based voice; I pick one, recorded under Decisions | 0.25 day | dropped 2026-11-28: decided without a spike. ElevenLabs is the voice (my pick) with Kokoro as the fallback; the ElevenLabs Starter plan has 49 of 40,000 characters left until 2026-12-10, so the voice work moved to I6 in Phase I | lesson | owner |

Exit: every A step has its number or result in its status, and Decisions has a go or no-go line for each.

## Phase C: Foundation (2 days estimated, took about 30 min)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| C1 | Workspace layout (app, server, engine, mcp, schema), strict TypeScript, lint, tests, CI | CI runs lint, types and tests on every push, and a deliberately broken test makes it fail | 0.5 day | done 2026-11-29: pnpm workspace (apps/server on Hono, packages/schema on zod), TypeScript 7 strict with noUncheckedIndexedAccess and exactOptionalPropertyTypes, Biome recommended rules, node:test. CI run 46182021545 on 4d152f9 passed lint, types and tests; a branch with a broken assertion (run 46182072381) failed at Tests with "200 !== 201", and the branch is deleted | infra | |
| C2 | Course schema (zod) and a versioned course store with undo, redo and history | Tests: write, undo, redo, restore version N, and the schema rejects a graph with a cycle or a dangling prerequisite | 0.5 day | done 2026-11-29: packages/schema (Course, Step, Clip in zod; graphProblems finds duplicate ids, dangling prerequisites and cycles, with the cycle's path) and packages/store (CourseStore: gzipped snapshot per version, versions.jsonl, head with a redo stack, atomic temp-and-rename writes). 17 tests: write, undo, redo, restore version N, a write after undo clears redo, an invalid course changes nothing, state survives a new store, 20 edits then 20 undos give the original, cycle and dangling prerequisite rejected. CI green on 67c55db | data | |
| C3 | SQLite with timestamped migrations: progress, FSRS cards, attempts, ratings, caches, jobs | Migrations apply on an empty database and roll back cleanly, in a test | 0.25 day | done 2026-11-29: packages/db on node:sqlite, 3 migrations named <14-digit timestamp>_<name>.up.sql with a .down.sql each. 8 tests: up on an empty database creates all 8 tables and a second up does nothing; down returns it to only schema_migrations and up works again; one-at-a-time down runs in reverse order; a failing migration leaves the version before it; an applied migration edited on disk is refused by checksum; a missing down or a badly named file is refused; foreign keys are on. CI green on 8acdf1a | data | |
| C4 | The job runner: journal, SSE progress, stop and resume (A3 promoted to real code) | Tests: start, stream, stop and resume a job; a crash mid-stage resumes without repeating a finished stage | 0.5 day | done 2026-11-29: packages/engine JobRunner on the C3 tables (queue with a concurrency limit, AbortSignal and progress callback per stage, recover() at startup) plus SSE, stop and resume routes in apps/server. 13 tests: start and stream (snapshot, stage and progress events, done) in the engine and over HTTP; stop over HTTP mid-stage ends the stream within 250 ms and resume streams outline:skip then the rest; a failed stage retries alone; the queue keeps its limit; a separate process killed with SIGKILL mid-outline, mid-videos, mid-practice and just after a commit is recovered by a new process with every stage finished exactly once. CI green on 1afbe6d | engine | |
| C6 | Pause jobs before my usage limit and resume at the reset, from the SDK's rate_limit_event | Test with recorded events: an allowed_warning or rejected event pauses the job after the current stage, and it resumes on its own at resetsAt | 0.25 day | done 2026-11-29: UsageGate in packages/engine, wired into the server's JobRunner. 6 tests on the allowed_warning recorded in A2 (5-hour window at 92%) and rejected, allowed and 7-day events built on its shape: the warning and the rejection pause the job after the stage that saw them, with resume_at 2026-11-28T18:40:00Z; a minute before that it's still paused, at resetsAt it carries on without rerunning the finished stage; allowed and a 7-day warning don't pause; stopping cancels the wake-up; after a restart recover() wakes it at the reset. A fake clock drives it. CI green on d387556 | engine | |
| C5 | Local server safety: 127.0.0.1 only, origin check, keys loaded at runtime and never logged | Tests: a request with a foreign Origin is refused; a scan of logs and course files after a full run finds no key values | 0.25 day | done 2026-11-29: apps/server guard plus packages/config. 13 tests: a foreign Origin is refused on GET and POST (another local port too), a foreign Host is refused (DNS rebinding), a cross-site Sec-Fetch-Site without Origin is refused, our own origins and curl get in, refused requests are logged without headers. The full-run test makes fake keys at run time, runs a job that logs them, puts them in progress, output, a course and an error, then scans every file written (gzip unpacked) and the API response: 0 hits, and with the runner's redaction removed it fails on open-academy.db-wal. Live check with my real key file: foreign origin 403, own origin 200, the log lists key names only, 0 key values in the data folder or stdout. Agents get an environment without the keys (agentEnv). CI green on cae1cfa | infra | |

Exit: CI green with every C test passing.

## Phase D: Engine: intake, concept graph, agents (3 days estimated, about 50 min so far)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| D1 | Intake: a typed goal and/or PDFs become a normalized topic list (module, topic id, hours) | The syllabus PDFs I use all parse into topic lists, and I confirm 3 of them match the PDF | 15 min of mine | partial 2026-11-29: all 13 PDFs in my MCA Syllabus folder parse; my check of 3 lists against their PDFs is still to do. packages/engine/src/intake reads the structure in code (module hours add up to each syllabus's total in all 13) and Haiku splits each module into topics copied word for word, checked in code: 60 of 61 studyable modules passed first time, 1 after a retry, none fell back to rules, and topics cover at least 98% of every module's text. 2 min and about $0.05 at list price for all 13. Lost "ti" ligatures in one PDF are repaired from the system dictionary (5 words). 13 tests with a fake model in CI. Lists in ~/.open-academy/intake | engine | owner |
| D2 | Architect agent: builds the concept graph (outcomes, prerequisites, minutes, syllabus topic ids) | For the subject and for Verilog the graph is acyclic, and in syllabus mode every syllabus topic maps to at least one step, checked in code | 0.75 day | done 2026-11-29: packages/engine/src/agents/architect.ts on Sonnet; code checks the course schema (no cycles, no dangling prerequisites) and, with a syllabus, that every topic is taught and no unknown id is used, sending problems back for up to 2 revisions. Cloud Computing (PAMCA601, from D1's 60 topics): 33 steps, 22.7 h, 36 prerequisite links, 60 of 60 topics taught, passed first round, $0.055, 26 s. Verilog on my Mimas A7 (typed goal): 30 steps, 21.3 h, 45 links, from board setup and first testbench to a UART echo test and a capstone, passed first round, $0.045, 28 s. Both saved in the course store as version 1. 5 tests with a fake model: a cycle and missing topics are sent back and fixed, still broken after 2 revisions fails with the reason | engine | |
| D3 | Researcher agent: what the field treats as essential, for typed goals | The Verilog graph's structure cites at least 5 sources, stored with the course | 0.5 day | done 2026-11-29: packages/engine/src/agents/research.ts, Sonnet with WebSearch and WebFetch; a source counts only if its link appeared in what the tools returned. For the Verilog goal: 6 searches and 5 fetches in 50 s ($0.20), 9 sources kept and 0 dropped (Numato's Mimas A7 docs, AMD UG937 Vivado simulation, Pong Chu's FPGA Prototyping by Verilog Examples contents, UW CSE 371, Mississippi State ECE 4743, KFUPM COE 405, CU Boulder ECEA 5361, Nandland's UART page, HDLBits). The architect then built 33 steps (25.8 h, 48 links) where every step cites sources and all 9 are cited, checked in code; saved with the 9 sources as version 2 of the Verilog course. Found on the way: a rebuild took a new course id from the new title, so the architect now takes the course id (fixed, with a test). 4 research tests with a fake model: unseen links dropped and renumbered, a retry when fewer than 5 are real, the architect must cite 5 real ones | engine | |
| D4 | Critic agent with a rubric; the architect revises until it passes (3 rounds at most) | Rubric scores logged per round for both test cases, and I rate the final Verilog roadmap 4 of 5 or better | 15 min of mine | partial 2026-11-29: scores are logged per round for both courses (~/.open-academy/reviews/*.jsonl); my rating of the final Verilog roadmap is still to do. packages/engine/src/agents/critic.ts on Sonnet scores coverage, order, granularity, outcomes and practice; it passes at 4 or more on all with no major issue. The first version didn't converge (Verilog stuck at order 3 and outcomes 3, Cloud oscillated and grew from 33 to 40 steps), so the critic now re-checks its own last review, the best-reviewed version wins over the last, and revisions keep the step count within 20%. After that: Cloud Computing passed in round 2 (5/4/4/5/4, 0 major; version 5, 40 steps, 29.5 h, $0.17); Verilog passed in round 2 (4/4/4/4/5, 0 major; version 7, 39 steps, 29.4 h, $0.23). Found on the way: Numato's page made the roadmap send me to buy a USB-serial adapter, so courses now carry a setup field (facts I've checked on my own board, which win over any source); with it, the UART steps use the on-board FT2232H on M16/N16 and /dev/ttyUSB0. A revision citing URLs as sources crashed the run; citations are now always checked and schema errors go back to the architect. 7 critic tests and 7 architect tests | engine | owner |
| D5 | The open-academy MCP server: course read and write, search, transcripts, retrieval | A plain Claude Code session builds a small course from chat using only these tools | 0.75 day | done 2026-11-29: packages/mcp, 9 tools over stdio (list, read, write, history, undo and restore courses; search_videos; get_transcripts; search_transcripts) on the course store, Apify transcripts spread over my four accounts (the next takes over when one is out of credit), sqlite-vec search with OpenRouter embeddings, and yt-dlp search paced 10 s apart. The demo: `claude -p` with `--tools ""` (no built-in tools offered), `--strict-mcp-config` and only mcp__open-academy__* allowed, on my login (apiKeySource none), asked for a Moore and Mealy course. It made 15 calls, all to these tools (3 searches, 3 transcript reads, 6 transcript searches, a list, a write, a read), wrote a 7-step course with a clip per step, accepted on the first write, in 16 turns, 109 s, $0.19 at list price. One call hit a network dropout ("fetch failed") and it carried on. Its feedback that long transcripts were cut at 6000 characters led to continuesAt and a from parameter. 6 tests, including the real server over stdio with an MCP client | engine | |

Exit: both graphs pass validation and I rate both 4 of 5 or better.

## Phase K: Usable v0.1: make a course, watch the right video, practise (about 10 h, plus 2 h in the background and 1.5 h of mine)

### K.1 Before building

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| B1 | Empathize: walk through how I study today for a university subject and for Verilog | Two journey maps in docs/design/ (steps, tools, where I get stuck, what I give up on) with the pains ranked by me | 15 min, plus 45 min of mine | todo | design | owner |
| B2 | Define the jobs to be done and the 5 usability tasks with their targets | A jobs-to-be-done list in my words and 5 timed tasks (start a course, reshape the roadmap, study a step, do tonight's reviews, take a mock exam), agreed by me | 15 min, plus 5 min of mine | todo | design | |
| B6 | The visual system on MorphScreenUI: pastel jobs for open-academy, type, screen templates | A one-page sheet mapping each pastel to one job in open-academy, plus 3 key screens built in MorphScreenUI with 0 tells from the human-ui scanner | 1 h | todo | design | |

### K.2 Make a course and see it

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| K1 | The web app: React and Vite on hosanna-ui with MorphScreenUI, served by the local server: course list, new course, course and step pages | `pnpm start` serves it on 127.0.0.1, every page shows my real courses, the browser check shows 0 console errors at 390 and 1280 px, and the human-ui scanner finds 0 tells | 2 h | todo | ui | |
| K2 | Make a course in the app: drop in a syllabus PDF and/or type a goal (with my setup), and intake, research, architect and critic run as one job | From the app, my Cloud Computing PDF and the Verilog goal each become a course that passes the D checks, with every stage shown as it runs | 1.5 h | todo | engine, ui | |
| E4 | Live agent progress with stop and resume | A course build streams each stage into the panel, Stop halts it within 2 s, and Resume carries on | 45 min | todo | ui | |
| K3 | The roadmap as a list with simple edits: rename, change the outcome or minutes, reorder, add, delete, with undo | Browser test: each edit saves a version, undo brings back the one before, and an edit that would break a prerequisite is refused with the reason | 1 h | todo | ui | |
| E5 | Approve the roadmap, which starts the video and practice jobs | Approving queues both jobs and the course page shows their progress | 30 min | todo | ui | |

### K.3 The right video for each step

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| F1 | Shortlist by metadata: queries per step, duration, channel and spoken-language filters | Each step of the Verilog course gets 8 to 15 candidates, and duplicates and shorts are removed | 20 min | todo | video | |
| F2 | Transcript cache, content-addressed with BLAKE3: candidates' transcripts through Apify (A11), then each picked video's transcript from its human caption track or whisper on its audio, with this Mac's requests paced to A9's budget; the top 5 candidates per step | A full course fills its transcripts with no unrecovered 429 or bot check; a rerun makes no network calls for cached videos | 20 min | todo | video | |
| F5 | Haiku scouts read the candidates' transcripts and pick the right whole video per step, with a coverage note and depth score, preferring videos mostly about the step; the course schema's clips become one picked video per step | Every step gets a picked video or an explicit "no good video" flag, with the judged transcripts stored as evidence | 30 min, plus about 2 h in the background | todo | video | |

### K.4 Study a step

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| G1 | Assessor agent: MCQs with a reason for each wrong option, numericals with tolerance, short answers with a rubric, each saying where in the step's video it's taught | Every step gets at least 5 questions that pass the critic, and each one links to the second in the step's video that teaches its answer | 45 min | todo | practice | |
| G2 | The step player: the step's video (youtube-nocookie), notes, questions, mark done | Browser test: a step plays its video, answers save, and marking done updates the graph | 1 h | todo | ui | |

Exit: K's gate holds; from here I study with it and the rest is added on top.

## Phase L: Make it stick: a week of real use, reviews and mastery (2.5 h, plus a week of my study)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| J1 | Study with it for real: the subject course and the Verilog course | A week of use with every problem logged as an issue | a week of my study; fixes as they come | todo | release | owner |
| G3 | FSRS reviews (ts-fsrs) and a "tonight" view | With a mocked clock, a card answered "good" comes back on the date FSRS gives, and tonight's view lists exactly the due cards | 1 h | todo | practice | |
| G4 | Mastery per concept, spread along the prerequisite graph, shown as a heatmap | Tests: a failed prerequisite lowers mastery of what depends on it; the heatmap colours match the stored values | 1 h | todo | practice | |
| G6 | Short answers graded against the rubric, with an override | A graded answer shows which rubric points it met, and overriding the grade updates mastery | 30 min | todo | practice | |

Exit: the L tests pass and the week of use is logged; what it showed can reorder M to P.

## Phase M: Make it mine: the roadmap editor and the UI, tested (6.5 h, plus 1.5 h of mine)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| B3 | Ideate 2 or 3 genuinely different concepts for reshaping a roadmap and for the study flow, after a week of real use | Annotated wireframes in docs/design/ that differ in how each flow works, not in colour; I pick one per flow | 1 h, plus 15 min of mine | todo | design | |
| B4 | A clickable low-fidelity prototype of the chosen flows, with real content | All 5 tasks can be done in the prototype using one real syllabus and the Verilog topic, with no lorem ipsum | 0.75 day | dropped 2026-11-29: the app is usable first now, so the usability tasks run on the real screens (K's gate, then B5) instead of on a separate prototype | design | |
| E1 | Graph canvas (xyflow with elkjs layout), a list view, and room for the mastery heatmap | A 60-step graph lays out with no overlapping nodes and pans and zooms at 60 fps on this Mac, measured | 2 h | todo | ui | |
| E2 | Drag-and-drop editing: move, reorder, add, delete, connect prerequisites, with warnings | Browser tests: dropping a step before its prerequisite shows a warning, and a cycle can't be created | 2 h | todo | ui | |
| E3 | Undo and redo, version history, keyboard shortcuts and a command palette | Browser tests: 20 mixed edits then 20 undos give back the original graph; every action can be reached from the keyboard | 1 h | todo | ui | |
| B5 | Test the real app with me on all 5 tasks, fix, test again | I do all 5 tasks unaided, none over 60 s, and rate every screen 4 of 5 or better for "obvious what to do next"; times, errors and ratings are recorded per round | 30 min, plus 1 h of mine | todo | design | owner |

Exit: B5's numbers hold in the last round.

## Phase N: Better videos (1 h, plus 30 min of mine)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| F4 | Topic segmentation, OpenRouter embeddings, sqlite-vec plus BM25 hybrid retrieval | For 20 hand-labelled step and segment pairs, the right segment is in the top 3 for at least 16 | 1 day | dropped 2026-11-29: no clips, so nothing needs the right minutes inside a video; scouts judge whole transcripts. The embedding search from D5 stays for the MCP tools | video | |
| F3 | whisper.cpp small.en on each video's original-language audio track, with word timestamps, as a background GPU queue | A video without human captions gets a transcript with word timestamps; with audio download switched off in settings, no audio is ever downloaded (test) | 30 min | todo | video | |
| F6 | Blind test: our video against YouTube's first result on 10 Verilog steps | I prefer ours on 7 or more of 10 without knowing which is which | 30 min, plus 30 min of mine | todo | video | owner |

Exit: F6 holds.

## Phase O: Exam mode (3 h, plus a mock paper of mine)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| H1 | Past papers in: PDFs become a question bank tagged to graph topics | At least 3 past papers I provide are parsed, and 90% of their questions are tagged to a topic I agree with | 45 min, plus 15 min of mine | todo | exam | owner |
| H2 | Topic weights from how often topics appear, shown on the graph | The 5 heaviest topics are highlighted on the graph and the weights are stored | 15 min | todo | exam | |
| H3 | Mock paper generator in the university's pattern (sections, marks, time) | A generated paper matches the pattern's section and mark counts exactly, checked in code | 30 min | todo | exam | |
| H4 | Timed exam screen, rubric grading and per-topic feedback that feeds mastery | I take one mock paper; it's graded with per-question rubric notes, and topic mastery changes to match | 1.5 h, plus one mock paper of mine (1.5 to 3 h) | todo | exam | |

Exit: I rate the mock paper's realism 4 of 5 or better.

## Phase P: Extras: pre-test and generated lessons (4.75 h, plus 30 min of mine)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| G5 | A diagnostic pre-test that skips what I know, and Elo-style difficulty for questions and for me | After the pre-test, steps I clearly know are marked skipped and can be undone; question choice follows the ratings in a test | 45 min | todo | practice | |
| I1 | Find the gaps: steps with no video that passed | The course page lists gap steps with the reason each failed | 15 min | todo | lesson | |
| I2 | Lesson writer: a script and scene plan for a gap step, grounded in sources | Each script cites its sources and passes the critic's rubric | 30 min | todo | lesson | |
| I3 | Narration through ElevenLabs, falling back to Kokoro | A 3-minute script becomes audio with word or sentence timings; with the cap or balance used up, the same script is narrated by Kokoro instead of failing | 30 min | todo | lesson | |
| I6 | ElevenLabs for lessons across my two accounts: a monthly character cap for lessons, the live balance of each account checked before each lesson, keys read from the Keychain | Tests with a stubbed API: a lesson goes to the account with room, and to Kokoro when both are over the cap or out of characters; no key appears in logs, files or the repo; I pick the voice from 3 samples | 30 min, plus 10 min of mine | todo | lesson | owner |
| I4 | Render an animated explainer (HyperFrames) synced to the narration | A gap step gets an MP4 under 50 MB that plays in the step player, with captions | 2 h | todo | lesson | |
| I5 | Judge 3 generated lessons | I rate each 4 of 5 or better, or what fails is written down and fixed | 15 min, plus 20 min of mine | todo | lesson | owner |

Exit: I5 holds.

## Phase Q: Release (1.5 h)

| Step | What | Done when | Est. | Status | Area | Owner |
|---|---|---|---|---|---|---|
| J2 | Measure the success numbers | 70% or more of steps finished across both courses, the blind video test still holds, and the numbers are written in this file | 15 min | todo | release | |
| J3 | README with real screenshots, how to run it with your own Claude Code, and the YouTube terms note | The README check passes with 0 errors, and a fresh clone runs by following it | 1 h | todo | release | |
| J4 | Tag v0.1.0 | The tag and a release with notes are on GitHub | 10 min | todo | release | |

Exit: the J2 numbers hold and v0.1.0 is out.
