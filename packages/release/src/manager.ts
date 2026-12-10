import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { releaseChannel, type ReleaseJob, type SelfUpdateStatus } from "@everyos/shared";
import { ReleaseJobSchema, ReleaseInstallSchema } from "@everyos/shared/schemas";
import { z } from "zod";
import { compareVersions, verifyRelease } from "./manifest.ts";
import { isBetaCandidate, readReleaseFeed } from "./feed.ts";
import {
  UPDATE_ROOT,
  betaEnabled,
  setBetaPreference,
  installedVersion,
  releaseConfig,
  stateDirectory,
  trustedPath,
  writeState,
} from "./config.ts";

export const JobRecordSchema = z.strictObject({
  job: ReleaseJobSchema,
  betaArtifactDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  actor: z.strictObject({ userId: z.string().max(128), username: z.string().max(128) }),
});
export type JobRecord = z.infer<typeof JobRecordSchema>;
export const terminal = (job: ReleaseJob) => job.finishedAt !== null;
export function readJob(): JobRecord | null {
  const path = join(UPDATE_ROOT, "job.json");
  if (!existsSync(path)) return null;
  trustedPath(path);
  return JobRecordSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}
export class SelfUpdateManager {
  constructor(privateMode: "production" | "development") {
    this.mode = privateMode;
  }
  private readonly mode: "production" | "development";
  async setBeta(enabled: boolean): Promise<SelfUpdateStatus> {
    if (this.mode !== "production" || process.platform !== "linux" || !releaseConfig())
      throw new Error("Beta channel requires a configured production Linux installation");
    setBetaPreference(enabled);
    if (!enabled) return this.status();
    try {
      return await this.status(true);
    } catch {
      return this.status();
    }
  }

