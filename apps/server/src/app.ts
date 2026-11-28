import { Hono } from "hono";

/** The HTTP API. Kept apart from main.ts so tests can call it without a socket. */
export function createApp() {
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ ok: true }));
  return app;
}
