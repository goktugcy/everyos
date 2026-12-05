import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, onSessionLocked, resumeSessionReads, setCsrfToken } from "./api.ts";

const fetchMock = vi.fn<typeof fetch>();
const locked = vi.fn();
const lockedResponse = () =>
  Response.json(
    { error: { code: "SESSION_LOCKED", message: "Session is locked" } },
    { status: 423 },
  );

beforeEach(() => {
  fetchMock.mockReset();
  locked.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  setCsrfToken("current-session");
  onSessionLocked(locked);
});

afterEach(() => {
  onSessionLocked(null);
  setCsrfToken(null);
  vi.unstubAllGlobals();
});

it("resumes a read after unlock without replaying a rejected write", async () => {
  fetchMock.mockImplementation(() => Promise.resolve(lockedResponse()));
  const read = api("/files/list");
  await expect(api("/files/mkdir", { method: "POST" })).rejects.toMatchObject({
    code: "SESSION_LOCKED",
  });
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(locked).toHaveBeenCalledTimes(2);

  fetchMock.mockResolvedValueOnce(Response.json({ entries: [] }));
  resumeSessionReads();
  await expect(read).resolves.toEqual({ entries: [] });
  expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
    "/api/files/list",
    "/api/files/mkdir",
    "/api/files/list",
  ]);
});

it("ignores a stale lock response after unlock and recovers the read", async () => {
  const first = Promise.withResolvers<Response>();
  fetchMock.mockReturnValueOnce(first.promise).mockResolvedValueOnce(Response.json({ ok: true }));
  const read = api("/system/info");

  resumeSessionReads();
  first.resolve(lockedResponse());
  await expect(read).resolves.toEqual({ ok: true });
  expect(locked).not.toHaveBeenCalled();
});

it("does not resume an aborted read or send it under a different session", async () => {
  fetchMock.mockImplementation(() => Promise.resolve(lockedResponse()));
  const controller = new AbortController();
  const aborted = expect(api("/files/list", { signal: controller.signal })).rejects.toMatchObject({
    name: "AbortError",
  });
  const replaced = expect(api("/system/info")).rejects.toMatchObject({ code: "SESSION_LOCKED" });
  await vi.waitFor(() => expect(locked).toHaveBeenCalledTimes(2));
  controller.abort();
  setCsrfToken("different-session");
  resumeSessionReads();

  await Promise.all([aborted, replaced]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
