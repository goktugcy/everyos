import type { Permission } from "@everyos/shared";
import { SquareTerminal } from "lucide-react";
import type { FileLocation } from "../apps/files/lib.ts";
import { getApp, isAppAllowed } from "../apps/registry.ts";
import { desktop } from "../state/controller.ts";
import type { MenuEntry } from "./menu-model.ts";

/** "Open Terminal" for context menus, only when the user may use the terminal. */
export function openTerminalEntries(
  label: string,
  permissions: readonly Permission[],
  location: FileLocation | null,
): MenuEntry[] {
  const manifest = getApp("everyos.terminal");
  if (!manifest || !isAppAllowed(manifest, permissions)) return [];
  return [
    {
      kind: "item",
      id: "open-terminal",
      label,
      icon: <SquareTerminal />,
      disabled: location === null,
      onSelect: () => {
        if (location) desktop.openWindow("everyos.terminal", { location });
      },
    },
  ];
}
