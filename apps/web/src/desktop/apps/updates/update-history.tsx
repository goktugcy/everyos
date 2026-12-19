import type { UpdateJobView, UpdatePackageChange } from "@everyos/shared";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock3,
  Loader2,
  Package,
  PackageMinus,
  PackagePlus,
  ScrollText,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../../components/ui/button.tsx";
import { useApiResource } from "../../../features/system/use-api-resource.ts";
import { updateJobError } from "../../../features/updates/job-error.ts";
import { cn } from "../../../lib/cn.ts";
import { formatDateTime } from "../../../lib/format.ts";
import { LoadingBlock, ResourceError } from "../system/parts.tsx";

const summaryClass =
  "flex cursor-pointer list-none items-center rounded-everyos-sm outline-none hover:bg-hover/8 active:bg-hover/12 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent [&::-webkit-details-marker]:hidden";
const chevronClass = "ms-auto size-4 shrink-0 text-fg-muted motion-safe:transition-transform";
const groups = [
  { kind: "upgraded", icon: ArrowDownToLine, tone: "bg-accent/10 text-accent" },
  { kind: "removed", icon: PackageMinus, tone: "bg-warning/10 text-warning" },
  { kind: "installed", icon: PackagePlus, tone: "bg-success/10 text-success" },
] as const;
const statusIcons = {
  running: { icon: Loader2, tone: "text-accent motion-safe:animate-spin" },
  succeeded: { icon: CircleCheck, tone: "text-success" },
  failed: { icon: AlertTriangle, tone: "text-danger" },
  interrupted: { icon: Clock3, tone: "text-warning" },
};

function PackageNotes({ path }: { path: string }) {
  const { t } = useTranslation();
  const result = useApiResource<{ notes: string | null }>(`${path}/notes`, null);
  return (
    <div className="space-y-2 px-3 pb-3 pt-1 sm:ps-12">
      <h4 className="text-xs font-semibold text-fg">{t("updates.history.notes")}</h4>
      <ResourceError error={result.error} />
      {result.error ? (
        <Button variant="secondary" size="sm" onClick={result.reload}>
          {t("common.retry")}
        </Button>
      ) : null}
      {result.loading ? (
        <p role="status" className="text-sm text-fg-muted">
          {t("common.loading")}
        </p>
      ) : result.data ? (
        result.data.notes ? (
          <p
            dir="auto"
            className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-muted"
          >
            {result.data.notes}
          </p>
        ) : (
          <p className="text-sm text-fg-muted">{t("updates.history.noNotes")}</p>
        )
      ) : null}
    </div>
  );
}

function PackageIcon({ path }: { path: string }) {
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  return (
    <span className="relative grid size-8 shrink-0 place-items-center rounded-everyos-sm bg-hover/8 text-fg-muted">
      {loaded ? null : <Package className="size-4" aria-hidden />}
      {missing ? null : (
        <img
          src={`/api${path}/icon`}
          alt=""
          width={24}
          height={24}
          loading="lazy"
          decoding="async"
          className={cn("absolute size-6 object-contain", !loaded && "opacity-0")}
          onLoad={() => setLoaded(true)}
          onError={() => setMissing(true)}
        />
      )}
    </span>
  );
}

