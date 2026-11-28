import { homedir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { openDatabase } from "@open-academy/db";
import { JobRunner, UsageGate } from "@open-academy/engine";
import { createApp } from "./app.ts";

// Only this machine can reach it: v1 has no sign-in.
const hostname = "127.0.0.1";
const port = Number(process.env.PORT ?? 4800);
const dataDir = process.env.OPEN_ACADEMY_DATA ?? join(homedir(), ".open-academy");

// Agent calls feed the gate their rate-limit status; jobs pause before my limit and resume at the reset.
const gate = new UsageGate();
const runner = new JobRunner(openDatabase(join(dataDir, "open-academy.db")), { gate });
const recovered = runner.recover();

serve({ fetch: createApp({ runner }).fetch, hostname, port }, (info) => {
  console.log(
    `open-academy on http://${hostname}:${info.port}${recovered.length ? `, resuming ${recovered.length} job(s)` : ""}`,
  );
});
