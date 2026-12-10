import {
  releaseChannel,
  type BackupJobView,
  type ReleaseJob,
  type SelfUpdateStatus,
} from "@everyos/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button.tsx";
import { Alert } from "../../components/ui/alert.tsx";
import { api } from "../../lib/api.ts";
import { errorMessage } from "../../lib/errors.ts";
import { formatDateTime } from "../../lib/format.ts";
import { usePermissions, useSessionStore } from "../../stores/session-store.ts";
import { requestConfirm } from "../../desktop/menus/confirm.tsx";
import { SudoUnlock } from "../account/sudo-unlock.tsx";
import { subscribeTopic } from "../../lib/event-stream.ts";

const FAILURE_MESSAGES = {
  "package-environment-unsafe": "packageSafety.unsafeEnvironment",
  "package-state-unsafe": "packageSafety.unsafeState",
  "beta-unavailable": "selfUpdate.beta.withdrawn",
  "release-metadata-invalid": "selfUpdate.errors.metadata",
  "recovery-package-invalid": "selfUpdate.errors.recovery",
  "package-download-failed": "selfUpdate.errors.download",
  "package-verification-failed": "selfUpdate.errors.verification",
  "snapshot-failed": "selfUpdate.errors.snapshot",
  "dpkg-install-failed": "selfUpdate.errors.installation",
  "service-health-failed": "selfUpdate.errors.health",
  "worker-start-failed": "selfUpdate.errors.worker",
  "new-release-failed-health-or-installation": "selfUpdate.errors.interrupted",
} as const;

