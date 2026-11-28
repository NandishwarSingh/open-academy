// Build a course graph with the architect and save it to the course store.
//   node --no-warnings=ExperimentalWarning src/cli/architect.ts --topics <intake .json> [--goal "..."] [--store <dir>]
//   node --no-warnings=ExperimentalWarning src/cli/architect.ts --goal "..."
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CourseStore } from "@open-academy/store";
import { architect } from "../agents/architect.ts";
import { createAsk } from "../agents/ask.ts";
import type { TopicList } from "../intake/topics.ts";
import { UsageGate } from "../usage.ts";

const { values } = parseArgs({
  options: {
    topics: { type: "string" },
    goal: { type: "string" },
    store: { type: "string", default: join(homedir(), ".open-academy", "courses") },
  },
});
let list: TopicList;
if (values.topics) {
  list = JSON.parse(readFileSync(values.topics, "utf8")) as TopicList;
  if (values.goal) list = { ...list, goal: values.goal, source: "both" };
} else if (values.goal) {
  list = { source: "goal", goal: values.goal, course: null, topics: [], labs: [], splits: [], usage: [] };
} else {
  throw new Error("give --topics, --goal, or both");
}

const t0 = Date.now();
const r = await architect(list, createAsk({ gate: new UsageGate() }));
const store = new CourseStore(values.store);
const v = store.write(r.course, { author: "agent:architect", message: "first draft" });
const steps = r.course.steps;
const taught = new Set(steps.flatMap((s) => s.syllabusTopics));
console.log(
  JSON.stringify(
    {
      course: r.course.id,
      version: v.n,
      steps: steps.length,
      hours: +(steps.reduce((n, s) => n + s.minutes, 0) / 60).toFixed(1),
      edges: steps.reduce((n, s) => n + s.prereqs.length, 0),
      roots: steps.filter((s) => !s.prereqs.length).map((s) => s.id),
      syllabusTopics: list.topics.length ? `${taught.size} of ${list.topics.length} taught` : "none (goal only)",
      rounds: r.rounds.map((x) => x.problems),
      costUSD: +r.usage.reduce((n, u) => n + u.costUSD, 0).toFixed(4),
      outTokens: r.usage.reduce((n, u) => n + u.out, 0),
      seconds: Math.round((Date.now() - t0) / 1000),
    },
    null,
    2,
  ),
);
