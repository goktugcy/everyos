import { z } from "zod";
import { UpdatePackageChangeSchema } from "./updates.ts";
import { SUPPORTED_LOCALES } from "../locale.ts";
import {
  SOFTWARE_BLOCKS,
  SOFTWARE_MANAGERS,
  SOFTWARE_PROTECTIONS,
  SOFTWARE_REMOVE_LIMIT,
  SOFTWARE_SCOPES,
  SOFTWARE_USAGE_SOURCES,
  SOFTWARE_WARNINGS,
  type SoftwareManager,
} from "../software.ts";
export { SOFTWARE_REMOVE_LIMIT } from "../software.ts";

/** Package identifiers never start with "-", so they cannot be read as options. */
export const SOFTWARE_ID_PATTERNS: Record<SoftwareManager, RegExp> = {
  apt: /^[a-z0-9][a-z0-9+.-]{0,127}(?::[a-z0-9][a-z0-9-]{0,31})?$/,
  snap: /^[a-z0-9](?:-?[a-z0-9]){0,39}$/,
  flatpak:
    /^(?:app|runtime)\/[A-Za-z_][A-Za-z0-9_.-]{0,254}\/[A-Za-z0-9_]{1,32}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/,
};

export function isSoftwareId(manager: SoftwareManager, id: string): boolean {
  return SOFTWARE_ID_PATTERNS[manager].test(id);
}

export const SoftwareManagerSchema = z.enum(SOFTWARE_MANAGERS);
export const SoftwareScopeSchema = z.enum(SOFTWARE_SCOPES);
const SoftwareIdSchema = z.string().min(1).max(320);
const source = z.enum(["host", "simulated"]);
const time = z.number().int().nonnegative();
const bytes = z.number().nonnegative();

export const InstalledSoftwareSchema = z.strictObject({
  manager: SoftwareManagerSchema,
  id: SoftwareIdSchema,
  name: z.string().max(128).optional(),
  version: z.string().max(128),
  summary: z.string().max(160).optional(),
  size: bytes.optional(),
  changedAt: time.optional(),
  dependency: z.literal(true).optional(),
  protection: z.enum(SOFTWARE_PROTECTIONS).optional(),
  candidate: z.string().max(128).optional(),
  security: z.literal(true).optional(),
  held: z.literal(true).optional(),
  services: z.number().int().min(1).max(200).optional(),
  usedAt: time.optional(),
  usedBy: z.enum(SOFTWARE_USAGE_SOURCES).optional(),
  running: z.literal(true).optional(),
  accessTracked: z.literal(true).optional(),
});

export const SOFTWARE_INVENTORY_LIMIT = 5000;

export const SoftwareInventorySchema = z.strictObject({
  source,
  scope: SoftwareScopeSchema,
  generatedAt: time,
  managers: z
    .array(
      z.strictObject({
        manager: SoftwareManagerSchema,
        available: z.boolean(),
        total: z.number().int().nonnegative(),
        checkedAt: time.nullable(),
      }),
    )
    .max(SOFTWARE_MANAGERS.length),
  usage: z.strictObject({
    fileAccess: z.enum(["strict", "relative", "disabled", "unknown"]),
    observedSince: time.nullable(),
  }),
  autoremovable: z.number().int().nonnegative().nullable(),
  truncated: z.boolean(),
  entries: z.array(InstalledSoftwareSchema).max(SOFTWARE_INVENTORY_LIMIT),
});

export const SoftwareInventoryParamsSchema = z.strictObject({ scope: SoftwareScopeSchema });
/** `GET /api/updates/software`: applications unless the full package list is asked for. */
export const SoftwareInventoryQuerySchema = z.strictObject({
  scope: SoftwareScopeSchema.default("apps"),
});

export const SoftwareExplanationRequestSchema = z
  .strictObject({
    manager: SoftwareManagerSchema,
    id: SoftwareIdSchema,
    scope: SoftwareScopeSchema,
    locale: z.enum(SUPPORTED_LOCALES),
  })
  .refine(({ manager, id }) => isSoftwareId(manager, id), { path: ["id"] });

