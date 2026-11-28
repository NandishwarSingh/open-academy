import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface VideoHit {
  id: string;
  title: string;
  channel: string;
  /** Seconds; 0 when YouTube didn't say. */
  duration: number;
}

export type RunYtDlp = (args: string[]) => Promise<string>;
const runYtDlp: RunYtDlp = (args) =>
  new Promise((resolve, reject) =>
    execFile("yt-dlp", ["--no-warnings", ...args], { maxBuffer: 32 << 20, timeout: 60_000 }, (err, stdout, stderr) =>
      err
        ? reject(
            new Error(
              String(stderr)
                .split("\n")
                .find((l) => l.startsWith("ERROR")) ?? err.message,
            ),
          )
        : resolve(stdout),
    ),
  );

/**
 * YouTube search from this machine: one request per query, cached by query,
 * and at least `minGapMs` between requests, the kind of pacing A4 and A9 showed
 * YouTube tolerates. Shorts are left out.
 */
export class VideoSearch {
  readonly #dir: string;
  readonly #run: RunYtDlp;
  readonly #minGapMs: number;
  #last = 0;

  constructor(opts: { dir: string; run?: RunYtDlp; minGapMs?: number }) {
    this.#dir = opts.dir;
    this.#run = opts.run ?? runYtDlp;
    this.#minGapMs = opts.minGapMs ?? 10_000;
    mkdirSync(this.#dir, { recursive: true });
  }

  async search(query: string, limit = 10): Promise<VideoHit[]> {
    const file = join(this.#dir, `${createHash("sha256").update(`${limit}|${query}`).digest("hex").slice(0, 16)}.json`);
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as VideoHit[];
    const wait = this.#last + this.#minGapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.#last = Date.now();
    const out = await this.#run(["--flat-playlist", "--dump-json", `ytsearch${limit}:${query}`]);
    const hits = out
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { id: string; title?: string; channel?: string; duration?: number })
      .map((v) => ({ id: v.id, title: v.title ?? "", channel: v.channel ?? "", duration: Math.round(v.duration ?? 0) }))
      .filter((v) => v.duration === 0 || v.duration > 90);
    writeFileSync(file, JSON.stringify(hits));
    return hits;
  }
}
