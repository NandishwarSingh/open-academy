import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface Transcript {
  videoId: string;
  /** The video's own track language as the actor reports it ("English", "Hindi"). */
  language: string;
  english: boolean;
  segments: Segment[];
  source: "apify";
  fetchedAt: string;
}

/** Runs an Apify actor and returns its dataset items, or Apify's reason when it didn't; injectable for tests. */
export type RunActor = (
  token: string,
  actor: string,
  input: unknown,
) => Promise<{ status: number; items: unknown[]; error?: string }>;

export const runActor: RunActor = async (token, actor, input) => {
  const res = await fetch(`https://api.apify.com/v2/acts/${actor}/run-sync-get-dataset-items?timeout=240`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    // Apify says why as {"error": {"type": "run-failed", "message": "..."}}; a failed run comes back as 400.
    const body = (await res.json().catch(() => null)) as { error?: { type?: string; message?: string } } | null;
    const error = [body?.error?.type, body?.error?.message].filter(Boolean).join(": ").slice(0, 300);
    return { status: res.status, items: [], ...(error ? { error } : {}) };
  }
  return { status: res.status, items: (await res.json()) as unknown[] };
};

const ACTOR = "scrape-creators~best-youtube-transcripts-scraper";
const entities = (t: string) =>
  t
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

/**
 * Transcripts through Apify (A11), so no caption request leaves this machine.
 * Each video is fetched once and cached as a file; a video with no transcript
 * is remembered for 30 days too, so it isn't paid for again. Each run starts
 * at the next account in turn, which spreads the load over all my accounts.
 * When a run doesn't succeed on one account, the next one takes it: out of
 * credit (402 or 403), or the actor's run failing, which Apify answers with a
 * 400 and which is usually the scraper's own service having a bad moment.
 */
export class TranscriptStore {
  readonly #dir: string;
  readonly #tokens: string[];
  readonly #run: RunActor;
  #next = 0;

  constructor(opts: { dir: string; tokens: string[]; runActor?: RunActor }) {
    this.#dir = opts.dir;
    this.#tokens = opts.tokens.filter(Boolean);
    this.#run = opts.runActor ?? runActor;
    mkdirSync(this.#dir, { recursive: true });
  }

  cached(videoId: string): Transcript | null {
    const file = this.#file(videoId);
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Transcript) : null;
  }

  /** Cached transcripts first; the rest in one actor run. Videos without a transcript are left out. */
  async get(videoIds: string[]): Promise<Map<string, Transcript>> {
    const out = new Map<string, Transcript>();
    const missing: string[] = [];
    for (const id of new Set(videoIds)) {
      const c = this.cached(id);
      if (c) out.set(id, c);
      else if (!this.#knownEmpty(id)) missing.push(id);
    }
    if (!missing.length) return out;
    if (!this.#tokens.length)
      throw new Error("no Apify token: set APIFY_TOKEN or put it in ~/.config/open-academy/env");
    const input = { videoUrls: missing.map((id) => `https://www.youtube.com/watch?v=${id}`) };
    const refused: { status: number; error?: string }[] = [];
    for (let tried = 0; tried < this.#tokens.length; tried++) {
      const token = this.#tokens[(this.#next + tried) % this.#tokens.length] as string;
      const r = await this.#run(token, ACTOR, input);
      if (r.status >= 300) {
        refused.push({ status: r.status, ...(r.error ? { error: r.error } : {}) });
        continue;
      }
      this.#next = (this.#next + tried + 1) % this.#tokens.length;
      for (const item of r.items as {
        id?: string;
        language?: string;
        transcript?: { text: string; startMs: string; endMs: string }[];
      }[]) {
        if (!item.id || !item.transcript?.length) continue;
        const t: Transcript = {
          videoId: item.id,
          language: item.language ?? "unknown",
          english: /^en|^english/i.test(item.language ?? ""),
          segments: item.transcript
            .map((x) => ({
              start: Number(x.startMs) / 1000,
              end: Number(x.endMs) / 1000,
              text: entities(x.text).replace(/\s+/g, " ").trim(),
            }))
            .filter((x) => x.text),
          source: "apify",
          fetchedAt: new Date().toISOString(),
        };
        const tmp = `${this.#file(t.videoId)}.tmp`;
        writeFileSync(tmp, JSON.stringify(t));
        renameSync(tmp, this.#file(t.videoId));
        out.set(t.videoId, t);
      }
      for (const id of missing) if (!out.has(id)) writeFileSync(this.#emptyFile(id), new Date().toISOString());
      return out;
    }
    const last = refused.at(-1);
    const why = `last HTTP ${last?.status}${last?.error ? `, ${last.error}` : ""}`;
    throw new Error(
      refused.every((r) => r.status === 402 || r.status === 403)
        ? `every Apify account refused the run (${why}); they may all be out of credit this month`
        : `the transcript actor failed on all ${refused.length} Apify accounts (${why}); try again in a few minutes`,
    );
  }

  #knownEmpty(videoId: string): boolean {
    const file = this.#emptyFile(videoId);
    if (!existsSync(file)) return false;
    return Date.now() - Date.parse(readFileSync(file, "utf8")) < 30 * 24 * 3600 * 1000;
  }

  #emptyFile(videoId: string) {
    return this.#file(videoId).replace(/\.json$/, ".none");
  }

  #file(videoId: string) {
    if (!/^[\w-]{11}$/.test(videoId)) throw new Error(`not a YouTube video id: ${videoId}`);
    return join(this.#dir, `${videoId}.json`);
  }
}

/** Caption lines grouped into windows of about `seconds`, the unit search works on. */
export function windows(t: Transcript, seconds = 45): Segment[] {
  const out: Segment[] = [];
  let cur: { start: number; end: number; parts: string[] } | null = null;
  for (const s of t.segments) {
    cur ??= { start: s.start, end: s.end, parts: [] };
    cur.parts.push(s.text);
    cur.end = Math.max(cur.end, s.end);
    if (cur.end - cur.start >= seconds) {
      out.push({ start: cur.start, end: cur.end, text: cur.parts.join(" ") });
      cur = null;
    }
  }
  if (cur?.parts.length) out.push({ start: cur.start, end: cur.end, text: cur.parts.join(" ") });
  return out;
}
