import { homedir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createLogger, loadKeys } from "@open-academy/config";
import { openDatabase } from "@open-academy/db";
import { JobRunner, UsageGate } from "@open-academy/engine";
import { createApp } from "./app.ts";
import { localAddresses } from "./guard.ts";

// Only this machine can reach it: v1 has no sign-in.
const hostname = "127.0.0.1";
const port = Number(process.env.PORT ?? 4800);
const dataDir = process.env.OPEN_ACADEMY_DATA ?? join(homedir(), ".open-academy");
// The web app's dev server, when it runs on its own port.
const devOrigins = process.env.OPEN_ACADEMY_DEV_ORIGIN ? [process.env.OPEN_ACADEMY_DEV_ORIGIN] : [];

const keys = loadKeys();
const log = createLogger({ file: join(dataDir, "logs", "server.log"), stdout: true, redact: keys.redact });
for (const w of keys.warnings) log("keys.warning", { message: w });
log("keys.loaded", { names: keys.present() });

// Agent calls feed the gate their rate-limit status; jobs pause before my limit and resume at the reset.
const gate = new UsageGate();
const runner = new JobRunner(openDatabase(join(dataDir, "open-academy.db")), { gate, redact: keys.redact });
const recovered = runner.recover();

const app = createApp({ runner, log, access: localAddresses(port, devOrigins) });
serve({ fetch: app.fetch, hostname, port }, (info) => {
  log("listening", { url: `http://${hostname}:${info.port}`, resumedJobs: recovered.length });
});
