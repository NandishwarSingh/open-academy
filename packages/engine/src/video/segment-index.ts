import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as vec from "sqlite-vec";
import { type Transcript, windows } from "./transcripts.ts";

/** Turns texts into vectors; OpenRouter in the app, a fake in tests. */
export type Embed = (texts: string[]) => Promise<number[][]>;

export function openRouterEmbed(apiKey: string, model = "openai/text-embedding-3-small", dims = 768): Embed {
  return async (texts) => {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 100) {
      const res = await fetch("https://openrouter.ai/api/v1/embeddings", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model, input: texts.slice(i, i + 100), dimensions: dims }),
      });
      if (!res.ok) throw new Error(`embeddings HTTP ${res.status}`);
      const j = (await res.json()) as { data: { index: number; embedding: number[] }[] };
      out.push(...j.data.sort((a, b) => a.index - b.index).map((d) => d.embedding));
    }
    return out;
  };
}

export interface Hit {
  videoId: string;
  start: number;
  end: number;
  text: string;
  /** Cosine similarity, 1 is identical. */
  score: number;
}

/** Transcript windows of about 45 s, embedded once, searched by meaning with sqlite-vec (A6). */
export class SegmentIndex {
  readonly #db: DatabaseSync;
  readonly #embed: Embed;
  readonly #dims: number;

  constructor(opts: { file: string; embed: Embed; dims?: number }) {
    if (opts.file !== ":memory:") mkdirSync(dirname(opts.file), { recursive: true });
    this.#db = new DatabaseSync(opts.file, { allowExtension: true });
    vec.load(this.#db);
    this.#embed = opts.embed;
    this.#dims = opts.dims ?? 768;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS segments (id INTEGER PRIMARY KEY, video TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS segments_by_video ON segments (video);
      CREATE VIRTUAL TABLE IF NOT EXISTS segment_vec USING vec0(embedding float[${this.#dims}] distance_metric=cosine);
    `);
  }

  has(videoId: string): boolean {
    return !!this.#db.prepare("SELECT 1 FROM segments WHERE video = ? LIMIT 1").get(videoId);
  }

  /** Embeds and stores a transcript's windows; a transcript already in the index is skipped. */
  async add(t: Transcript): Promise<number> {
    if (this.has(t.videoId)) return 0;
    const ws = windows(t);
    if (!ws.length) return 0;
    const vectors = await this.#embed(ws.map((w) => w.text));
    const insS = this.#db.prepare("INSERT INTO segments (video, start, end, text) VALUES (?, ?, ?, ?)");
    const insV = this.#db.prepare("INSERT INTO segment_vec (rowid, embedding) VALUES (?, ?)");
    this.#db.exec("BEGIN");
    try {
      ws.forEach((w, i) => {
        const { lastInsertRowid } = insS.run(t.videoId, w.start, w.end, w.text);
        insV.run(BigInt(lastInsertRowid), new Float32Array(vectors[i] as number[]));
      });
      this.#db.exec("COMMIT");
    } catch (e) {
      this.#db.exec("ROLLBACK");
      throw e;
    }
    return ws.length;
  }

  /** The k windows closest in meaning to the query, optionally only from some videos. */
  async search(query: string, k = 5, videoIds?: string[]): Promise<Hit[]> {
    const [q] = await this.#embed([query]);
    // vec0 can't filter by video inside the KNN, so over-fetch and filter when asked.
    const fetchK = videoIds?.length ? Math.min(500, k * 20) : k;
    const rows = this.#db
      .prepare(
        "SELECT s.video, s.start, s.end, s.text, v.distance FROM segment_vec v JOIN segments s ON s.id = v.rowid WHERE v.embedding MATCH ? AND k = ? ORDER BY v.distance",
      )
      .all(new Float32Array(q as number[]), fetchK) as {
      video: string;
      start: number;
      end: number;
      text: string;
      distance: number;
    }[];
    const allowed = videoIds?.length ? new Set(videoIds) : null;
    return rows
      .filter((r) => !allowed || allowed.has(r.video))
      .slice(0, k)
      .map((r) => ({
        videoId: r.video,
        start: r.start,
        end: r.end,
        text: r.text,
        score: +(1 - r.distance).toFixed(3),
      }));
  }
}
