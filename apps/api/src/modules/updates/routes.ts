import {
  PackageNameSchema,
  SoftwareInventoryQuerySchema,
  SoftwarePlanRequestSchema,
  SoftwareRemoveRequestSchema,
  SoftwareUpgradeRequestSchema,
  UpgradeRequestSchema,
} from "@everyos/shared/schemas";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../context.ts";
import { agentActor, toApiError } from "../../http/agent.ts";
import { ApiError, notFound } from "../../http/errors.ts";
import { openEventStream, untilAborted } from "../../http/event-stream.ts";
import { parseJsonBody, parseParams, parseQuery } from "../../http/validation.ts";
import { requireAuth, requirePermission } from "../../middleware/auth.ts";
import type { Services } from "../../services.ts";
import type { UpdateJobEvent } from "./update-service.ts";

const JobParams = z.strictObject({ id: z.string().uuid() });
const PackageParams = z.strictObject({ name: PackageNameSchema });
const PackageHistoryParams = JobParams.extend({
  index: z
    .string()
    .regex(/^\d{1,4}$/)
    .transform(Number),
  kind: z.enum(["notes", "icon"]),
});

/** The update manager (docs/updates.md); changes need system:manage and an explicit request. */
export function updateRoutes(services: Services): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const updates = services.updates;
  const actor = (c: Parameters<typeof requireAuth>[0]) =>
    agentActor(requireAuth(c), c.get("client").ip);
  app.use("*", requirePermission("system:read"));

  app.get("/", async (c) => {
    try {
      return c.json({
        updates: await services.agent.call("apt.updates", {}, actor(c)),
        running: updates.runningJob(),
      });
    } catch (error) {
      throw toApiError(error);
    }
  });

  app.get("/packages/:name", async (c) => {
    const { name } = parseParams(c, PackageParams);
    try {
      return c.json(await services.agent.call("apt.package", { name }, actor(c)));
    } catch (error) {
      throw toApiError(error);
    }
  });

  /** Installed APT, Snap and Flatpak programs with their last use (docs/updates.md). */
  app.get("/software", async (c) => {
    const { scope } = parseQuery(c, SoftwareInventoryQuerySchema);
    try {
      return c.json(await services.agent.call("software.inventory", { scope }, actor(c)));
    } catch (error) {
      throw toApiError(error);
    }
  });

  /** A simulated removal: what would be removed, freed, refused and worth a warning. */
  app.post("/software/plan", requirePermission("system:manage"), async (c) => {
    const request = await parseJsonBody(c, SoftwarePlanRequestSchema);
    try {
      return c.json(await services.agent.call("software.plan", request, actor(c)));
    } catch (error) {
      throw toApiError(error);
    }
  });

  /** Removes exactly the confirmed plan; the agent re-plans and compares again before acting. */
  app.post("/software/remove", requirePermission("system:manage"), async (c) => {
    const body = await parseJsonBody(c, SoftwareRemoveRequestSchema);
    const plan = await services.agent
      .call("software.plan", body.request, actor(c))
      .catch((error: unknown) => {
        throw toApiError(error);
      });
    if (plan.digest !== body.digest)
      throw new ApiError(409, "CONFLICT", "The removal plan changed; review it again", {
        details: { reason: "SOFTWARE_PLAN_CHANGED" },
      });
    if (plan.blocked.length)
      throw new ApiError(409, "CONFLICT", "EveryOS does not remove these packages", {
        details: { reason: "SOFTWARE_REMOVAL_BLOCKED" },
      });
    return c.json(
      updates.start(
        body.request.kind,
        plan.packages.map((entry) => entry.id),
        actor(c),
        { manager: body.request.manager, removal: { request: body.request, digest: body.digest } },
      ),
      202,
    );
  });

  /** Snap and Flatpak upgrades; APT upgrades use `/upgrade`. */
  app.post("/software/upgrade", requirePermission("system:manage"), async (c) => {
    const body = await parseJsonBody(c, SoftwareUpgradeRequestSchema);
    return c.json(updates.start("upgrade", body.ids, actor(c), { manager: body.manager }), 202);
  });

  app.get("/jobs", (c) => c.json({ jobs: updates.jobs() }));

  app.get("/jobs/:id", (c) => {
    const { id } = parseParams(c, JobParams);
    const job = updates.job(id);
    if (!job) throw notFound("Update job");
    return c.json(job);
  });

  app.get("/jobs/:id/packages/:index/:kind", async (c) => {
    const { id, index, kind } = parseParams(c, PackageHistoryParams);
    const entry = updates.packageAt(id, index);
    if (!entry) throw notFound("Update job package");
    const { manager, change, source } = entry;
    let value: string | null;
    if (change.kind === "removed") {
      value = kind === "icon" ? (change.icon ?? null) : null;
    } else {
      try {
        value = await services.agent.call(
          "software.historyMetadata",
          { manager, id: change.id, kind, version: change.after, source },
          actor(c),
        );
      } catch (error) {
        throw toApiError(error);
      }
    }
    if (kind === "notes") return c.json({ notes: value });
    if (!value) return c.body(null, 204, { "Cache-Control": "private, max-age=300" });
    return c.body(new Uint8Array(Buffer.from(value, "base64")), 200, {
      "Content-Type": "image/png",
      "Cache-Control": "private, max-age=300",
      "X-Content-Type-Options": "nosniff",
    });
  });

  /** Live apt output (`event: line`) until `event: done`. */
  app.get("/jobs/:id/events", (c) => {
    const { id } = parseParams(c, JobParams);
    if (!updates.job(id)) throw notFound("Update job");
    return openEventStream(c, services, {
      permissions: ["system:read"],
      async run(channel) {
        const queue: UpdateJobEvent[] = [];
        let wake: (() => void) | null = null;
        const unsubscribe = updates.subscribe(id, (event) => {
          queue.push(event);
          wake?.();
        });
        try {
          const current = updates.job(id)!;
          if (current.status !== "running") {
            await channel.send("done", current);
            return;
          }
          while (!channel.signal.aborted) {
            const event = queue.shift();
            if (!event) {
              await Promise.race([
                new Promise<void>((resolve) => {
                  wake = resolve;
                }),
                untilAborted(channel.signal),
              ]);
              wake = null;
              continue;
            }
            if (event.type === "line") await channel.send("line", { text: event.text });
            else {
              await channel.send("done", event.job);
              return;
            }
          }
        } finally {
          unsubscribe();
        }
      },
    });
  });

  app.post("/refresh", requirePermission("system:manage"), async (c) => {
    await parseJsonBody(c, z.strictObject({}));
    return c.json(updates.start("refresh", null, actor(c)), 202);
  });

  app.post("/upgrade", requirePermission("system:manage"), async (c) => {
    const body = await parseJsonBody(c, UpgradeRequestSchema);
    return c.json(
      updates.start("upgrade", "packages" in body ? body.packages : null, actor(c)),
      202,
    );
  });

  return app;
}
