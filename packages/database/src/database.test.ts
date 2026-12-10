import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  currentSchemaVersion,
  DatabaseTooNewError,
  migrate,
  MigrationError,
  openDatabase,
  EVERYOS_MIGRATIONS,
  TransactionError,
  type Database,
  type Migration,
} from "./index.ts";

const opened: Database[] = [];
function tempDb(): { db: Database; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "everyos-db-"));
  const db = openDatabase(join(dir, "everyos.db"));
  opened.push(db);
  return { db, dir };
}

afterEach(() => {
  while (opened.length > 0) opened.pop()?.close();
});

const testMigrations: Migration[] = [
  {
    version: 1,
    name: "one",
    up: (db) => db.exec("CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT) STRICT"),
  },
  { version: 2, name: "two", up: (db) => db.exec("ALTER TABLE a ADD COLUMN w TEXT") },
];

describe("Database", () => {
  it("enables WAL and foreign keys", () => {
    const { db } = tempDb();
    expect(db.get<{ journal_mode: string }>("PRAGMA journal_mode")?.journal_mode).toBe("wal");
    expect(db.get<{ foreign_keys: number }>("PRAGMA foreign_keys")?.foreign_keys).toBe(1);
  });

  it("commits and rolls back transactions, including nested savepoints", () => {
    const { db } = tempDb();
    db.exec("CREATE TABLE t (v INTEGER) STRICT");
    db.transaction(() => db.run("INSERT INTO t VALUES (?)", 1));
    expect(() =>
      db.transaction(() => {
        db.run("INSERT INTO t VALUES (?)", 2);
        throw new Error("abort");
      }),
    ).toThrow("abort");
    db.transaction(() => {
      db.run("INSERT INTO t VALUES (?)", 3);
      expect(() =>
        db.transaction(() => {
          db.run("INSERT INTO t VALUES (?)", 4);
          throw new Error("inner");
        }),
      ).toThrow("inner");
    });
    expect(db.all<{ v: number }>("SELECT v FROM t ORDER BY v").map((r) => r.v)).toEqual([1, 3]);
    expect(db.inTransaction).toBe(false);
  });

  it("refuses async transaction callbacks", () => {
    const { db } = tempDb();
    expect(() => db.transaction(() => Promise.resolve(1))).toThrow(TransactionError);
    expect(db.inTransaction).toBe(false);
  });

  it("supports named parameters", () => {
    const { db } = tempDb();
    db.exec("CREATE TABLE n (id INTEGER, name TEXT) STRICT");
    db.run("INSERT INTO n VALUES (:id, :name)", { id: 7, name: "everyos" });
    expect(db.get<{ name: string }>("SELECT name FROM n WHERE id = :id", { id: 7 })?.name).toBe(
      "everyos",
    );
  });

  it("passes the integrity quick check", () => {
    expect(tempDb().db.quickCheck()).toBe(true);
  });
});

