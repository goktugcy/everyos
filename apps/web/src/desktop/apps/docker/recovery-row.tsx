import type { VolumeArchive, VolumeBackupJob } from "@everyos/shared";
import { Archive, Box, ChevronRight, Database, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../../components/ui/button.tsx";
import { formatBytes, formatDateTime } from "../../../lib/format.ts";
import { verificationText } from "../backups/lib.ts";
import type { RecoveryPoint, RecoverySource } from "./recovery-sources.ts";

const touch = "@max-lg:min-h-11 pointer-coarse:min-h-11";

export function RecoveryRow({
  row,
  open,
  admin,
  busy,
  unavailable,
  pending,
  volumeVerification,
  toggle,
  create,
  verify,
  restore,
  remove,
}: {
  row: RecoverySource;
  open: boolean;
  admin: boolean;
  busy: boolean;
  unavailable: boolean;
  pending: string;
  volumeVerification: VolumeBackupJob | null;
  toggle: () => void;
  create: () => void;
  verify: (point: RecoveryPoint) => Promise<void>;
  restore: (point: RecoveryPoint) => void;
  remove: (backup: VolumeArchive) => void;
}) {
  const { t, i18n } = useTranslation();
  const historyId = useId();
  const isVolume = row.kind === "volume";
  const { app, volume, points } = row;
  const latest = points[0];
  const Icon = isVolume ? Database : Box;
  // Running containers can be paused for the copy; the dialog asks first.
  const pausable = volume?.backup === "in-use" && !!volume.pause;
  const why = app
    ? app.data === "supported"
      ? null
      : t(app.data === "none" ? "backups.dataSupport.none" : "dockerRecovery.unsupported")
    : volume
      ? volume.backup === "ready" || pausable
        ? null
        : t(
            volume.backup === "in-use"
              ? "dockerRecovery.active"
              : "dockerRecovery.unsupportedVolume",
          )
      : t("dockerRecovery.missing");
  return (
    <section className="border-t border-line" data-testid="recovery-source">
      <div className="flex items-center gap-2 px-2 py-1 @lg:px-3">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? historyId : undefined}
          onClick={toggle}
          className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-everyos-sm px-1 py-2 text-left hover:bg-hover/5"
        >
          <ChevronRight
            aria-hidden
            className={
              "size-4 shrink-0 text-fg-muted transition-transform motion-reduce:transition-none " +
              (open ? "rotate-90" : "")
            }
          />
          <Icon aria-hidden className="hidden size-5 shrink-0 text-accent @lg:block" />
          <span className="min-w-0 flex-1">
            <span className="block break-all text-sm font-semibold">{row.name}</span>
            <span className="block break-words text-xs text-fg-muted">
              {why ?? t(pausable ? "dockerRecovery.active" : "dockerRecovery.ready")}
              {volume?.usedBy.length ? " · " + volume.usedBy.join(", ") : ""}
            </span>
            <span className="text-xs text-fg-muted @xl:hidden">
              {latest
                ? formatDateTime(latest.backup.createdAt, i18n.language)
                : t("dockerRecovery.noCopies")}
            </span>
          </span>
          <span className="hidden shrink-0 text-right text-xs text-fg-muted @xl:block">
            <span className="block font-medium text-fg">
              {latest ? t("dockerRecovery.last") : t("dockerRecovery.noCopies")}
            </span>
            {latest ? formatDateTime(latest.backup.createdAt, i18n.language) : null}
          </span>
        </button>
        <Button
          size="sm"
          variant="secondary"
          className={touch}
          disabled={!!why || busy || unavailable}
          onClick={create}
        >
          <Archive aria-hidden className="size-4" />
          {t("dockerRecovery.backUp")}
        </Button>
      </div>
      {open ? (
        <div id={historyId} className="border-t border-line bg-hover/[0.035] px-3 @lg:pl-10">
          {volume?.backup === "in-use" && !pausable ? (
            <p className="py-2 text-xs text-fg-muted">{t("dockerRecovery.activeHint")}</p>
          ) : null}
          {!points.length ? (
            <p className="py-4 text-sm text-fg-muted">{t("dockerRecovery.noCopies")}</p>
          ) : null}
          {points.map((point) => {
            const { backup } = point;
            const result =
              volumeVerification?.request.action === "verify" &&
              volumeVerification.request.id === backup.id
                ? volumeVerification
                : null;
            const corrupt = result?.error === "integrity";
            const check = point.kind === "app" ? point.backup.verification : null;
            return (
              <div
                key={backup.id}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-3 last:border-0"
              >
                <div className="min-w-0 text-xs text-fg-muted">
                  <p className="font-medium text-fg">
                    {formatDateTime(backup.createdAt, i18n.language)} ·{" "}
                    {formatBytes(point.size, i18n.language)}
                  </p>
                  {point.kind === "app" ? (
                    <>
                      <p className="break-words">
                        {t(`backups.triggers.${point.backup.trigger}`)}
                        {point.backup.note ? " · " + point.backup.note : null}
                      </p>
                      {point.skipped ? (
                        <p className="text-warning">
                          {t("dockerRecovery.partial", { count: point.skipped })}
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <p className="font-mono" title={point.backup.sha256}>
                      {t("dockerRecovery.checksum", { digest: point.backup.sha256.slice(0, 12) })}
                    </p>
                  )}
                  {result?.status === "succeeded" ? (
                    <p className="text-success">{t("dockerRecovery.verified")}</p>
                  ) : null}
                  {corrupt ? (
                    <p className="text-danger">{t("dockerRecovery.errors.integrity")}</p>
                  ) : null}
                  {check ? (
                    <p className={check.ok ? "text-success" : "text-danger"}>
                      {check.ok ? t("backups.ok") : verificationText(t, check.error)}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    className={touch}
                    disabled={busy}
                    loading={pending === backup.id}
                    onClick={() => void verify(point)}
                  >
                    <ShieldCheck aria-hidden className="size-4" />
                    {t("backups.verify")}
                  </Button>
                  {admin ? (
                    <Button
                      size="sm"
                      className={touch}
                      disabled={busy || (!isVolume && !!why) || check?.ok === false || corrupt}
                      onClick={() => restore(point)}
                    >
                      <RotateCcw aria-hidden className="size-4" />
                      {t("backups.restore")}
                    </Button>
                  ) : null}
                  {point.kind === "volume" ? (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-danger @max-lg:size-11 pointer-coarse:size-11"
                      aria-label={t("dockerRecovery.deleteTitle")}
                      disabled={busy}
                      onClick={() => remove(point.backup)}
                    >
                      <Trash2 aria-hidden className="size-4" />
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
