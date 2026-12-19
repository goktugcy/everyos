import type {
  DriveAccountView,
  FileRootView,
  FileRootsResponse,
  StandardFolder,
} from "@everyos/shared";
import { diskRootId, STANDARD_FOLDERS } from "@everyos/shared";
import {
  Network,
  Clapperboard,
  Cloud,
  Computer,
  Download,
  EyeOff,
  FileText,
  FolderCog,
  HardDrive,
  House,
  Image,
  Lock,
  LogOut,
  Monitor,
  Music,
  Package,
  Plug,
  ScrollText,
  Server,
  type LucideIcon,
  Usb,
  Users,
} from "lucide-react";
import { TrashGlyph } from "./trash-glyph.tsx";
import { useTrashMenu } from "./trash-menu.tsx";
import { ContextMenuArea } from "../../menus/menus.tsx";
import type { AppNavigation } from "../app-context.ts";
import type { DragEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../../lib/cn.ts";
import type { FileLocation } from "./lib.ts";
import { desktop } from "../../state/controller.ts";
import { usePermissions } from "../../../stores/session-store.ts";
import {
  disks as diskActions,
  shownVolumes,
  useLiveDisks,
  volumeName,
} from "../../../features/disks/disks.tsx";

export const FILES_FOLDER_ICONS: Record<StandardFolder, LucideIcon> = {
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  pictures: Image,
  music: Music,
  videos: Clapperboard,
};

const SYSTEM_ICONS: Record<string, LucideIcon> = {
  "sys-root": Computer,
  "sys-home": Users,
  "sys-etc": FolderCog,
  "sys-log": ScrollText,
  "sys-srv": Server,
  "sys-mnt": HardDrive,
  "sys-media": Usb,
  "sys-opt": Package,
};

export interface DropHandlers {
  allowDrop: (event: DragEvent, target: string) => void;
  drop: (event: DragEvent, into: FileLocation) => void;
  dropTarget: string | null;
  clearDrop: () => void;
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mb-3">
      <div className="flex items-center justify-between px-2 pb-1">
        <h3 className="text-[0.68rem] font-semibold text-fg-subtle">{title}</h3>
        {aside}
      </div>
      <ul className="flex flex-col gap-px">{children}</ul>
    </section>
  );
}

function Item({
  icon: Icon,
  label,
  hint,
  active,
  disabled,
  readOnly,
  target,
  into,
  onGo,
  drops,
  action,
}: {
  icon: LucideIcon;
  label: string;
  hint?: string;
  active: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  target: string;
  into: FileLocation;
  onGo: (location: FileLocation) => void;
  drops: DropHandlers;
  /** A small button at the end of the row (e.g. eject). */
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <li className="group/item relative">
      <button
        type="button"
        disabled={disabled}
        aria-current={active ? "location" : undefined}
        title={hint ?? label}
        onClick={() => onGo(into)}
        onDragOver={readOnly ? undefined : (event) => drops.allowDrop(event, target)}
        onDragLeave={drops.clearDrop}
        onDrop={readOnly ? undefined : (event) => drops.drop(event, into)}
        className={cn(
          "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.82rem] outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40",
          active ? "bg-hover/15 font-medium text-fg" : "text-fg hover:bg-hover/8",
          drops.dropTarget === target && "ring-2 ring-accent",
        )}
      >
        <Icon
          className={cn("size-4 shrink-0", active ? "text-accent" : "text-accent/80")}
          aria-hidden
        />
        <span className="min-w-0 truncate">{label}</span>
        {readOnly ? (
          <Lock
            className="ml-auto size-3 shrink-0 text-fg-subtle"
            aria-label={t("files.readOnly")}
          />
        ) : null}
      </button>
      {action ? (
        <span className="absolute inset-y-0 right-1 flex items-center">{action}</span>
      ) : null}
    </li>
  );
}

/** Eject and mount buttons inside sidebar rows. */
const rowAction =
  "grid size-5 place-items-center rounded text-fg-muted outline-none hover:bg-hover/15 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent";

/**
 * Finder-style sidebar: the user's home and its fixed standard folders,
 * the configured locations, and (for administrators) read-only system paths.
 */
