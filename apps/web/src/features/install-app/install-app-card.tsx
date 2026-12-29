import { EllipsisVertical, Share, SquarePlus, X, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button.tsx";
import { dismissInstallApp, installApp, installPlatform, useInstallApp } from "./install-app.ts";

function Step({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  return (
    <li className="flex items-center gap-2.5">
      <span className="glass-inset grid size-8 shrink-0 place-items-center rounded-everyos-sm">
        <Icon className="size-4 text-accent" aria-hidden />
      </span>
      {text}
    </li>
  );
}

/** Offers phones and tablets to add EveryOS to the home screen, where it opens like an app. */
export function InstallAppCard({ dismissible = false }: { dismissible?: boolean }) {
  const { t } = useTranslation();
  const { prompt, installed, dismissed } = useInstallApp();
  const platform = installPlatform(navigator);
  if (!platform || installed || (dismissible && dismissed)) return null;
  return (
    <section
      className="glass flex shrink-0 flex-col gap-3 rounded-everyos-lg p-4 text-sm"
      aria-label={t("installApp.title")}
      data-testid="install-app"
    >
      <div className="flex items-start gap-3">
        <img
          src="/apple-touch-icon.png"
          alt=""
          width={44}
          height={44}
          className="size-11 shrink-0 rounded-everyos-sm"
        />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">{t("installApp.title")}</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-fg-muted">{t("installApp.body")}</p>
        </div>
        {dismissible ? (
          <button
            type="button"
            aria-label={t("common.close")}
            onClick={dismissInstallApp}
            className="-mr-2 -mt-2 grid size-11 shrink-0 place-items-center rounded-everyos-sm text-fg-muted hover:bg-hover/10"
          >
            <X className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {prompt ? (
        <Button onClick={() => void installApp()}>
          <SquarePlus className="size-4" aria-hidden />
          {t("installApp.install")}
        </Button>
      ) : (
        <ol className="flex flex-col gap-2">
          <Step
            icon={platform === "ios" ? Share : EllipsisVertical}
            text={t(platform === "ios" ? "installApp.iosShare" : "installApp.androidMenu")}
          />
          <Step
            icon={SquarePlus}
            text={t(platform === "ios" ? "installApp.iosAdd" : "installApp.androidAdd")}
          />
        </ol>
      )}
      {platform === "ios" ? (
        <p className="text-xs leading-relaxed text-fg-subtle">{t("installApp.signIn")}</p>
      ) : null}
    </section>
  );
}
