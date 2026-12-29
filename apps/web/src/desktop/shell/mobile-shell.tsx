import { DEFAULT_WALLPAPER_PRESET_ID } from "@everyos/theme";
import { requestClose } from "../windows/close-guards.ts";
import { appTitle } from "../apps/app-title.ts";
import { ArrowDownUp, ChevronLeft, Lock, LogOut, Power, RotateCcw, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LogoMark } from "../../components/brand/logo.tsx";
import { IconLabel } from "../../components/ui/icon-label.tsx";
import { Clock } from "../../features/shell/clock.tsx";
import { randomId } from "../../lib/random-id.ts";
import { usePermissions, useSessionStore } from "../../stores/session-store.ts";
import { AppHostContext, type AppHost, type AppNavigation } from "../apps/app-context.ts";
import { AppIcon } from "../apps/app-icon.tsx";
import { allowedApps, getApp, isAppAllowed } from "../apps/registry.ts";
import type { AppId } from "../apps/types.ts";
import { searchEntries } from "../launcher/search.ts";
import { LockScreen } from "../lock/lock-screen.tsx";
import { useAutoLock } from "../lock/use-auto-lock.ts";
import { ConfirmHost } from "../menus/confirm.tsx";
import { NotificationBell } from "../notifications/center.tsx";
import { power, PowerHost } from "../power/power.tsx";
import { DiskDialogHost } from "../../features/disks/disks.tsx";
import { InstallAppCard } from "../../features/install-app/install-app-card.tsx";
import { StoragePanel, TransferRing } from "../../features/transfers/storage-panel.tsx";
import { useTransfers, useTransferSummary } from "../../features/transfers/transfers.ts";
import { Dialog } from "../../components/ui/dialog.tsx";
import { useThemeStore } from "../theme/theme-store.ts";
import { WallpaperView } from "../wallpaper/wallpaper-view.tsx";
import { AppContent } from "../windows/app-content.tsx";
import { useDesktopApps } from "../desktop-apps/store.ts";

interface OpenApp {
  windowId: string;
  appId: AppId;
  appState: unknown;
  title: string;
}

/**
 * Phones get a launcher and one full-screen app at a time instead of
 * overlapping windows; apps are the same components as on the desktop.
 */
