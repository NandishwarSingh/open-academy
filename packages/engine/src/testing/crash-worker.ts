// Runs the demo job in its own process so the crash test can kill -9 it.
//   node crash-worker.ts <db file> <job id> <stage ms>
// Prints every job event as a JSON line, and "exit" when the job settles.
import { openDatabase } from "@open-academy/db";
import { JobRunner } from "../jobs.ts";
import { demoJob } from "./demo-job.ts";

const [file, jobId, ms] = process.argv.slice(2) as [string, string, string];
const db = openDatabase(file);
const runner = new JobRunner(db);
runner.register(demoJob(Number(ms)));
const recovered = runner.recover();
if (!recovered.includes(jobId) && !runner.get(jobId)) runner.enqueue("demo", { n: 3 }, { id: jobId });
runner.subscribe(jobId, (e) => console.log(JSON.stringify(e)));
await runner.idle();
console.log(JSON.stringify({ type: "exit", recovered }));