function PackageRow({ change, path }: { change: UpdatePackageChange; path: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = (
    <>
      <PackageIcon path={path} />
      <span className="min-w-0 space-y-0.5">
        <span className="block break-all text-sm font-medium">{change.name || change.id}</span>
        {change.name && change.name !== change.id ? (
          <span className="block break-all text-xs text-fg-muted">{change.id}</span>
        ) : null}
        {change.before || change.after ? (
          <span
            className="flex flex-wrap items-center gap-x-1.5 break-all font-mono text-xs text-fg-muted"
            aria-label={
              change.before && change.after
                ? t("updates.history.versionChange", { before: change.before, after: change.after })
                : undefined
            }
          >
            {change.before ? <span>{change.before}</span> : null}
            {change.before && change.after ? (
              <ArrowRight className="size-3 shrink-0" aria-hidden />
            ) : null}
            {change.after ? <span className="text-fg">{change.after}</span> : null}
          </span>
        ) : null}
      </span>
    </>
  );
  if (!change.after || change.kind === "removed")
    return <div className="flex min-h-12 items-center gap-2.5 px-2 py-1.5">{label}</div>;
  return (
    <details className="group/package" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={cn(summaryClass, "min-h-12 gap-2.5 px-2 py-1.5")}>
        {label}
        <ChevronDown className={cn(chevronClass, "group-open/package:rotate-180")} aria-hidden />
      </summary>
      {open ? <PackageNotes path={path} /> : null}
    </details>
  );
}

function HistoryRow({ job }: { job: UpdateJobView }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const { icon: StatusIcon, tone } = statusIcons[job.status];
  const manager = job.manager ?? (job.action === "upgrade" ? "apt" : null);
  const source = manager ? t(`updates.software.manager.${manager}`) : null;
  const title =
    job.status === "succeeded" && job.action === "upgrade" && job.upgraded === null
      ? t("updates.history.upgradeCompleted")
      : t(`updates.job.${job.action}.${job.status}`, { count: job.upgraded ?? 0 });
  const detailsId = `update-details-${job.id}`;
  const timestamp = formatDateTime(job.startedAt, i18n.language);
  return (
    <>
      <tr
        className={cn(
          "relative hover:bg-hover/6 active:bg-hover/10 [&>*]:border-b [&>*]:border-line",
          open && "bg-accent/8",
        )}
      >
        <th scope="row" className="p-0 text-left font-normal">
          <button
            type="button"
            data-testid="update-history-job"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            onClick={() => setOpen((value) => !value)}
            className="flex min-h-11 w-full cursor-pointer items-center gap-2 py-2 ps-3 text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
          >
            <ChevronRight
              className={cn(
                "size-4 shrink-0 text-fg-muted motion-safe:transition-transform",
                open && "rotate-90 text-accent",
              )}
              aria-hidden
            />
            <StatusIcon className={cn("size-4 shrink-0", tone)} aria-hidden />
            <span className="flex min-w-0 flex-col gap-y-0.5 @2xl:flex-row @2xl:flex-wrap @2xl:items-center @2xl:gap-x-2">
              <span className="break-words text-sm font-medium">{title}</span>
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-fg-muted empty:hidden">
                {source ? <span className="@2xl:hidden">{source}</span> : null}
                {job.username ? (
                  <span className="break-all @2xl:hidden">{job.username}</span>
                ) : null}
                {job.source === "simulated" ? (
                  <span
                    className="text-warning @2xl:rounded @2xl:bg-warning/10 @2xl:px-1.5 @2xl:py-0.5"
                    data-testid="simulated-badge"
                  >
                    {t("system.sourceSimulated")}
                  </span>
                ) : null}
              </span>
            </span>
            <span className="sr-only">{timestamp}</span>
          </button>
        </th>
        <td className="hidden px-3 text-xs text-fg-muted @2xl:table-cell">{source ?? "—"}</td>
        <td className="hidden break-all px-3 text-xs text-fg-muted @2xl:table-cell">
          {job.username ?? "—"}
        </td>
        <td className="px-3 text-right text-xs tabular-nums text-fg-muted">
          <time dateTime={new Date(job.startedAt).toISOString()} title={timestamp}>
            <span className="hidden @2xl:inline">{timestamp}</span>
            <span className="flex flex-col gap-0.5 @2xl:hidden">
              <span>{formatDateTime(job.startedAt, i18n.language, { dateStyle: "short" })}</span>
              <span>{formatDateTime(job.startedAt, i18n.language, { timeStyle: "short" })}</span>
            </span>
          </time>
        </td>
      </tr>
      {open ? (
        <tr id={detailsId}>
          <td colSpan={4} className="max-w-0 border-b border-line p-0">
            <JobDetails job={job} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function JobDetails({ job }: { job: UpdateJobView }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState<Partial<Record<UpdatePackageChange["kind"], boolean>>>(
    {},
  );
  const counts = job.packageChanges?.reduce(
    (total, change) => {
      total[change.kind]++;
      return total;
    },
    { upgraded: 0, removed: 0, installed: 0 },
  );
  const legacyPackages = !job.packageChanges?.length && job.packages?.length ? job.packages : null;
  const missingCount =
    job.upgraded !== null && job.upgraded > (counts?.upgraded ?? 0) + (counts?.removed ?? 0);

  return (
    <div className="divide-y divide-line bg-black/5 px-3 py-1 @2xl:ps-10">
      {job.error ? (
        <p role="alert" className="p-2 text-sm text-danger">
          {updateJobError(t, job.error)}
        </p>
      ) : null}
      {job.purge && job.status === "succeeded" ? (
        <p className="p-2 text-xs text-fg-muted">{t("updates.history.purged")}</p>
      ) : null}
      {groups.map(({ kind, icon: Icon, tone: groupTone }) => {
        const count = counts?.[kind];
        if (!count) return null;
        return (
          <details
            key={kind}
            className="group/changes"
            onToggle={(event) => {
              const visible = event.currentTarget.open;
              setExpanded((current) => ({ ...current, [kind]: visible }));
            }}
          >
            <summary
              className={cn(summaryClass, "min-h-11 gap-2 px-2.5 py-1.5 text-sm font-medium")}
            >
              <span
                className={cn(
                  "grid size-7 shrink-0 place-items-center rounded-everyos-sm",
                  groupTone,
                )}
              >
                <Icon className="size-4" aria-hidden />
              </span>
              {t(`updates.history.${kind}`)}
              <span className="rounded-full bg-hover/10 px-2 py-0.5 text-xs tabular-nums text-fg-muted">
                {new Intl.NumberFormat(i18n.language).format(count)}
              </span>
              <ChevronDown
                className={cn(chevronClass, "group-open/changes:rotate-180")}
                aria-hidden
              />
            </summary>
            {expanded[kind] ? (
              <ul className="divide-y divide-line border-t border-line ps-2 @2xl:ps-6">
                {job.packageChanges?.map((change, index) =>
                  change.kind === kind ? (
                    <li key={change.id}>
                      <PackageRow
                        change={change}
                        path={`/updates/jobs/${job.id}/packages/${index}`}
                      />
                    </li>
                  ) : null,
                )}
              </ul>
            ) : null}
          </details>
        );
      })}
      {legacyPackages ? (
        <details className="group/legacy">
          <summary className={cn(summaryClass, "min-h-11 gap-2 px-2.5 text-sm font-medium")}>
            <Package className="size-4 shrink-0 text-fg-muted" aria-hidden />
            {t("updates.history.requested")}
            <ChevronDown className={cn(chevronClass, "group-open/legacy:rotate-180")} aria-hidden />
          </summary>
          <ul className="divide-y divide-line border-t border-line">
            {legacyPackages.map((name) => (
              <li className="break-all px-3 py-2 text-sm" key={name}>
                {name}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {job.status === "succeeded" &&
      job.action !== "refresh" &&
      ((!job.packageChanges?.length && job.upgraded !== 0) || missingCount) ? (
        <p className="p-2 text-xs text-fg-muted">{t("updates.history.incomplete")}</p>
      ) : null}
      {job.output ? (
        <details className="group/output rounded-everyos-sm">
          <summary className={cn(summaryClass, "min-h-11 gap-2 px-2 text-sm text-fg-muted")}>
            <ScrollText className="size-4 shrink-0" aria-hidden />
            <span className="group-open/output:hidden">{t("updates.job.showOutput")}</span>
            <span className="hidden group-open/output:inline">{t("updates.job.hideOutput")}</span>
            <ChevronDown className={cn(chevronClass, "group-open/output:rotate-180")} aria-hidden />
          </summary>
          <pre
            tabIndex={0}
            className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-everyos-sm bg-black/40 p-3 font-mono text-xs leading-relaxed text-slate-200"
          >
            {job.output}
          </pre>
        </details>
      ) : null}
    </div>
  );
}

export function UpdateHistory({ revision, refresh }: { revision: number; refresh: boolean }) {
  const { t } = useTranslation();
  const history = useApiResource<{ jobs: UpdateJobView[] }>(
    "/updates/jobs",
    refresh ? 2000 : null,
    revision,
  );
  return (
    <div className="@container w-full">
      <ResourceError error={history.error} />
      {history.error ? (
        <Button variant="secondary" size="sm" onClick={history.reload}>
          {t("common.retry")}
        </Button>
      ) : null}
      {history.loading ? <LoadingBlock /> : null}
      {history.data?.jobs.length === 0 ? (
        <div className="flex items-center gap-3 p-4 text-sm text-fg-muted">
          <Clock3 className="size-5 shrink-0" aria-hidden />
          {t("updates.noHistory")}
        </div>
      ) : null}
      {history.data?.jobs.length ? (
        <table
          aria-label={t("updates.tabs.history")}
          className="w-full border-separate border-spacing-0 text-left text-sm [overflow-wrap:anywhere] @2xl:table-fixed"
          data-testid="update-history"
        >
          <thead className="sticky top-0 z-10 bg-[rgb(var(--everyos-surface)/0.97)] text-xs text-fg-muted">
            <tr className="[&>th]:border-b [&>th]:border-line [&>th]:px-3 [&>th]:py-2 [&>th]:font-semibold">
              <th scope="col">{t("audit.action")}</th>
              <th scope="col" className="hidden w-24 @2xl:table-cell">
                {t("updates.columns.source")}
              </th>
              <th scope="col" className="hidden w-28 @2xl:table-cell">
                {t("audit.actor")}
              </th>
              <th scope="col" className="w-24 text-right @2xl:w-44">
                {t("audit.time")}
              </th>
            </tr>
          </thead>
          <tbody>
            {history.data.jobs.map((job) => (
              <HistoryRow key={job.id} job={job} />
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
