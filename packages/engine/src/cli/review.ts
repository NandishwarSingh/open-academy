// Review a stored course with the critic and let the architect revise it until it passes (3 reviews at most).
//   node --no-warnings=ExperimentalWarning src/cli/review.ts --course <id> [--topics <intake .json>] [--store <dir>]
// Each revision is saved as a new version; each round's scores go to ~/.open-academy/reviews/<id>.jsonl.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CourseStore } from "@open-academy/store";
import { createAsk } from "../agents/ask.ts";
import { reviewLoop } from "../agents/critic.ts";
import type { TopicList } from "../intake/topics.ts";
import { UsageGate } from "../usage.ts";

const { values } = parseArgs({
  options: {
    course: { type: "string" },
    topics: { type: "string" },
    setup: { type: "string" },
    store: { type: "string", default: join(homedir(), ".open-academy", "courses") },
  },
});
if (!values.course) throw new Error("give --course");
const store = new CourseStore(values.store);
const course = store.read(values.course);
const list: TopicList = values.topics
  ? (JSON.parse(readFileSync(values.topics, "utf8")) as TopicList)
  : { source: "goal", goal: course.goal ?? course.title, course: null, topics: [], labs: [], splits: [], usage: [] };
// What I've told it about my setup, from this run or stored with the course.
const setup = values.setup ?? course.setup;
if (setup) list.setup = setup;

const t0 = Date.now();
const startVersion = store.head(values.course);
const r = await reviewLoop(course, list, createAsk({ gate: new UsageGate() }), {
  onRevision: (c, round) => store.write(c, { author: "agent:architect", message: `revised after review ${round}` }),
});
// A later revision can review worse than an earlier one; keep the best as the current version.
if (JSON.stringify(store.read(values.course).steps) !== JSON.stringify(r.course.steps)) {
  store.write(r.course, {
    author: "agent:architect",
    message: `kept the version reviewed best (round ${r.best.round})`,
  });
}
const logDir = join(homedir(), ".open-academy", "reviews");
mkdirSync(logDir, { recursive: true });
for (const round of r.rounds)
  appendFileSync(
    join(logDir, `${values.course}.jsonl`),
    `${JSON.stringify({ at: new Date().toISOString(), ...round })}\n`,
  );
console.log(
  JSON.stringify(
    {
      course: values.course,
      versions: `${startVersion} -> ${store.head(values.course)}`,
      rounds: r.rounds.map((x) => ({
        round: x.round,
        scores: x.scores,
        major: x.issues.filter((i) => i.severity === "major").length,
        minor: x.issues.filter((i) => i.severity === "minor").length,
        pass: x.pass,
      })),
      best: { round: r.best.round, pass: r.best.pass, scores: r.best.scores },
      finalSteps: r.course.steps.length,
      finalHours: +(r.course.steps.reduce((n, s) => n + s.minutes, 0) / 60).toFixed(1),
      costUSD: +r.usage.reduce((n, u) => n + u.costUSD, 0).toFixed(4),
      seconds: Math.round((Date.now() - t0) / 1000),
    },
    null,
    2,
  ),
);
