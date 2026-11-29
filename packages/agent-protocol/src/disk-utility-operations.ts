import { z } from "zod";
import {
  DiskUtilitySnapshotSchema,
  DiskUtilityRequestSchema,
  DiskUtilityPlanSchema,
  DiskUtilityPlanIdSchema,
  DiskUtilityStartSchema,
  DiskUtilityJobSchema,
} from "@everyos/shared/schemas";

export const DISK_UTILITY_OPERATIONS = {
  "disks.utility.inspect": {
    kind: "unary" as const,
    params: z.strictObject({
      targetId: z
        .string()
        .regex(/^[a-f0-9]{32}$/)
        .optional(),
    }),
    result: DiskUtilitySnapshotSchema,
    permission: "system:read" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 30_000,
  },
  "disks.utility.plan": {
    kind: "unary" as const,
    params: DiskUtilityRequestSchema,
    result: DiskUtilityPlanSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 30_000,
  },
  "disks.utility.preview": {
    kind: "unary" as const,
    params: DiskUtilityPlanIdSchema,
    result: DiskUtilityPlanSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 5_000,
  },
  "disks.utility.start": {
    kind: "unary" as const,
    params: DiskUtilityStartSchema,
    result: DiskUtilityJobSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: true,
    timeoutMs: 30_000,
  },
  "disks.utility.job": {
    kind: "unary" as const,
    params: DiskUtilityPlanIdSchema,
    result: DiskUtilityJobSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 5_000,
  },
  "disks.utility.cancel": {
    kind: "unary" as const,
    params: DiskUtilityPlanIdSchema,
    result: DiskUtilityJobSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: true,
    timeoutMs: 5_000,
  },
};
