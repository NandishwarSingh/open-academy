import assert from "node:assert/strict";
import { test } from "node:test";
import { openDatabase } from "@open-academy/db";
import { JobRunner } from "@open-academy/engine";
import { createApp } from "./app.ts";
import { localAddresses } from "./guard.ts";

const app = createApp({ runner: new JobRunner(openDatabase(":memory:")), access: localAddresses(4800) });
const get = (headers: Record<string, string>, method = "GET") =>
  app.request("http://127.0.0.1:4800/api/health", { method, headers: { host: "127.0.0.1:4800", ...headers } });

test("a request with a foreign Origin is refused, GET or POST", async () => {
  assert.equal((await get({ origin: "https://evil.example" })).status, 403);
  assert.equal((await get({ origin: "http://127.0.0.1:5173" })).status, 403, "another local port is another origin");
  const post = await app.request("http://127.0.0.1:4800/api/jobs/x/stop", {
    method: "POST",
    headers: { host: "127.0.0.1:4800", origin: "https://evil.example" },
  });
  assert.equal(post.status, 403);
});

test("our own origin and tools without an Origin get in", async () => {
  assert.equal((await get({ origin: "http://127.0.0.1:4800" })).status, 200);
  assert.equal((await get({ origin: "http://localhost:4800" })).status, 200);
  assert.equal((await get({})).status, 200);
});

test("DNS rebinding: a foreign Host header is refused", async () => {
  const res = await app.request("http://127.0.0.1:4800/api/health", { headers: { host: "evil.example:4800" } });
  assert.equal(res.status, 403);
});

test("a cross-site request with no Origin header is refused", async () => {
  assert.equal((await get({ "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await get({ "sec-fetch-site": "same-site" })).status, 403);
  assert.equal((await get({ "sec-fetch-site": "same-origin" })).status, 200);
});

test("responses carry nosniff, no-referrer and same-origin resource policy", async () => {
  const res = await get({});
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
});

test("the dev web app's origin can be allowed explicitly", async () => {
  const dev = createApp({
    runner: new JobRunner(openDatabase(":memory:")),
    access: localAddresses(4800, ["http://127.0.0.1:5173"]),
  });
  const res = await dev.request("http://127.0.0.1:4800/api/health", {
    headers: { host: "127.0.0.1:4800", origin: "http://127.0.0.1:5173" },
  });
  assert.equal(res.status, 200);
});

test("refused requests are logged too, without their headers", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const logged = createApp({
    runner: new JobRunner(openDatabase(":memory:")),
    access: localAddresses(4800),
    log: (event, fields) => lines.push({ event, ...fields }),
  });
  await logged.request("http://127.0.0.1:4800/api/health", {
    headers: { host: "127.0.0.1:4800", origin: "https://evil.example" },
  });
  assert.deepEqual(
    lines.map(({ ms: _ms, ...l }) => l),
    [{ event: "request", method: "GET", path: "/api/health", status: 403 }],
  );
});
