import {
  POWER_DELAY_SECONDS,
  type HealthResponse,
  type PowerActionResult,
  type RebootStatus,
  type SystemInfo,
} from "@everyos/shared";

type RecoveryState = "down" | "waiting" | "ready";

async function checkHost(
  result: PowerActionResult,
  wentDown: boolean,
  signal: AbortSignal,
): Promise<RecoveryState> {
  const options = { cache: "no-store", signal } as const;
  const response = await fetch("/api/health", options);
  if (!response.ok) return "down";
  // A 200 can be a proxy page or an API still waiting for the agent.
  const health = (await response.json()) as HealthResponse;
  if (
    health.status !== "ok" ||
    health.checks?.agent !== "connected" ||
    health.checks.database !== "ok"
  )
    return "waiting";

  // Older agents lack a marker. If the tab slept through the outage, compare host times only.
  if (!result.bootMarker && wentDown) return "ready";
  const path = result.bootMarker ? "/api/system/power/reboot" : "/api/system/info";
  const status = await fetch(path, options);
  // Return to the normal sign-in or lock screen if the session changed during the restart.
  if ([401, 403, 423].includes(status.status)) return "ready";
  if (!status.ok) return "waiting";
  if (!result.bootMarker) {
    const info = (await status.json()) as SystemInfo;
    return info.source === "host" && info.bootTime >= result.at ? "ready" : "waiting";
  }
  const boot = (await status.json()) as RebootStatus;
  return boot.source === "host" && boot.bootMarker && boot.bootMarker !== result.bootMarker
    ? "ready"
    : "waiting";
}

/** A suspended tab can miss the entire outage, and a half-open connection can outlive it. */
export function watchPowerRecovery(
  result: PowerActionResult,
  onDown: () => void,
  reload: () => void,
): () => void {
  const lifetime = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let wentDown = false;
  let checking = false;
  const refresh = () => void probe();
  const probe = async () => {
    if (checking || lifetime.signal.aborted) return;
    checking = true;
    clearTimeout(timer);
    const attempt = new AbortController();
    const timeout = setTimeout(() => attempt.abort(), 5_000);
    const signal = AbortSignal.any([lifetime.signal, attempt.signal]);
    const state = await checkHost(result, wentDown, signal).catch(() => "down");
    clearTimeout(timeout);
    if (lifetime.signal.aborted) return;
    if (state === "ready" && !signal.aborted) {
      reload();
      return;
    }
    if (state === "down" && !wentDown) {
      wentDown = true;
      onDown();
    }
    checking = false;
    timer = setTimeout(refresh, wentDown && result.action === "shutdown" ? 10_000 : 3_000);
  };
  // The agent's wall clock and the browser's can disagree.
  timer = setTimeout(() => {
    window.addEventListener("online", refresh, { signal: lifetime.signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "visible") void probe();
      },
      { signal: lifetime.signal },
    );
    void probe();
  }, POWER_DELAY_SECONDS * 1000);
  return () => {
    lifetime.abort();
    clearTimeout(timer);
  };
}
