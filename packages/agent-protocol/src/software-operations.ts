import { z } from "zod";
import {
  SoftwareApplyEventSchema,
  SoftwareApplyParamsSchema,
  SoftwareCheckResultSchema,
  SoftwareInventoryParamsSchema,
  SoftwareInventorySchema,
  SoftwarePlanRequestSchema,
  SoftwarePlanSchema,
  UpdatePackageMetadataParamsSchema,
  UpdatePackageMetadataSchema,
} from "@everyos/shared/schemas";

/**
 * Installed host software (docs/updates.md). Reads and plans are side-effect
 * free; `software.apply` removes only a plan whose digest the administrator
 * confirmed, or upgrades named Snap/Flatpak packages. There is no operation
 * that installs software or passes arbitrary package-manager arguments.
 */
export const SOFTWARE_OPERATIONS = {
  "software.historyMetadata": {
    kind: "unary" as const,
    params: UpdatePackageMetadataParamsSchema,
    result: UpdatePackageMetadataSchema,
    permission: "system:read" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 10_000,
  },
  "software.inventory": {
    kind: "unary" as const,
    params: SoftwareInventoryParamsSchema,
    result: SoftwareInventorySchema,
    permission: "system:read" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 120_000,
  },
  /** Simulates a removal (`apt-get -s`) and classifies what it would affect. */
  "software.plan": {
    kind: "unary" as const,
    params: SoftwarePlanRequestSchema,
    result: SoftwarePlanSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: false,
    timeoutMs: 120_000,
  },
  /** Asks Snap and Flatpak for available updates; only an administrator's explicit action. */
  "software.check": {
    kind: "unary" as const,
    params: z.strictObject({}),
    result: SoftwareCheckResultSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: true,
    timeoutMs: 5 * 60_000,
  },
  "software.apply": {
    kind: "stream" as const,
    params: SoftwareApplyParamsSchema,
    event: SoftwareApplyEventSchema,
    permission: "system:manage" as const,
    allowSystemActor: false,
    mutating: true,
    maxDurationMs: 2 * 60 * 60_000,
  },
};
