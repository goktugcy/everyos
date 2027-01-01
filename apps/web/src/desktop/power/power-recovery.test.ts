import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POWER_DELAY_SECONDS, type PowerActionResult } from "@everyos/shared";
import { watchPowerRecovery } from "./power-recovery.ts";

const initialDelay = POWER_DELAY_SECONDS * 1000;
const scheduled = {
  source: "host",
  action: "reboot",
  at: 2_000_000_000_000,
  bootMarker: "a".repeat(64),
} satisfies PowerActionResult;
const healthy = () =>
  Response.json({ status: "ok", checks: { database: "ok", agent: "connected" } });
const boot = (bootMarker = "b".repeat(64)) => Response.json({ source: "host", bootMarker });

function setup(result: PowerActionResult = scheduled) {
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", request);
  const down = vi.fn();
  const reload = vi.fn();
  const stop = watchPowerRecovery(result, down, reload);
  return { request, down, reload, stop };
}

describe("host power recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("recognizes the next boot on tab resume without observing downtime or relying on the client clock", async () => {
    const { request, down, reload, stop } = setup();
    request
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(boot(scheduled.bootMarker))
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(boot());
    await vi.advanceTimersByTimeAsync(initialDelay);
    expect(reload).not.toHaveBeenCalled();
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(down).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(4);
    stop();
  });

  it("waits through proxy pages, agent startup and a temporary outage on the original boot", async () => {
    const { request, reload, stop } = setup();
    request
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("<html>upstream unavailable</html>"))
      .mockResolvedValueOnce(
        Response.json({ status: "degraded", checks: { database: "ok", agent: "unavailable" } }),
      )
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(boot(scheduled.bootMarker))
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(boot());
    await vi.advanceTimersByTimeAsync(initialDelay + 9_000);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reload).toHaveBeenCalledOnce();
    stop();
  });

  it("aborts a stalled request and retries when the network returns", async () => {
    const { request, down, reload, stop } = setup();
    request
      .mockImplementationOnce(
        (_url, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("timeout")));
          }),
      )
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(boot());
    await vi.advanceTimersByTimeAsync(initialDelay + 5_000);
    expect(down).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reload).toHaveBeenCalledOnce();
    stop();
  });

  it("cancels in-flight reads on unmount and ignores late responses", async () => {
    const { request, down, reload, stop } = setup();
    const pending = Promise.withResolvers<Response>();
    request.mockResolvedValueOnce(healthy()).mockReturnValueOnce(pending.promise);
    await vi.advanceTimersByTimeAsync(initialDelay);
    stop();
    expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    pending.resolve(boot());
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(down).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps polling a powered-off host and reloads when it boots later", async () => {
    const { request, reload, down, stop } = setup({ ...scheduled, action: "shutdown" });
    request
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(boot());
    await vi.advanceTimersByTimeAsync(initialDelay + 9_999);
    expect(down).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(reload).toHaveBeenCalledOnce();
    stop();
  });

  it("uses the host boot time with an older agent when no outage was visible", async () => {
    const { request, reload, stop } = setup({ action: "reboot", at: 10_000, source: "host" });
    request
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(Response.json({ source: "host", bootTime: 1 }))
      .mockResolvedValueOnce(healthy())
      .mockResolvedValueOnce(Response.json({ source: "host", bootTime: 12_000 }));
    await vi.advanceTimersByTimeAsync(initialDelay);
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reload).toHaveBeenCalledOnce();
    stop();
  });
});
