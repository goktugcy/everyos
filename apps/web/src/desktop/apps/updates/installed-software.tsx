import {
  SOFTWARE_MANAGERS,
  SOFTWARE_REMOVE_LIMIT,
  type InstalledSoftware as SoftwareEntry,
  type SoftwareInventory,
  type SoftwareManager,
  type SoftwarePlan,
  type SoftwarePlanRequest,
  type SoftwareScope,
} from "@everyos/shared";
import type { TFunction } from "i18next";
import { AlertTriangle, ArrowUpCircle, Info, Lock, Search, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "../../../components/ui/alert.tsx";
import { Button } from "../../../components/ui/button.tsx";
import { Dialog } from "../../../components/ui/dialog.tsx";
import { Select } from "../../../components/ui/select.tsx";
import { useApiResource } from "../../../features/system/use-api-resource.ts";
import { api, ApiRequestError } from "../../../lib/api.ts";
import { cn } from "../../../lib/cn.ts";
import { errorMessage } from "../../../lib/errors.ts";
import { formatBytes, formatDateTime, formatRelative } from "../../../lib/format.ts";
import type { MenuEntry } from "../../menus/menu-model.ts";
import { ContextMenuArea } from "../../menus/menus.tsx";
import { LoadingBlock, ResourceError, SimulatedBadge } from "../system/parts.tsx";
import { softwareName, SoftwareDetails, SoftwareUsage } from "./software-details.tsx";

type ManagerFilter = "all" | SoftwareManager;
type SortOrder = "name" | "size" | "unused";
const softwareKey = (entry: Pick<SoftwareEntry, "manager" | "id">) =>
  `${entry.manager}:${entry.id}`;
const selectionCheckboxClass =
  "size-4 cursor-pointer align-middle accent-[rgb(var(--everyos-accent))] focus-visible:outline-accent disabled:cursor-default";

export type StartJob = (
  path: string,
  body: object,
  confirm?: { title: string; body: string; label: string },
) => Promise<void>;

/** Never-used first, then the longest unused; running programs last. */
function unusedKey(entry: SoftwareEntry): number {
  if (entry.running) return Number.MAX_SAFE_INTEGER;
  if (entry.usedAt !== undefined) return entry.usedAt;
  return entry.accessTracked ? 0 : 1;
}

function planTitle(t: TFunction, request: SoftwarePlanRequest) {
  if (request.kind === "autoremove") return t("updates.software.plan.autoremoveTitle");
  if (request.ids.length > 1)
    return t("updates.software.selection.planTitle", {
      count: request.ids.length,
      manager: t(`updates.software.manager.${request.manager}`),
    });
  const id = request.ids[0] ?? "";
  const name = request.manager === "flatpak" ? (id.split("/")[1] ?? id) : id;
  return t("updates.software.plan.title", { name });
}

/** Previews a removal and binds the confirmation to exactly that plan. */
function RemoveDialog({
  target,
  onClose,
  onConfirm,
}: {
  target: SoftwarePlanRequest;
  onClose: () => void;
  onConfirm: (request: SoftwarePlanRequest, digest: string) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [purge, setPurge] = useState(target.purge);
  const [loaded, setLoaded] = useState<{
    key: string;
    plan: SoftwarePlan | null;
    error: unknown;
  } | null>(null);
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [submitting, setSubmitting] = useState(false);
  // Set when the host changed between the preview and the confirmation.
  const [changed, setChanged] = useState(false);
  const [reload, setReload] = useState(0);
  const request = useMemo(() => ({ ...target, purge }), [target, purge]);
  // A plan belongs to one request and one load; anything older is never shown or confirmed.
  const key = `${JSON.stringify(request)}#${reload}`;

  useEffect(() => {
    let cancelled = false;
    api<SoftwarePlan>("/updates/software/plan", { method: "POST", body: request })
      .then((plan) => !cancelled && setLoaded({ key, plan, error: null }))
      .catch((caught: unknown) => !cancelled && setLoaded({ key, plan: null, error: caught }));
    return () => {
      cancelled = true;
    };
  }, [request, key]);
  const current = loaded?.key === key ? loaded : null;
  const plan = current?.plan ?? null;
  const error = submitError ?? current?.error ?? null;

  const confirm = async () => {
    if (!plan) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onConfirm(request, plan.digest);
      onClose();
    } catch (caught) {
      const reason =
        caught instanceof ApiRequestError
          ? (caught.details as { reason?: string } | undefined)?.reason
          : undefined;
      // The host changed since the preview: show the new plan for a fresh confirmation.
      if (reason === "SOFTWARE_PLAN_CHANGED") {
        setChanged(true);
        setReload((count) => count + 1);
      } else setSubmitError(caught);
    } finally {
      setSubmitting(false);
    }
  };

  const blocked = Boolean(plan?.blocked.length);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={planTitle(t, target)}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="danger"
            disabled={!plan || blocked || submitting}
            loading={submitting}
            onClick={() => void confirm()}
            data-testid="software-remove-confirm"
          >
            <Trash2 className="size-4" aria-hidden />
            {t("updates.software.plan.confirm")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm" data-testid="software-plan">
        {changed ? <Alert tone="warning">{t("updates.software.plan.changed")}</Alert> : null}
        {error ? <Alert tone="danger">{errorMessage(t, error)}</Alert> : null}
        {!plan && !error ? (
          <p className="flex items-center gap-2 text-fg-muted">
            {t("updates.software.plan.loading")}
          </p>
        ) : null}
        {plan ? (
          <>
            {plan.blocked.length ? (
              <Alert tone="danger" title={t("updates.software.plan.blockedTitle")}>
                <ul className="flex flex-col gap-1">
                  {plan.blocked.map((entry) => (
                    <li key={`${entry.id}-${entry.reason}`}>
                      <span className="font-mono">{entry.id}</span>:{" "}
                      {t(`updates.software.plan.blocked.${entry.reason}`)}
                    </li>
                  ))}
                </ul>
              </Alert>
            ) : null}
            {plan.warnings.length ? (
              <Alert tone="warning" title={t("updates.software.plan.warningsTitle")}>
                <ul className="flex flex-col gap-1">
                  {plan.warnings.map((entry) => (
                    <li key={`${entry.id}-${entry.reason}`}>
                      <span className="font-mono">{entry.id}</span>:{" "}
                      {t(`updates.software.plan.warning.${entry.reason}`)}
                    </li>
                  ))}
                </ul>
              </Alert>
            ) : null}
            {plan.packages.length ? (
              <div>
                <p className="mb-1 font-medium">
                  {t("updates.software.plan.packages", { count: plan.packages.length })}
                </p>
                <ul className="glass-inset max-h-52 overflow-auto rounded-everyos-md p-2 text-xs">
                  {plan.packages.map((entry) => (
                    <li key={entry.id} className="flex items-center gap-2 py-0.5">
                      <span className="min-w-0 flex-1 truncate font-mono">{entry.id}</span>
                      <span className="text-fg-subtle">
                        {t(`updates.software.plan.reason.${entry.reason}`)}
                      </span>
                      <span className="w-16 text-right text-fg-muted">
                        {entry.size !== null ? formatBytes(entry.size, i18n.language) : "—"}
                      </span>
                    </li>
                  ))}
                </ul>
                {plan.freedBytes ? (
                  <p className="mt-1 text-xs text-fg-muted">
                    {t("updates.software.plan.freed", {
                      size: formatBytes(plan.freedBytes, i18n.language),
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
        {target.manager !== "flatpak" ? (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={purge}
              onChange={(event) => {
                setChanged(false);
                setSubmitError(null);
                setPurge(event.target.checked);
              }}
              className="mt-0.5 accent-[rgb(var(--everyos-accent))]"
            />
            <span>{t(`updates.software.plan.purge.${target.manager}`)}</span>
          </label>
        ) : null}
        {!purge ? (
          <p className="text-xs text-fg-muted">
            {t(`updates.software.plan.keep.${target.manager}`)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Installed APT, Snap and Flatpak programs with their last use; removal for administrators. */
export function InstalledSoftware({
  canManage,
  busy,
  revision,
  start,
  launch,
}: {
  canManage: boolean;
  busy: boolean;
  revision: number;
  start: StartJob;
  /** Starts a job and throws its failure, so the removal dialog can explain it. */
  launch: (path: string, body: object) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const detailsId = useId();
  const [scope, setScope] = useState<SoftwareScope>("apps");
  const [manager, setManager] = useState<ManagerFilter>("all");
  const [sort, setSort] = useState<SortOrder>("name");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [details, setDetails] = useState<{
    entry: SoftwareEntry;
    inventory: SoftwareInventory;
    trigger: HTMLElement | null;
  } | null>(null);
  const [removing, setRemoving] = useState<SoftwarePlanRequest | null>(null);
  const inventory = useApiResource<SoftwareInventory>(
    `/updates/software?scope=${scope}`,
    null,
    revision,
  );
  const data = inventory.data?.scope === scope ? inventory.data : null;
  const unavailable =
    inventory.error instanceof ApiRequestError &&
    inventory.error.code === "HOST_CAPABILITY_UNAVAILABLE";
  const available = data?.managers.filter((entry) => entry.available) ?? [];

  const entries = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (data?.entries ?? []).filter(
      (entry) =>
        (manager === "all" || entry.manager === manager) &&
        (!needle ||
          entry.id.toLowerCase().includes(needle) ||
          softwareName(entry).toLowerCase().includes(needle) ||
          entry.summary?.toLowerCase().includes(needle)),
    );
    if (sort === "size") return [...list].sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
    if (sort === "unused") return [...list].sort((a, b) => unusedKey(a) - unusedKey(b));
    return list;
  }, [data, manager, query, sort]);

  const selectable = entries.filter((entry) => !entry.protection);
  const selectedEntries = selectable.filter((entry) => selected.has(softwareKey(entry)));
  const allSelected = selectable.length > 0 && selectedEntries.length === selectable.length;
  const clearSelection = () => setSelected(new Set());
  const toggle = (entry: SoftwareEntry, checked: boolean) =>
    setSelected((previous) => {
      const next = new Set(previous);
      const key = softwareKey(entry);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  const showDetails = (entry: SoftwareEntry, trigger: HTMLElement | null) => {
    if (data) setDetails({ entry, inventory: data, trigger });
  };
  const remove = async (request: SoftwarePlanRequest, digest: string) => {
    await launch("software/remove", { request, digest, confirm: true });
    if (request.kind === "remove")
      setSelected((previous) => {
        const next = new Set(previous);
        for (const id of request.ids) next.delete(softwareKey({ manager: request.manager, id }));
        return next;
      });
  };

  return (
    <div className="flex flex-1 flex-col" data-testid="installed-software">
      <div className="flex shrink-0 flex-wrap items-end gap-3 border-b border-line px-4 py-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1.5">
          <span className="text-[0.8rem] font-medium text-fg-muted">
            {t("updates.software.search")}
          </span>
          <span className="glass-inset flex h-10 items-center gap-2 rounded-everyos-md px-3">
            <Search className="size-4 text-fg-subtle" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                clearSelection();
              }}
              className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </span>
        </label>
        <Select
          label={t("updates.software.scope.label")}
          value={scope}
          onChange={(value) => {
            setScope(value);
            clearSelection();
          }}
          options={[
            { value: "apps", label: t("updates.software.scope.apps") },
            { value: "all", label: t("updates.software.scope.all") },
          ]}
        />
        <Select
          label={t("updates.software.manager.label")}
          value={manager}
          onChange={(value) => {
            setManager(value);
            clearSelection();
          }}
          options={[
            { value: "all" as const, label: t("updates.software.manager.all") },
            ...available.map((entry) => ({
              value: entry.manager,
              label: t(`updates.software.manager.${entry.manager}`),
            })),
          ]}
        />
        <Select
          label={t("updates.software.sort.label")}
          value={sort}
          onChange={setSort}
          options={[
            { value: "name", label: t("updates.software.sort.name") },
            { value: "size", label: t("updates.software.sort.size") },
            { value: "unused", label: t("updates.software.sort.unused") },
          ]}
        />
        {canManage && data?.managers.some((entry) => entry.manager === "apt" && entry.available) ? (
          <Button
            size="md"
            variant="secondary"
            disabled={busy || !data.autoremovable}
            onClick={() => setRemoving({ kind: "autoremove", manager: "apt", purge: false })}
          >
            <Sparkles className="size-4" aria-hidden />
            {t("updates.software.autoremove", { count: data.autoremovable ?? 0 })}
          </Button>
        ) : null}
      </div>
      {data ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-4 py-2 text-xs text-fg-muted">
          <span className="font-medium text-fg">
            {t("updates.software.summary", { count: entries.length })}
          </span>
          <SimulatedBadge source={data.source} />
          <span>
            {data.usage.observedSince !== null
              ? t("updates.software.note.observed", {
                  date: formatDateTime(data.usage.observedSince, i18n.language),
                })
              : t("updates.software.note.notObserved")}
          </span>
          <span>{t(`updates.software.note.${data.usage.fileAccess}`)}</span>
        </p>
      ) : null}
      {data?.truncated ? (
        <div className="px-4 pt-3">
          <Alert tone="warning">
            {t("updates.software.truncated", { count: data.entries.length })}
          </Alert>
        </div>
      ) : null}
      {canManage && selectedEntries.length ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-sm">
          <span role="status">
            {t("updates.software.selection.count", { count: selectedEntries.length })}
          </span>
          {SOFTWARE_MANAGERS.map((source) => {
            const ids = selectedEntries
              .filter((entry) => entry.manager === source)
              .map((entry) => entry.id);
            if (!ids.length) return null;
            const managerLabel = t(`updates.software.manager.${source}`);
            return ids.length > SOFTWARE_REMOVE_LIMIT ? (
              <p key={source} className="text-xs text-fg-muted">
                {t("updates.software.selection.limit", {
                  manager: managerLabel,
                  max: SOFTWARE_REMOVE_LIMIT,
                })}
              </p>
            ) : (
              <Button
                key={source}
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => setRemoving({ kind: "remove", manager: source, ids, purge: false })}
              >
                <Trash2 className="size-4" aria-hidden />
                {t("updates.software.selection.review", {
                  manager: managerLabel,
                  count: ids.length,
                })}
              </Button>
            );
          })}
          <Button size="sm" variant="ghost" onClick={clearSelection}>
            {t("updates.software.selection.clear")}
          </Button>
        </div>
      ) : null}
      <div className="min-h-48 flex-[1_1_0px] overflow-auto max-md:min-h-0 max-md:flex-none">
        {unavailable ? (
          <p className="p-8 text-center text-sm text-fg-muted">
            {t("updates.software.unavailable")}
          </p>
        ) : (
          <ResourceError error={inventory.error} />
        )}
        {(inventory.loading || inventory.refreshing) && !data ? <LoadingBlock /> : null}
        {data && entries.length === 0 ? (
          <p className="p-10 text-center text-sm text-fg-muted">{t("updates.software.empty")}</p>
        ) : null}
        {entries.length ? (
          <table className="w-full min-w-[760px] text-left text-sm" data-testid="software-table">
            <thead className="sticky top-0 z-10 bg-[rgb(var(--everyos-surface)/0.95)] text-xs text-fg-muted">
              <tr>
                {canManage ? (
                  <th scope="col" className="w-10 px-2 py-1.5 text-center">
                    <input
                      type="checkbox"
                      aria-label={t("updates.software.selection.all")}
                      ref={(checkbox) => {
                        if (checkbox)
                          checkbox.indeterminate = selectedEntries.length > 0 && !allSelected;
                      }}
                      checked={allSelected}
                      disabled={!selectable.length}
                      onChange={(event) =>
                        setSelected(
                          new Set(event.currentTarget.checked ? selectable.map(softwareKey) : []),
                        )
                      }
                      className={selectionCheckboxClass}
                    />
                  </th>
                ) : null}
                <th scope="col" className="px-3 py-1.5 font-semibold">
                  {t("updates.software.columns.program")}
                </th>
                <th scope="col" className="px-2 py-1.5 font-semibold">
                  {t("updates.software.columns.source")}
                </th>
                <th scope="col" className="px-2 py-1.5 font-semibold">
                  {t("updates.software.columns.version")}
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-semibold">
                  {t("updates.software.columns.size")}
                </th>
                <th scope="col" className="px-2 py-1.5 font-semibold">
                  {t("updates.software.columns.lastUsed")}
                </th>
                <th scope="col" className="px-2 py-1.5 font-semibold">
                  {t("updates.software.columns.changed")}
                </th>
                <th scope="col" className="px-2 py-1.5">
                  <span className="sr-only">{t("updates.software.columns.actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const key = softwareKey(entry);
                const name = softwareName(entry);
                const checked = canManage && !entry.protection && selected.has(key);
                const canUpgrade =
                  canManage &&
                  Boolean(entry.candidate) &&
                  (entry.manager !== "apt" || !entry.id.includes(":"));
                const removeDisabled = busy || Boolean(entry.protection);
                const triggerId = `${detailsId}-${encodeURIComponent(key)}`;
                const openDetails = () => showDetails(entry, document.getElementById(triggerId));
                const reviewRemoval = () =>
                  setRemoving({
                    kind: "remove",
                    manager: entry.manager,
                    ids: [entry.id],
                    purge: false,
                  });
                const reviewUpgrade = () =>
                  void start(
                    entry.manager === "apt" ? "upgrade" : "software/upgrade",
                    entry.manager === "apt"
                      ? { packages: [entry.id], confirm: true }
                      : { manager: entry.manager, ids: [entry.id], confirm: true },
                    {
                      title: t("updates.software.confirmUpgrade.title", { name }),
                      body: t("updates.software.confirmUpgrade.body"),
                      label: t("updates.software.upgrade"),
                    },
                  );
                return (
                  <ContextMenuArea
                    key={key}
                    entries={() => {
                      const actions: MenuEntry[] = [
                        {
                          kind: "item",
                          id: "info",
                          label: t("applications.menu.info"),
                          icon: <Info />,
                          onSelect: openDetails,
                        },
                      ];
                      if (canUpgrade)
                        actions.push({
                          kind: "item",
                          id: "upgrade",
                          label: t("updates.software.upgrade"),
                          icon: <ArrowUpCircle />,
                          disabled: busy,
                          onSelect: reviewUpgrade,
                        });
                      if (canManage)
                        actions.push({
                          kind: "item",
                          id: "remove",
                          label: t("updates.software.remove"),
                          icon: <Trash2 />,
                          disabled: removeDisabled,
                          danger: true,
                          onSelect: reviewRemoval,
                        });
                      return actions;
                    }}
                  >
                    <tr
                      className={cn(
                        "cursor-pointer border-t border-line align-top hover:bg-hover/5",
                        checked && "bg-accent/10",
                      )}
                      data-testid="software-row"
                      onClick={(event) => {
                        if (
                          event.target instanceof Element &&
                          !event.target.closest("button, input")
                        )
                          openDetails();
                      }}
                    >
                      {canManage ? (
                        <td className="px-2 py-1.5 text-center">
                          <input
                            type="checkbox"
                            aria-label={t("updates.software.selection.item", { name })}
                            checked={checked}
                            disabled={Boolean(entry.protection)}
                            onChange={(event) => toggle(entry, event.currentTarget.checked)}
                            className={selectionCheckboxClass}
                          />
                        </td>
                      ) : null}
                      <td className="max-w-72 px-3 py-1.5">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium">
                          <span className="break-all">{name}</span>
                          {entry.protection ? (
                            <span
                              className="inline-flex items-center gap-0.5 text-xs text-fg-subtle"
                              title={t(`updates.software.protection.${entry.protection}`)}
                            >
                              <Lock className="size-3" aria-hidden />
                              <span>{t("updates.software.protected")}</span>
                            </span>
                          ) : null}
                          {entry.dependency && !entry.protection ? (
                            <span className="text-xs text-fg-subtle">
                              {t("updates.software.dependency")}
                            </span>
                          ) : null}
                          {entry.held ? (
                            <span className="text-xs text-fg-subtle">
                              {t("updates.software.held")}
                            </span>
                          ) : null}
                          {entry.candidate ? (
                            <span
                              className={cn(
                                "inline-flex items-center gap-0.5 text-xs font-semibold",
                                entry.security ? "text-warning" : "text-accent",
                              )}
                            >
                              {entry.security ? (
                                <AlertTriangle className="size-3" aria-hidden />
                              ) : null}
                              {t("updates.software.update", { version: entry.candidate })}
                            </span>
                          ) : null}
                        </div>
                        {entry.summary ? (
                          <p className="truncate text-xs text-fg-muted">{entry.summary}</p>
                        ) : null}
                        {entry.services ? (
                          <p className="text-xs text-fg-subtle">
                            {t("updates.software.services", { count: entry.services })}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-2 py-1.5 text-xs text-fg-muted">
                        {t(`updates.software.manager.${entry.manager}`)}
                      </td>
                      <td className="max-w-40 truncate px-2 py-1.5 font-mono text-xs">
                        {entry.version || "—"}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right text-xs">
                        {entry.size !== undefined ? formatBytes(entry.size, i18n.language) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-xs">
                        <SoftwareUsage
                          entry={entry}
                          observedSince={data?.usage.observedSince ?? null}
                        />
                      </td>
                      <td
                        className="whitespace-nowrap px-2 py-1.5 text-xs text-fg-muted"
                        title={
                          entry.changedAt
                            ? formatDateTime(entry.changedAt, i18n.language)
                            : undefined
                        }
                      >
                        {entry.changedAt ? formatRelative(entry.changedAt, i18n.language) : "—"}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">
                        <Button
                          id={triggerId}
                          size="sm"
                          variant="ghost"
                          aria-label={t("updates.software.detail.label", { name })}
                          title={t("updates.software.detail.title")}
                          onClick={openDetails}
                        >
                          <Info className="size-4" aria-hidden />
                        </Button>
                        {canUpgrade ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            aria-label={t("updates.software.upgradeLabel", { name })}
                            title={t("updates.software.upgrade")}
                            onClick={reviewUpgrade}
                          >
                            <ArrowUpCircle className="size-4" aria-hidden />
                          </Button>
                        ) : null}
                        {canManage ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={removeDisabled}
                            aria-label={t("updates.software.removeLabel", { name })}
                            title={
                              entry.protection
                                ? t(`updates.software.protection.${entry.protection}`)
                                : t("updates.software.remove")
                            }
                            onClick={reviewRemoval}
                            data-testid="software-remove"
                          >
                            <Trash2 className="size-4" aria-hidden />
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  </ContextMenuArea>
                );
              })}
            </tbody>
          </table>
        ) : null}
      </div>
      {details ? (
        <SoftwareDetails
          entry={details.entry}
          inventory={details.inventory}
          onClose={() => setDetails(null)}
          onCloseAutoFocus={(event) => {
            if (details.trigger?.isConnected) {
              event.preventDefault();
              details.trigger.focus();
            }
          }}
        />
      ) : null}
      {removing ? (
        <RemoveDialog
          key={JSON.stringify(removing)}
          target={removing}
          onClose={() => setRemoving(null)}
          onConfirm={remove}
        />
      ) : null}
    </div>
  );
}
