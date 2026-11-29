import type {
  DiskUtilityAction,
  DiskUtilityJob,
  DiskUtilityRequest,
  DiskUtilitySnapshot,
  UtilityDevice,
  UtilityFilesystem,
} from "@everyos/app-sdk";
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  LoadingState,
  Select,
  TextField,
  errorMessage,
  formatBytes,
  useApp,
  useI18n,
  useT,
  type Translate,
} from "@everyos/app-ui";
import { HardDrive, RefreshCw, ShieldCheck, Usb } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const MIB = 1024 ** 2;
export function freeRanges(device: UtilityDevice, devices: UtilityDevice[]) {
  const children = devices
    .filter((n) => n.parentId === device.id)
    .sort((a, b) => a.startBytes - b.startBytes);
  const ranges: Array<{ start: number; size: number }> = [];
  let end = MIB;
  for (const part of children) {
    if (part.startBytes - end >= MIB) ranges.push({ start: end, size: part.startBytes - end });
    end = Math.max(end, part.startBytes + part.sizeBytes);
  }
  if (device.sizeBytes - MIB - end >= MIB)
    ranges.push({ start: end, size: device.sizeBytes - MIB - end });
  return ranges;
}
function utilityError(t: Translate, error: unknown) {
  const value = error as { details?: { reason?: string }; code?: string; message?: string } | null;
  const code =
    typeof error === "string" ? error : (value?.details?.reason ?? value?.message ?? value?.code);
  if (code) {
    const translated = t(`utility.error.${code}`);
    if (translated !== `utility.error.${code}`) return translated;
  }
  return typeof error === "string" ? error : errorMessage(t, error);
}

