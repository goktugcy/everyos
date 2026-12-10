import type { ReleaseChannel } from "@everyos/shared";
import { compareVersions, verifyRelease } from "./manifest.ts";
import { readReleaseFile, releaseManifestPaths, type ReleaseSource } from "./transport.ts";

export async function readReleaseFeed(config: ReleaseSource, channel: ReleaseChannel) {
  const bytes = await readReleaseFile(config, releaseManifestPaths[channel], 128 * 1024);
  return {
    bytes,
    manifest: verifyRelease(bytes.toString("utf8"), config.publicKey, Date.now(), false, channel),
  };
}

export function isBetaCandidate(version: string, installed: string, floor: string, stable: string) {
  return (
    compareVersions(version, installed) > 0 &&
    compareVersions(installed, floor) >= 0 &&
    compareVersions(version, stable) > 0
  );
}
