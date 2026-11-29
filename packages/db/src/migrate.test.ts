import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { applied, loadMigrations, migrateDown, migrateUp, migrationsDir } from "./migrate.ts";
import { openDatabase } from "./open.ts";

const tables = (db: DatabaseSync) =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((r) => r.name);
const appTables = ["attempts", "cache_entries", "cards", "jobs", "progress", "ratings", "review_log", "stage_attempts"];

test("migrations are timestamped and each has a down", () => {
  const ms = loadMigrations();
  assert.ok(ms.length >= 3);
  for (const m of ms) assert.match(m.version, /^\d{14}$/);
  assert.deepEqual(
    ms.map((m) => m.version),
    [...ms.map((m) => m.version)].sort(),
  );
});

test("up on an empty database creates every table, and a second up does nothing", () => {
  const db = new DatabaseSync(":memory:");
  assert.equal(migrateUp(db).length, loadMigrations().length);
  for (const t of appTables) assert.ok(tables(db).includes(t), t);
  assert.deepEqual(migrateUp(db), []);
});

test("down rolls back cleanly to an empty database, and up works again after", () => {
  const db = new DatabaseSync(":memory:");
  migrateUp(db);
  db.prepare("INSERT INTO progress VALUES ('verilog-basics', 's01', 'done', '2026-11-29')").run();
  migrateDown(db);
  assert.deepEqual(tables(db), ["schema_migrations"]);
  assert.deepEqual(applied(db), []);
  migrateUp(db);
  assert.equal((db.prepare("SELECT count(*) AS n FROM progress").get() as { n: number }).n, 0);
});

test("down one at a time walks back in reverse order", () => {
  const db = new DatabaseSync(":memory:");
  migrateUp(db);
  const order = loadMigrations().map((m) => `${m.version}_${m.name}`);
  const rolled: string[] = [];
  for (let i = 0; i < order.length; i++) rolled.push(...migrateDown(db, 1));
  assert.deepEqual(rolled, [...order].reverse());
});

test("a failing migration leaves the database at the version before it", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(migrationsDir, dir, { recursive: true });
  writeFileSync(join(dir, "29991231000000_broken.up.sql"), "CREATE TABLE half (x INTEGER);\nTHIS IS NOT SQL;");
  writeFileSync(join(dir, "29991231000000_broken.down.sql"), "DROP TABLE half;");
  const db = new DatabaseSync(":memory:");
  assert.throws(() => migrateUp(db, loadMigrations(dir)));
  assert.ok(!tables(db).includes("half"), "the broken migration's table was rolled back");
  assert.equal(applied(db).length, loadMigrations().length);
});

test("an applied migration that changed on disk is refused", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(migrationsDir, dir, { recursive: true });
  const db = new DatabaseSync(":memory:");
  migrateUp(db, loadMigrations(dir));
  const first = loadMigrations(dir)[0];
  assert.ok(first);
  writeFileSync(join(dir, `${first.version}_${first.name}.up.sql`), `${first.up}\n-- edited`);
  assert.throws(() => migrateUp(db, loadMigrations(dir)), /changed after it was applied/);
});

test("a migration without a down, or a badly named file, is refused", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-mig-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "20261129000000_lonely.up.sql"), "SELECT 1;");
  assert.throws(() => loadMigrations(dir), /has no 20261129000000_lonely.down.sql/);
  rmSync(join(dir, "20261129000000_lonely.up.sql"));
  writeFileSync(join(dir, "add_users.sql"), "SELECT 1;");
  assert.throws(() => loadMigrations(dir), /must be named/);
});

test("openDatabase creates the file, migrates it, and turns foreign keys on", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "oa-db-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDatabase(join(dir, "nested", "open-academy.db"));
  assert.equal((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  db.prepare(
    "INSERT INTO jobs (id, kind, input, status, created_at, updated_at) VALUES ('j1', 'build', '{}', 'queued', 'now', 'now')",
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          "INSERT INTO stage_attempts (job_id, stage, attempt, pid, started_at) VALUES ('nope', 'a', 1, 1, 'now')",
        )
        .run(),
    /FOREIGN KEY/,
  );
  db.close();
});
