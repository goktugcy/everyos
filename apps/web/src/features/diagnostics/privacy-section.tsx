import { diagnosticsMessages } from "@everyos/i18n/diagnostics-ui";
import type { DiagnosticFeedbackPreview, DiagnosticsSettings } from "@everyos/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "../../components/ui/alert.tsx";
import { Button } from "../../components/ui/button.tsx";
import { api } from "../../lib/api.ts";
import { errorMessage } from "../../lib/errors.ts";
import { formatDateTime } from "../../lib/format.ts";
import { usePermissions, useSessionStore } from "../../stores/session-store.ts";
import { requestConfirm } from "../../desktop/menus/confirm.tsx";
import { useApiResource } from "../system/use-api-resource.ts";
import { saveDiagnosticsConsent } from "./client.ts";
import { DiagnosticsNotice } from "./notice.tsx";

export default function PrivacySection() {
  const { t, i18n } = useTranslation();
  const available = useSessionStore((state) => state.bootstrap?.diagnosticsAvailable);
  if (available) return <DiagnosticsSettingsSection />;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{t("settings.sections.privacy")}</h2>
      <p className="text-sm text-fg-muted">{diagnosticsMessages(i18n.language).unavailable}</p>
    </section>
  );
}

function DiagnosticsSettingsSection() {
  const { t, i18n } = useTranslation();
  const messages = diagnosticsMessages(i18n.language);
  const canManage = usePermissions().includes("system:manage");
  const {
    data,
    error: loadError,
    reload,
  } = useApiResource<DiagnosticsSettings>("/diagnostics", 30_000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [category, setCategory] = useState<"problem" | "suggestion">("problem");
  const [text, setText] = useState("");
  const [includeCodes, setIncludeCodes] = useState(false);
  const [preview, setPreview] = useState<DiagnosticFeedbackPreview | null>(null);
  const [sent, setSent] = useState(false);

  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  const forget = async () => {
    if (
      !(await requestConfirm({
        title: messages.forget,
        body: messages.forgetHelp,
        confirmLabel: messages.forget,
        danger: true,
      }))
    )
      return;
    await perform(async () => {
      await api("/diagnostics/forget", { method: "POST", body: {} });
      setPreview(null);
      reload();
    });
  };

  return (
    <section className="space-y-6">
      <h2 className="text-lg font-semibold">{t("settings.sections.privacy")}</h2>
      <DiagnosticsNotice />
      {data ? (
        <div className="space-y-3">
          <p className="text-sm">
            {messages.status} · {messages[data.state]}
          </p>
          {data.changedAt !== null ? (
            <p className="text-sm text-fg-muted">
              {data.changedBy} · {formatDateTime(data.changedAt, i18n.language)}
            </p>
          ) : null}
          {data.installation ? (
            <p className="break-all text-sm">
              {messages.installation} <code>{data.installation}</code>
            </p>
          ) : null}
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    await saveDiagnosticsConsent(data.state !== "enabled");
                    reload();
                  })
                }
              >
                {data.state === "enabled" ? messages.decline : messages.join}
              </Button>
              {data.installation ? (
                <Button disabled={busy} variant="secondary" onClick={() => void forget()}>
                  {messages.forget}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {canManage && data ? (
        <>
          <div className="space-y-2">
            <h3 className="font-medium">{messages.lastReports}</h3>
            {data.reports.length ? (
              data.reports.map((report) => (
                <details key={report.payload}>
                  <summary className="cursor-pointer text-sm">
                    {formatDateTime(report.sentAt, i18n.language)}
                  </summary>
                  <pre className="max-h-48 overflow-auto rounded-everyos-sm bg-hover/8 p-2 text-xs">
                    {report.payload}
                  </pre>
                </details>
              ))
            ) : (
              <p className="text-sm text-fg-muted">{messages.noReports}</p>
            )}
          </div>
          <form
            className="space-y-3 border-t border-line pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!text.trim()) return;
              void perform(async () => {
                setSent(false);
                if (preview) {
                  await api("/diagnostics/feedback", { method: "POST", body: { id: preview.id } });
                  setSent(true);
                  setText("");
                  setPreview(null);
                } else {
                  setPreview(
                    await api<DiagnosticFeedbackPreview>("/diagnostics/feedback/preview", {
                      method: "POST",
                      body: { category, text, includeCodes },
                    }),
                  );
                }
              });
            }}
          >
            <h3 className="font-medium">{messages.feedback}</h3>
            <p className="text-sm text-fg-muted">{messages.feedbackHelp}</p>
            {preview ? (
              <div className="space-y-2">
                <pre className="max-h-56 overflow-auto rounded-everyos-sm bg-hover/8 p-3 text-xs">
                  {preview.payload}
                </pre>
                <Button variant="secondary" disabled={busy} onClick={() => setPreview(null)}>
                  {messages.edit}
                </Button>
              </div>
            ) : (
              <>
                <label className="block text-sm">
                  {messages.category}
                  <select
                    className="ms-2 rounded-everyos-sm border border-line bg-surface px-2 py-1"
                    value={category}
                    onChange={(event) =>
                      setCategory(event.target.value === "suggestion" ? "suggestion" : "problem")
                    }
                  >
                    <option value="problem">{messages.problem}</option>
                    <option value="suggestion">{messages.suggestion}</option>
                  </select>
                </label>
                <label className="block space-y-1 text-sm">
                  <span>{messages.message}</span>
                  <textarea
                    className="block w-full rounded-everyos-sm border border-line bg-surface p-2"
                    rows={4}
                    maxLength={4000}
                    value={text}
                    required
                    onChange={(event) => setText(event.target.value)}
                  />
                </label>
                {data.state === "enabled" ? (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={includeCodes}
                      onChange={(event) => setIncludeCodes(event.target.checked)}
                    />
                    {messages.includeCodes}
                  </label>
                ) : null}
              </>
            )}
            <Button type="submit" disabled={busy || !text.trim()}>
              {preview ? messages.send : messages.preview}
            </Button>
            {sent ? (
              <p role="status" className="text-sm text-success">
                {messages.sent}
              </p>
            ) : null}
          </form>
        </>
      ) : null}
      {error || loadError ? (
        <Alert tone="danger">{errorMessage(t, error ?? loadError)}</Alert>
      ) : null}
    </section>
  );
}
