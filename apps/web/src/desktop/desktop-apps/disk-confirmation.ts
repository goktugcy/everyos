import type { DiskUtilityPlan } from "@everyos/shared";
import { BRIDGE_ERRORS } from "@everyos/app-sdk/protocol";
import { i18next } from "../../app/i18n.ts";
import { BridgeRefusal } from "./bridge.ts";
import type { InstanceContext } from "./handlers.ts";

/** Only the desktop can turn a reviewed agent plan into an acknowledged execution request. */
export async function confirmDiskOperation(
  context: Pick<InstanceContext, "kind" | "showDialog">,
  appName: string,
  input: unknown,
  preview: (id: string) => Promise<DiskUtilityPlan>,
): Promise<{ id: string; confirmation: string; acknowledged: true }> {
  if (context.kind !== "window")
    throw new BridgeRefusal(BRIDGE_ERRORS.permission, "Widgets cannot change disks");
  const id = (input as { id?: unknown } | null)?.id;
  if (typeof id !== "string")
    throw new BridgeRefusal(BRIDGE_ERRORS.permission, "Invalid disk plan");
  const plan = await preview(id);
  const message = i18next.t("diskUtility.confirmBody", {
    app: appName,
    action: i18next.t(`diskUtility.operation.${plan.action}`),
    target: plan.target?.path ?? plan.request.dependency,
    size: plan.target ? String(plan.target.sizeBytes) + " B" : "—",
    identity: [plan.target?.model, plan.target?.serial].filter(Boolean).join(" · ") || "—",
  });
  const answer = await context.showDialog({
    kind: "prompt",
    title: i18next.t("diskUtility.confirmTitle"),
    message: `${message}\n\n${i18next.t("diskUtility.typeTarget", { confirmation: plan.confirmation })}`,
    placeholder: plan.confirmation,
    value: "",
  });
  if (answer !== plan.confirmation)
    throw new BridgeRefusal(BRIDGE_ERRORS.cancelled, i18next.t("diskUtility.cancelled"));
  const approved = await context.showDialog({
    kind: "confirm",
    title: i18next.t("diskUtility.confirmTitle"),
    message: `${message}\n\n${plan.destructive ? i18next.t("diskUtility.destructive") : ""}\n${plan.warnings.map((warning) => i18next.t(`diskUtility.warnings.${warning as "data-loss"}`)).join("\n")}`,
    confirm: i18next.t("diskUtility.confirm"),
    destructive: plan.destructive,
    host: { code: JSON.stringify(plan.request, null, 2) },
  });
  if (approved !== true)
    throw new BridgeRefusal(BRIDGE_ERRORS.cancelled, i18next.t("diskUtility.cancelled"));
  return { id, confirmation: answer, acknowledged: true };
}
