import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { Course, type CourseId, CourseId as CourseIdSchema, type CourseInput } from "@open-academy/schema";

const TRASH = ".trash";

/** Who made a version: me in the editor, or one of the agents. */
export type Author = "me" | `agent:${string}`;

export interface VersionInfo {
  n: number;
  /** The version this one was made from; 0 for the first. */
  parent: number;
  at: string;
  author: Author;
  message: string;
  steps: number;
}

interface Head {
  head: number;
  /** Versions undone, most recent last; a new write clears it. */
  redo: number[];
}

/**
 * Courses as files, every change kept.
 *
 *   <root>/<courseId>/versions/000001.json.gz   full snapshot of each version
 *   <root>/<courseId>/versions.jsonl            one VersionInfo per line, in order
 *   <root>/<courseId>/head.json                 which version is current, and the redo stack
 *   <root>/.trash/<courseId>/                   a deleted course, whole, until it's restored
 *
 * Undo moves the head to the current version's parent and remembers what it
 * left; redo goes back. Restoring version N writes N's content as a new
 * version, so nothing in the history is ever lost. Every file is written to a
 * temporary name, flushed and renamed, so a crash leaves the old state or the
 * new one, never half of either.
 */
export class CourseStore {
  readonly root: string;
  readonly #redact: (text: string) => string;

  /** `redact` scrubs key values from every course before it's written. */
  constructor(root: string, opts: { redact?: (text: string) => string } = {}) {
    this.root = root;
    this.#redact = opts.redact ?? ((t) => t);
    mkdirSync(root, { recursive: true });
  }

  list(): CourseId[] {
    return readdirSync(this.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(this.root, d.name, "head.json")))
      .map((d) => d.name);
  }

  exists(id: CourseId): boolean {
    return existsSync(this.headFile(id));
  }

  /** In use by a course or by a deleted one, so a new course never takes a deleted one's id. */
  taken(id: CourseId): boolean {
    return this.exists(id) || existsSync(this.#trashed(id));
  }

  /**
   * Deleting moves the whole course, every version, into the trash, so it can be
   * restored as it was. Nothing is erased.
   */
  trash(id: CourseId): void {
    if (!this.exists(id)) throw new Error(`no course ${id}`);
    if (existsSync(this.#trashed(id))) throw new Error(`a deleted course ${id} is already in the trash`);
    mkdirSync(join(this.root, TRASH), { recursive: true });
    writeFileSync(join(this.root, id, "deleted.json"), JSON.stringify({ at: new Date().toISOString() }));
    renameSync(join(this.root, id), this.#trashed(id));
  }

  /** Brings a deleted course back under its own id. */
  untrash(id: CourseId): void {
    if (!existsSync(this.#trashed(id))) throw new Error(`no deleted course ${id}`);
    if (this.exists(id)) throw new Error(`a course ${id} already exists`);
    renameSync(this.#trashed(id), join(this.root, id));
    rmSync(join(this.root, id, "deleted.json"), { force: true });
  }

  /**
   * Erases a deleted course for good, every version. Only a course in the trash
   * can be erased, so a course goes to Deleted first, with its own Undo.
   */
  purge(id: CourseId): void {
    if (!existsSync(this.#trashed(id))) throw new Error(`no deleted course ${id}`);
    rmSync(this.#trashed(id), { recursive: true, force: true });
  }

  /** Deleted courses, most recently deleted first. */
  deleted(): { id: CourseId; title: string; deletedAt: string }[] {
    const dir = join(this.root, TRASH);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "head.json")))
      .map((d) => {
        const at = (JSON.parse(readFileSync(join(dir, d.name, "deleted.json"), "utf8")) as { at: string }).at;
        const trashed = new CourseStore(dir);
        return { id: d.name, title: trashed.read(d.name).title, deletedAt: at };
      })
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  #trashed(id: CourseId) {
    return join(this.root, TRASH, CourseIdSchema.parse(id));
  }

  /** The current version of a course. */
  read(id: CourseId): Course {
    return this.version(id, this.loadHead(id).head);
  }

  /** Any version, by number. */
  version(id: CourseId, n: number): Course {
    const file = this.snapshotFile(id, n);
    if (!existsSync(file)) throw new Error(`${id} has no version ${n}`);
    return Course.parse(JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")));
  }

  history(id: CourseId): VersionInfo[] {
    const file = join(this.dir(id), "versions.jsonl");
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as VersionInfo);
  }

  head(id: CourseId): number {
    return this.loadHead(id).head;
  }

  /** Saves a new version. The course is validated first; an invalid one changes nothing. */
  write(course: CourseInput, meta: { author: Author; message: string }): VersionInfo {
    const parsed = Course.parse(JSON.parse(this.#redact(JSON.stringify(course))));
    const id = CourseIdSchema.parse(parsed.id);
    mkdirSync(join(this.dir(id), "versions"), { recursive: true });
    const head = this.exists(id) ? this.loadHead(id) : { head: 0, redo: [] };
    const history = this.history(id);
    const info: VersionInfo = {
      n: (history.at(-1)?.n ?? 0) + 1,
      parent: head.head,
      at: new Date().toISOString(),
      author: meta.author,
      message: this.#redact(meta.message),
      steps: parsed.steps.length,
    };
    atomicWrite(this.snapshotFile(id, info.n), gzipSync(JSON.stringify(parsed)));
    atomicWrite(
      join(this.dir(id), "versions.jsonl"),
      `${[...history, info].map((v) => JSON.stringify(v)).join("\n")}\n`,
    );
    this.saveHead(id, { head: info.n, redo: [] });
    return info;
  }

  /** Back to the version this one came from. Returns null when there's nothing to undo. */
  undo(id: CourseId): Course | null {
    const head = this.loadHead(id);
    const current = this.history(id).find((v) => v.n === head.head);
    if (!current || current.parent === 0) return null;
    this.saveHead(id, { head: current.parent, redo: [...head.redo, head.head] });
    return this.version(id, current.parent);
  }

  /** Forward to the version last undone. Returns null when there's nothing to redo. */
  redo(id: CourseId): Course | null {
    const head = this.loadHead(id);
    const next = head.redo.at(-1);
    if (next === undefined) return null;
    this.saveHead(id, { head: next, redo: head.redo.slice(0, -1) });
    return this.version(id, next);
  }

  /** Makes version n current again, as a new version on top of the history. */
  restore(id: CourseId, n: number, author: Author = "me"): VersionInfo {
    return this.write(this.version(id, n), { author, message: `restore version ${n}` });
  }

  private dir(id: CourseId) {
    return join(this.root, CourseIdSchema.parse(id));
  }
  private headFile(id: CourseId) {
    return join(this.dir(id), "head.json");
  }
  private snapshotFile(id: CourseId, n: number) {
    return join(this.dir(id), "versions", `${String(n).padStart(6, "0")}.json.gz`);
  }
  private loadHead(id: CourseId): Head {
    if (!this.exists(id)) throw new Error(`no course ${id}`);
    return JSON.parse(readFileSync(this.headFile(id), "utf8")) as Head;
  }
  private saveHead(id: CourseId, head: Head) {
    atomicWrite(this.headFile(id), JSON.stringify(head));
  }
}

function atomicWrite(file: string, data: string | Uint8Array) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, data);
  const fd = openSync(tmp, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
