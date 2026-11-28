import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "./app.ts";

test("health answers", async () => {
  const res = await createApp().request("/api/health");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("unknown routes are 404", async () => {
  const res = await createApp().request("/api/nope");
  assert.equal(res.status, 404);
});
