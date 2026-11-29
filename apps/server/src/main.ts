import { homedir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createLogger, loadKeys } from "@open-academy/config";
import { openDatabase } from "@open-academy/db";
import {
  courseBuildJob,
  coursePracticeJob,
  courseVideosJob,
  createAsk,
  JobRunner,
  pdfText,
  TranscriptStore,
  UsageGate,
  VideoSearch,
} from "@open-academy/engine";
import { CourseStore } from "@open-academy/store";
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
const db = openDatabase(join(dataDir, "open-academy.db"));
const runner = new JobRunner(db, { gate, redact: keys.redact });
const store = new CourseStore(join(dataDir, "courses"), { redact: keys.redact });
const ask = createAsk({ gate });
// YouTube searches from this machine stay paced (A9); transcripts come through Apify across my accounts (A11).
const search = new VideoSearch({ dir: join(dataDir, "cache", "search") });
const tokens = (["APIFY_TOKEN", "APIFY_TOKEN_2", "APIFY_TOKEN_3", "APIFY_TOKEN_4"] as const).flatMap(
  (k) => keys.get(k) ?? [],
);
const transcripts = new TranscriptStore({ dir: join(dataDir, "cache", "transcripts"), tokens });
runner.register(courseBuildJob({ ask, store, pdfText }));
runner.register(courseVideosJob({ ask, store, search, transcripts }));
runner.register(coursePracticeJob({ ask, store, transcripts }));
const recovered = runner.recover();

const webRoot = join(import.meta.dirname, "..", "..", "web", "dist");
const uploadsDir = join(dataDir, "uploads");
const app = createApp({ runner, store, db, webRoot, uploadsDir, log, access: localAddresses(port, devOrigins) });
serve({ fetch: app.fetch, hostname, port }, (info) => {
  log("listening", { url: `http://${hostname}:${info.port}`, resumedJobs: recovered.length });
});
