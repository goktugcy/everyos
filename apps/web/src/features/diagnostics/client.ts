import type { DiagnosticsSettings } from "@everyos/shared";
import { api } from "../../lib/api.ts";
import { useSessionStore } from "../../stores/session-store.ts";

export const diagnosticsPreferenceEvent = "everyos:diagnostics-preference";
let reporting = false;
let lastBrowserEvent = 0;

export function setBrowserDiagnostics(enabled: boolean) {
  reporting = enabled;
}

export async function saveDiagnosticsConsent(enabled: boolean, prompt = false) {
  const data = await api<DiagnosticsSettings>("/diagnostics/consent", {
    method: "POST",
    body: { enabled, prompt },
  });
  setBrowserDiagnostics(data.state === "enabled");
  window.dispatchEvent(new Event(diagnosticsPreferenceEvent));
  return data;
}

export function reportBrowserError(
  kind: "error" | "rejection" | "render",
  location?: {
    filename: string;
    line: number;
    column: number;
  },
) {
  const session = useSessionStore.getState();
  const now = Date.now();
  if (!reporting || !session.session || session.locked || now - lastBrowserEvent < 10_000) return;
  lastBrowserEvent = now;
  let frame: string | undefined;
  if (location) {
    try {
      const url = new URL(location.filename, window.location.origin);
      const chunk = /^\/assets\/[A-Za-z0-9_.-]+-([A-Za-z0-9_-]{5,32})\.js$/.exec(url.pathname)?.[1];
      if (
        url.origin === window.location.origin &&
        chunk &&
        Number.isInteger(location.line) &&
        location.line > 0 &&
        location.line < 100_000_000 &&
        Number.isInteger(location.column) &&
        location.column >= 0 &&
        location.column < 100_000_000
      )
        frame = `web-${chunk}.js:${location.line}:${location.column}`;
    } catch {
      // A foreign or invalid source is never included in the report.
    }
  }
  void api("/diagnostics/browser", {
    method: "POST",
    body: { kind, ...(frame ? { frame } : {}) },
  }).catch(() => undefined);
}
