import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";

// Only this machine can reach it: v1 has no sign-in.
const hostname = "127.0.0.1";
const port = Number(process.env.PORT ?? 4800);

serve({ fetch: createApp().fetch, hostname, port }, (info) => {
  console.log(`open-academy on http://${hostname}:${info.port}`);
});
