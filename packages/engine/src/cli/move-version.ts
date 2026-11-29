// Copy a course's current version into another course as its next version, in the same
// store or from another one (a test copy of the data, say).
//   node --no-warnings=ExperimentalWarning src/cli/move-version.ts <from course id> <to course id> [--store <dir>] [--from-store <dir>] [--message "..."]
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { CourseStore } from "@open-academy/store";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    store: { type: "string", default: join(homedir(), ".open-academy", "courses") },
    "from-store": { type: "string" },
    message: { type: "string" },
  },
});
const [from, to] = positionals as [string, string];
const store = new CourseStore(values.store);
const sourceStore = values["from-store"] ? new CourseStore(values["from-store"]) : store;
const target = store.read(to);
const source = sourceStore.read(from);
const v = store.write(
  { ...source, id: to, title: target.title, ...(target.goal ? { goal: target.goal } : {}) },
  {
    author: sourceStore.history(from).at(-1)?.author ?? "agent:architect",
    message: values.message ?? sourceStore.history(from).at(-1)?.message ?? `copied from ${from}`,
  },
);
console.log(JSON.stringify({ to, version: v.n, steps: v.steps, message: v.message }));
