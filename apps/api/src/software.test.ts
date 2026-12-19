import type {
  ApiErrorBody,
  NotificationList,
  SoftwareInventory,
  SoftwarePlan,
  SoftwarePlanRequest,
  UpdateJobView,
} from "@everyos/shared";
import { AgentClientError } from "@everyos/agent-protocol";
import { describe, expect, it, vi } from "vitest";
import { json, withRoles, type TestClient, type TestContext } from "./test-support.ts";

async function finished(ctx: TestContext, id: string): Promise<UpdateJobView> {
  await vi.waitFor(() => expect(ctx.services.updates.job(id)?.status).not.toBe("running"), {
    timeout: 5_000,
  });
  return ctx.services.updates.job(id)!;
}

const errorOf = async (response: Response) => (await json<ApiErrorBody>(response)).error;

async function plan(client: TestClient, request: SoftwarePlanRequest): Promise<SoftwarePlan> {
  const response = await client.post("/api/updates/software/plan", request);
  expect(response.status).toBe(200);
  return json<SoftwarePlan>(response);
}

const removal = (ids: string[], manager: "apt" | "snap" | "flatpak" = "apt") =>
  ({ kind: "remove", manager, ids, purge: false }) as const;

describe("installed software", () => {
  it("lists programs for readers and previews removals only for system managers", async () => {
    const { admin, operator, viewer } = await withRoles();
    const apps = await json<SoftwareInventory>(await viewer.get("/api/updates/software"));
    expect(apps).toMatchObject({ source: "simulated", scope: "apps", autoremovable: 2 });
    expect(apps.usage.fileAccess).toBe("relative");
    expect(apps.entries.find((entry) => entry.id === "nginx")).toMatchObject({
      manager: "apt",
      running: true,
      usedBy: "service",
    });
    // Libraries and runtimes appear only in the full list.
    expect(apps.entries.some((entry) => entry.id === "libpcre2-8-0")).toBe(false);
    const all = await json<SoftwareInventory>(await viewer.get("/api/updates/software?scope=all"));
    expect(all.entries.some((entry) => entry.id === "libpcre2-8-0")).toBe(true);
    expect((await viewer.get("/api/updates/software?scope=everything")).status).toBe(400);

    expect((await viewer.post("/api/updates/software/plan", removal(["cowsay"]))).status).toBe(403);
    expect((await operator.post("/api/updates/software/plan", removal(["cowsay"]))).status).toBe(
      403,
    );

    const nginx = await plan(admin, removal(["nginx"]));
    expect(nginx.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(nginx.packages.map((entry) => [entry.id, entry.reason])).toEqual([
      ["nginx", "selected"],
      ["nginx-extras", "dependent"],
    ]);
    expect(nginx.freedBytes).toBe(4_520_000);
    expect(nginx.blocked).toEqual([]);
    expect(nginx.warnings).toContainEqual({ id: "nginx", reason: "running" });
    // The plan is bound to the request: purging changes the digest.
    expect((await plan(admin, { ...removal(["nginx"]), purge: true })).digest).not.toBe(
      nginx.digest,
    );

    const ssh = await plan(admin, removal(["openssh-server"]));
    expect(ssh.warnings).toContainEqual({ id: "openssh-server", reason: "remote-access" });
    expect((await plan(admin, removal(["python3"]))).blocked).toEqual([
      { id: "python3", reason: "everyos" },
    ]);
    expect((await plan(admin, removal(["core22"], "snap"))).blocked).toEqual([
      { id: "core22", reason: "snap-system" },
    ]);
  });

  it("validates removal requests", async () => {
    const { admin } = await withRoles();
    const bad = (body: unknown) => admin.post("/api/updates/software/plan", body);
    expect((await bad(removal(["../etc/passwd"]))).status).toBe(400);
    expect((await bad(removal(["-y"]))).status).toBe(400);
    expect((await bad(removal(["cowsay", "cowsay"]))).status).toBe(400);
    expect((await bad(removal([]))).status).toBe(400);
    expect((await bad(removal(["org.gnome.Calculator"], "flatpak"))).status).toBe(400);
    // Flatpak data lives in each user's home; EveryOS never offers to delete it.
    expect(
      (
        await bad({
          ...removal(["app/org.gnome.Calculator/aarch64/stable"], "flatpak"),
          purge: true,
        })
      ).status,
    ).toBe(400);
    expect((await bad({ kind: "autoremove", manager: "snap", purge: false })).status).toBe(400);
    expect((await bad({ ...removal(["cowsay"]), extra: true })).status).toBe(400);

    const cowsay = await plan(admin, removal(["cowsay"]));
    // Removal needs the explicit confirmation flag.
    expect(
      (
        await admin.post("/api/updates/software/remove", {
          request: removal(["cowsay"]),
          digest: cowsay.digest,
        })
      ).status,
    ).toBe(400);
  });

  it("removes exactly the confirmed plan in the background with history, audit and notifications", async () => {
    const { ctx, admin, viewer } = await withRoles();
    const request = removal(["nginx"]);
    const icon =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    ctx.agent.handlers.set("software.historyMetadata", (params) =>
      (params as { id: string }).id === "nginx" ? icon : null,
    );
    const preview = await plan(admin, request);
    const response = await admin.post("/api/updates/software/remove", {
      request,
      digest: preview.digest,
      confirm: true,
    });
    expect(response.status).toBe(202);
    const job = await json<UpdateJobView>(response);
    expect(job).toMatchObject({
      action: "remove",
      manager: "apt",
      purge: false,
      status: "running",
      packages: ["nginx", "nginx-extras"],
    });
    // One package job at a time, whichever kind.
    expect((await admin.post("/api/updates/refresh", {})).status).toBe(409);

    const done = await finished(ctx, job.id);
    expect(done).toMatchObject({ status: "succeeded", upgraded: 2, error: null });
    expect(done.output).toContain("Removing nginx-extras");

    const after = await json<SoftwareInventory>(await viewer.get("/api/updates/software"));
    expect(after.entries.some((entry) => entry.id.startsWith("nginx"))).toBe(false);
    const history = await json<{ jobs: UpdateJobView[] }>(await viewer.get("/api/updates/jobs"));
    expect(history.jobs[0]).toMatchObject({ action: "remove", manager: "apt", purge: false });
    expect(JSON.stringify(history)).not.toContain(icon);
    ctx.agent.handlers.set("software.historyMetadata", () => null);
    const saved = await viewer.get(`/api/updates/jobs/${job.id}/packages/0/icon`);
    expect(saved.headers.get("Content-Type")).toBe("image/png");
    expect(Buffer.from(await saved.arrayBuffer()).toString("base64")).toBe(icon);
    const missing = await viewer.get(`/api/updates/jobs/${job.id}/packages/1/icon`);
    expect(missing.status).toBe(204);

    const notes = await json<NotificationList>(
      await viewer.get("/api/notifications?category=updates"),
    );
    expect(notes.notifications[0]).toMatchObject({
      kind: "software-removed",
      params: { count: 2 },
    });
    const audit = ctx.db.all<{ action: string; outcome: string; target: string; details: string }>(
      "SELECT action, outcome, target, details FROM audit_events WHERE action = 'updates.remove'",
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ outcome: "success", target: "nginx nginx-extras" });
    expect(JSON.parse(audit[0]!.details)).toMatchObject({ manager: "apt", upgraded: 2 });
  });

  it("refuses plans that changed or that EveryOS does not remove", async () => {
    const { ctx, admin } = await withRoles();
    const stale = await admin.post("/api/updates/software/remove", {
      request: removal(["cowsay"]),
      digest: "0".repeat(64),
      confirm: true,
    });
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toMatchObject({
      code: "CONFLICT",
      details: { reason: "SOFTWARE_PLAN_CHANGED" },
    });

    const kernel = removal(["linux-image-6.8.0-1015-raspi"]);
    const blocked = await admin.post("/api/updates/software/remove", {
      request: kernel,
      digest: (await plan(admin, kernel)).digest,
      confirm: true,
    });
    expect(blocked.status).toBe(409);
    expect(await errorOf(blocked)).toMatchObject({
      details: { reason: "SOFTWARE_REMOVAL_BLOCKED" },
    });
    expect(ctx.services.updates.jobs()).toEqual([]);

    // The agent plans again before acting; a host change in between keeps its reason.
    ctx.agent.streamHandlers.set("software.apply", async function* () {
      yield await Promise.reject(
        new AgentClientError("AGENT_OPERATION_FAILED", "SOFTWARE_PLAN_CHANGED", "conflict"),
      );
    });
    const request = removal(["cowsay"]);
    const job = await json<UpdateJobView>(
      await admin.post("/api/updates/software/remove", {
        request,
        digest: (await plan(admin, request)).digest,
        confirm: true,
      }),
    );
    expect(await finished(ctx, job.id)).toMatchObject({
      status: "failed",
      error: "SOFTWARE_PLAN_CHANGED",
    });
    const notes = await json<NotificationList>(
      await admin.get("/api/notifications?category=updates"),
    );
    expect(notes.notifications[0]).toMatchObject({
      kind: "software-remove-failed",
      params: { reason: "SOFTWARE_PLAN_CHANGED" },
    });
  });

  it("cleans up unused packages and upgrades snaps", async () => {
    const { ctx, admin, operator, viewer } = await withRoles();
    const cleanup = { kind: "autoremove", manager: "apt", purge: true } as const;
    const unused = await plan(admin, cleanup);
    expect(unused.packages.map((entry) => entry.reason)).toEqual(["unused", "unused"]);
    const job = await json<UpdateJobView>(
      await admin.post("/api/updates/software/remove", {
        request: cleanup,
        digest: unused.digest,
        confirm: true,
      }),
    );
    expect(job).toMatchObject({ action: "autoremove", manager: "apt", purge: true });
    expect(await finished(ctx, job.id)).toMatchObject({ status: "succeeded", upgraded: 2 });
    const inventory = await json<SoftwareInventory>(await viewer.get("/api/updates/software"));
    expect(inventory.autoremovable).toBe(0);
    expect((await plan(admin, cleanup)).blocked).toEqual([
      { id: "apt", reason: "nothing-to-remove" },
    ]);

    const upgrade = { manager: "snap", ids: ["hello-world"], confirm: true };
    expect((await operator.post("/api/updates/software/upgrade", upgrade)).status).toBe(403);
    expect(
      (await admin.post("/api/updates/software/upgrade", { ...upgrade, manager: "apt" })).status,
    ).toBe(400);
    const snap = await json<UpdateJobView>(
      await admin.post("/api/updates/software/upgrade", upgrade),
    );
    expect(snap).toMatchObject({ action: "upgrade", manager: "snap", packages: ["hello-world"] });
    expect(await finished(ctx, snap.id)).toMatchObject({ status: "succeeded", upgraded: 1 });
    const refreshed = await json<SoftwareInventory>(await viewer.get("/api/updates/software"));
    expect(refreshed.entries.find((entry) => entry.id === "hello-world")).toMatchObject({
      version: "6.5",
    });
    expect(
      refreshed.entries.find((entry) => entry.id === "hello-world")?.candidate,
    ).toBeUndefined();

    // A list refresh also asks Snap and Flatpak for their updates.
    const refresh = await json<UpdateJobView>(await admin.post("/api/updates/refresh", {}));
    expect((await finished(ctx, refresh.id)).output).toContain("snap: 0 update(s) available");
  });
});
