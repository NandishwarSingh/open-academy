import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import type { MiddlewareHandler } from "hono";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

/**
 * Serves the built web app from `root` for every GET that isn't under /api.
 * Unknown paths get index.html, so the app's own router takes over. A path
 * can't climb out of `root`.
 */
export function webApp(root: string): MiddlewareHandler {
  const base = normalize(root) + sep;
  return async (c, next) => {
    if (c.req.method !== "GET" || c.req.path.startsWith("/api/")) return next();
    const index = join(base, "index.html");
    if (!existsSync(index))
      return c.text("The web app isn't built yet: run pnpm --filter @open-academy/web build", 503);
    const wanted = normalize(join(base, decodeURIComponent(c.req.path)));
    const file = wanted.startsWith(base) && existsSync(wanted) && statSync(wanted).isFile() ? wanted : index;
    const hashed = file.includes(`${sep}assets${sep}`);
    return c.body(readFileSync(file), 200, {
      "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      // Vite puts a content hash in asset names, so those can be kept; the page itself can't.
      "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
  };
}