describe("migrate", () => {
  it("applies all migrations to a fresh database without a backup", async () => {
    const { db, dir } = tempDb();
    const result = await migrate(db, testMigrations, { backupDir: join(dir, "backups") });
    expect(result).toEqual({ from: 0, to: 2, applied: [1, 2], backupPath: null });
    expect(currentSchemaVersion(db)).toBe(2);
    expect(existsSync(join(dir, "backups"))).toBe(false);
  });

  it("is idempotent", async () => {
    const { db } = tempDb();
    await migrate(db, testMigrations);
    expect((await migrate(db, testMigrations)).applied).toEqual([]);
  });

  it("backs up an existing database before applying new migrations", async () => {
    const { db, dir } = tempDb();
    await migrate(db, testMigrations.slice(0, 1));
    db.run("INSERT INTO a (v) VALUES (?)", "keep-me");
    const backupDir = join(dir, "backups");
    const result = await migrate(db, testMigrations, { backupDir });
    expect(result.applied).toEqual([2]);
    expect(result.backupPath).not.toBeNull();
    const backup = openDatabase(result.backupPath!, { readOnly: true });
    opened.push(backup);
    expect(backup.get<{ v: string }>("SELECT v FROM a")?.v).toBe("keep-me");
    expect(currentSchemaVersion(db)).toBe(2);
  });

  it("keeps only the configured number of backups", async () => {
    const { db, dir } = tempDb();
    const backupDir = join(dir, "backups");
    await migrate(db, testMigrations.slice(0, 1));
    let tick = 0;
    for (let i = 2; i <= 5; i++) {
      const migrations: Migration[] = [
        ...testMigrations.slice(0, 1),
        ...Array.from({ length: i - 1 }, (_, k) => ({
          version: k + 2,
          name: `m${k + 2}`,
          up: (d: Database) =>
            d.exec(`CREATE TABLE IF NOT EXISTS extra_${k + 2} (x INTEGER) STRICT`),
        })),
      ];
      await migrate(db, migrations, {
        backupDir,
        keepBackups: 2,
        now: () => new Date(1_000_000 + tick++ * 1000),
      });
    }
    expect(readdirSync(backupDir)).toHaveLength(2);
  });

  it("rolls back a failing migration and reports the backup", async () => {
    const { db, dir } = tempDb();
    await migrate(db, testMigrations.slice(0, 1));
    const broken: Migration[] = [
      ...testMigrations.slice(0, 1),
      {
        version: 2,
        name: "broken",
        up: (d) => {
          d.exec("CREATE TABLE partial (x INTEGER) STRICT");
          d.exec("THIS IS NOT SQL");
        },
      },
    ];
    await expect(migrate(db, broken, { backupDir: join(dir, "b") })).rejects.toThrow(
      /pre-migration backup/,
    );
    expect(currentSchemaVersion(db)).toBe(1);
    expect(db.get("SELECT name FROM sqlite_schema WHERE name = 'partial'")).toBeUndefined();
  });

  it("refuses to run against a database from a newer release", async () => {
    const { db } = tempDb();
    await migrate(db, testMigrations);
    await expect(migrate(db, testMigrations.slice(0, 1))).rejects.toBeInstanceOf(
      DatabaseTooNewError,
    );
  });

  it("rejects non-consecutive migration numbering", async () => {
    const { db } = tempDb();
    await expect(
      migrate(db, [{ version: 2, name: "gap", up: () => undefined }]),
    ).rejects.toBeInstanceOf(MigrationError);
  });

  it("applies the real EveryOS schema", async () => {
    const { db } = tempDb();
    const result = await migrate(db, EVERYOS_MIGRATIONS);
    expect(result.to).toBe(EVERYOS_MIGRATIONS.length);
    const tables = db
      .all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .map((r) => r.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "users",
        "sessions",
        "recovery_codes",
        "user_preferences",
        "instance_settings",
        "audit_events",
      ]),
    );
  });

  it.each([false, true])(
    "upgrades v4 with installation tables present=%s without data loss",
    async (hasApps) => {
      const { db, dir } = tempDb();
      await migrate(db, EVERYOS_MIGRATIONS.slice(0, 4));
      db.run(
        "INSERT INTO catalogs (id, name, url, format) VALUES (?, ?, ?, ?)",
        "existing-catalog",
        "Keep this source",
        "https://fixture.invalid/catalog",
        "auto",
      );
      if (hasApps) {
        db.run(
          "INSERT INTO installed_apps (id, name, project, provenance, sealed_compose, risk_override, source, installed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          "existing-app",
          "{}",
          "otk-existing",
          "{}",
          "encrypted-fixture",
          0,
          "simulated",
          1,
        );
        db.run(
          "INSERT INTO app_jobs (id, app_id, action, stage, rollback, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
          "existing-job",
          "existing-app",
          "install",
          "succeeded",
          "not-needed",
          1,
          2,
        );
      } else {
        // Reproduce the catalog-only v4 already applied by a live development watcher.
        db.exec("DROP TABLE app_jobs; DROP TABLE installed_apps;");
      }
      const result = await migrate(db, EVERYOS_MIGRATIONS, { backupDir: join(dir, "backups") });
      // Every migration after v4 runs, whatever later phases add.
      expect(result.applied).toEqual(
        EVERYOS_MIGRATIONS.filter((m) => m.version > 4).map((m) => m.version),
      );
      expect(
        db.get<{ name: string }>("SELECT name FROM catalogs WHERE id = ?", "existing-catalog")
          ?.name,
      ).toBe("Keep this source");
      expect(db.get<{ count: number }>("SELECT COUNT(*) AS count FROM installed_apps")?.count).toBe(
        hasApps ? 1 : 0,
      );
      expect(db.get<{ count: number }>("SELECT COUNT(*) AS count FROM app_jobs")?.count).toBe(
        hasApps ? 1 : 0,
      );
      if (hasApps)
        expect(
          db.get<{ sealed_compose: string }>(
            "SELECT sealed_compose FROM installed_apps WHERE id = ?",
            "existing-app",
          )?.sealed_compose,
        ).toBe("encrypted-fixture");
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      const backup = openDatabase(result.backupPath!, { readOnly: true });
      opened.push(backup);
      expect(currentSchemaVersion(backup)).toBe(4);
      expect(currentSchemaVersion(db)).toBe(EVERYOS_MIGRATIONS.at(-1)!.version);
      expect((await migrate(db, EVERYOS_MIGRATIONS)).applied).toEqual([]);
    },
  );

  it("widens AI agent kinds to local models without losing configs, chats or import records", async () => {
    const { db } = tempDb();
    await migrate(db, EVERYOS_MIGRATIONS.slice(0, 11));
    db.run(
      "INSERT INTO users (id, username, display_name, password_hash, role, password_changed_at, created_at, updated_at) VALUES ('u1', 'owner', 'Owner', 'x', 'admin', 1, 1, 1)",
    );
    db.run(
      "INSERT INTO ai_agent_configs (user_id, kind, sealed_settings, app_id, updated_at) VALUES ('u1', 'hermes', 'sealed-settings', NULL, 2)",
    );
    db.run(
      "INSERT INTO ai_conversations (id, user_id, kind, sealed_messages, updated_at) VALUES ('c1', 'u1', 'hermes', 'sealed-chat', 3)",
    );
    db.run(
      "INSERT INTO ai_agent_imports (user_id, kind, source_id, conversation_id) VALUES ('u1', 'hermes', 'hermes:session', 'c1')",
    );
    await migrate(db, EVERYOS_MIGRATIONS);
    expect(db.all("SELECT kind, sealed_settings FROM ai_agent_configs")).toEqual([
      { kind: "hermes", sealed_settings: "sealed-settings" },
    ]);
    expect(db.all("SELECT id, sealed_messages, updated_at FROM ai_conversations")).toEqual([
      { id: "c1", sealed_messages: "sealed-chat", updated_at: 3 },
    ]);
    expect(db.all("SELECT source_id, conversation_id FROM ai_agent_imports")).toEqual([
      { source_id: "hermes:session", conversation_id: "c1" },
    ]);
    db.run(
      "INSERT INTO ai_conversations (id, user_id, kind, sealed_messages, updated_at) VALUES ('c2', 'u1', 'local', 'sealed', 4)",
    );
    expect(() =>
      db.run(
        "INSERT INTO ai_agent_configs (user_id, kind, sealed_settings, updated_at) VALUES ('u1', 'other', 'x', 5)",
      ),
    ).toThrow();
    // Import records still follow their conversation.
    db.run("DELETE FROM ai_conversations WHERE id = 'c1'");
    expect(db.all("SELECT * FROM ai_agent_imports")).toEqual([]);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("records software removals in update history without losing APT jobs", async () => {
    const { db } = tempDb();
    await migrate(db, EVERYOS_MIGRATIONS.slice(0, 21));
    db.run(
      "INSERT INTO users (id, username, display_name, password_hash, role, password_changed_at, created_at, updated_at) VALUES ('u1', 'owner', 'Owner', 'x', 'admin', 1, 1, 1)",
    );
    db.run(
      "INSERT INTO update_jobs (id, action, packages, status, user_id, username, started_at, finished_at, upgraded, output) VALUES ('j1', 'upgrade', '[\"curl\"]', 'succeeded', 'u1', 'owner', 10, 20, 1, 'done')",
    );
    db.run(
      "INSERT INTO update_jobs (id, action, status, user_id, username, started_at) VALUES ('j2', 'refresh', 'running', 'u1', 'owner', 30)",
    );
    await migrate(db, EVERYOS_MIGRATIONS);
    expect(
      db.all(
        "SELECT id, action, manager, packages, purge, status, upgraded, output FROM update_jobs ORDER BY id",
      ),
    ).toEqual([
      {
        id: "j1",
        action: "upgrade",
        manager: "apt",
        packages: '["curl"]',
        purge: 0,
        status: "succeeded",
        upgraded: 1,
        output: "done",
      },
      {
        id: "j2",
        action: "refresh",
        manager: null,
        packages: null,
        purge: 0,
        status: "running",
        upgraded: null,
        output: "",
      },
    ]);
    db.run(
      "INSERT INTO update_jobs (id, action, manager, purge, status, started_at) VALUES ('j3', 'autoremove', 'apt', 1, 'running', 40)",
    );
    expect(() =>
      db.run(
        "INSERT INTO update_jobs (id, action, manager, status, started_at) VALUES ('j4', 'remove', 'pip', 'running', 50)",
      ),
    ).toThrow();
    // History still follows its user.
    db.run("DELETE FROM users WHERE id = 'u1'");
    expect(db.all("SELECT user_id FROM update_jobs WHERE id = 'j1'")).toEqual([{ user_id: null }]);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
  });
});
