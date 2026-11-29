import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";

/** Device protection and metadata access are independent; both can apply to the same disk. */
export function DiskStatus({
  writeProtected,
  readOnly,
  accessError,
}: {
  writeProtected: boolean;
  readOnly: boolean;
  accessError?: "permission-denied" | "unavailable" | null;
}) {
  const { t } = useTranslation();
  const protection = writeProtected
    ? t("disks.status.writeProtected")
    : readOnly
      ? t("disks.status.readOnly")
      : null;
  return (
    <>
      {protection ? (
        <span className="inline-flex items-center gap-1 rounded-full bg-hover/8 px-2 py-0.5 font-sans text-[0.7rem] font-medium text-fg-muted">
          <Lock className="size-3" aria-hidden />
          {protection}
        </span>
      ) : null}
      {accessError ? (
        <span className="rounded-full bg-warning/10 px-2 py-0.5 font-sans text-[0.7rem] font-medium text-fg-muted">
          {t(
            accessError === "permission-denied"
              ? "disks.status.permissionDenied"
              : "disks.status.unavailable",
          )}
        </span>
      ) : null}
    </>
  );
}
