import type {
  BackupJobView,
  BackupOverview,
  BackupVerification,
  BackupView,
  VolumeArchives,
  VolumeBackupAction,
  VolumeBackupJob,
  VolumeList,
} from "@everyos/shared";
import { Box, Database, HardDrive, History, Loader2, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "../../../components/ui/alert.tsx";
import { Button } from "../../../components/ui/button.tsx";
import { Field } from "../../../components/ui/field.tsx";
import { useApiResource } from "../../../features/system/use-api-resource.ts";
import { api } from "../../../lib/api.ts";
import { errorMessage } from "../../../lib/errors.ts";
import { formatBytes } from "../../../lib/format.ts";
import { useHasPermission } from "../../../stores/session-store.ts";
import { CreateDialog, RestoreDialog } from "../backups/dialogs.tsx";
import { jobError, stageText } from "../backups/lib.ts";
import { LoadingBlock, ResourceError } from "../system/parts.tsx";
import { RecoveryRow } from "./recovery-row.tsx";
import { recoverySources, type RecoveryPoint, type RecoverySource } from "./recovery-sources.ts";
import { VolumeDialog, type VolumeDialogState } from "./volume-dialog.tsx";

type VolumeState = VolumeArchives & { job: VolumeBackupJob | null; readOnly: boolean };
const keyOf = (row: RecoverySource) => row.kind + "/" + row.id;

function VolumeFeedback({
  job,
  dismiss,
  cancel,
}: {
  job: VolumeBackupJob;
  dismiss: () => void;
  cancel: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [cancelling, setCancelling] = useState("");
  const request = job.request;
  if (job.status === "running")
    return (
      <Alert>
        <Loader2 aria-hidden className="mr-2 inline size-4 animate-spin" />
        {request.action === "create" && request.pause?.length
          ? t("dockerRecovery.runningPaused", {
              name: request.name,
              containers: new Intl.ListFormat(i18n.language).format(request.pause),
            }) + " "
          : null}
        {t("dockerRecovery.running")}
        {request.action === "create" ? (
          <Button
            variant="secondary"
            size="sm"
            className="mt-2 flex pointer-coarse:min-h-11"
            loading={cancelling === job.id}
            onClick={() => {
              setCancelling(job.id);
              void cancel().catch(() => setCancelling(""));
            }}
          >
            {t("dockerRecovery.cancel")}
          </Button>
        ) : null}
      </Alert>
    );
  if (job.error)
    return (
      <Alert tone="danger" onDismiss={dismiss}>
        {t(`dockerRecovery.errors.${job.error}`)}
        {request.action === "restore" && !["exists", "integrity", "no-image"].includes(job.error)
          ? " " + t("dockerRecovery.incomplete")
          : null}
      </Alert>
    );
  if (request.action === "verify") return null;
  return (
    <Alert tone="success" className="break-words" onDismiss={dismiss}>
      {request.action === "restore"
        ? t("dockerRecovery.restored", { name: request.name })
        : request.action === "create"
          ? t("dockerRecovery.created", { name: request.name })
          : t("dockerRecovery.deleted")}
    </Alert>
  );
}

export function RecoveryTab({ refreshKey }: { refreshKey: number }) {
  const { t, i18n } = useTranslation();
  const admin = useHasPermission("backups:restore");
  const [volumeJobId, setVolumeJobId] = useState<string>();
  const [fast, setFast] = useState(false);
  const backups = useApiResource<BackupOverview>("/backups", fast ? 1500 : 30_000);
  const volumes = useApiResource<VolumeList>(admin ? "/docker/volumes" : null, 60_000, refreshKey);
  const archive = useApiResource<VolumeState>(
    admin ? "/docker/backups" : null,
    fast ? 1500 : 30_000,
  );
  const data = backups.data;
  const storage = archive.data;
  const job = storage?.job;
  const running = !!data?.job || job?.status === "running";
  if (running !== fast) setFast(running);
  const [selected, setSelected] = useState<RecoverySource["kind"] | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState("");
  const [create, setCreate] = useState<RecoverySource["app"]>();
  const [restore, setRestore] = useState<{ backup: BackupView; app: string } | null>(null);
  const [dialog, setDialog] = useState<VolumeDialogState | null>(null);
  const [pending, setPending] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [appJobId, setAppJobId] = useState<string>();
  const all = useMemo(
    () =>
      recoverySources(data, volumes.data?.volumes ?? [], storage?.archives ?? [], i18n.language),
    [data, volumes.data, storage, i18n.language],
  );
  const appCount = all.filter((row) => row.kind === "app").length;
  const kind = admin ? (selected ?? (!appCount && !backups.loading ? "volume" : "app")) : "app";
  const isVolume = kind === "volume";
  const sources = all.filter((row) => row.kind === kind);
  const filtered = sources.filter((row) =>
    [row.name, row.id, ...(row.volume?.usedBy ?? [])]
      .join(" ")
      .toLocaleLowerCase(i18n.language)
      .includes(query.trim().toLocaleLowerCase(i18n.language)),
  );
  const busy = running || !!pending || (isVolume && !!storage?.readOnly);
  const free = isVolume ? storage?.freeBytes : data?.storage.freeBytes;
  const reload = () => {
    backups.reload();
    volumes.reload();
    archive.reload();
  };
  const reloadVolumes = volumes.reload;
  useEffect(() => {
    if (job?.status === "running") return;
    if (job?.request.action === "restore" || job?.error === "in-use") reloadVolumes();
  }, [job?.id, job?.status, job?.error, job?.request.action, reloadVolumes]);
  const onAppJob = (started: BackupJobView) => {
    setAppJobId(started.id);
    setError(null);
    backups.reload();
  };
  const runVolume = async (request: VolumeBackupAction, password?: string) => {
    setError(null);
    const started = await api<VolumeBackupJob>("/docker/backups", {
      method: "POST",
      body: { request, confirm: true, ...(password ? { password } : {}) },
    });
    setVolumeJobId(started.id);
    archive.reload();
  };
  const cancelVolume = async () => {
    setError(null);
    try {
      await api("/docker/backups/cancel", { method: "POST", body: {} });
      archive.reload();
    } catch (caught) {
      setError(caught);
      throw caught;
    }
  };
  const verify = async (point: RecoveryPoint) => {
    setError(null);
    setPending(point.backup.id);
    try {
      if (point.kind === "volume") await runVolume({ action: "verify", id: point.backup.id });
      else {
        await api<BackupVerification>("/backups/" + point.backup.id + "/verify", {
          method: "POST",
        });
        backups.reload();
      }
    } catch (caught) {
      setError(caught);
    } finally {
      setPending("");
    }
  };
  const appJob = data?.job;
  const last = !appJob && data?.lastJob?.id === appJobId ? data?.lastJob : null;

  return (
    <div className="flex flex-col gap-3 p-3 @lg:p-4" data-testid="docker-recovery">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {admin ? (
          <div className="flex min-w-0 flex-wrap gap-1 rounded-everyos-md bg-hover/5 p-1">
            {(["app", "volume"] as const).map((type) => {
              const Icon = type === "app" ? Box : Database;
              return (
                <Button
                  key={type}
                  variant={type === kind ? "secondary" : "ghost"}
                  size="sm"
                  className="min-h-10 gap-1.5 px-2 text-xs pointer-coarse:min-h-11 @lg:text-sm"
                  aria-pressed={type === kind}
                  onClick={() => {
                    setSelected(type);
                    setQuery("");
                    setExpanded("");
                    setError(null);
                  }}
                >
                  <Icon aria-hidden className="size-4" />
                  {t(type === "app" ? "dockerRecovery.managed" : "dockerRecovery.volumes")}
                  <span className="text-xs tabular-nums text-fg-muted">
                    {type === "app" ? appCount : all.length - appCount}
                  </span>
                </Button>
              );
            })}
          </div>
        ) : (
          <h2 className="font-semibold">{t("dockerRecovery.managed")}</h2>
        )}
        <div className="flex items-center gap-2 text-xs text-fg-muted">
          {typeof free === "number" ? (
            <>
              <HardDrive aria-hidden className="size-4" />
              {t("dockerRecovery.free", { size: formatBytes(free, i18n.language) })}
            </>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            className="@max-lg:size-11 pointer-coarse:size-11"
            aria-label={t("common.refresh")}
            onClick={reload}
          >
            <RefreshCw aria-hidden className="size-4" />
          </Button>
        </div>
      </div>
      <p className="text-xs leading-relaxed text-fg-muted">
        {t(isVolume ? "dockerRecovery.local" : "dockerRecovery.appsHint")}
      </p>
      {isVolume ? (
        <>
          <ResourceError error={volumes.error} />
          <ResourceError error={archive.error} />
          {storage?.readOnly ? <Alert>{t("docker.developmentHint")}</Alert> : null}
          {storage?.unreadable ? (
            <Alert tone="warning">
              {t("dockerRecovery.unreadable", { count: storage.unreadable })}
            </Alert>
          ) : null}
        </>
      ) : (
        <ResourceError error={backups.error} />
      )}
      {job && ((isVolume && job.id === volumeJobId) || job.status === "running") ? (
        <VolumeFeedback job={job} dismiss={() => setVolumeJobId(undefined)} cancel={cancelVolume} />
      ) : null}
      {appJob ? (
        <Alert>
          {stageText(
            t,
            appJob,
            (id) => all.find((row) => row.kind === "app" && row.id === id)?.name ?? id,
          )}
        </Alert>
      ) : null}
      {last && !isVolume && last.kind !== "offsite" ? (
        last.status === "succeeded" ? (
          <Alert tone="success" onDismiss={() => setAppJobId(undefined)}>
            {last.kind === "restore" ? t("dockerRecovery.appRestored") : t("backups.verified")}
          </Alert>
        ) : (
          <Alert tone="danger" onDismiss={() => setAppJobId(undefined)}>
            {t(last.kind === "restore" ? "backups.restoreFailed" : "backups.createFailed", {
              reason:
                last.status === "cancelled" ? t("backups.cancelled") : jobError(t, last.error),
            })}
          </Alert>
        )
      ) : null}
      {error ? (
        <Alert tone="danger" onDismiss={() => setError(null)}>
          {errorMessage(t, error)}
        </Alert>
      ) : null}
      {sources.length > 5 || query ? (
        <Field
          type="search"
          hideLabel
          label={t("dockerRecovery.search")}
          placeholder={t("dockerRecovery.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      ) : null}
      {(isVolume ? volumes.loading || archive.loading : backups.loading) ? (
        <LoadingBlock />
      ) : (
        <div className="overflow-hidden rounded-everyos-md border border-line">
          {filtered.length ? (
            <div className="flex items-center gap-2 bg-hover/5 px-3 py-2 text-xs text-fg-muted">
              <History className="size-4 shrink-0" aria-hidden />
              {t("dockerRecovery.intro")}
            </div>
          ) : (
            <p className="p-5 text-center text-sm text-fg-muted">
              {t(
                query
                  ? "dockerRecovery.noResults"
                  : isVolume
                    ? "dockerRecovery.noVolumes"
                    : "backups.noApps",
              )}
            </p>
          )}
          {filtered.map((row) => {
            const key = keyOf(row);
            return (
              <RecoveryRow
                key={key}
                row={row}
                open={expanded === key}
                admin={admin}
                busy={busy}
                pending={pending}
                volumeVerification={isVolume ? (job ?? null) : null}
                unavailable={
                  isVolume ? !storage || !!archive.error || !!volumes.error : !!backups.error
                }
                toggle={() => setExpanded(expanded === key ? "" : key)}
                create={() => {
                  setExpanded(key);
                  if (row.app) setCreate(row.app);
                  else if (row.volume) setDialog({ action: "create", volume: row.volume });
                }}
                verify={verify}
                restore={(point) =>
                  point.kind === "app"
                    ? setRestore({ app: row.id, backup: point.backup })
                    : setDialog({ action: "restore", archive: point.backup })
                }
                remove={(backup) => setDialog({ action: "delete", archive: backup })}
              />
            );
          })}
        </div>
      )}
      {create ? (
        <CreateDialog
          requireApp
          apps={[create]}
          defaults={[create.id]}
          onClose={() => setCreate(undefined)}
          onStarted={onAppJob}
        />
      ) : null}
      {restore && admin ? (
        <RestoreDialog
          onlyApp={restore.app}
          backup={restore.backup}
          supervised={false}
          onClose={() => setRestore(null)}
          onStarted={onAppJob}
        />
      ) : null}
      {dialog && admin ? (
        <VolumeDialog
          state={dialog}
          names={new Set(volumes.data?.volumes.map((v) => v.name))}
          onSubmit={runVolume}
          close={() => setDialog(null)}
        />
      ) : null}
    </div>
  );
}
