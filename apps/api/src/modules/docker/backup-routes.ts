import { randomUUID } from "node:crypto";
import { VOLUME_BACKUP_ERRORS, type VolumeBackupJob } from "@everyos/shared";
import { PasswordConfirmationSchema, VolumeBackupActionSchema } from "@everyos/shared/schemas";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../context.ts";
import { agentActor, callAgent, callAgentAs } from "../../http/agent.ts";
import { ApiError } from "../../http/errors.ts";
import { confirmPassword } from "../../http/reauth.ts";
import { parseJsonBody, parseQuery } from "../../http/validation.ts";
import { requireAuth, requirePermission } from "../../middleware/auth.ts";
import type { Services } from "../../services.ts";

const empty = z.strictObject({});
const command = z
  .strictObject({
    request: VolumeBackupActionSchema,
    confirm: z.literal(true),
    password: PasswordConfirmationSchema.shape.password.optional(),
  })
  .refine(
    ({ request, password }) =>
      Boolean(password) === (request.action === "restore" || request.action === "delete"),
  );

/** The job belongs to the server so closing Docker does not interrupt a volume transfer. */
export function dockerBackupRoutes(services: Services) {
  const app = new Hono<AppEnv>();
  app.use("*", requirePermission("docker:manage"), requirePermission("backups:restore"));
  let job: VolumeBackupJob | null = null;
  app.get("/", async (c) => {
    parseQuery(c, empty);
    // A completion during the listing must not mark a stale inventory as final.
    const snapshot = job ? { ...job } : null;
    const data = await callAgent(c, services, "docker.backups.list", {});
    return c.json({ ...data, job: snapshot });
  });
  app.post("/", async (c) => {
    parseQuery(c, empty);
    const { request, password } = await parseJsonBody(c, command);
    const auth = requireAuth(c);
    const action = "docker.backups." + request.action;
    if (password) await confirmPassword(services, c, auth, password, action);
    if (job?.status === "running")
      throw new ApiError(409, "CONFLICT", "Volume job already running");
    const actor = agentActor(auth, c.get("client").ip);
    const logger = c.get("logger");
    const current: VolumeBackupJob = { id: randomUUID(), request, status: "running", error: null };
    const audit = (outcome: "success" | "failure" | "denied", details: Record<string, unknown>) =>
      services.audit.record({
        action,
        outcome,
        actor: { userId: actor.userId, username: actor.username },
        ip: actor.ip ?? null,
        target: "name" in request ? request.name : request.id,
        details: {
          jobId: current.id,
          ...("pause" in request && request.pause?.length ? { paused: request.pause } : {}),
          ...details,
        },
      });
    job = current;
    void callAgentAs(services, actor, "docker.backups.run", request, { logger })
      .then(
        (result) => {
          current.status = "succeeded";
          audit("success", { archiveId: result.id });
        },
        (error: unknown) => {
          current.status = "failed";
          current.error =
            VOLUME_BACKUP_ERRORS.find(
              (reason) => error instanceof ApiError && error.message === reason,
            ) ?? "failed";
          audit(error instanceof ApiError && error.status === 403 ? "denied" : "failure", {
            reason: current.error,
          });
        },
      )
      .catch((error: unknown) => logger.error("Could not audit Docker backup job", { error }));
    return c.json(current, 202);
  });
  /** Ends a capture early and keeps no backup. The job ends once its containers run again. */
  app.post("/cancel", async (c) => {
    parseQuery(c, empty);
    await parseJsonBody(c, empty);
    const auth = requireAuth(c);
    const current = job;
    const result = await callAgent(c, services, "docker.backups.cancel", {});
    if (result.cancelled)
      services.audit.record({
        action: "docker.backups.cancel",
        outcome: "success",
        actor: { userId: auth.user.id, username: auth.user.username },
        ip: c.get("client").ip,
        target: current && "name" in current.request ? current.request.name : null,
        details: { jobId: current?.id ?? null },
      });
    return c.json(result);
  });
  return app;
}
