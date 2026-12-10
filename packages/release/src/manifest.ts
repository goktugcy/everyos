import { createHash, createPublicKey, verify } from "node:crypto";
import { releaseChannel, RELEASE_VERSION_PATTERN, type ReleaseChannel } from "@everyos/shared";
import { z } from "zod";
import { ReleaseVersionSchema } from "@everyos/shared/schemas";

const ArtifactSchema = z.strictObject({
  file: z.string().regex(/^everyos_\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?_(arm64|amd64)\.deb$/),
  size: z
    .number()
    .int()
    .positive()
    .max(512 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
const stableVersion = ReleaseVersionSchema.max(32).refine(
  (version) => releaseChannel(version) === "stable",
);
const manifestFields = {
  format: z.literal("everyos-release"),
  minVersion: stableVersion,
  schemaVersion: z.number().int().positive(),
  publishedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  notes: z.string().max(8000),
  artifacts: z.strictObject({ arm64: ArtifactSchema, amd64: ArtifactSchema }),
};
export const ReleaseManifestSchema = z.strictObject({
  ...manifestFields,
  version: stableVersion,
});
export const BetaReleaseManifestSchema = z.strictObject({
  ...manifestFields,
  version: ReleaseVersionSchema.refine((version) => releaseChannel(version) === "beta"),
  channel: z.literal("beta"),
});
export type ReleaseManifest = z.infer<
  typeof ReleaseManifestSchema | typeof BetaReleaseManifestSchema
>;
export const SignedReleaseSchema = z.strictObject({
  payload: z
    .string()
    .max(90_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  signature: z
    .string()
    .max(100)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

function versionParts(version: string): number[] {
  const normalized = ReleaseVersionSchema.parse(version.replace("~beta.", "-beta."));
  const matched = RELEASE_VERSION_PATTERN.exec(normalized);
  const parts = [Number(matched?.[1]), Number(matched?.[2]), Number(matched?.[3])];
  if (matched?.[4]) parts.push(Number(matched[4]));
  if (!parts.every(Number.isSafeInteger)) throw new Error("Invalid version");
  return parts;
}

export function compareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  for (let i = 0; i < 3; i++) {
    const result = left[i]! - right[i]!;
    if (result) return Math.sign(result);
  }
  const leftBeta = left[3],
    rightBeta = right[3];
  if (leftBeta === undefined || rightBeta === undefined)
    return Math.sign(right.length - left.length);
  return Math.sign(leftBeta - rightBeta);
}

export function verifyRelease(
  text: string,
  publicKey: string,
  now = Date.now(),
  allowExpired = false,
  channel: ReleaseChannel = "stable",
): ReleaseManifest {
  if (Buffer.byteLength(text) > 128 * 1024) throw new Error("Release metadata is too large");
  const signed = SignedReleaseSchema.parse(JSON.parse(text));
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("Release key must be Ed25519");
  const payload = Buffer.from(signed.payload, "base64");
  const signature = Buffer.from(signed.signature, "base64");
  if (signature.length !== 64 || !verify(null, payload, key, signature))
    throw new Error("Invalid release signature");
  const schema = channel === "beta" ? BetaReleaseManifestSchema : ReleaseManifestSchema;
  const manifest = schema.parse(JSON.parse(payload.toString("utf8")));
  if (
    manifest.publishedAt > now + 5 * 60_000 ||
    manifest.expiresAt <= manifest.publishedAt ||
    (!allowExpired && manifest.expiresAt <= now)
  )
    throw new Error("Release metadata is expired or has an invalid timestamp");
  for (const arch of ["arm64", "amd64"] as const)
    if (manifest.artifacts[arch].file !== `everyos_${manifest.version}_${arch}.deb`)
      throw new Error("Release package identity mismatch");
  return manifest;
}

export function packageDigest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}