export function MobileShell() {
  const { t } = useTranslation();
  const permissions = usePermissions();
  const desktopApps = useDesktopApps();
  const user = useSessionStore((state) => state.session?.user);
  const locked = useSessionStore((state) => state.locked);
  const lock = useSessionStore((state) => state.lock);
  const signOut = useSessionStore((state) => state.signOut);
  const theme = useThemeStore((state) => state.theme);
  const [query, setQuery] = useState("");
  const [stack, setStack] = useState<OpenApp[]>([]);
  const open = stack.at(-1);
  useAutoLock();

  const apps = useMemo(
    () =>
      allowedApps(permissions, { desktopApps: desktopApps.apps }).map((app) => ({
        ...app,
        title: appTitle(app, t),
      })),
    [permissions, t, desktopApps],
  );
  const visible = searchEntries(
    apps.map((app) => ({ ...app, id: app.id, keywords: app.keywords ?? [] })),
    query,
    50,
  );

  const navigation = useMemo<AppNavigation>(
    () => ({
      openApp(appId, options) {
        const manifest = getApp(appId);
        if (!manifest || !isAppAllowed(manifest, permissions)) return null;
        const windowId = `mobile:${randomId()}`;
        setStack((current) => [
          ...current,
          { windowId, appId, appState: options?.appState, title: "" },
        ]);
        return windowId;
      },
      setAppState: (windowId, appState) =>
        setStack((current) =>
          current.map((app) => (app.windowId === windowId ? { ...app, appState } : app)),
        ),
    }),
    [permissions],
  );
  const host = useMemo<AppHost | null>(
    () =>
      open
        ? {
            windowId: open.windowId,
            appState: open.appState,
            setAppState: (appState) => navigation.setAppState(open.windowId, appState),
            setTitle: (title) =>
              setStack((current) =>
                current.map((app) => (app.windowId === open.windowId ? { ...app, title } : app)),
              ),
            close: () =>
              setStack((current) => current.filter((app) => app.windowId !== open.windowId)),
            navigation,
          }
        : null,
    [open, navigation],
  );
  const manifest = open ? getApp(open.appId) : undefined;
  const openFromHeader = (appId: string, appState?: Record<string, unknown>) => {
    const launch = () => navigation.openApp(appId as AppId, { appState });
    if (host) void requestClose(host.windowId, launch);
    else launch();
  };
  const bell = (
    <NotificationBell
      className="grid size-11 place-items-center rounded-everyos-sm text-fg hover:bg-hover/10"
      onOpenApp={openFromHeader}
    />
  );
  const canPower = permissions.includes("system:manage");
  const storage = <MobileStorage onOpenApp={openFromHeader} />;

  return (
    <>
      <div
        className="fixed inset-0 flex flex-col overflow-hidden"
        inert={locked}
        data-testid="mobile-shell"
      >
        <WallpaperView
          spec={theme.wallpaper}
          fallback={{ kind: "preset", id: DEFAULT_WALLPAPER_PRESET_ID }}
        />
        <header className="glass-strong relative z-10 flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-2 rounded-none border-x-0 border-t-0 px-3 pt-[env(safe-area-inset-top)]">
          {open && manifest && host ? (
            <>
              <button
                type="button"
                onClick={() => void requestClose(host.windowId, () => host.close())}
                className="flex min-h-11 items-center gap-1 rounded-everyos-sm pr-2 text-sm text-fg hover:bg-hover/10"
                aria-label={t("mobile.back")}
              >
                <ChevronLeft className="size-5" aria-hidden />
                {stack.length > 1 ? t("mobile.back") : t("mobile.home")}
              </button>
              <h1 className="min-w-0 flex-1 truncate text-center text-sm font-semibold">
                {open.title || appTitle(manifest, t)}
              </h1>
              <span className="flex w-22 justify-end">
                {storage}
                {bell}
              </span>
            </>
          ) : (
            <>
              <LogoMark className="size-6" />
              <span className="font-semibold">{t("brand.name")}</span>
              <span className="ml-auto text-sm text-fg-muted">
                <Clock />
              </span>
              {storage}
              {bell}
            </>
          )}
        </header>

        {open && host ? (
          <main className="glass-strong relative z-10 m-0 min-h-0 flex-1 rounded-none border-0 pb-[env(safe-area-inset-bottom)]">
            <AppHostContext.Provider value={host}>
              <AppContent key={open.windowId} appId={open.appId} />
            </AppHostContext.Provider>
          </main>
        ) : (
          <main className="relative z-10 flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            <p className="text-2xl font-semibold tracking-tight drop-shadow">
              {t("shell.welcome", { name: user?.displayName ?? "" })}
            </p>
            {query ? null : <InstallAppCard dismissible />}
            <label className="glass flex h-11 shrink-0 items-center gap-2 rounded-everyos-md px-3">
              <Search className="size-4 text-fg-subtle" aria-hidden />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("launcher.placeholder")}
                aria-label={t("launcher.placeholder")}
                className="h-full w-full bg-transparent text-sm text-fg outline-none placeholder:text-fg-subtle"
              />
            </label>
            <ul className="grid grid-cols-4 gap-x-2 gap-y-5" aria-label={t("launcher.apps")}>
              {visible.map((app) => (
                <li key={app.id}>
                  <button
                    type="button"
                    aria-label={app.title}
                    onClick={() => navigation.openApp(app.id)}
                    className="flex w-full flex-col items-center gap-1.5 rounded-everyos-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <AppIcon manifest={app} size={56} />
                    <IconLabel text={app.title} className="everyos-icon-label" />
                  </button>
                </li>
              ))}
            </ul>
            <div className="mt-auto grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => void lock()}
                className="glass flex h-11 items-center justify-center gap-2 rounded-everyos-md text-sm"
              >
                <Lock className="size-4" aria-hidden />
                {t("quickSettings.lock")}
              </button>
              <button
                type="button"
                onClick={() => void signOut()}
                className="glass flex h-11 items-center justify-center gap-2 rounded-everyos-md text-sm"
              >
                <LogOut className="size-4" aria-hidden />
                {t("shell.menu.signOut")}
              </button>
              {canPower ? (
                <>
                  <button
                    type="button"
                    onClick={() => power.ask("reboot")}
                    className="glass flex h-11 items-center justify-center gap-2 rounded-everyos-md text-sm"
                  >
                    <RotateCcw className="size-4" aria-hidden />
                    {t("hostPower.menu.reboot")}
                  </button>
                  <button
                    type="button"
                    onClick={() => power.ask("shutdown")}
                    className="glass flex h-11 items-center justify-center gap-2 rounded-everyos-md text-sm"
                  >
                    <Power className="size-4" aria-hidden />
                    {t("hostPower.menu.shutdown")}
                  </button>
                </>
              ) : null}
            </div>
          </main>
        )}
        <ConfirmHost />
        <PowerHost />
        <DiskDialogHost />
      </div>
      {locked ? <LockScreen /> : null}
    </>
  );
}

/** While files move, a ring with the progress; it opens the transfers and disks panel. */
function MobileStorage({
  onOpenApp,
}: {
  onOpenApp: (appId: string, appState?: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const summary = useTransferSummary();
  const listed = useTransfers((state) => state.local.length + state.server.length);
  if (!listed && !open) return null;
  return (
    <>
      <button
        type="button"
        className="grid size-11 place-items-center rounded-everyos-sm text-fg hover:bg-hover/10"
        aria-label={t("transfers.storage")}
        data-testid="mobile-storage"
        onClick={() => setOpen(true)}
      >
        <TransferRing summary={summary} size={24}>
          <ArrowDownUp className="size-3.5" aria-hidden />
        </TransferRing>
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={t("transfers.storage")}>
        <div className="px-6 py-5">
          <StoragePanel
            onNavigate={() => setOpen(false)}
            openApp={(appId, appState) => onOpenApp(appId, appState)}
          />
        </div>
      </Dialog>
    </>
  );
}
