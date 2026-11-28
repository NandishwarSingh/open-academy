// The job the crash test runs: three stages that each take a while, with a
// line on stdout as each one starts and finishes so the test knows when to kill.
//   node worker.mjs <db> <jobId> [stageMs]
import { setTimeout as sleep } from "node:timers/promises";
import { createJob, openJournal, runJob } from "./journal.mjs";

const [db, jobId, ms = "400"] = process.argv.slice(2);
const j = openJournal(db);
if (!j.prepare("SELECT 1 FROM jobs WHERE id = ?").get(jobId)) createJob(j, { id: jobId, kind: "demo", input: { topic: "fsm", n: 3 } });

const stageMs = Number(ms);
const stages = [
  { name: "outline", run: async (input) => { await sleep(stageMs); return { ...input, steps: Array.from({ length: input.n }, (_, i) => `step-${i + 1}`) }; } },
  { name: "videos", run: async (prev) => { await sleep(stageMs); return { ...prev, clips: prev.steps.map((s) => `${s}:clip`) }; } },
  { name: "practice", run: async (prev) => { await sleep(stageMs); return { ...prev, questions: prev.clips.length * 5 }; } },
];

const out = await runJob(j, jobId, stages, { onStage: (e) => console.log(JSON.stringify(e)) });
console.log(JSON.stringify({ event: "job-done", out }));
