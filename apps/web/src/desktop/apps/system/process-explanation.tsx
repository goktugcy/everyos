import type { ProcessDetail } from "@everyos/shared";
import { useTranslation } from "react-i18next";
import { AssistantExplanation } from "../ai-agents/assistant-explanation.tsx";

export function ProcessExplanation({ detail }: { detail: ProcessDetail }) {
  const { t } = useTranslation();
  return (
    <AssistantExplanation
      endpoint="process-explanation"
      input={{
        pid: detail.pid,
        ...(detail.startedAt === null ? {} : { startedAt: detail.startedAt }),
      }}
      title={t("monitor.processes.explainTitle")}
      actionLabel={t("monitor.processes.explain")}
      privacy={t("monitor.processes.explainPrivacy")}
      context={(result) =>
        t("monitor.processes.explanationFor", {
          name: result?.name ?? detail.name,
          pid: detail.pid,
        })
      }
    />
  );
}
