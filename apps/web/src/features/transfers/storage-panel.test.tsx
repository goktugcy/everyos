// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";
import { resources } from "@everyos/i18n";
import type { DiskList } from "@everyos/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../stores/session-store.ts", () => ({
  usePermissions: () => ["system:read", "system:manage"],
}));
vi.mock("../../desktop/state/controller.ts", () => ({ desktop: {} }));
vi.mock("../../desktop/menus/confirm.tsx", () => ({ requestConfirm: vi.fn() }));
vi.mock("../account/sudo-unlock.tsx", () => ({ SudoUnlock: () => null }));
vi.mock("../system/use-api-resource.ts", () => ({
  useApiResource: () => ({
    data: {
      mounts: [{ mountpoint: "/media/USB", accessError: "permission-denied" }],
    },
  }),
}));
import { useLiveDisks } from "../disks/disks.tsx";
import { StoragePanel } from "./storage-panel.tsx";
import { DiskStatus } from "../disks/disk-status.tsx";

const list: DiskList = {
  source: "host",
  mountRoot: "/srv/everyos/disks",
  remembered: [],
  disks: [
    {
      name: "sda",
      model: "USB",
      sizeBytes: 32000,
      transport: "usb",
      removable: true,
      system: false,
      volumes: [
        {
          uuid: "ABCD-1234",
          name: "sda1",
          fsType: "ext4",
          label: "Protected USB",
          sizeBytes: 31000,
          supported: true,
          managed: false,
          persistent: false,
          mountpoints: ["/media/USB"],
          readOnly: true,
          writeProtected: true,
        },
      ],
    },
  ],
};

const element = document.createElement("div");
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
document.body.append(element);
let root: ReturnType<typeof createRoot> | null = null;
async function flush(run: () => void | Promise<unknown>) {
  await act(async () => {
    await run();
  });
}
afterEach(async () => {
  await flush(() => root?.unmount());
  root = null;
  useLiveDisks.setState({ list: null });
});

describe("Storage disk states", () => {
  it("lists an externally mounted protected disk with capacity and no mount or eject actions", async () => {
    await i18next.use(initReactI18next).init({
      lng: "en",
      resources: { en: { translation: resources.en } },
      interpolation: { escapeValue: false },
    });
    useLiveDisks.setState({ list });
    root = createRoot(element);
    await flush(() => root!.render(<StoragePanel openApp={vi.fn()} />));
    const volume = element.querySelector('[data-testid="storage-volume"]')!;
    expect(volume.textContent).toContain("Protected USB");
    expect(volume.textContent).toContain("30.3 KiB");
    expect(volume.textContent).toContain("Mounted outside EveryOS: /media/USB");
    expect(volume.textContent).toContain("Write Protected");
    expect(volume.textContent).toContain("Permission Denied");
    expect(volume.querySelector("button")).toBeNull();
  });

  it("distinguishes a read-only filesystem from device write protection and permission denial", async () => {
    await i18next.use(initReactI18next).init({
      lng: "en",
      resources: { en: { translation: resources.en } },
      interpolation: { escapeValue: false },
    });
    root = createRoot(element);
    await flush(() =>
      root!.render(<DiskStatus writeProtected={false} readOnly accessError="permission-denied" />),
    );
    expect(element.textContent).toContain("Read Only");
    expect(element.textContent).toContain("Permission Denied");
    expect(element.textContent).not.toContain("Write Protected");
  });
});
