import { describe, expect, it, vi } from "vitest";
import type { DiskUtilityPlan } from "@everyos/shared";
import { confirmDiskOperation } from "./disk-confirmation.ts";
vi.mock("../../app/i18n.ts", () => ({
  i18next: { t: (key: string, args?: unknown) => `${key}:${JSON.stringify(args ?? {})}` },
}));
const plan = {
  id: "trusted-plan",
  action: "format",
  confirmation: "/dev/sdb:12345678",
  destructive: true,
  target: {
    path: "/dev/sdb",
    sizeBytes: 1024 ** 3,
    model: "Real agent model",
    serial: "Real agent serial",
  },
  request: { action: "format", targetId: "trusted-target", filesystem: "ext4" },
  warnings: ["data-loss", "backup-required"],
} as DiskUtilityPlan;
describe("native disk confirmation", () => {
  it("obtains the target from the agent, ignores app-provided consent and uses two native dialogs", async () => {
    const preview = vi.fn(() => Promise.resolve(plan));
    const showDialog = vi.fn().mockResolvedValueOnce(plan.confirmation).mockResolvedValueOnce(true);
    const result = await confirmDiskOperation(
      { kind: "window", showDialog },
      "Disk Utility",
      { id: "trusted-plan", confirmation: "forged", acknowledged: true, target: "/dev/sda" },
      preview,
    );
    expect(preview).toHaveBeenCalledWith("trusted-plan");
    expect(showDialog.mock.calls[0]![0]).toMatchObject({
      kind: "prompt",
      value: "",
      placeholder: plan.confirmation,
    });
    expect(showDialog.mock.calls[0]![0].message).toContain("Real agent serial");
    expect(showDialog.mock.calls[1]![0]).toMatchObject({
      kind: "confirm",
      destructive: true,
      host: { code: JSON.stringify(plan.request, null, 2) },
    });
    expect(result).toEqual({
      id: "trusted-plan",
      confirmation: plan.confirmation,
      acknowledged: true,
    });
  });
  it.each([null, "wrong", true])(
    "rejects a missing or wrong typed target %j before final consent",
    async (answer) => {
      const showDialog = vi.fn().mockResolvedValue(answer);
      await expect(
        confirmDiskOperation({ kind: "window", showDialog }, "Disk", { id: plan.id }, () =>
          Promise.resolve(plan),
        ),
      ).rejects.toThrow();
      expect(showDialog).toHaveBeenCalledTimes(1);
    },
  );
  it("requires explicit final consent after a correct typed target", async () => {
    const showDialog = vi
      .fn()
      .mockResolvedValueOnce(plan.confirmation)
      .mockResolvedValueOnce(false);
    await expect(
      confirmDiskOperation({ kind: "window", showDialog }, "Disk", { id: plan.id }, () =>
        Promise.resolve(plan),
      ),
    ).rejects.toThrow();
  });
  it("refuses widget requests before reading a plan or displaying a prompt", async () => {
    const preview = vi.fn();
    const showDialog = vi.fn();
    await expect(
      confirmDiskOperation({ kind: "widget", showDialog }, "Disk", { id: plan.id }, preview),
    ).rejects.toThrow("Widgets cannot change disks");
    expect(preview).not.toHaveBeenCalled();
    expect(showDialog).not.toHaveBeenCalled();
  });
});
