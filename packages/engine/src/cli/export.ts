// A stored course as a readable Markdown roadmap.
//   node --no-warnings=ExperimentalWarning src/cli/export.ts --course <id> [--out <file>] [--store <dir>]
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CourseStore } from "@open-academy/store";

const { values } = parseArgs({
  options: {
    course: { type: "string" },
    out: { type: "string" },
    store: { type: "string", default: join(homedir(), ".open-academy", "courses") },
  },
});
if (!values.course) throw new Error("give --course");
const store = new CourseStore(values.store);
const c = store.read(values.course);
const head = store.history(values.course).find((v) => v.n === store.head(values.course as string));
const hours = (c.steps.reduce((n, s) => n + s.minutes, 0) / 60).toFixed(1);
const lines = [
  `# ${c.title}`,
  "",
  `Version ${head?.n} (${head?.message}), ${c.steps.length} steps, about ${hours} hours of study.`,
  "",
];
if (c.goal) lines.push(`Goal: ${c.goal}`, "");
if (c.setup) lines.push(`My setup: ${c.setup}`, "");
lines.push("## Steps", "");
for (const s of c.steps) {
  const after = s.prereqs.length ? `, after ${s.prereqs.join(", ")}` : "";
  const topics = s.syllabusTopics.length ? `, syllabus ${s.syllabusTopics.join(" ")}` : "";
  const cites = s.sources.length ? `, sources ${s.sources.join(" ")}` : "";
  lines.push(`${s.id}. **${s.title}** (${s.minutes} min${after}${topics}${cites})`, `    ${s.outcome}`, "");
}
if (c.sources.length) {
  lines.push("## Sources", "");
  for (const r of c.sources) lines.push(`- ${r.id} [${r.title}](${r.url}), ${r.kind}`);
  lines.push("");
}
const text = lines.join("\n");
if (values.out) writeFileSync(values.out, text);
else console.log(text);
