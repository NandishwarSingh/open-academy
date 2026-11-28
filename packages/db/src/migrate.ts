import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** The migrations that ship with the app. */
export const migrationsDir = join(import.meta.dirname, "..", "migrations");

export interface Migration {
  /** The timestamp prefix, as in 20261129013000. */
  version: string;
  name: string;
  up: string;
  down: string;
  checksum: string;
}

/**
 * Reads <timestamp>_<name>.up.sql and its .down.sql from a folder, oldest first.
 * Every up needs a down, so any migration can be rolled back.
 */
export function loadMigrations(dir = migrationsDir): Migration[] {
  const files = readdirSync(dir);
  const ups = files.filter((f) => /^\d{14}_[a-z0-9_]+\.up\.sql$/.test(f)).sort();
  const strays = files.filter((f) => f.endsWith(".sql") && !/^\d{14}_[a-z0-9_]+\.(up|down)\.sql$/.test(f));
  if (strays.length)
    throw new Error(
      `migration files must be named <14-digit timestamp>_<name>.up.sql or .down.sql: ${strays.join(", ")}`,
    );
  return ups.map((f) => {
    const base = f.slice(0, -".up.sql".length);
    const downFile = `${base}.down.sql`;
    if (!files.includes(downFile)) throw new Error(`${f} has no ${downFile}`);
    const up = readFileSync(join(dir, f), "utf8");
    return {
      version: base.slice(0, 14),
      name: base.slice(15),
      up,
      down: readFileSync(join(dir, downFile), "utf8"),
      checksum: createHash("sha256").update(up).digest("hex"),
    };
  });
}

function ensureTable(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT`);
}

export function applied(db: DatabaseSync): { version: string; name: string; checksum: string }[] {
  ensureTable(db);
  return db.prepare("SELECT version, name, checksum FROM schema_migrations ORDER BY version").all() as {
    version: string;
    name: string;
    checksum: string;
  }[];
}

function inTransaction(db: DatabaseSync, fn: () => void) {
  db.exec("BEGIN IMMEDIATE");
  try {
    fn();
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/**
 * Applies every pending migration, each in its own transaction, so a failing
 * one leaves the database at the version before it. Refuses to run when an
 * applied migration's file has changed since it was applied.
 */
export function migrateUp(db: DatabaseSync, migrations = loadMigrations()): string[] {
  const done = new Map(applied(db).map((m) => [m.version, m]));
  for (const m of migrations) {
    const was = done.get(m.version);
    if (was && was.checksum !== m.checksum)
      throw new Error(`migration ${m.version}_${m.name} changed after it was applied; add a new migration instead`);
  }
  const ran: string[] = [];
  for (const m of migrations) {
    if (done.has(m.version)) continue;
    inTransaction(db, () => {
      db.exec(m.up);
      db.prepare("INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)").run(
        m.version,
        m.name,
        m.checksum,
        new Date().toISOString(),
      );
    });
    ran.push(`${m.version}_${m.name}`);
  }
  return ran;
}

/** Rolls back the newest `count` applied migrations (all of them by default), newest first. */
export function migrateDown(
  db: DatabaseSync,
  count = Number.POSITIVE_INFINITY,
  migrations = loadMigrations(),
): string[] {
  const byVersion = new Map(migrations.map((m) => [m.version, m]));
  const ran: string[] = [];
  for (const a of applied(db).reverse().slice(0, count)) {
    const m = byVersion.get(a.version);
    if (!m) throw new Error(`no down migration on disk for applied version ${a.version}_${a.name}`);
    inTransaction(db, () => {
      db.exec(m.down);
      db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(m.version);
    });
    ran.push(`${m.version}_${m.name}`);
  }
  return ran;
}