export const SoftwarePlanRequestSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("remove"),
      manager: SoftwareManagerSchema,
      ids: z.array(SoftwareIdSchema).min(1).max(SOFTWARE_REMOVE_LIMIT),
      purge: z.boolean(),
    }),
    z.strictObject({
      kind: z.literal("autoremove"),
      manager: z.literal("apt"),
      purge: z.boolean(),
    }),
  ])
  .superRefine((request, context) => {
    if (request.kind !== "remove") return;
    // Flatpak keeps app data in each user's home; the root agent could only delete its own copy.
    if (request.manager === "flatpak" && request.purge)
      context.addIssue({ code: "custom", message: "Flatpak data is kept", path: ["purge"] });
    if (new Set(request.ids).size !== request.ids.length)
      context.addIssue({ code: "custom", message: "Duplicate package", path: ["ids"] });
    for (const [index, id] of request.ids.entries())
      if (!isSoftwareId(request.manager, id))
        context.addIssue({ code: "custom", message: "Invalid package id", path: ["ids", index] });
  });

export const SoftwareDigestSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const SoftwarePlanSchema = z.strictObject({
  source,
  request: SoftwarePlanRequestSchema,
  digest: SoftwareDigestSchema,
  packages: z
    .array(
      z.strictObject({
        id: SoftwareIdSchema,
        version: z.string().max(128).nullable(),
        size: bytes.nullable(),
        reason: z.enum(["selected", "dependent", "unused"]),
      }),
    )
    .max(2000),
  freedBytes: bytes.nullable(),
  blocked: z
    .array(z.strictObject({ id: SoftwareIdSchema, reason: z.enum(SOFTWARE_BLOCKS) }))
    .max(2000),
  warnings: z
    .array(z.strictObject({ id: SoftwareIdSchema, reason: z.enum(SOFTWARE_WARNINGS) }))
    .max(2000),
});

/** Snap and Flatpak upgrades; APT upgrades keep their own operation. */
export const SoftwareUpgradeSchema = z
  .strictObject({
    manager: z.enum(["snap", "flatpak"]),
    ids: z.array(SoftwareIdSchema).min(1).max(100),
  })
  .superRefine((request, context) => {
    for (const [index, id] of request.ids.entries())
      if (!isSoftwareId(request.manager, id))
        context.addIssue({ code: "custom", message: "Invalid package id", path: ["ids", index] });
  });

export const SoftwareApplyParamsSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("remove"),
    request: SoftwarePlanRequestSchema,
    digest: SoftwareDigestSchema,
  }),
  z.strictObject({ action: z.literal("upgrade"), upgrade: SoftwareUpgradeSchema }),
]);

export const SoftwareApplyEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("line"), text: z.string().max(2000) }),
  z.strictObject({
    type: z.literal("done"),
    ok: z.boolean(),
    exitCode: z.number().int().nullable(),
    changed: z.number().int().nonnegative().nullable(),
    busy: z.boolean(),
    changes: z.array(UpdatePackageChangeSchema).max(2000).optional(),
    source: source.optional(),
  }),
]);

export const SoftwareCheckResultSchema = z.strictObject({
  source,
  managers: z
    .array(
      z.strictObject({
        manager: z.enum(["snap", "flatpak"]),
        ok: z.boolean(),
        updates: z.number().int().nonnegative(),
      }),
    )
    .max(2),
});

/** `POST /api/updates/software/remove` */
export const SoftwareRemoveRequestSchema = z.strictObject({
  request: SoftwarePlanRequestSchema,
  digest: SoftwareDigestSchema,
  confirm: z.literal(true),
});

/** `POST /api/updates/software/upgrade` */
export const SoftwareUpgradeRequestSchema = z
  .strictObject({
    manager: z.enum(["snap", "flatpak"]),
    ids: z.array(SoftwareIdSchema).min(1).max(100),
    confirm: z.literal(true),
  })
  .superRefine((request, context) => {
    for (const [index, id] of request.ids.entries())
      if (!isSoftwareId(request.manager, id))
        context.addIssue({ code: "custom", message: "Invalid package id", path: ["ids", index] });
  });
