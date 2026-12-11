import type { InstalledSoftware as SoftwareEntry, SoftwareInventory } from "@everyos/shared";
import { useTranslation } from "react-i18next";
import { Dialog } from "../../../components/ui/dialog.tsx";
import { formatBytes, formatDateTime, formatRelative } from "../../../lib/format.ts";
import { usePermissions } from "../../../stores/session-store.ts";
import { AssistantExplanation } from "../ai-agents/assistant-explanation.tsx";
import { DefinitionRows, SimulatedBadge } from "../system/parts.tsx";

export const softwareName = (entry: SoftwareEntry) =>
  entry.name ?? (entry.manager === "flatpak" ? (entry.id.split("/")[1] ?? entry.id) : entry.id);

export function SoftwareUsage({
  entry,
  observedSince,
}: {
  entry: SoftwareEntry;
  observedSince: number | null;
}) {
  const { t, i18n } = useTranslation();
  if (entry.running)
    return (
      <span className="inline-flex items-center gap-1.5 text-success">
        <span className="size-2 rounded-full bg-success" aria-hidden />
        {t("updates.software.usage.running")}
      </span>
    );
  if (entry.usedAt !== undefined)
    return (
      <span
        title={`${formatDateTime(entry.usedAt, i18n.language)} · ${t(`updates.software.usage.by.${entry.usedBy ?? "process"}`)}`}
      >
        {formatRelative(entry.usedAt, i18n.language)}
      </span>
    );
  if (entry.accessTracked)
    return <span className="text-fg-muted">{t("updates.software.usage.never")}</span>;
  if (observedSince !== null)
    return (
      <span className="text-fg-muted">
        {t("updates.software.usage.notSeen", {
          date: formatDateTime(observedSince, i18n.language),
        })}
      </span>
    );
  return <span className="text-fg-subtle">{t("updates.software.usage.unknown")}</span>;
}

export function SoftwareDetails({
  entry,
  inventory,
  onClose,
  onCloseAutoFocus,
}: {
  entry: SoftwareEntry;
  inventory: SoftwareInventory;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t, i18n } = useTranslation();
  const permissions = usePermissions();
  const name = softwareName(entry);
  const observedSince = inventory.usage.observedSince;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      onCloseAutoFocus={onCloseAutoFocus}
      title={<span className="break-words">{name}</span>}
      description={t("updates.software.detail.title")}
    >
      <div className="flex flex-col gap-4" data-testid="software-details">
        <SimulatedBadge source={inventory.source} />
        {entry.summary ? <p className="break-words text-sm">{entry.summary}</p> : null}
        <DefinitionRows
          rows={[
            [t("updates.software.detail.id"), <code>{entry.id}</code>],
            [t("updates.software.columns.source"), t(`updates.software.manager.${entry.manager}`)],
            [t("updates.software.columns.version"), entry.version || "—"],
            [
              t("updates.software.columns.size"),
              entry.size === undefined ? "—" : formatBytes(entry.size, i18n.language),
            ],
            [
              t("updates.software.columns.changed"),
              entry.changedAt === undefined ? "—" : formatDateTime(entry.changedAt, i18n.language),
            ],
            [
              t("updates.software.columns.lastUsed"),
              !entry.running && entry.usedAt !== undefined ? (
                <div>
                  <div>{formatDateTime(entry.usedAt, i18n.language)}</div>
                  {entry.usedBy ? (
                    <span className="text-xs text-fg-muted">
                      {t(`updates.software.usage.by.${entry.usedBy}`)}
                    </span>
                  ) : null}
                </div>
              ) : (
                <SoftwareUsage entry={entry} observedSince={observedSince} />
              ),
            ],
          ]}
        />
        <div className="flex flex-wrap gap-x-3 text-xs text-fg-muted empty:hidden">
          {entry.candidate ? (
            <span>{t("updates.software.update", { version: entry.candidate })}</span>
          ) : null}
          {entry.services ? (
            <span>{t("updates.software.services", { count: entry.services })}</span>
          ) : null}
          {entry.dependency ? <span>{t("updates.software.dependency")}</span> : null}
          {entry.held ? <span>{t("updates.software.held")}</span> : null}
          {entry.protection ? (
            <span>{t(`updates.software.protection.${entry.protection}`)}</span>
          ) : null}
        </div>
        {permissions.includes("apps:manage") && permissions.includes("terminal:access") ? (
          <AssistantExplanation
            endpoint="software-explanation"
            input={{ manager: entry.manager, id: entry.id, scope: inventory.scope }}
            title={t("updates.software.detail.aiTitle")}
            actionLabel={t("updates.software.detail.aiAction")}
            privacy={t("updates.software.detail.aiPrivacy")}
          />
        ) : (
          <p className="text-xs text-fg-muted">{t("monitor.processes.aiPermission")}</p>
        )}
      </div>
    </Dialog>
  );
}
