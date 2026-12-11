import type { Migration } from "../migrator.ts";

/**
 * Update jobs also record removals and Snap/Flatpak upgrades (Installed software). SQLite cannot
 * widen a CHECK constraint in place, so the table is rebuilt; existing jobs were APT jobs.
 */
export const migration0022: Migration = {
  version: 22,
  name: "software-jobs",
  up(db) {
    db.exec(`
      CREATE TABLE update_jobs_next (
        id          TEXT PRIMARY KEY,
        action      TEXT NOT NULL CHECK (action IN ('refresh', 'upgrade', 'remove', 'autoremove')),
        manager     TEXT CHECK (manager IN ('apt', 'snap', 'flatpak')),
        packages    TEXT,
        purge       INTEGER NOT NULL DEFAULT 0 CHECK (purge IN (0, 1)),
        status      TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'interrupted')),
        user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
        username    TEXT,
        started_at  INTEGER NOT NULL,
        finished_at INTEGER,
        upgraded    INTEGER,
        error       TEXT,
        output      TEXT NOT NULL DEFAULT ''
      ) STRICT;
      INSERT INTO update_jobs_next(id, action, manager, packages, status, user_id, username,
                                   started_at, finished_at, upgraded, error, output)
        SELECT id, action, CASE action WHEN 'upgrade' THEN 'apt' ELSE NULL END, packages, status,
               user_id, username, started_at, finished_at, upgraded, error, output
        FROM update_jobs;
      DROP TABLE update_jobs;
      ALTER TABLE update_jobs_next RENAME TO update_jobs;
      CREATE INDEX update_jobs_started ON update_jobs(started_at DESC);
    `);
  },
};