export function SelfUpdatePanel() {
  const { t, i18n } = useTranslation();
  const canManage = usePermissions().includes("system:manage");
  const locked = useSessionStore((state) => state.locked);
  const [status, setStatus] = useState<SelfUpdateStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [connectionError, setConnectionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [changingBeta, setChangingBeta] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const revision = useRef(0);
  const readController = useRef<AbortController | null>(null);
  const acceptStatus = useCallback((value: SelfUpdateStatus) => {
    revision.current++;
    readController.current?.abort();
    setStatus(value);
    setReconnecting(false);
    setConnectionError(null);
  }, []);
  useEffect(() => {
    if (locked) return;
    let disposed = false;
    const refresh = async () => {
      readController.current?.abort();
      const controller = new AbortController();
      readController.current = controller;
      const requestRevision = ++revision.current;
      try {
        const value = await api<SelfUpdateStatus>("/self-update", { signal: controller.signal });
        if (!disposed && requestRevision === revision.current) {
          acceptStatus(value);
        }
      } catch (caught) {
        if (!disposed && !controller.signal.aborted && requestRevision === revision.current) {
          setConnectionError(caught);
          setReconnecting(true);
        }
      }
    };
    void refresh();
    const unsubscribe = subscribeTopic("release", {
      ready: () => void refresh(),
      events: { "release.status": (value) => acceptStatus(value as SelfUpdateStatus) },
    });
    const timer = setInterval(() => void refresh(), 3000);
    return () => {
      disposed = true;
      readController.current?.abort();
      unsubscribe();
      clearInterval(timer);
    };
  }, [acceptStatus, locked]);
  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      acceptStatus(await api<SelfUpdateStatus>("/self-update/check", { method: "POST", body: {} }));
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };
  const setBeta = async (enabled: boolean) => {
    if (
      enabled &&
      !(await requestConfirm({
        title: t("selfUpdate.beta.enableTitle"),
        body: t("selfUpdate.beta.warning"),
        confirmLabel: t("selfUpdate.beta.enableTitle"),
      }))
    )
      return;
    setChangingBeta(true);
    setError(null);
    try {
      acceptStatus(
        await api<SelfUpdateStatus>("/self-update/beta", { method: "POST", body: { enabled } }),
      );
    } catch (caught) {
      setError(caught);
    } finally {
      setChangingBeta(false);
    }
  };
  const install = async (version: string) => {
    const label = t(
      releaseChannel(version) === "beta" ? "selfUpdate.beta.install" : "selfUpdate.install",
    );
    if (
      !(await requestConfirm({
        title: t("selfUpdate.confirmTitle"),
        body: t("selfUpdate.confirmBody", { version }),
        confirmLabel: label,
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setPreparing(true);
    setError(null);
    try {
      const initial = await api<BackupJobView>("/self-update/prepare", {
        method: "POST",
        body: {},
      });
      let job = initial;
      while (job.status === "running") {
        await new Promise<void>((resolve) => setTimeout(resolve, 2000));
        const jobs = await api<{ job: BackupJobView | null; lastJob: BackupJobView | null }>(
          "/backups/job",
        );
        const current =
          jobs.job?.id === initial.id
            ? jobs.job
            : jobs.lastJob?.id === initial.id
              ? jobs.lastJob
              : null;
        if (!current) throw new Error("backup-preparation-failed");
        job = current;
      }
      if (job.status !== "succeeded" || !job.backupId) throw new Error("backup-preparation-failed");
      setPreparing(false);
      const queued = await api<ReleaseJob>("/self-update/install", {
        method: "POST",
        body: { version, backupId: job.backupId, confirm: true },
      });
      revision.current++;
      readController.current?.abort();
      setStatus((previous) => (previous ? { ...previous, job: queued } : previous));
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
      setPreparing(false);
    }
  };
  const running = status?.job && status.job.finishedAt === null;
  const failure = error ?? connectionError;
  const jobError = status?.job?.error;
  return (
    <section
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4"
      data-testid="self-update-panel"
    >
      <div>
        <h2 className="font-semibold">{t("selfUpdate.title")}</h2>
        <p className="mt-1 text-sm text-fg-muted">{t("selfUpdate.description")}</p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-fg-muted">{t("selfUpdate.installed")}</dt>
        <dd className="font-mono">{status?.installedVersion ?? "—"}</dd>
        <dt className="text-fg-muted">{t("selfUpdate.available")}</dt>
        <dd className="font-mono">{status?.available?.version ?? "—"}</dd>
        {status?.betaEnabled ? (
          <>
            <dt className="text-fg-muted">{t("selfUpdate.beta.available")}</dt>
            <dd className="font-mono">
              {status.betaAvailable?.version ?? t("selfUpdate.beta.empty")}
            </dd>
          </>
        ) : null}
        <dt className="text-fg-muted">{t("selfUpdate.checkedAt")}</dt>
        <dd>
          {status && status.checkedAt !== null
            ? formatDateTime(status.checkedAt, i18n.language)
            : "—"}
        </dd>
      </dl>
      {status?.configured && !status.reason ? (
        <p className="text-sm text-fg-muted">{t("selfUpdate.automaticChecks")}</p>
      ) : null}
      {canManage && status?.betaEnabled !== undefined ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            role="switch"
            checked={status.betaEnabled}
            disabled={changingBeta || (!status.betaEnabled && !!running)}
            onChange={(event) => void setBeta(event.currentTarget.checked)}
          />
          {t("selfUpdate.beta.toggle")}
        </label>
      ) : null}
      {status?.reason ? <Alert>{t(`selfUpdate.reasons.${status.reason}`)}</Alert> : null}
      {status?.available?.notes ? (
        <p className="whitespace-pre-wrap text-sm">{status.available.notes}</p>
      ) : null}
      {status?.betaAvailable?.notes ? (
        <p className="whitespace-pre-wrap text-sm">{status.betaAvailable.notes}</p>
      ) : null}
      {preparing ? (
        <p role="status" className="text-sm">
          {t("selfUpdate.preparing")}
        </p>
      ) : null}
      {status?.job ? (
        <div role="status" className="rounded-everyos-md border border-line p-3 text-sm">
          <p>{t(`selfUpdate.states.${status.job.state}`)}</p>
          {status.job.error ? (
            <p className="mt-1 font-mono text-xs text-danger">
              {jobError && jobError in FAILURE_MESSAGES
                ? t(FAILURE_MESSAGES[jobError as keyof typeof FAILURE_MESSAGES])
                : t("selfUpdate.errors.interrupted")}
            </p>
          ) : null}
        </div>
      ) : null}
      {reconnecting && running ? (
        <p role="status" className="text-sm text-fg-muted">
          {t("selfUpdate.reconnecting")}
        </p>
      ) : failure ? (
        <Alert tone="danger">
          {failure instanceof Error && failure.message === "backup-preparation-failed"
            ? t("selfUpdate.backupFailed")
            : errorMessage(t, failure)}
        </Alert>
      ) : null}
      <SudoUnlock error={failure} />
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => void check()}
          loading={busy && !preparing}
          disabled={busy || !!running || !status?.configured}
        >
          {t("selfUpdate.check")}
        </Button>
      </div>
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          {[status?.available, status?.betaAvailable].map((candidate) =>
            candidate ? (
              <Button
                key={candidate.version}
                loading={preparing}
                disabled={busy || !!running}
                onClick={() => void install(candidate.version)}
              >
                {t(
                  releaseChannel(candidate.version) === "beta"
                    ? "selfUpdate.beta.install"
                    : "selfUpdate.install",
                )}
              </Button>
            ) : null,
          )}
        </div>
      ) : null}
    </section>
  );
}
