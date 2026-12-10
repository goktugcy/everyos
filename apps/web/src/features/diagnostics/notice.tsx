import { diagnosticsContact, diagnosticsMessages } from "@everyos/i18n/diagnostics-ui";
import { useTranslation } from "react-i18next";

const example = {
  source: "simulated",
  payload: {
    schema: 1,
    installation: "AAAAAAAAAAAAAAAAAAAAAA",
    id: "00000000-0000-4000-8000-000000000000",
    version: "0.1.61",
    channel: "stable",
    arch: "arm64",
    os: { id: "debian", major: 12 },
    events: [
      {
        kind: "error",
        component: "api",
        operation: "request",
        code: "INTERNAL_ERROR",
        frames: ["api.mjs:123:45"],
        count: 1,
        first: 1796911200000,
        last: 1796911200000,
      },
    ],
  },
};

export function DiagnosticsNotice() {
  const { i18n } = useTranslation();
  const messages = diagnosticsMessages(i18n.language);
  return (
    <div className="space-y-3 text-sm text-fg-muted">
      <p>{messages.introduction}</p>
      <p>{messages.fields}</p>
      <p>{messages.excluded}</p>
      <p>{messages.retention}</p>
      <p>
        {messages.rights}{" "}
        <a className="text-accent underline" href={`mailto:${diagnosticsContact}`}>
          {diagnosticsContact}
        </a>
      </p>
      <details>
        <summary className="cursor-pointer font-medium text-fg">{messages.example}</summary>
        <p className="mt-2 text-xs">{messages.simulated}</p>
        <pre className="mt-1 max-h-48 overflow-auto rounded-everyos-sm bg-hover/8 p-2 text-xs">
          {JSON.stringify(example.payload, null, 2)}
        </pre>
      </details>
    </div>
  );
}
