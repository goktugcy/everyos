import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "@everyos/database";

export function openDiagnosticsStore(dataDir: string) {
  // Backups restore the application database. An older backup must not restore consent or a queue.
  const dir = join(dataDir, "diagnostics");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = openDatabase(join(dir, "state.sqlite"));
  db.exec(`
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS preference (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      enabled INTEGER,
      changed_at INTEGER,
      changed_by TEXT,
      installation TEXT,
      sealed_credential TEXT
    ) STRICT;
    INSERT OR IGNORE INTO preference (id) VALUES (1);
    CREATE TABLE IF NOT EXISTS queued (
      fingerprint TEXT PRIMARY KEY,
      version TEXT NOT NULL,
      event TEXT NOT NULL,
      count INTEGER NOT NULL,
      first_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS outbox (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sent (
      sequence INTEGER PRIMARY KEY,
      sent_at INTEGER NOT NULL,
      payload TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS update_attempts (
      attempt TEXT PRIMARY KEY,
      at INTEGER NOT NULL
    ) STRICT;
  `);
  return db;
}
