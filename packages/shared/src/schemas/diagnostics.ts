import { z } from "zod";

import { ReleaseVersionSchema } from "./self-update.ts";

const version = ReleaseVersionSchema;
const hour = z.number().int().nonnegative().multipleOf(3_600_000);
const errorCode = z
  .string()
  .max(64)
  .regex(/^[A-Z][A-Z0-9_]*$/);
const identity = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const metadata = {
  schema: z.literal(1),
  installation: identity,
  id: z.uuid(),
  version,
  channel: z.enum(["stable", "beta"]),
};
const releaseChannelMatches = (value: { version: string; channel: string }) =>
  value.version.includes("-beta.") === (value.channel === "beta");

const error = z
  .strictObject({
    kind: z.literal("error"),
    component: z.enum(["api", "agent", "web", "updater"]),
    operation: z
      .string()
      .max(64)
      .regex(/^[a-z][a-z0-9.-]*$/),
    code: errorCode,
    frames: z
      .array(
        z
          .string()
          .max(64)
          .regex(/^(api|agent|worker|web-[A-Za-z0-9_-]{1,32})\.(m?js):[1-9]\d{0,7}:[0-9]{1,8}$/),
      )
      .max(6),
    count: z.number().int().positive().max(1_000_000),
    first: hour,
    last: hour,
  })
  .refine(({ first, last }) => first <= last);

const update = z.strictObject({
  kind: z.literal("update"),
  attempt: z.uuid(),
  from: version,
  to: version,
  outcome: z.enum(["succeeded", "rolled-back", "failed"]),
  code: errorCode.nullable(),
});

export const DiagnosticsReportSchema = z
  .strictObject({
    ...metadata,
    arch: z.enum(["arm64", "amd64"]),
    os: z.strictObject({
      id: z.enum(["debian", "ubuntu", "raspbian", "other"]),
      major: z.number().int().min(0).max(9999).nullable(),
    }),
    events: z
      .array(z.discriminatedUnion("kind", [error, update]))
      .min(1)
      .max(50),
  })
  .refine(releaseChannelMatches);

export const DiagnosticsFeedbackSchema = z
  .strictObject({
    ...metadata,
    category: z.enum(["problem", "suggestion"]),
    text: z
      .string()
      .min(1)
      .max(4000)
      .refine((value) => value.trim().length > 0),
    codes: z.array(errorCode).max(10),
  })
  .refine(releaseChannelMatches);

export const DiagnosticsForgetSchema = z.strictObject({
  schema: z.literal(1),
  installation: identity,
});

export const DiagnosticsConsentSchema = z.strictObject({
  enabled: z.boolean(),
  prompt: z.boolean().optional(),
});

export const DiagnosticsFeedbackDraftSchema = z.strictObject({
  category: z.enum(["problem", "suggestion"]),
  text: DiagnosticsFeedbackSchema.shape.text,
  includeCodes: z.boolean(),
});

export const DiagnosticsFeedbackSendSchema = z.strictObject({ id: z.uuid() });
export const DiagnosticsBrowserEventSchema = z.strictObject({
  kind: z.enum(["render", "error", "rejection"]),
  frame: z
    .string()
    .max(64)
    .regex(/^web-[A-Za-z0-9_-]{1,32}\.js:[1-9]\d{0,7}:[0-9]{1,8}$/)
    .optional(),
});
