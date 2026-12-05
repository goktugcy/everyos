import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api.ts";
import { useSessionStore } from "../../stores/session-store.ts";

export interface ApiResource<T> {
  data: T | null;
  error: unknown;
  /** True until the first response (success or failure). */
  loading: boolean;
  /** True while a refresh is in flight after data exists (keep the frame, dim it). */
  refreshing: boolean;
  reload: () => void;
}

/**
 * Fetches `path` and refreshes it every `refreshMs` while the tab is
 * visible. Locking pauses requests. Unlocking or changing `path` refetches
 * while keeping the previous data until the new response arrives.
 */
export function useApiResource<T>(
  path: string | null,
  refreshMs: number | null,
  /** Any value; a change refetches immediately (e.g. a Docker change counter). */
  refreshKey?: unknown,
  /** Stop interval requests after a terminal response (visibility/manual reloads still work). */
  continuePolling?: (data: T) => boolean,
): ApiResource<T> {
  const locked = useSessionStore((session) => session.locked);
  const [state, setState] = useState<Omit<ApiResource<T>, "reload">>({
    data: null,
    error: null,
    loading: true,
    refreshing: false,
  });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((value) => value + 1), []);

  useEffect(() => {
    if (path === null || locked) return;
    let controller: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let latest: T | null = null;

    const load = async () => {
      if (document.visibilityState !== "visible" || useSessionStore.getState().locked) return;
      controller?.abort();
      const request = new AbortController();
      controller = request;
      setState((previous) => ({ ...previous, refreshing: previous.data !== null }));
      try {
        const data = await api<T>(path, { signal: request.signal });
        if (!request.signal.aborted) {
          latest = data;
          setState({ data, error: null, loading: false, refreshing: false });
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        if (!request.signal.aborted)
          setState((previous) => ({ ...previous, error, loading: false, refreshing: false }));
      }
    };
    const schedule = () => {
      if (
        refreshMs === null ||
        disposed ||
        (latest !== null && continuePolling && !continuePolling(latest))
      )
        return;
      timer = setTimeout(() => void load().finally(schedule), refreshMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void load();
    };

    void load().finally(schedule);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      controller?.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [path, refreshMs, generation, refreshKey, continuePolling, locked]);

  return { ...state, reload };
}
