import { z } from "zod";
import { DISK_UTILITY_ACTIONS, UTILITY_FILESYSTEMS } from "../disk-utility.ts";

const id = z.string().regex(/^[a-f0-9]{32}$/);
const bytes = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const short = z.string().max(256);
const health = z.strictObject({
  available: z.boolean(),
  healthy: z.boolean().nullable(),
  temperatureC: z.number().nullable(),
  powerOnHours: bytes.nullable(),
  percentageUsed: z.number().nonnegative().nullable(),
  mediaErrors: bytes.nullable(),
  messages: z.array(short).max(20),
});
export const UtilityDeviceSchema = z.strictObject({
  id,
  parentId: id.nullable(),
  path: z.string().regex(/^\/dev\/[A-Za-z0-9_.-]+$/),
  name: short,
  kind: z.enum(["disk", "part"]),
  model: short.nullable(),
  serial: short.nullable(),
  transport: short.nullable(),
  sizeBytes: bytes,
  startBytes: bytes,
  sectorBytes: z.number().int().min(512).max(65536),
  partitionNumber: z.number().int().min(1).max(256).nullable(),
  table: z.enum(["gpt", "dos"]).nullable(),
  fsType: short.nullable(),
  uuid: short.nullable(),
  label: short.nullable(),
  mountpoints: z.array(z.string().max(4096)).max(256),
  managed: z.boolean(),
  persistent: z.boolean(),
  writeProtected: z.boolean(),
  readOnly: z.boolean(),
  protected: z.boolean(),
  protection: z.array(short).max(20),
  limitations: z.array(short).max(20),
  busy: z.boolean(),
  actions: z.array(z.enum(DISK_UTILITY_ACTIONS)).max(32),
  formats: z.array(z.enum(UTILITY_FILESYSTEMS)).max(6),
  health: health.nullable(),
});
export const UtilityImageSchema = z.strictObject({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  sizeBytes: bytes,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.enum(["disk", "part"]),
  table: z.enum(["gpt", "dos"]).nullable(),
  createdAt: bytes,
});
export const DiskUtilityRequestSchema = z.strictObject({
  action: z.enum(DISK_UTILITY_ACTIONS),
  targetId: z.union([id, z.literal("dependencies")]),
  filesystem: z.enum(UTILITY_FILESYSTEMS).optional(),
  label: z
    .string()
    .max(255)
    .regex(/^[^\p{Cc}]*$/u)
    .optional(),
  startBytes: bytes.optional(),
  sizeBytes: bytes.positive().optional(),
  table: z.enum(["gpt", "dos"]).optional(),
  persistent: z.boolean().optional(),
  sourceId: id.optional(),
  imageId: z.string().uuid().optional(),
  imageName: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[^\p{Cc}/\\]+$/u)
    .optional(),
  dependency: z
    .string()
    .regex(/^[a-z0-9-]{1,32}$/)
    .optional(),
});
export const DiskUtilityJobSchema = z.strictObject({
  id: z.string().uuid(),
  action: z.enum(DISK_UTILITY_ACTIONS),
  target: short,
  targetId: z.string().max(64),
  state: z.enum(["running", "succeeded", "warning", "failed", "cancelled", "interrupted"]),
  stage: short,
  bytesDone: bytes,
  bytesTotal: bytes.nullable(),
  percent: z.number().min(0).max(100).nullable(),
  startedAt: bytes,
  finishedAt: bytes.nullable(),
  cancellable: z.boolean(),
  partial: z.boolean(),
  error: short.nullable(),
  output: z.array(z.string().max(512)).max(64),
  result: z.record(
    z.string().max(64),
    z.union([z.number().finite(), short, z.boolean(), z.null()]),
  ),
});
export const DiskUtilitySnapshotSchema = z.strictObject({
  source: z.literal("host"),
  available: z.boolean(),
  reason: short.nullable(),
  architecture: short,
  devices: z.array(UtilityDeviceSchema).max(512),
  images: z.array(UtilityImageSchema).max(128),
  dependencies: z
    .array(
      z.strictObject({
        id: short,
        package: short,
        available: z.boolean(),
        installable: z.boolean(),
      }),
    )
    .max(32),
  jobs: z.array(DiskUtilityJobSchema).max(64),
});
export const DiskUtilityPlanSchema = z.strictObject({
  id: z.string().uuid(),
  action: z.enum(DISK_UTILITY_ACTIONS),
  target: UtilityDeviceSchema.nullable(),
  source: UtilityDeviceSchema.nullable(),
  image: UtilityImageSchema.nullable(),
  request: DiskUtilityRequestSchema,
  confirmation: short,
  destructive: z.boolean(),
  expiresAt: bytes,
  warnings: z.array(short).max(20),
});
export const DiskUtilityPlanIdSchema = z.strictObject({ id: z.string().uuid() });
export const DiskUtilityStartSchema = z.strictObject({
  id: z.string().uuid(),
  confirmation: short,
  acknowledged: z.literal(true),
});
