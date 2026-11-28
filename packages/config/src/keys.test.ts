import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { agentEnv, loadKeys } from "./keys.ts";
import { createLogger } from "./log.ts";

// Fake keys are made at run time, so no key-shaped string sits in the repo.
const fake = (prefix: string) => `${prefix}${randomBytes(24).toString("hex")}`;

function keyFile(t: { after: (fn: () => void) => void }, text: string, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), "oa-keys-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "env");
  writeFileSync(file, text);
  chmodSync(file, mode);
  return { dir, file };
}

test("keys load from the file, the environment wins, and only names are listed", (t) => {
  const a = fake("sk-or-v1-");
  const b = fake("apify_api_");
  const { file } = keyFile(t, `OPENROUTER_API_KEY=${a}\nAPIFY_TOKEN="${b}"\n# a comment\n`);
  const fromEnv = fake("sk-or-v1-");
  const keys = loadKeys({ env: { OPENROUTER_API_KEY: fromEnv }, file });
  assert.equal(keys.get("OPENROUTER_API_KEY"), fromEnv);
  assert.equal(keys.get("APIFY_TOKEN"), b);
  assert.deepEqual(keys.present(), ["OPENROUTER_API_KEY", "APIFY_TOKEN"]);
  assert.deepEqual(keys.warnings, []);
});

test("a key file others can read is flagged", (t) => {
  const { file } = keyFile(t, `APIFY_TOKEN=${fake("apify_api_")}\n`, 0o644);
  assert.match(loadKeys({ env: {}, file }).warnings[0] ?? "", /chmod 600/);
});

test("redact removes every key value", (t) => {
  const a = fake("sk-or-v1-");
  const { file } = keyFile(t, `OPENROUTER_API_KEY=${a}\n`);
  const keys = loadKeys({ env: {}, file });
  assert.equal(
    keys.redact(`HTTP 401 for Bearer ${a}, retry with ${a}`),
    "HTTP 401 for Bearer [redacted], retry with [redacted]",
  );
});

test("the logger writes redacted JSON lines", (t) => {
  const a = fake("sk-or-v1-");
  const { dir, file } = keyFile(t, `OPENROUTER_API_KEY=${a}\n`);
  const keys = loadKeys({ env: {}, file });
  const logFile = join(dir, "logs", "server.log");
  const log = createLogger({ file: logFile, redact: keys.redact });
  log("embed.failed", { error: `401 with key ${a}` });
  const text = readFileSync(logFile, "utf8");
  assert.ok(!text.includes(a));
  assert.equal(JSON.parse(text).error, "401 with key [redacted]");
});

test("an agent's environment has none of the keys", () => {
  const env = agentEnv({
    PATH: "/usr/bin",
    OPENROUTER_API_KEY: "x",
    APIFY_TOKEN_3: "y",
    ANTHROPIC_API_KEY: "z",
    HOME: "/h",
  });
  assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/h" });
});
