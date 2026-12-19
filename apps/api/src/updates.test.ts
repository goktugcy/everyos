import type { AptUpdates, NotificationList, PackageInfo, UpdateJobView } from "@everyos/shared";
import { AgentClientError } from "@everyos/agent-protocol";
import { describe, expect, it, vi } from "vitest";
import { UpdateService } from "./modules/updates/update-service.ts";
import { json, readEvents, withRoles, type TestContext } from "./test-support.ts";

async function finished(ctx: TestContext, id: string): Promise<UpdateJobView> {
  await vi.waitFor(() => expect(ctx.services.updates.job(id)?.status).not.toBe("running"));
  return ctx.services.updates.job(id)!;
}

describe("update manager", () => {
  it("lists updates and package details for readers, changes only for system managers", async () => {
    const { admin, operator, viewer } = await withRoles();
    const list = await json<{ updates: AptUpdates; running: null }>(
      await viewer.get("/api/updates"),
    );
    expect(list.updates).toMatchObject({ source: "simulated", total: 5, security: 2 });
    expect(list.updates.packages.find((p) => p.name === "openssl")).toMatchObject({
      name: "openssl",
      currentVersion: "3.0.13-0ubuntu3.5",
    });
    const info = await json<PackageInfo>(await viewer.get("/api/updates/packages/openssl"));
    expect(info).toMatchObject({ candidateVersion: "3.0.13-0ubuntu3.6", security: true });
    expect((await viewer.get("/api/updates/packages/..%2Fetc")).status).toBe(400);

    expect((await viewer.post("/api/updates/refresh", {})).status).toBe(403);
    expect((await operator.post("/api/updates/upgrade", { all: true, confirm: true })).status).toBe(
      403,
    );
    // Upgrades need explicit confirmation.
    expect((await admin.post("/api/updates/upgrade", { all: true })).status).toBe(400);
  });

  it("refreshes lists and upgrades selected packages in the background with history, audit and notifications", async () => {
    const { ctx, admin, viewer } = await withRoles();
    const refresh = await json<UpdateJobView>(await admin.post("/api/updates/refresh", {}));
    expect(refresh).toMatchObject({ action: "refresh", status: "running", username: "admin" });
    expect((await finished(ctx, refresh.id)).status).toBe("succeeded");

    const response = await admin.post("/api/updates/upgrade", {
      packages: ["curl", "tzdata"],
      confirm: true,
    });
    expect(response.status).toBe(202);
    const job = await json<UpdateJobView>(response);
    // One job at a time.
    expect((await admin.post("/api/updates/refresh", {})).status).toBe(409);
    const stream = await viewer.get(`/api/updates/jobs/${job.id}/events`);
    const { events } = await readEvents(stream, 6, 5_000);
    expect(events.filter((e) => e.event === "line").length).toBeGreaterThan(0);
    const done = await finished(ctx, job.id);
    expect(done).toMatchObject({
      status: "succeeded",
      upgraded: 2,
      packages: ["curl", "tzdata"],
      packageChanges: [
        { kind: "upgraded", id: "curl", before: "8.5.0-2ubuntu10.6", after: "8.5.0-2ubuntu10.7" },
        {
          kind: "upgraded",
          id: "tzdata",
          before: "2025b-0ubuntu0.24.04",
          after: "2026a-0ubuntu0.24.04",
        },
      ],
    });
    expect(done.output).toContain("Setting up curl");

    const remaining = await json<{ updates: AptUpdates }>(await viewer.get("/api/updates"));
    expect(remaining.updates.packages.map((p) => p.name)).toEqual([
      "libssl3t64",
      "openssl",
      "docker-ce",
    ]);
    const history = await json<{ jobs: UpdateJobView[] }>(await viewer.get("/api/updates/jobs"));
    expect(history.jobs.map((j) => j.action)).toEqual(["upgrade", "refresh"]);
    expect(history.jobs[0]?.packageChanges).toEqual(done.packageChanges);
    ctx.agent.handlers.set("software.historyMetadata", (params) => {
      expect(params).toEqual({
        manager: "apt",
        id: "curl",
        kind: "notes",
        version: "8.5.0-2ubuntu10.7",
        source: "simulated",
      });
      return "Exact version notes";
    });
    const details = await viewer.get(`/api/updates/jobs/${job.id}/packages/0/notes`);
    expect(await details.json()).toEqual({ notes: "Exact version notes" });
    expect((await viewer.get(`/api/updates/jobs/${job.id}/packages/2/notes`)).status).toBe(404);
    expect((await viewer.get(`/api/updates/jobs/${job.id}/packages/a/icon`)).status).toBe(400);

    // Old jobs can still recover versions when the necessary lines remain in their log.
    ctx.db.run("UPDATE update_jobs SET package_changes = NULL, source = NULL WHERE id = ?", job.id);
    expect(ctx.services.updates.job(job.id)?.packageChanges).toEqual(done.packageChanges);
    expect(ctx.services.updates.job(job.id)?.source).toBe("simulated");

    const notes = await json<NotificationList>(
      await viewer.get("/api/notifications?category=updates"),
    );
    expect(notes.notifications.find((n) => n.kind === "updates-installed")?.params).toEqual({
      count: 2,
    });
    const audit = ctx.db.all<{ action: string; outcome: string; target: string }>(
      "SELECT action, outcome, target FROM audit_events WHERE action LIKE 'updates.%' ORDER BY id",
    );
    expect(audit).toEqual([
      { action: "updates.refresh", outcome: "success", target: "lists" },
      { action: "updates.upgrade", outcome: "success", target: "curl tzdata" },
    ]);
  });

  it("persists APT upgrade-all changes even when the stored output has rolled over", async () => {
    const { ctx, admin } = await withRoles();
    ctx.agent.streamHandlers.set("apt.upgrade", async function* () {
      yield await Promise.resolve({
        type: "line",
        text: "Unpacking libcurl4:arm64 (8.6.1-1) over (8.6.0-2) ...",
      });
      yield { type: "line", text: "Setting up libcurl4:arm64 (8.6.1-1) ..." };
      yield { type: "line", text: "Unpacking new-dependency (1.0) ..." };
      yield { type: "line", text: "Setting up new-dependency (1.0) ..." };
      for (let i = 0; i < 80; i++) yield { type: "line", text: "a".repeat(2000) };
      yield { type: "done", ok: true, exitCode: 0, upgraded: 1, busy: false, source: "simulated" };
    });
    const job = await json<UpdateJobView>(
      await admin.post("/api/updates/upgrade", { all: true, confirm: true }),
    );
    const done = await finished(ctx, job.id);
    expect(done.output).not.toContain("libcurl4");
    expect(done).toMatchObject({
      packages: null,
      source: "simulated",
      packageChanges: [
        { kind: "upgraded", id: "libcurl4:arm64", before: "8.6.0-2", after: "8.6.1-1" },
        { kind: "installed", id: "new-dependency", before: null, after: "1.0" },
      ],
    });
  });

  it("reports failed upgrades and marks jobs interrupted by a restart", async () => {
    const { ctx, admin, viewer } = await withRoles();
    ctx.agent.streamHandlers.set("apt.upgrade", async function* () {
      yield await Promise.resolve({
        type: "line",
        text: "E: Could not get lock /var/lib/dpkg/lock-frontend",
      });
      yield { type: "done", ok: false, exitCode: 100, upgraded: null, busy: true };
    });
    const job = await json<UpdateJobView>(
      await admin.post("/api/updates/upgrade", { all: true, confirm: true }),
    );
    expect(await finished(ctx, job.id)).toMatchObject({
      status: "failed",
      error: "busy",
      packages: null,
    });
    const notes = await json<NotificationList>(
      await viewer.get("/api/notifications?category=updates"),
    );
    expect(notes.notifications[0]).toMatchObject({
      kind: "updates-failed",
      params: { reason: "busy" },
    });

    ctx.db.run("UPDATE update_jobs SET status = 'running' WHERE id = ?", job.id);
    new UpdateService({
      db: ctx.db,
      agent: ctx.agent,
      audit: ctx.services.audit,
      notifications: ctx.services.notifications,
      logger: ctx.services.logger,
      now: () => ctx.clock.now,
    });
    expect(ctx.services.updates.job(job.id)?.status).toBe("interrupted");
  });

  it("keeps preflight denial reasons and connection failures in history and accepts a retry", async () => {
    const { ctx, admin } = await withRoles();
    ctx.agent.streamHandlers.set("apt.upgrade", async function* () {
      yield await Promise.reject(
        new AgentClientError("AGENT_OPERATION_DENIED", "LINUX_SUDO_REQUIRED", "policy_denied"),
      );
    });
    const denied = await json<UpdateJobView>(
      await admin.post("/api/updates/upgrade", { all: true, confirm: true }),
    );
    const result = await finished(ctx, denied.id);
    expect(result).toMatchObject({ status: "failed", error: "LINUX_SUDO_REQUIRED" });
    expect(result.output).toContain("LINUX_SUDO_REQUIRED");
    const replay = await readEvents(await admin.get(`/api/updates/jobs/${denied.id}/events`), 2);
    expect(replay.events.find((event) => event.event === "done")?.data).toMatchObject({
      status: "failed",
      error: "LINUX_SUDO_REQUIRED",
    });

    ctx.agent.streamHandlers.set("apt.upgrade", async function* () {
      yield await Promise.reject(
        new AgentClientError("AGENT_UNAVAILABLE", "Agent is not connected"),
      );
    });
    const retry = await admin.post("/api/updates/upgrade", { all: true, confirm: true });
    expect(retry.status).toBe(202);
    const disconnected = await finished(ctx, (await json<UpdateJobView>(retry)).id);
    expect(disconnected).toMatchObject({ status: "failed", error: "AGENT_UNAVAILABLE" });
    expect(disconnected.output).toContain("AGENT_UNAVAILABLE");
    expect((await admin.post("/api/updates/refresh", {})).status).toBe(202);
  });
});
