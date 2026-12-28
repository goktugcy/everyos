import type {
  BackupAppOption,
  BackupOverview,
  BackupView,
  VolumeArchive,
  VolumeSummary,
} from "@everyos/shared";
import { localized } from "../localized.ts";

export type RecoveryPoint =
  | {
      kind: "app";
      backup: BackupView;
      size: number;
      skipped: number;
    }
  | { kind: "volume"; backup: VolumeArchive; size: number };

export type RecoverySource = {
  id: string;
  name: string;
  kind: "app" | "volume";
  app?: BackupAppOption;
  volume?: VolumeSummary;
  points: RecoveryPoint[];
};

// Retain recovery points after a source disappears. Identity comes from the app id
// or volume name, never the translated display name.
export function recoverySources(
  data: BackupOverview | null,
  volumes: VolumeSummary[],
  archives: VolumeArchive[],
  language: string,
) {
  const apps = new Map<string, RecoverySource>();
  const storage = new Map<string, RecoverySource>();
  for (const app of data?.apps ?? []) {
    apps.set(app.id, {
      id: app.id,
      name: localized(app.name, language) || app.id,
      kind: "app",
      app,
      points: [],
    });
  }
  for (const backup of data?.backups ?? []) {
    for (const content of backup.contents.apps) {
      if (!content.data) continue;
      const row: RecoverySource = apps.get(content.id) ?? {
        id: content.id,
        name: localized(content.name, language) || content.id,
        kind: "app",
        points: [],
      };
      row.points.push({ kind: "app", backup, size: content.dataBytes, skipped: content.skipped });
      apps.set(row.id, row);
    }
  }
  for (const volume of volumes)
    storage.set(volume.name, {
      id: volume.name,
      name: volume.name,
      kind: "volume",
      volume,
      points: [],
    });
  for (const backup of archives) {
    const row: RecoverySource = storage.get(backup.name) ?? {
      id: backup.name,
      name: backup.name,
      kind: "volume",
      points: [],
    };
    row.points.push({ kind: "volume", backup, size: backup.size });
    storage.set(row.id, row);
  }
  const rows = [...apps.values(), ...storage.values()];
  for (const row of rows) row.points.sort((a, b) => b.backup.createdAt - a.backup.createdAt);
  return rows;
}
