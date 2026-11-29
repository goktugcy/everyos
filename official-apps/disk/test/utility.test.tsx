import { afterEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import type { DiskUtilitySnapshot } from "@everyos/app-sdk";
import { byRole, byText } from "@everyos/app-testing/dom";
import { renderApp, type RenderedApp } from "@everyos/app-ui/testing";
import { DiskUtilityPane, freeRanges } from "../src/utility.tsx";
import { utilityDevice as device, utilitySnapshot, utilityJob } from "./fixture.ts";
let rendered: RenderedApp | null = null;
afterEach(() => {
  rendered?.unmount();
  rendered = null;
  vi.restoreAllMocks();
});
async function start(
  snapshot: () => DiskUtilitySnapshot,
  canManage = true,
  host: Record<string, (input: unknown) => unknown> = {},
) {
  rendered = await renderApp(() => <DiskUtilityPane canRead canManage={canManage} />, {
    publicDir: join(import.meta.dirname, "../public"),
    granted: ["system:metrics.read", ...(canManage ? ["storage:disks.manage"] : [])],
    host: { "disk.utility.inspect": snapshot, ...host },
  });
  await vi.waitFor(() =>
    expect(document.querySelector("[data-testid=utility-disk]")).not.toBeNull(),
  );
  return rendered;
}
function selectOperation(value: string) {
  const select = byRole("combobox", "Operation") as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}
describe("Disk Utility official app", () => {
  it("draws physical partition geometry, free ranges, real capacity and write-protection state", async () => {
    const part = {
      ...device,
      id: "b".repeat(32),
      kind: "part" as const,
      parentId: device.id,
      path: "/dev/sdb1",
      name: "sdb1",
      fsType: "ext4",
      label: "DATA",
      startBytes: 128 * 1024 ** 2,
      sizeBytes: 512 * 1024 ** 2,
      writeProtected: true,
      readOnly: true,
      actions: ["benchmark" as const, "check" as const],
    };
    await start(() => ({ ...utilitySnapshot, devices: [device, part] }));
    const diagram = document.querySelector<HTMLButtonElement>(".utility-partition")!;
    expect(diagram.style.left).toBe("12.5%");
    expect(diagram.style.width).toBe("50%");
    diagram.click();
    await vi.waitFor(() => expect(byText("Write Protected")).not.toBeNull());
    expect(byRole("combobox", "Operation")?.textContent).not.toContain("Format");
    expect(document.querySelector(".utility-properties")?.textContent).toContain("512 MB");
    expect(freeRanges(device, [device, part])).toHaveLength(2);
  });
  it("hides larger-target GPT copies when header relocation is unavailable", async () => {
    let available = false;
    await start(() => ({
      ...utilitySnapshot,
      devices: [
        { ...device, actions: ["clone", "image-restore"] },
        {
          ...device,
          id: "b".repeat(32),
          path: "/dev/sdc",
          sizeBytes: 512 * 1024 ** 2,
          actions: ["image-create"],
        },
      ],
      images: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          name: "Fixture GPT image",
          sizeBytes: 512 * 1024 ** 2,
          kind: "disk",
          table: "gpt",
          sha256: "a".repeat(64),
          createdAt: 1,
        },
      ],
      dependencies: [{ id: "gpt", package: "gdisk", available, installable: true }],
    }));
    expect(byRole("combobox", "Operation")).toBeNull();
    available = true;
    byRole("button", "Refresh")!.click();
    await vi.waitFor(() => expect(byRole("combobox", "Operation")?.textContent).toContain("Clone"));
    expect(byRole("combobox", "Operation")?.textContent).toContain("Restore image");
  });

  it("hides mutations and dependency installation when the elevated grant is absent", async () => {
    await start(() => utilitySnapshot, false);
    expect(byRole("combobox", "Operation")).toBeNull();
    expect(byRole("button", "Install")).toBeNull();
    expect(byText(/administrator must grant/)).not.toBeNull();
  });
  it("submits only an agent plan ID to native confirmation and shows live progress and partial failures", async () => {
    let current = { ...utilityJob };
    const request = vi.fn(() => ({ id: "trusted-plan" }));
    const launch = vi.fn(() => current);
    await start(() => utilitySnapshot, true, {
      "disk.utility.plan": request,
      "disk.utility.start": launch,
      "disk.utility.job": () => current,
      "disk.utility.cancel": () => ({ ...current, state: "cancelled" }),
    });
    byRole("button", "Review operation")!.click();
    await vi.waitFor(() => expect(document.querySelector("progress")?.value).toBe(50));
    expect(request).toHaveBeenCalledWith({ action: "benchmark", targetId: device.id });
    expect(launch).toHaveBeenCalledWith({ id: "trusted-plan" });
    expect(byRole("button", "Cancel")).not.toBeNull();
    current = {
      ...current,
      state: "failed",
      partial: true,
      error: "DISK_IO_ERROR",
      finishedAt: Date.now(),
      output: ["fixture: device disconnected"],
    };
    await vi.waitFor(() => expect(byText(/partially changed/)).not.toBeNull(), { timeout: 2500 });
    expect(byText(/reported an I\/O error/)).not.toBeNull();
    expect(byRole("button", "Cancel")).toBeNull();
    expect(document.querySelector("pre")?.textContent).toContain("device disconnected");
  });
  it("does not move a selected target to another device when it is removed", async () => {
    let snapshot = utilitySnapshot;
    await start(() => snapshot);
    document.querySelector<HTMLButtonElement>(".utility-disk-heading")!.click();
    snapshot = {
      ...utilitySnapshot,
      devices: [{ ...device, id: "c".repeat(32), path: "/dev/sdc" }],
    };
    byRole("button", "Refresh")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector(".utility-disk-heading")?.textContent).toContain("/dev/sdc"),
    );
    expect(byRole("button", "Review operation")).toBeNull();
  });
  it("explains dirty NTFS restrictions instead of offering another resize", async () => {
    await start(() => ({
      ...utilitySnapshot,
      devices: [
        {
          ...device,
          fsType: "ntfs",
          limitations: ["ntfs-check-required"],
          actions: ["benchmark", "check"],
        },
      ],
    }));
    expect(byText(/Run Windows chkdsk/)).not.toBeNull();
    selectOperation("check");
    await vi.waitFor(() =>
      expect((byRole("combobox", "Operation") as HTMLSelectElement).value).toBe("check"),
    );
    expect(byRole("combobox", "Operation")?.textContent).not.toContain("Resize");
  });
});
