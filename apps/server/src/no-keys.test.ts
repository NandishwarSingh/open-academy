import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createLogger, loadKeys } from "@open-academy/config";
import { openDatabase } from "@open-academy/db";
import { JobRunner } from "@open-academy/engine";
import { CourseStore } from "@open-academy/store";
import { createApp } from "./app.ts";
import { localAddresses } from "./guard.ts";

/** Every file under dir, gzipped ones unpacked, as text. */
function everythingWritten(dir: string): { file: string; text: string }[] {
  const out: { file: string; text: string }[] = [];
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const file = join(dir, name);
    if (!statSync(file).isFile()) continue;
    const raw = readFileSync(file);
    out.push({ file: name, text: (name.endsWith(".gz") ? gunzipSync(raw) : raw).toString("latin1") });
  }
  return out;
}

test("after a full run, no key value is in the logs, the database or the course files", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-keys-run-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Fake keys, made now so nothing key-shaped is committed.
  const secrets = [`sk-or-v1-${randomBytes(32).toString("hex")}`, `apify_api_${randomBytes(18).toString("hex")}`];
  const keyFile = join(dir, "key-file");
  writeFileSync(keyFile, `OPENROUTER_API_KEY=${secrets[0]}\nAPIFY_TOKEN=${secrets[1]}\n`);
  chmodSync(keyFile, 0o600);
  const keys = loadKeys({ env: {}, file: keyFile });
  assert.deepEqual(keys.present(), ["OPENROUTER_API_KEY", "APIFY_TOKEN"]);

  const data = join(dir, "data");
  const log = createLogger({ file: join(data, "logs", "server.log"), stdout: false, redact: keys.redact });
  const runner = new JobRunner(openDatabase(join(data, "open-academy.db")), { redact: keys.redact });
  const store = new CourseStore(join(data, "courses"), { redact: keys.redact });
  const leak = `${secrets[0]} / ${secrets[1]}`;

  // A job that does every careless thing with a key: logs it, puts it in
  // progress, in its output, in a course, and in the error it fails with.
  runner.register({
    kind: "build",
    stages: [
      {
        name: "architect",
        run: async (_in, ctx) => {
          log("calling.embeddings", { auth: `Bearer ${secrets[0]}` });
          ctx.progress({ message: `using ${leak}` });
          store.write(
            {
              schemaVersion: 1,
              id: "cloud-computing",
              title: "Cloud Computing",
              source: "syllabus",
              steps: [
                {
                  id: "s01",
                  title: "NIST model",
                  outcome: "Name the five actors",
                  minutes: 30,
                  searchQuery: `nist ${secrets[1]}`,
                },
              ],
            },
            { author: "agent:architect", message: `draft with ${secrets[0]}` },
          );
          return { echoed: leak };
        },
      },
      {
        name: "videos",
        run: async () => {
          throw new Error(`Apify 401 for token ${secrets[1]}`);
        },
      },
    ],
  });

  const app = createApp({ runner, log, access: localAddresses(4800) });
  const headers = { host: "127.0.0.1:4800" };
  assert.equal(
    (await app.request("http://127.0.0.1:4800/api/health", { headers: { ...headers, origin: "https://evil.example" } }))
      .status,
    403,
  );
  const id = runner.enqueue("build", { note: leak });
  await runner.idle();
  const job = await (await app.request(`http://127.0.0.1:4800/api/jobs/${id}`, { headers })).text();
  assert.equal(JSON.parse(job).status, "failed");
  log("job.finished", { job: JSON.parse(job) });

  // The scan: every byte written, gzip unpacked, plus what the API returned.
  const written = everythingWritten(data);
  assert.ok(written.some((w) => w.file.endsWith("server.log")));
  assert.ok(written.some((w) => w.file.endsWith(".json.gz")));
  assert.ok(written.some((w) => w.file.endsWith("open-academy.db") || w.file.endsWith("-wal")));
  for (const { file, text } of [...written, { file: "GET /api/jobs/:id", text: job }]) {
    for (const s of secrets) assert.ok(!text.includes(s), `a key leaked into ${file}`);
  }
  // And the redactions really happened, so the test isn't passing on nothing.
  assert.match(readFileSync(join(data, "logs", "server.log"), "utf8"), /Bearer \[redacted\]/);
  assert.match(job, /Apify 401 for token \[redacted\]/);
  assert.equal(store.read("cloud-computing").steps[0]?.searchQuery, "nist [redacted]");
});
