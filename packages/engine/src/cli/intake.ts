// Turn syllabus PDFs (and/or a typed goal) into topic lists.
//   node --no-warnings=ExperimentalWarning src/cli/intake.ts <pdf or folder>... [--goal "..."] [--out <dir>]
// Writes <out>/<course code>.json and .md (default ~/.open-academy/intake).
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { createAsk } from "../agents/ask.ts";
import { pdfText } from "../intake/pdf.ts";
import { parseSyllabus } from "../intake/syllabus.ts";
import { type TopicList, topicList } from "../intake/topics.ts";
import { UsageGate } from "../usage.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { goal: { type: "string" }, out: { type: "string", default: join(homedir(), ".open-academy", "intake") } },
});
const pdfs = positionals.flatMap((p) =>
  statSync(p).isDirectory()
    ? readdirSync(p)
        .filter((f) => f.toLowerCase().endsWith(".pdf"))
        .sort()
        .map((f) => join(p, f))
    : [p],
);
mkdirSync(values.out, { recursive: true });
const ask = createAsk({ gate: new UsageGate() });

function markdown(list: TopicList, file: string): string {
  const c = list.course;
  const lines = [
    `# ${c?.title ?? basename(file)}${c?.code ? ` (${c.code})` : ""}`,
    "",
    `From ${basename(file)}. Hours per topic are estimates (the module's hours shared by text length).`,
    "",
  ];
  for (const m of c?.modules ?? []) {
    const split = list.splits.find((s) => s.module === m.n);
    lines.push(`## Module ${m.n}: ${m.title} (${m.hours} h)${m.studyable ? "" : ", not studied from videos"}`, "");
    if (split)
      lines.push(`Split by ${split.method}, covering ${Math.round(split.coverage * 100)}% of the module's text.`, "");
    for (const t of list.topics.filter((x) => x.module === m.n)) {
      const same = t.label.toLowerCase() === t.phrase.toLowerCase();
      lines.push(`- ${t.id} ${t.label} (${t.hours} h)${same ? "" : `\n  syllabus: "${t.phrase}"`}`);
    }
    lines.push("");
  }
  if (list.labs.length) lines.push("## Labs", "", ...list.labs.map((l) => `- ${l.n}. ${l.task} (${l.hours} h)`), "");
  return lines.join("\n");
}

async function one(file: string) {
  const t0 = Date.now();
  const syllabus = parseSyllabus(pdfText(file));
  const list = await topicList({ syllabus, ...(values.goal ? { goal: values.goal } : {}) }, ask);
  const name = syllabus.code ?? basename(file, ".pdf").replace(/\W+/g, "-");
  writeFileSync(join(values.out, `${name}.json`), JSON.stringify(list, null, 2));
  writeFileSync(join(values.out, `${name}.md`), markdown(list, file));
  const cost = list.usage.reduce((n, u) => n + u.costUSD, 0);
  const methods = list.splits.map((s) => ({ model: "m", "model-retry": "r", rules: "R" })[s.method]).join("");
  const minCov = Math.min(...list.splits.map((s) => s.coverage));
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  return [
    basename(file).padEnd(36),
    String(name).padEnd(9),
    `${list.course?.modules.length} modules`,
    `${list.topics.length} topics`,
    `${list.labs.length} labs`,
    `split ${methods}`,
    `min coverage ${Math.round(minCov * 100)}%`,
    `$${cost.toFixed(4)}`,
    `${secs} s`,
  ].join(" | ");
}

if (!pdfs.length && values.goal) {
  console.log(JSON.stringify(await topicList({ goal: values.goal }, ask), null, 2));
} else {
  let next = 0;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (next < pdfs.length) {
        const f = pdfs[next++] as string;
        console.log(await one(f).catch((e: Error) => `${basename(f)}: FAILED ${e.message}`));
      }
    }),
  );
  console.log(`split: m = model, r = model after a retry, R = rules. Files in ${values.out}`);
}
