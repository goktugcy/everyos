import { VOLUME_NAME_PATTERN, type VolumeArchive, type VolumeBackupAction } from "@everyos/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "../../../components/ui/alert.tsx";
import { Button } from "../../../components/ui/button.tsx";
import { Dialog } from "../../../components/ui/dialog.tsx";
import { Field } from "../../../components/ui/field.tsx";
import { errorMessage } from "../../../lib/errors.ts";
import { formatBytes, formatDateTime } from "../../../lib/format.ts";

export type VolumeDialogState =
  { action: "create"; name: string } | { action: "restore" | "delete"; archive: VolumeArchive };

export function VolumeDialog({
  state,
  names,
  onSubmit,
  close,
}: {
  state: VolumeDialogState;
  names: Set<string>;
  onSubmit: (request: VolumeBackupAction, password?: string) => Promise<void>;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { action } = state;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const target = name.trim();
  const problem = names.has(target)
    ? t("dockerRecovery.errors.exists")
    : !VOLUME_NAME_PATTERN.test(target)
      ? t("dockerRecovery.validate")
      : "";
  const ready =
    action === "create" || (confirmed && password.length > 0 && (action !== "restore" || !problem));
  const submit = async () => {
    if (!ready || pending) return;
    setPending(true);
    setError(null);
    try {
      if (state.action === "create") await onSubmit({ action: "create", name: state.name });
      else if (state.action === "restore")
        await onSubmit({ action: "restore", id: state.archive.id, name: target }, password);
      else await onSubmit({ action: "delete", id: state.archive.id }, password);
      close();
    } catch (caught) {
      setError(caught);
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !pending && close()}
      title={t(
        action === "create"
          ? "dockerRecovery.backupVolume"
          : action === "restore"
            ? "dockerRecovery.restoreVolume"
            : "dockerRecovery.deleteTitle",
      )}
    >
      <form
        className="flex flex-col gap-4 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="rounded-everyos-md border border-line p-3">
          <p className="break-all font-mono font-semibold">
            {state.action === "create" ? state.name : state.archive.name}
          </p>
          {state.action !== "create" ? (
            <p className="mt-1 text-xs text-fg-muted">
              {formatDateTime(state.archive.createdAt, i18n.language)} ·{" "}
              {formatBytes(state.archive.size, i18n.language)}
            </p>
          ) : null}
        </div>
        <Alert tone={action === "delete" ? "warning" : "info"}>
          {t(
            action === "create"
              ? "dockerRecovery.createHint"
              : action === "restore"
                ? "dockerRecovery.restoreHint"
                : "dockerRecovery.deleteHint",
          )}
        </Alert>
        {action === "restore" ? (
          <Field
            label={t("dockerRecovery.newName")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={255}
            autoComplete="off"
            spellCheck={false}
            error={target ? problem : undefined}
            required
          />
        ) : null}
        {action !== "create" ? (
          <>
            <Field
              type="password"
              label={t("backups.password")}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                className="size-4 shrink-0"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              {t("dockerRecovery.confirm")}
            </label>
          </>
        ) : null}
        {error ? <Alert tone="danger">{errorMessage(t, error)}</Alert> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={pending} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            variant={action === "delete" ? "danger" : "primary"}
            type="submit"
            disabled={!ready}
            loading={pending}
          >
            {t(
              action === "create"
                ? "backups.start"
                : action === "restore"
                  ? "backups.restore"
                  : "common.delete",
            )}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
