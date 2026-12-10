import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { silentLogger } from "@everyos/logger";
import { SecretBox } from "@everyos/security";
import { expect, it, vi } from "vitest";
import { DiagnosticsService } from "./service.ts";

it("keeps consent off by default, scrubs errors, and retries the exact submission", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "everyos-diagnostics-test-"));
  const fetcher = vi.fn<typeof fetch>();
  const service = new DiagnosticsService({
    dataDir,
    secrets: new SecretBox(Buffer.alloc(32, 4)),
    logger: silentLogger,
    now: () => 1796911200000,
    fetcher,
  });
  try {
    service.recordUnexpected(new Error("not eligible"));
    await service.flush();
    expect(fetcher).not.toHaveBeenCalled();
    expect(service.setConsent(true, "owner")).toBe(true);
    expect(service.setConsent(false, "other-admin", true)).toBe(false);
    const issue = new Error("/home/alice/folder 192.168.0.10 TOKEN=secret");
    issue.stack = "Error: private value\n   at run (/var/lib/everyos/api/server.mjs:23:14)";
    service.recordUnexpected(issue);
    service.recordUnexpected(issue);
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await service.flush();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await service.flush();
    const previous = fetcher.mock.calls[0]?.[1]?.body;
    expect(fetcher.mock.calls[1]?.[1]?.body).toEqual(previous);
    expect(previous).toContain('"count":2');
    expect(previous).toContain("api.mjs:23:14");
    expect(previous).not.toMatch(/alice|secret|192\.168|private value/);
    expect(service.settings(true).reports[0]?.payload).toEqual(previous);
    expect(service.settings(false).reports).toEqual([]);
    expect(service.settings(false).installation).toBeNull();
    service.recordUnexpected(issue);
    service.setConsent(false, "owner");
    service.setConsent(true, "owner");
    await service.flush();
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    service.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

it("requires the matching feedback preview and rotates identity only after confirmed deletion", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "everyos-diagnostics-test-"));
  const fetcher = vi.fn<typeof fetch>();
  const service = new DiagnosticsService({
    dataDir,
    secrets: new SecretBox(Buffer.alloc(32, 8)),
    logger: silentLogger,
    now: Date.now,
    fetcher,
  });
  try {
    const preview = service.previewFeedback(
      { category: "suggestion", text: "Show job progress", includeCodes: false },
      "owner",
    );
    await expect(service.sendFeedback(preview.id, "other")).rejects.toThrow("previewed");
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await service.sendFeedback(preview.id, "owner");
    expect(fetcher.mock.calls[0]?.[1]?.body).toEqual(preview.payload);
    expect(service.settings(true).state).toBe("pending");
    const previous = service.settings(true).installation;
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(service.forget()).rejects.toThrow("confirm");
    expect(service.settings(true).installation).toBe(previous);
    fetcher.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await service.forget();
    expect(service.settings(true).installation).toBeNull();
  } finally {
    service.stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
