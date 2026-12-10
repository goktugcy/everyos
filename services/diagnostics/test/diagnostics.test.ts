import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installationEstimates, sampleStableDownloads } from "../src/github-counter.ts";
import { DAY, HOUR, RETENTION, expireData } from "../src/storage.ts";

const secret = "diagnostics-test-secret".repeat(3);
const installation = randomBytes(16).toString("base64url");
const credential = randomBytes(32).toString("base64url");
let miniflare: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

beforeAll(async () => {
  const bundled = await build({
    entryPoints: [join(import.meta.dirname, "../src/index.ts")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2024",
    write: false,
  });
  miniflare = new Miniflare({
    cf: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: "diagnostics-test",
          compatibilityDate: "2026-10-25",
          manifest: {
            mainModule: "index.js",
            modules: { "index.js": { type: "esm", contents: bundled.outputFiles[0]!.text } },
          },
          env: {
            DB: { type: "d1" },
            INTAKE_RATE_LIMIT: {
              type: "rate-limit",
              namespace: "10261",
              simple: { limit: 60, period: 60 },
            },
            DIAGNOSTICS_MODE: { type: "text", value: "full" },
            INSTALLATION_HMAC_KEY: { type: "text", value: secret },
          },
        },
      },
    ],
  });
  db = await miniflare.getD1Database("DB");
  const migration = await readFile(
    join(import.meta.dirname, "../migrations/0001_diagnostics.sql"),
    "utf8",
  );
  await db.exec(migration.replaceAll("\n", " "));
});
afterAll(async () => {
  await miniflare?.dispose();
});

const submit = (path: string, body: unknown, token: string | null = credential) =>
  miniflare.dispatchFetch(`http://diagnostics.test/v1/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });

function report() {
  const hour = Date.now() - (Date.now() % HOUR);
  return {
    schema: 1,
    installation,
    id: randomUUID(),
    version: "0.1.62-beta.1",
    channel: "beta",
    arch: "arm64",
    os: { id: "debian", major: 12 },
    events: [
      {
        kind: "error",
        component: "api",
        operation: "updates.check",
        code: "INTERNAL_ERROR",
        frames: ["api.mjs:23:13"],
        count: 3,
        first: hour,
        last: hour,
      },
    ],
  };
}

describe("diagnostics Worker with D1", () => {
  it("stores sanitized payloads, deduplicates retries, and authenticates deletion", async () => {
    const payload = report();
    expect((await submit("reports", payload, null)).status).toBe(401);
    expect((await submit("reports", { ...payload, hostname: "private" })).status).toBe(400);
    expect((await submit("reports", { ...payload, channel: "stable" })).status).toBe(400);
    expect((await submit("reports", payload)).status).toBe(204);
    expect((await submit("reports", payload)).status).toBe(204);

    const row = await db
      .prepare("SELECT subject, payload FROM submissions WHERE id = ?")
      .bind(payload.id)
      .first<{ subject: string; payload: string }>();
    expect(row?.subject).toMatch(/^[a-f0-9]{64}$/);
    expect(row?.payload).not.toContain(installation);
    expect(row?.payload).not.toContain(credential);

    const forget = { schema: 1, installation };
    expect((await submit("forget", forget, randomBytes(32).toString("base64url"))).status).toBe(
      204,
    );
    expect(
      await db.prepare("SELECT id FROM submissions WHERE id = ?").bind(payload.id).first(),
    ).not.toBeNull();
    expect((await submit("forget", forget)).status).toBe(204);
    expect((await submit("forget", forget)).status).toBe(204);
    expect(
      await db.prepare("SELECT id FROM submissions WHERE id = ?").bind(payload.id).first(),
    ).toBeNull();
    expect((await submit("reports", payload)).status).toBe(410);
  });

  it("rejects oversized bodies and protects the operator dashboard", async () => {
    expect((await submit("feedback", { text: "x".repeat(25_000) })).status).toBe(413);
    const response = await miniflare.dispatchFetch("http://diagnostics.test/admin/", {
      headers: { "Cf-Access-Jwt-Assertion": "invalid" },
    });
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends the GitHub read token only to the canonical release API", async () => {
    const fetchLatest: typeof fetch = (input, init) => {
      expect(input).toBe("https://api.github.com/repos/goktugcy/everyos/releases/latest");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
      expect(init?.redirect).toBe("manual");
      return Promise.resolve(Response.redirect("https://example.com"));
    };
    await expect(sampleStableDownloads(db, Date.now(), fetchLatest, "test-token")).rejects.toThrow(
      "GitHub release counter returned HTTP 302",
    );
  });

  it("estimates only consecutive readings of the same manifest asset and expires old rows", async () => {
    const start = Math.floor(Date.now() / HOUR) * HOUR;
    const sample = (time: number, asset: number, downloads: number) =>
      sampleStableDownloads(db, time, () =>
        Promise.resolve(
          Response.json({
            assets: [{ id: asset, name: "release.json", download_count: downloads }],
          }),
        ),
      );
    await sample(start - RETENTION - DAY, 1, 0);
    await sample(start - 4 * HOUR, 1, 10);
    await sample(start - 3 * HOUR, 1, 34);
    await sample(start - 2 * HOUR, 2, 7);
    await sample(start, 2, 43);

    expect((await installationEstimates(db, start)).map((row) => row.estimate)).toEqual([
      2,
      null,
      null,
    ]);
    await expireData(db, start);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM release_download_samples").first("n")).toBe(
      4,
    );
  });
});
