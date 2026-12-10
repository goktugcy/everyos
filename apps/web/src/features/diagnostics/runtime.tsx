import { diagnosticsMessages } from "@everyos/i18n/diagnostics-ui";
import type { DiagnosticsSettings } from "@everyos/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "../../components/ui/alert.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Dialog } from "../../components/ui/dialog.tsx";
import { errorMessage } from "../../lib/errors.ts";
import { usePermissions } from "../../stores/session-store.ts";
import { useApiResource } from "../system/use-api-resource.ts";
import {
  diagnosticsPreferenceEvent,
  reportBrowserError,
  saveDiagnosticsConsent,
  setBrowserDiagnostics,
} from "./client.ts";
import { DiagnosticsNotice } from "./notice.tsx";

export function DiagnosticsRuntime() {
  const { t, i18n } = useTranslation();
  const messages = diagnosticsMessages(i18n.language);
  const canManage = usePermissions().includes("system:manage");
  const { data, reload } = useApiResource<DiagnosticsSettings>("/diagnostics", 60_000);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    window.addEventListener(diagnosticsPreferenceEvent, reload);
    return () => window.removeEventListener(diagnosticsPreferenceEvent, reload);
  }, [reload]);

  useEffect(() => {
    setBrowserDiagnostics(data?.state === "enabled");
    const onError = (event: ErrorEvent) =>
      reportBrowserError("error", {
        filename: event.filename,
        line: event.lineno,
        column: event.colno,
      });
    const onRejection = () => reportBrowserError("rejection");
    if (data?.state === "enabled") {
      window.addEventListener("error", onError);
      window.addEventListener("unhandledrejection", onRejection);
    }
    return () => {
      setBrowserDiagnostics(false);
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, [data?.state]);

  const choose = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await saveDiagnosticsConsent(enabled, true);
      setDismissed(true);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={canManage && data?.state === "pending" && !dismissed}
      onOpenChange={(open) => {
        if (!open) void choose(false);
      }}
      title={messages.title}
      footer={
        <>
          <Button
            className="flex-1"
            variant="secondary"
            disabled={busy}
            onClick={() => void choose(false)}
          >
            {messages.decline}
          </Button>
          <Button
            className="flex-1"
            variant="secondary"
            disabled={busy}
            onClick={() => void choose(true)}
          >
            {messages.join}
          </Button>
        </>
      }
    >
      <DiagnosticsNotice />
      {error ? <Alert tone="danger">{errorMessage(t, error)}</Alert> : null}
    </Dialog>
  );
}
