import type { MiddlewareHandler } from "hono";

/**
 * The server answers only this machine's own pages. It binds to 127.0.0.1,
 * and on top of that:
 * - the Host header must be ours, so a site that points its domain at
 *   127.0.0.1 (DNS rebinding) is refused;
 * - a browser request from any other origin is refused, which also stops
 *   cross-site form posts;
 * - with no Origin header, Sec-Fetch-Site must say the request isn't from
 *   another site.
 * Tools like curl send neither header and are let through.
 */
export function localOnly(opts: { hosts: string[] | null; origins: string[] }): MiddlewareHandler {
  const origins = new Set(opts.origins);
  const hosts = opts.hosts && new Set(opts.hosts);
  return async (c, next) => {
    const host = c.req.header("host");
    if (hosts && (!host || !hosts.has(host)))
      return c.json({ error: "this server only answers on its own address" }, 403);
    const origin = c.req.header("origin");
    if (origin !== undefined && !origins.has(origin))
      return c.json({ error: "requests from other sites are refused" }, 403);
    const site = c.req.header("sec-fetch-site");
    if (origin === undefined && site && site !== "same-origin" && site !== "none") {
      return c.json({ error: "requests from other sites are refused" }, 403);
    }
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    return undefined;
  };
}

/** The hosts and origins a server on 127.0.0.1:<port> answers. */
export function localAddresses(port: number, extraOrigins: string[] = []) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  return { hosts, origins: [...hosts.map((h) => `http://${h}`), ...extraOrigins] };
}
