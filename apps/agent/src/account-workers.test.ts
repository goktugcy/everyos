import { randomUUID } from "node:crypto";
import {
  AGENT_OPERATIONS,
  OperationError,
  type Actor,
  type OperationContext,
  type OperationHandlers,
} from "@everyos/agent-protocol";
import { describe, expect, it, vi } from "vitest";
import { AccountWorkers } from "./account-workers.ts";
import type { AgentConfig } from "./config.ts";
import type { LinuxIdentities } from "./linux-identities.ts";

const actor: Extract<Actor, { kind: "user" }> = {
  kind: "user",
  userId: randomUUID(),
  username: "administrator",
  role: "admin",
  sessionId: randomUUID(),
  ip: "127.0.0.1",
};

function wrapped(unlocked: boolean) {
  const identities = {
    resolve: vi.fn(() => {
      throw new OperationError("policy_denied", "LINUX_ACCOUNT_REQUIRED");
    }),
    status: vi.fn(() => ({ privileged: unlocked })),
    requirePrivilege: vi.fn(() =>
      unlocked
        ? Promise.resolve()
        : Promise.reject(new OperationError("policy_denied", "LINUX_SUDO_REQUIRED")),
    ),
  };
  // A handler for every operation that records which ones reached the root agent.
  const reached: string[] = [];
  const handlers = Object.fromEntries(
    Object.keys(AGENT_OPERATIONS).map((op) => [
      op,
      () => {
        reached.push(op);
        return { ok: true };
      },
    ]),
  ) as unknown as OperationHandlers;
  const workers = new AccountWorkers({
    config: {} as AgentConfig,
    identities: identities as unknown as LinuxIdentities,
    files: { roots: [], maxUploadBytes: 1, minFreeBytes: 1 },
    version: "0.0.0",
  });
  const call = (op: string, params: unknown) =>
    (
      workers.wrap(handlers)[op as keyof OperationHandlers] as (
        p: unknown,
        c: OperationContext,
      ) => unknown
    )(params, { actor, signal: new AbortController().signal } as OperationContext);
  return { identities, reached, call };
}

describe("account workers", () => {
  it("reads VPN telemetry without sudo but requires a linked and unlocked account for private peers and host changes", async () => {
    const locked = wrapped(false);
    expect(await locked.call("remoteAccess.snapshot", {})).toEqual({ ok: true });
    expect(locked.identities.resolve).not.toHaveBeenCalled();
    for (const op of [
      "remoteAccess.peers",
      "remoteAccess.connect",
      "remoteAccess.disconnect",
      "remoteAccess.install",
    ])
      await expect(locked.call(op, {})).rejects.toThrow("LINUX_ACCOUNT_REQUIRED");
    locked.identities.resolve.mockImplementation(() => ({}) as never);
    await expect(locked.call("remoteAccess.connect", {})).rejects.toThrow("LINUX_SUDO_REQUIRED");
    const unlocked = wrapped(true);
    unlocked.identities.resolve.mockImplementation(() => ({}) as never);
    await unlocked.call("remoteAccess.connect", {});
    expect(unlocked.identities.requirePrivilege).toHaveBeenCalledOnce();
  });
  it("reads reboot state and disk metadata in the root agent without a linked Linux account", async () => {
    const { reached, call, identities } = wrapped(false);
    expect(await call("power.reboot.status", {})).toEqual({ ok: true });
    expect(await call("disks.list", {})).toEqual({ ok: true });
    expect(await call("storage.usage", {})).toEqual({ ok: true });
    expect(reached).toEqual(["power.reboot.status", "disks.list", "storage.usage"]);
    expect(identities.resolve).not.toHaveBeenCalled();
    expect(identities.requirePrivilege).not.toHaveBeenCalled();
  });

  it("allows backup status and cancellation after sudo expiry but protects data operations", async () => {
    const { identities, call, reached } = wrapped(false);
    for (const op of ["backups.linux.status", "backups.linux.job", "backups.linux.cancel"])
      expect(await call(op, {})).toEqual({ ok: true });
    expect(identities.resolve).not.toHaveBeenCalled();
    for (const op of ["backups.linux.start", "backups.linux.preview", "backups.linux.archives"])
      await expect(call(op, {})).rejects.toMatchObject({ message: "LINUX_ACCOUNT_REQUIRED" });
    expect(reached).toEqual(["backups.linux.status", "backups.linux.job", "backups.linux.cancel"]);
  });

  it("powers off and mounts only with an unlocked sudo account", async () => {
    const locked = wrapped(false);
    locked.identities.resolve.mockImplementation(() => ({}) as never);
    for (const [op, params] of [
      ["power.control", { action: "reboot", delaySeconds: 5 }],
      ["disks.mount", { uuid: "A1B2-C3D4", persistent: true }],
      ["disks.unmount", { uuid: "A1B2-C3D4" }],
    ] as const)
      await expect(Promise.resolve(locked.call(op, params))).rejects.toThrow("LINUX_SUDO_REQUIRED");
    expect(locked.reached).toEqual([]);

    const unlocked = wrapped(true);
    unlocked.identities.resolve.mockImplementation(() => ({}) as never);
    await unlocked.call("power.control", { action: "reboot", delaySeconds: 5 });
    await unlocked.call("disks.mount", { uuid: "A1B2-C3D4", persistent: true });
    expect(unlocked.reached).toEqual(["power.control", "disks.mount"]);
    expect(unlocked.identities.requirePrivilege).toHaveBeenCalledTimes(2);
  });

  it("lists and previews software removals in the root agent but changes packages only with sudo", async () => {
    const locked = wrapped(false);
    expect(await locked.call("software.inventory", { scope: "apps" })).toEqual({ ok: true });
    expect(
      await locked.call("software.plan", { kind: "autoremove", manager: "apt", purge: false }),
    ).toEqual({ ok: true });
    expect(locked.identities.resolve).not.toHaveBeenCalled();
    locked.identities.resolve.mockImplementation(() => ({}) as never);
    await expect(Promise.resolve(locked.call("software.check", {}))).rejects.toThrow(
      "LINUX_SUDO_REQUIRED",
    );
    // A stream checks the grant when it is first read.
    const stream = locked.call("software.apply", {}) as AsyncGenerator<unknown>;
    await expect(stream.next()).rejects.toThrow("LINUX_SUDO_REQUIRED");
    expect(locked.reached).toEqual(["software.inventory", "software.plan"]);

    const unlocked = wrapped(true);
    unlocked.identities.resolve.mockImplementation(() => ({}) as never);
    await unlocked.call("software.check", {});
    expect(unlocked.reached).toEqual(["software.check"]);
    expect(unlocked.identities.requirePrivilege).toHaveBeenCalledOnce();
  });

  it("refuses power and mounts without a linked Linux account", async () => {
    const { reached, call } = wrapped(true);
    await expect(
      Promise.resolve(call("power.control", { action: "shutdown", delaySeconds: 5 })),
    ).rejects.toThrow("LINUX_ACCOUNT_REQUIRED");
    expect(reached).toEqual([]);
  });
});
