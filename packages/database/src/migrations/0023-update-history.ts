import type { Migration } from "../migrator.ts";

export const migration0023: Migration = {
  version: 23,
  name: "update-history",
  up(db) {
    db.exec(`
      ALTER TABLE update_jobs ADD COLUMN package_changes TEXT;
      ALTER TABLE update_jobs ADD COLUMN source TEXT CHECK (source IN ('host', 'simulated'));
    `);
  },
};