export function DiskUtilityPane({ canRead, canManage }: { canRead: boolean; canManage: boolean }) {
  const app = useApp();
  const t = useT();
  const i18n = useI18n();
  const bytes = (n: number) => formatBytes(n, i18n.tag);
  const [snapshot, setSnapshot] = useState<DiskUtilitySnapshot | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [inventoryError, setInventoryError] = useState<unknown>(null);
  const refreshSequence = useRef(0);
  const [selected, setSelected] = useState("");
  const [action, setAction] = useState<DiskUtilityAction | "">("");
  const [filesystem, setFilesystem] = useState<UtilityFilesystem>("ext4");
  const [label, setLabel] = useState("");
  const [start, setStart] = useState("1");
  const [size, setSize] = useState("1024");
  const [table, setTable] = useState<"gpt" | "dos">("gpt");
  const [persistent, setPersistent] = useState(false);
  const [source, setSource] = useState("");
  const [image, setImage] = useState("");
  const [imageName, setImageName] = useState("");
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<DiskUtilityJob | null>(null);
  const refresh = useCallback(
    async (targetId?: string) => {
      if (!canRead) return;
      const sequence = ++refreshSequence.current;
      try {
        const next = await app.host.call("disk.utility.inspect", targetId ? { targetId } : {});
        if (sequence !== refreshSequence.current) return;
        setSnapshot((previous) => ({
          ...next,
          devices: next.devices.map((node) => ({
            ...node,
            health:
              node.health ?? previous?.devices.find((old) => old.id === node.id)?.health ?? null,
          })),
        }));
        setSelected(
          (current) =>
            current ||
            (next.devices.find((d) => d.kind === "disk" && !d.protected) ?? next.devices[0])?.id ||
            "",
        );
        setInventoryError(null);
      } catch (caught) {
        if (sequence === refreshSequence.current) setInventoryError(caught);
      }
    },
    [app, canRead],
  );
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 10_000);
    return () => {
      clearInterval(timer);
      refreshSequence.current++;
    };
  }, [refresh]);
  useEffect(() => {
    if (!canManage) {
      setJob(null);
      return;
    }
    const id =
      job?.state === "running" ? job.id : snapshot?.jobs.findLast((j) => j.state === "running")?.id;
    if (!id) return;
    let disposed = false;
    let inFlight = false;
    const poll = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await app.host.call("disk.utility.job", { id });
        if (disposed) return;
        setJob(next);
        if (next.state !== "running") void refresh();
      } catch (caught) {
        if (!disposed) setError(caught);
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, [app, canManage, job?.id, job?.state, snapshot?.jobs, refresh]);
  const devices = snapshot?.devices ?? [];
  const target = selected
    ? (devices.find((d) => d.id === selected) ?? null)
    : (devices.find((d) => d.kind === "disk" && !d.protected) ?? devices[0] ?? null);
  const roots = devices.filter((d) => d.kind === "disk");
  const parent = target?.parentId ? devices.find((d) => d.id === target.parentId) : target;
  const familyMounts = devices
    .filter((d) => d.id === parent?.id || d.parentId === parent?.id)
    .flatMap((d) => d.mountpoints);
  const writableMount =
    target &&
    target.mountpoints.length > 0 &&
    (!target.managed || (target.readOnly && !target.writeProtected));
  const sources = target
    ? devices.filter(
        (d) =>
          d.kind === target.kind &&
          (d.parentId ?? d.id) !== (target.parentId ?? target.id) &&
          d.id !== target.id &&
          d.sizeBytes <= target.sizeBytes &&
          (d.kind !== "disk" ||
            d.table !== "gpt" ||
            d.sizeBytes === target.sizeBytes ||
            snapshot?.dependencies.some(
              (dependency) => dependency.id === "gpt" && dependency.available,
            )) &&
          d.actions.includes("image-create"),
      )
    : [];
  const images = target
    ? (snapshot?.images ?? []).filter(
        (i) =>
          i.kind === target.kind &&
          i.sizeBytes <= target.sizeBytes &&
          (i.kind !== "disk" ||
            i.table !== "gpt" ||
            i.sizeBytes === target.sizeBytes ||
            snapshot?.dependencies.some(
              (dependency) => dependency.id === "gpt" && dependency.available,
            )),
      )
    : [];
  const actions =
    target?.actions.filter(
      (a) =>
        (a !== "clone" || sources.length > 0) &&
        (a !== "image-restore" || images.length > 0) &&
        (a !== "partition-create" || freeRanges(target, devices).length > 0),
    ) ?? [];
  const operation = actions.includes(action as DiskUtilityAction)
    ? (action as DiskUtilityAction)
    : (actions.find((a) => a === "benchmark") ?? actions[0] ?? "");
  const running =
    job?.state === "running" || Boolean(snapshot?.jobs.some((j) => j.state === "running"));
  const select = (node: UtilityDevice) => {
    setSelected(node.id);
    setAction("");
    setLabel(node.label ?? "");
    setSize(String(Math.floor(node.sizeBytes / MIB)));
    setStart("1");
    setFilesystem(node.formats[0] ?? "ext4");
  };
  const execute = async (request: DiskUtilityRequest) => {
    setBusy(true);
    setError(null);
    try {
      const plan = await app.host.call("disk.utility.plan", request);
      setJob(await app.host.call("disk.utility.start", { id: plan.id }));
      void refresh();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    if (!target || !operation) return;
    const request: DiskUtilityRequest = { action: operation, targetId: target.id };
    if (operation === "format") {
      request.filesystem = target.formats.includes(filesystem) ? filesystem : target.formats[0]!;
      request.label = label;
    }
    if (operation === "label") request.label = label;
    if (operation === "table") request.table = table;
    if (operation === "partition-create") request.startBytes = Math.round(Number(start) * MIB);
    if (operation === "partition-create" || operation === "partition-resize")
      request.sizeBytes = Math.round(Number(size) * MIB);
    if (operation === "mount") request.persistent = persistent;
    if (operation === "clone")
      request.sourceId = sources.find((d) => d.id === source)?.id ?? sources[0]!.id;
    if (operation === "image-restore")
      request.imageId = images.find((i) => i.id === image)?.id ?? images[0]!.id;
    if (operation === "image-create") request.imageName = imageName;
    void execute(request);
  };
  if (!canRead) return <p role="status">{t("disk.metricsPermission")}</p>;
  return (
    <section className="utility" aria-label={t("utility.devices")}>
      <header className="utility-heading">
        <h2>{t("utility.devices")}</h2>
        <Button
          icon={<RefreshCw size={16} aria-hidden />}
          onClick={() => void refresh()}
          disabled={busy}
        >
          {t("utility.refresh")}
        </Button>
      </header>
      {error ? <p role="alert">{utilityError(t, error)}</p> : null}
      {inventoryError ? <p role="alert">{utilityError(t, inventoryError)}</p> : null}
      {!snapshot && !error && !inventoryError ? <LoadingState /> : null}
      {snapshot?.reason ? (
        <p role="status" className="disk-warning">
          {t(`utility.reasons.${snapshot.reason}`)} · {snapshot.architecture}
        </p>
      ) : null}
      {!canManage ? <p className="disk-hint">{t("utility.permission")}</p> : null}
      {snapshot && !devices.length ? (
        <EmptyState title={t("utility.noDevices")} icon={<HardDrive />} />
      ) : null}
      <div className="utility-layout">
        <div className="utility-disks">
          {roots.map((disk) => {
            const partitions = devices.filter((n) => n.parentId === disk.id);
            const ranges = freeRanges(disk, devices);
            return (
              <article
                className="disk-panel utility-device"
                key={disk.id}
                data-testid="utility-disk"
              >
                <button
                  className="utility-disk-heading"
                  type="button"
                  onClick={() => select(disk)}
                  aria-pressed={target?.id === disk.id}
                >
                  {disk.transport === "usb" ? <Usb aria-hidden /> : <HardDrive aria-hidden />}
                  <span>
                    <strong>{disk.model ?? disk.path}</strong>
                    <small>
                      {disk.path} · {bytes(disk.sizeBytes)} ·{" "}
                      {disk.table ? t(`utility.tableNames.${disk.table}`) : t("utility.none")}
                    </small>
                  </span>
                  {disk.protected ? <ShieldCheck aria-label={t("utility.protected")} /> : null}
                </button>
                <div
                  className="utility-graph"
                  role="group"
                  aria-label={`${disk.path} ${t("utility.devices")}`}
                >
                  {partitions.map((part, index) => (
                    <button
                      type="button"
                      key={part.id}
                      className="utility-partition"
                      data-selected={target?.id === part.id}
                      style={{
                        left: `${(part.startBytes / disk.sizeBytes) * 100}%`,
                        width: `${(part.sizeBytes / disk.sizeBytes) * 100}%`,
                        backgroundColor: `var(--utility-part-${index % 4})`,
                      }}
                      onClick={() => select(part)}
                      title={`${part.path} · ${part.fsType ?? t("utility.none")} · ${bytes(part.sizeBytes)}`}
                      aria-label={`${part.path} ${bytes(part.sizeBytes)}`}
                    >
                      <span>{part.label ?? part.name}</span>
                    </button>
                  ))}
                  {!partitions.length ? (
                    <button type="button" className="utility-whole" onClick={() => select(disk)}>
                      {disk.fsType ?? t("utility.wholeDisk")}
                    </button>
                  ) : null}
                </div>
                <ul className="utility-partition-list">
                  {partitions.map((part) => (
                    <li key={part.id}>
                      <button
                        type="button"
                        onClick={() => select(part)}
                        aria-pressed={target?.id === part.id}
                      >
                        <span>
                          {part.path} · {part.label ?? part.fsType ?? t("utility.none")}
                        </span>
                        <span>{bytes(part.sizeBytes)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {canManage && disk.actions.includes("partition-create") ? (
                  <div className="utility-gaps">
                    {ranges.map((range) => (
                      <Button
                        key={range.start}
                        size="sm"
                        onClick={() => {
                          select(disk);
                          setAction("partition-create");
                          setStart(String(Math.ceil(range.start / MIB)));
                          setSize(String(Math.floor(range.size / MIB)));
                        }}
                      >
                        {t("utility.free")} · {bytes(range.size)}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
        {target ? (
          <section className="disk-panel utility-inspector" aria-label={t("utility.target")}>
            <h2>{target.path}</h2>
            <div className="disk-meta">
              {target.protected ? <Badge tone="warning">{t("utility.protected")}</Badge> : null}
              {target.writeProtected ? (
                <Badge tone="warning">{t("utility.writeProtected")}</Badge>
              ) : target.readOnly ? (
                <Badge>{t("utility.readOnly")}</Badge>
              ) : null}
              {target.busy ? <Badge tone="warning">{t("utility.busy")}</Badge> : null}
            </div>
            {target.writeProtected ? (
              <p className="disk-hint">{t("utility.writeProtectedHint")}</p>
            ) : null}
            {target.limitations.map((limitation) => (
              <p key={limitation} role="status" className="disk-warning">
                {t(`utility.limitations.${limitation}`)}
              </p>
            ))}
            <dl className="disk-mount-meta utility-properties">
              {[
                [t("utility.capacity"), bytes(target.sizeBytes)],
                [t("utility.filesystem"), target.fsType ?? t("utility.none")],
                [t("utility.label"), target.label ?? t("utility.none")],
                [t("utility.serial"), target.serial ?? t("utility.unknown")],
                [
                  t("utility.table"),
                  target.table ? t(`utility.tableNames.${target.table}`) : t("utility.none"),
                ],
                [t("utility.device"), target.mountpoints.join(", ") || t("utility.offline")],
              ].map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            {canManage && actions.length ? (
              <form
                className="utility-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                <Select
                  label={t("utility.actions")}
                  value={operation}
                  onChange={(v) => setAction(v)}
                  options={actions.map((a) => ({
                    value: a,
                    label:
                      a === "mount" && writableMount
                        ? t("utility.mountWritable")
                        : a === "unmount" && !target.managed
                          ? t("utility.unmountExternal")
                          : t(`utility.operation.${a}`),
                  }))}
                />
                {operation === "format" && familyMounts.length ? (
                  <p className="disk-warning">
                    {t("utility.formatMounted", { mounts: familyMounts.join(", ") })}
                  </p>
                ) : null}
                {operation === "mount" && writableMount ? (
                  <p className="disk-hint">{t("utility.writableHint")}</p>
                ) : null}
                {operation === "format" ? (
                  <Select
                    label={t("utility.filesystem")}
                    value={target.formats.includes(filesystem) ? filesystem : target.formats[0]!}
                    onChange={(v) => setFilesystem(v)}
                    options={target.formats.map((f) => ({
                      value: f,
                      label: t(`utility.formatNames.${f}`),
                    }))}
                  />
                ) : null}
                {operation === "format" || operation === "label" ? (
                  <TextField
                    label={t("utility.label")}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={255}
                  />
                ) : null}
                {operation === "table" ? (
                  <Select
                    label={t("utility.table")}
                    value={table}
                    onChange={(v) => setTable(v)}
                    options={[
                      { value: "gpt", label: t("utility.tableNames.gpt") },
                      { value: "dos", label: t("utility.tableNames.dos") },
                    ]}
                  />
                ) : null}
                {operation === "partition-create" ? (
                  <TextField
                    label={t("utility.startMiB")}
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={start}
                    onChange={(e) => setStart(e.target.value)}
                  />
                ) : null}
                {operation === "partition-create" || operation === "partition-resize" ? (
                  <TextField
                    label={t("utility.sizeMiB")}
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                  />
                ) : null}
                {operation === "mount" ? (
                  <Checkbox
                    label={t("utility.persistent")}
                    checked={persistent}
                    onChange={setPersistent}
                  />
                ) : null}
                {operation === "clone" ? (
                  <Select
                    label={t("utility.source")}
                    value={sources.find((d) => d.id === source)?.id ?? sources[0]!.id}
                    onChange={setSource}
                    options={sources.map((d) => ({
                      value: d.id,
                      label: `${d.path} · ${d.model ?? d.label ?? ""} · ${bytes(d.sizeBytes)}`,
                    }))}
                  />
                ) : null}
                {operation === "image-restore" ? (
                  <Select
                    label={t("utility.image")}
                    value={images.find((i) => i.id === image)?.id ?? images[0]!.id}
                    onChange={setImage}
                    options={images.map((i) => ({
                      value: i.id,
                      label: `${i.name} · ${bytes(i.sizeBytes)}`,
                    }))}
                  />
                ) : null}
                {operation === "image-create" ? (
                  <TextField
                    label={t("utility.imageName")}
                    value={imageName}
                    required
                    maxLength={80}
                    onChange={(e) => setImageName(e.target.value)}
                  />
                ) : null}
                {operation === "benchmark" ? (
                  <p className="disk-hint">{t("utility.cache")}</p>
                ) : null}
                {operation === "image-create" || operation === "image-restore" ? (
                  <p className="disk-hint">{t("utility.vault")}</p>
                ) : null}
                <Button type="submit" variant="primary" disabled={busy || running}>
                  {t("utility.execute")}
                </Button>
              </form>
            ) : canManage ? (
              <p className="disk-hint">{t("utility.noActions")}</p>
            ) : null}
            {parent ? (
              <section className="utility-health">
                <h3>{t("utility.health")}</h3>
                <Button onClick={() => void refresh(parent.id)} disabled={busy}>
                  {t("utility.healthRefresh")}
                </Button>
                {parent.health ? (
                  parent.health.available ? (
                    <dl className="disk-mount-meta">
                      <div>
                        <dt>{t("utility.health")}</dt>
                        <dd>
                          {t(
                            parent.health.healthy === true
                              ? "utility.healthy"
                              : parent.health.healthy === false
                                ? "utility.unhealthy"
                                : "utility.unknown",
                          )}
                        </dd>
                      </div>
                      {[
                        [
                          t("utility.temperature"),
                          parent.health.temperatureC === null
                            ? null
                            : `${i18n.number(parent.health.temperatureC)} °C`,
                        ],
                        [t("utility.hours"), parent.health.powerOnHours],
                        [
                          t("utility.wear"),
                          parent.health.percentageUsed === null
                            ? null
                            : `${i18n.number(parent.health.percentageUsed)}%`,
                        ],
                        [t("utility.mediaErrors"), parent.health.mediaErrors],
                      ].map(([name, value]) => (
                        <div key={name}>
                          <dt>{name}</dt>
                          <dd>{value === null ? t("utility.unknown") : value}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="disk-hint">{t("utility.smartUnavailable")}</p>
                  )
                ) : null}
              </section>
            ) : null}
          </section>
        ) : null}
      </div>
      {job ? (
        <JobView
          job={job}
          onCancel={() => {
            void app.host.call("disk.utility.cancel", { id: job.id }).then(setJob, setError);
          }}
        />
      ) : null}
      {snapshot?.jobs.length ? (
        <section className="disk-panel">
          <h2>{t("utility.jobs")}</h2>
          <ul className="utility-job-list">
            {snapshot.jobs
              .slice(-5)
              .reverse()
              .map((recent) => (
                <li key={recent.id}>
                  <button
                    type="button"
                    onClick={() => {
                      void app.host
                        .call("disk.utility.job", { id: recent.id })
                        .then(setJob, setError);
                    }}
                  >
                    {t(`utility.operation.${recent.action}`)} · {recent.target} ·{" "}
                    {t(`utility.states.${recent.state}`)}
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ) : null}
      {snapshot?.images.length ? (
        <section className="disk-panel">
          <h2>{t("utility.image")}</h2>
          <p className="disk-hint">{t("utility.vault")}</p>
          <ul>
            {snapshot.images.map((saved) => (
              <li key={saved.id}>
                {saved.name} · {bytes(saved.sizeBytes)} · <code>{saved.sha256}</code>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {snapshot ? (
        <details className="disk-panel">
          <summary>{t("utility.dependencies")}</summary>
          <ul className="utility-dependencies">
            {snapshot.dependencies.map((dependency) => (
              <li key={dependency.id}>
                <span>{dependency.package}</span>
                <Badge tone={dependency.available ? "neutral" : "warning"}>
                  {t(dependency.available ? "utility.installed" : "utility.missing")}
                </Badge>
                {!dependency.available && dependency.installable && canManage ? (
                  <Button
                    size="sm"
                    disabled={busy || running}
                    onClick={() =>
                      void execute({
                        action: "install",
                        targetId: "dependencies",
                        dependency: dependency.id,
                      })
                    }
                  >
                    {t("utility.install")}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function JobView({ job, onCancel }: { job: DiskUtilityJob; onCancel: () => void }) {
  const t = useT();
  const i18n = useI18n();
  const bytes = (n: number) => formatBytes(n, i18n.tag);
  return (
    <section className="disk-panel utility-job" aria-live="polite" data-testid="utility-job">
      <div className="utility-heading">
        <h2>
          {t(`utility.operation.${job.action}`)} · {job.target}
        </h2>
        <Badge tone={job.state === "failed" || job.partial ? "warning" : "neutral"}>
          {t(`utility.states.${job.state}`)}
        </Badge>
      </div>
      {job.state === "running" ? (
        <>
          <progress
            max={100}
            {...(job.percent === null ? {} : { value: job.percent })}
            aria-label={t("utility.jobs")}
          />
          <p>
            {job.bytesTotal !== null
              ? t("utility.bytes", { done: bytes(job.bytesDone), total: bytes(job.bytesTotal) })
              : t("utility.progressUnknown")}
          </p>
        </>
      ) : null}
      <p className="disk-hint">
        {job.stage} ·{" "}
        {t("utility.elapsed", {
          seconds: Math.max(0, Math.floor(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000)),
        })}
      </p>
      {job.result.ntfsChkdskRequired === true ? (
        <p role="status" className="disk-warning">
          {t("utility.ntfsChkdsk")}
        </p>
      ) : null}
      {job.error ? <p role="alert">{utilityError(t, job.error)}</p> : null}
      {job.partial && job.state !== "running" ? (
        <p role="alert" className="disk-warning">
          {t("utility.partial")}
        </p>
      ) : null}
      {job.state === "running" && job.cancellable ? (
        <Button onClick={onCancel}>{t("utility.cancel")}</Button>
      ) : null}
      {typeof job.result.sequentialBytesPerSecond === "number" ? (
        <dl className="disk-mount-meta">
          <div>
            <dt>{t("utility.operation.benchmark")}</dt>
            <dd>
              {t("utility.benchmarkResult", {
                rate: bytes(job.result.sequentialBytesPerSecond),
                iops: i18n.number(job.result.randomReadIops as number),
              })}
            </dd>
          </div>
          <p className="disk-hint">{t("utility.cache")}</p>
        </dl>
      ) : null}
      {job.output.length ? (
        <details>
          <summary>{t("utility.details")}</summary>
          <pre>{job.output.join("\n")}</pre>
        </details>
      ) : null}
    </section>
  );
}
