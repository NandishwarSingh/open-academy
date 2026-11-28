// Build a course graph with the architect and save it to the course store.
//   node --no-warnings=ExperimentalWarning src/cli/architect.ts --topics <intake .json> [--goal "..."] [--store <dir>]
//   node --no-warnings=ExperimentalWarning src/cli/architect.ts --goal "..." [--research] [--course <id>]
// --course writes the result as the next version of an existing course.
// --research has the researcher find sources on the web first, and the steps cite them.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CourseStore } from "@open-academy/store";
import { architect } from "../agents/architect.ts";
import { createAsk } from "../agents/ask.ts";
import { type ResearchResult, research } from "../agents/research.ts";
import type { TopicList } from "../intake/topics.ts";
import { UsageGate } from "../usage.ts";

const { values } = parseArgs({
  options: {
    topics: { type: "string" },
    goal: { type: "string" },
    store: { type: "string", default: join(homedir(), ".open-academy", "courses") },
    research: { type: "boolean", default: false },
    course: { type: "string" },
    setup: { type: "string" },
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

if (values.setup) list.setup = values.setup;
const t0 = Date.now();
const ask = createAsk({ gate: new UsageGate() });
let found: ResearchResult | null = null;
if (values.research) {
  if (!list.goal) throw new Error("--research needs a --goal");
  found = await research(list.goal, ask);
}
const researchSeconds = Math.round((Date.now() - t0) / 1000);
const r = await architect(list, ask, {
  ...(found ? { notes: found.notes, sources: found.sources } : {}),
  ...(values.course ? { courseId: values.course } : {}),
});
const store = new CourseStore(values.store);
const v = store.write(r.course, {
  author: "agent:architect",
  message: found ? `built from ${found.sources.length} research sources` : "first draft",
});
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
      ...(found
        ? {
            research: {
              sources: found.sources.map((s) => `${s.id} [${s.kind}] ${s.title} ${s.url}`),
              dropped: found.dropped,
              searches: found.searches,
              fetches: found.fetches,
              seconds: researchSeconds,
              costUSD: +found.usage.reduce((n, u) => n + u.costUSD, 0).toFixed(4),
            },
            citedSources: new Set(steps.flatMap((s) => s.sources)).size,
            stepsCiting: steps.filter((s) => s.sources.length).length,
          }
        : {}),
      costUSD: +r.usage.reduce((n, u) => n + u.costUSD, 0).toFixed(4),
      outTokens: r.usage.reduce((n, u) => n + u.out, 0),
      seconds: Math.round((Date.now() - t0) / 1000),
    },
    null,
    2,
  ),
);