export function FilesSidebar({
  networkOpen = false,
  onNetwork,
  roots,
  system,
  location,
  onGo,
  drops,
  onSystem,
  applicationsOpen = false,
  onApplications,
  drive = null,
  driveOpen = false,
  onDrive,
  navigation,
}: {
  roots: FileRootView[];
  networkOpen?: boolean;
  onNetwork?: (() => void) | undefined;
  system: FileRootsResponse["system"] | null;
  location: FileLocation | null;
  onGo: (location: FileLocation) => void;
  drops: DropHandlers;
  onSystem: (enabled: boolean) => void;
  applicationsOpen?: boolean;
  onApplications?: (() => void) | undefined;
  /** The person's Google Drive connection (docs/drive.md). */
  drive?: DriveAccountView | null;
  driveOpen?: boolean;
  onDrive?: () => void;
  navigation?: AppNavigation | undefined;
}) {
  const { t } = useTranslation();
  const home = roots.find((root) => root.kind === "home");
  const trashMenu = useTrashMenu();
  const locations = roots.filter((root) => root.kind === "location");
  const disks = roots.filter((root) => root.kind === "disk");
  const permissions = usePermissions();
  const canMount = permissions.includes("system:manage");
  const diskList = useLiveDisks((state) => state.list);
  const volumes = shownVolumes(diskList);
  const volumeOf = (root: FileRootView) =>
    volumes.find((entry) => diskRootId(entry.volume.uuid) === root.id);
  // Plugged in but not mounted: offered for mounting, never browsable yet.
  const unmounted = volumes.filter(
    (entry) =>
      !entry.volume.managed && !disks.some((root) => root.id === diskRootId(entry.volume.uuid)),
  );
  const systemRoots = roots.filter((root) => root.kind === "system");
  const at = (root: string, path: string) =>
    !networkOpen &&
    !applicationsOpen &&
    !driveOpen &&
    location?.root === root &&
    location.path === path;

  return (
    <nav
      aria-label={t("files.locations")}
      className={cn(
        navigation
          ? "[&_button]:min-h-11"
          : "w-52 shrink-0 overflow-y-auto border-r border-line bg-hover/[0.035] px-2 py-3",
      )}
      data-testid="files-sidebar"
    >
      {home || onApplications ? (
        <Section title={t("files.favorites")}>
          {home ? (
            <>
              <Item
                icon={House}
                label={home.name}
                hint={t("files.homeHint")}
                active={at(home.id, "")}
                disabled={!home.available}
                target={`root:${home.id}`}
                into={{ root: home.id, path: "" }}
                onGo={onGo}
                drops={drops}
              />
              {STANDARD_FOLDERS.map((kind) => {
                const path = home.folders?.[kind];
                if (!path) return null;
                return (
                  <Item
                    key={kind}
                    icon={FILES_FOLDER_ICONS[kind]}
                    label={path}
                    active={at(home.id, path)}
                    disabled={!home.available}
                    target={`fav:${kind}`}
                    into={{ root: home.id, path }}
                    onGo={onGo}
                    drops={drops}
                  />
                );
              })}
            </>
          ) : null}
          {onApplications ? (
            <li>
              <button
                type="button"
                onClick={onApplications}
                aria-current={applicationsOpen ? "location" : undefined}
                className={cn(
                  "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.82rem] outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  applicationsOpen ? "bg-hover/15 font-medium text-fg" : "text-fg hover:bg-hover/8",
                )}
              >
                <Package className="size-4 shrink-0 text-accent" aria-hidden />
                <span className="truncate">{t("apps.applications")}</span>
              </button>
            </li>
          ) : null}
        </Section>
      ) : null}

      {onNetwork ? (
        <Section title={t("sharing.title")}>
          <li>
            <button
              type="button"
              data-testid="files-network"
              onClick={onNetwork}
              aria-current={networkOpen ? "location" : undefined}
              className={cn(
                "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-accent",
                networkOpen ? "bg-hover/15 font-medium" : "hover:bg-hover/8",
              )}
            >
              <Network className="size-4 shrink-0 text-accent" aria-hidden />
              <span className="truncate">{t("sharing.manage")}</span>
            </button>
          </li>
          {roots
            .filter((r) => r.kind === "network")
            .map((r) => (
              <Item
                key={r.id}
                icon={Network}
                label={r.name}
                hint={r.networkProtocol?.toUpperCase() ?? r.name}
                active={at(r.id, "")}
                disabled={!r.available}
                readOnly={r.readOnly}
                target={"root:" + r.id}
                into={{ root: r.id, path: "" }}
                onGo={onGo}
                drops={drops}
              />
            ))}
        </Section>
      ) : null}
      {locations.length > 0 ? (
        <Section title={t("files.locations")}>
          {locations.map((root) => (
            <Item
              key={root.id}
              icon={HardDrive}
              label={root.name}
              active={at(root.id, "")}
              disabled={!root.available}
              readOnly={root.readOnly}
              target={`root:${root.id}`}
              into={{ root: root.id, path: "" }}
              onGo={onGo}
              drops={drops}
            />
          ))}
        </Section>
      ) : null}

      {disks.length > 0 || unmounted.length > 0 ? (
        <Section title={t("files.disks")}>
          {disks.map((root) => {
            const entry = volumeOf(root);
            return (
              <Item
                key={root.id}
                icon={Usb}
                label={root.name}
                active={at(root.id, "")}
                disabled={!root.available}
                readOnly={root.readOnly}
                target={`root:${root.id}`}
                into={{ root: root.id, path: "" }}
                onGo={onGo}
                drops={drops}
                action={
                  entry && canMount ? (
                    <button
                      type="button"
                      className={rowAction}
                      aria-label={t("disks.desktop.eject")}
                      title={t("disks.desktop.eject")}
                      onClick={() => void diskActions.eject(t, entry.volume, entry.device)}
                    >
                      <LogOut className="size-3.5" aria-hidden />
                    </button>
                  ) : undefined
                }
              />
            );
          })}
          {unmounted.map(({ device, volume }) => (
            <li key={volume.uuid} data-testid="files-unmounted-disk">
              <button
                type="button"
                disabled={!canMount}
                title={canMount ? t("disks.desktop.mount") : t("disks.desktop.needsAdmin")}
                onClick={() => diskActions.askMount(volume.uuid)}
                className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.82rem] text-fg-muted outline-none hover:bg-hover/8 focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default"
              >
                <Plug className="size-4 shrink-0 text-fg-subtle" aria-hidden />
                <span className="min-w-0 truncate">{volumeName(volume, device)}</span>
                <span className="ml-auto shrink-0 text-[0.7rem] text-fg-subtle">
                  {t("disks.desktop.notMounted")}
                </span>
              </button>
            </li>
          ))}
        </Section>
      ) : null}

      {drive?.configured ? (
        <Section title={t("files.cloud")}>
          <li>
            <button
              type="button"
              aria-current={driveOpen ? "location" : undefined}
              data-testid="files-drive"
              onClick={() =>
                drive.account?.status === "connected"
                  ? onDrive?.()
                  : navigation
                    ? navigation.openApp("everyos.settings", {
                        appState: { section: "connections" },
                      })
                    : desktop.openSettings("connections")
              }
              className={cn(
                "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.82rem] outline-none focus-visible:ring-2 focus-visible:ring-accent",
                driveOpen ? "bg-hover/15 font-medium text-fg" : "text-fg hover:bg-hover/8",
              )}
            >
              <Cloud
                className={cn("size-4 shrink-0", driveOpen ? "text-accent" : "text-accent/80")}
                aria-hidden
              />
              <span className="min-w-0 truncate">{t("drive.title")}</span>
              {drive.account?.status !== "connected" ? (
                <span className="ml-auto shrink-0 text-[0.7rem] text-fg-subtle">
                  {drive.account ? t("drive.reconnect") : t("drive.connect")}
                </span>
              ) : null}
            </button>
          </li>
        </Section>
      ) : null}

      {system?.canManage ? (
        <Section
          title={t("files.systemSection")}
          aside={
            system.enabled ? (
              <button
                type="button"
                aria-label={t("files.hideSystem")}
                title={t("files.hideSystem")}
                onClick={() => onSystem(false)}
                className="grid size-5 place-items-center rounded text-fg-subtle outline-none hover:bg-hover/10 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
              >
                <EyeOff className="size-3.5" aria-hidden />
              </button>
            ) : null
          }
        >
          {system.enabled ? (
            systemRoots.map((root) => (
              <Item
                key={root.id}
                icon={SYSTEM_ICONS[root.id] ?? HardDrive}
                label={t(`files.system.${root.id as "sys-root"}`, { defaultValue: root.name })}
                hint={root.name}
                active={at(root.id, "")}
                readOnly
                target={`root:${root.id}`}
                into={{ root: root.id, path: "" }}
                onGo={onGo}
                drops={drops}
              />
            ))
          ) : (
            <li>
              <button
                type="button"
                onClick={() => onSystem(true)}
                className="w-full rounded-md px-2 py-1 text-left text-[0.75rem] text-fg-muted outline-none hover:bg-hover/8 hover:text-fg focus-visible:ring-2 focus-visible:ring-accent"
              >
                {t("files.showSystem")}
              </button>
            </li>
          )}
        </Section>
      ) : null}
      <ContextMenuArea entries={trashMenu}>
        <button
          type="button"
          className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[0.82rem] text-fg outline-none hover:bg-hover/8 focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => (navigation ?? desktop).openApp("everyos.trash")}
        >
          <TrashGlyph className="size-4 text-fg-muted" />
          {t("apps.trash")}
        </button>
      </ContextMenuArea>
    </nav>
  );
}