  async status(check = false): Promise<SelfUpdateStatus> {
    const architecture =
      process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : null;
    const base: SelfUpdateStatus = {
      source: "host",
      installedVersion: installedVersion(),
      architecture,
      configured: false,
      reason: null,
      checkedAt: null,
      available: null,
      job: null,
    };
    if (this.mode !== "production") return { ...base, reason: "development-mode" };
    if (process.platform !== "linux") return { ...base, reason: "not-linux" };
    const config = releaseConfig();
    base.job = readJob()?.job ?? null;
    if (!config) return { ...base, reason: "not-configured" };
    base.configured = true;
    const path = join(UPDATE_ROOT, "release.json");
    const betaPath = join(UPDATE_ROOT, "beta-release.json");
    base.betaEnabled = betaEnabled();
    base.betaAvailable = null;
    let stableVersion: string | null = null;
    if (check) {
      stateDirectory();
      const { bytes } = await readReleaseFeed(config, "stable");
      writeState(path, JSON.parse(bytes.toString("utf8")));
      writeState(join(UPDATE_ROOT, "checked-at.json"), { at: Date.now() });
      if (base.betaEnabled) {
        try {
          const { bytes: beta } = await readReleaseFeed(config, "beta");
          writeState(betaPath, JSON.parse(beta.toString("utf8")));
        } catch {
          // A missing or withdrawn beta is independent of the stable feed.
          rmSync(betaPath, { force: true });
        }
      }
    }
    if (existsSync(path)) {
      trustedPath(path);
      const manifest = verifyRelease(
        readFileSync(path, "utf8"),
        config.publicKey,
        Date.now(),
        true,
      );
      if (manifest.expiresAt > Date.now()) stableVersion = manifest.version;
      const checked = join(UPDATE_ROOT, "checked-at.json");
      if (existsSync(checked)) {
        trustedPath(checked);
        base.checkedAt = z
          .strictObject({ at: z.number().int().nonnegative() })
          .parse(JSON.parse(readFileSync(checked, "utf8"))).at;
      }
      if (
        manifest.expiresAt > Date.now() &&
        compareVersions(manifest.version, base.installedVersion) > 0
      )
        base.available = {
          version: manifest.version,
          minVersion: manifest.minVersion,
          schemaVersion: manifest.schemaVersion,
          notes: manifest.notes,
          publishedAt: manifest.publishedAt,
        };
    }
    base.betaEnabled = betaEnabled();
    if (base.betaEnabled && stableVersion && existsSync(betaPath)) {
      try {
        trustedPath(betaPath);
        const manifest = verifyRelease(
          readFileSync(betaPath, "utf8"),
          config.publicKey,
          Date.now(),
          false,
          "beta",
        );
        if (
          isBetaCandidate(
            manifest.version,
            base.installedVersion,
            manifest.minVersion,
            stableVersion,
          )
        )
          base.betaAvailable = {
            version: manifest.version,
            minVersion: manifest.minVersion,
            schemaVersion: manifest.schemaVersion,
            notes: manifest.notes,
            publishedAt: manifest.publishedAt,
          };
      } catch {
        // An unusable beta cache never disrupts stable updates.
      }
    }
    return base;
  }
  async install(input: unknown, actor: { userId: string; username: string }): Promise<ReleaseJob> {
    const params = ReleaseInstallSchema.parse(input);
    if (this.mode !== "production" || process.platform !== "linux")
      throw new Error("Self-update requires a production Linux installation");
    stateDirectory();
    const lock = join(UPDATE_ROOT, "queue.lock");
    if (existsSync(lock)) {
      trustedPath(lock, true);
      const pid = Number(readFileSync(join(lock, "pid"), "utf8"));
      if (!Number.isInteger(pid) || pid <= 0)
        throw new Error("Invalid queue lock; administrator review required");
      try {
        process.kill(pid, 0);
        throw new Error("Another update request is being prepared");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      rmSync(lock, { recursive: true });
    }
    mkdirSync(lock, { mode: 0o700 });
    writeFileSync(join(lock, "pid"), String(process.pid), { mode: 0o600, flag: "wx" });
    try {
      const old = readJob();
      if (existsSync(join(UPDATE_ROOT, "transaction.json")))
        throw new Error("An unfinished update transaction requires recovery before another update");
      if (old && !terminal(old.job)) throw new Error("An update is already running");
      const worker = await promisify(execFile)(
        "/usr/bin/systemctl",
        ["show", "everyos-update.service", "--property=ActiveState", "--value"],
        { timeout: 10_000 },
      );
      if (!["inactive", "failed"].includes(worker.stdout.trim()))
        throw new Error("The update worker is still active");
      const status = await this.status(true);
      const channel = releaseChannel(params.version);
      const available = channel === "beta" ? status.betaAvailable : status.available;
      if (
        available?.version !== params.version ||
        compareVersions(status.installedVersion, available.minVersion) < 0
      )
        throw new Error("Unsupported release or upgrade path");
      const job: ReleaseJob = {
        id: randomUUID(),
        version: params.version,
        previousVersion: status.installedVersion,
        backupId: params.backupId,
        state: "queued",
        createdAt: Date.now(),
        finishedAt: null,
        error: null,
      };
      const record: JobRecord = { job, actor };
      if (channel === "beta") {
        const config = releaseConfig();
        if (!config || !betaEnabled() || !status.architecture)
          throw new Error("Beta channel is disabled");
        const betaPath = join(UPDATE_ROOT, "beta-release.json");
        trustedPath(betaPath);
        const manifest = verifyRelease(
          readFileSync(betaPath, "utf8"),
          config.publicKey,
          Date.now(),
          false,
          "beta",
        );
        if (manifest.version !== job.version) throw new Error("Beta release changed");
        record.betaArtifactDigest = manifest.artifacts[status.architecture].sha256;
      }
      writeState(join(UPDATE_ROOT, "job.json"), record);
      try {
        await promisify(execFile)(
          "/usr/bin/systemctl",
          ["start", "--no-block", "everyos-update.service"],
          { timeout: 15_000, env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8" } },
        );
      } catch {
        job.state = "failed";
        job.error = "worker-start-failed";
        job.finishedAt = Date.now();
        writeState(join(UPDATE_ROOT, "job.json"), record);
        throw new Error("Could not start the update worker");
      }
      return job;
    } finally {
      rmSync(lock, { recursive: true });
    }
  }
}
