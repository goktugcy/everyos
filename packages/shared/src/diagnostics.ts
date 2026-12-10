export interface DiagnosticsSettings {
  state: "pending" | "enabled" | "disabled";
  changedAt: number | null;
  changedBy: string | null;
  installation: string | null;
  reports: Array<{ sentAt: number; payload: string }>;
}

export interface DiagnosticFeedbackPreview {
  id: string;
  payload: string;
}
