import { z } from "zod";
import { HOUR } from "./storage.ts";
import { readJson } from "./http.ts";

const release = z.object({
  assets: z.array(
    z.object({
      id: z.number().int().positive(),
      name: z.string(),
      download_count: z.number().int().nonnegative(),
    }),
  ),
});
const latestUrl = "https://api.github.com/repos/goktugcy/everyos/releases/latest";

export async function sampleStableDownloads(
  db: D1Database,
  now: number,
  fetchLatest = fetch,
  githubToken?: string,
) {
  const headers = new Headers({
    accept: "application/vnd.github+json",
    "user-agent": "EveryOS diagnostics",
  });
  if (githubToken) headers.set("authorization", `Bearer ${githubToken}`);
  const response = await fetchLatest(latestUrl, {
    headers,
    signal: AbortSignal.timeout(10_000),
    redirect: "manual",
  });
  if (!response.ok) throw new Error(`GitHub release counter returned HTTP ${response.status}`);
  // The latest-release response includes metadata for all SDK and catalog assets.
  const data = await readJson(response, release, 1024 * 1024);
  const asset = data.assets.find(({ name }) => name === "release.json");
  if (!asset) throw new Error("The stable release has no manifest asset");

  await db
    .prepare(
      `INSERT INTO release_download_samples (sampled_hour, asset_id, downloads) VALUES (?, ?, ?)
     ON CONFLICT (sampled_hour) DO NOTHING`,
    )
    .bind(now - (now % HOUR), asset.id, asset.download_count)
    .run();
}

export async function installationEstimates(db: D1Database, now: number) {
  const samples = await db
    .prepare(
      `SELECT sampled_hour AS hour, asset_id AS asset, downloads
       FROM release_download_samples WHERE sampled_hour >= ? ORDER BY sampled_hour`,
    )
    .bind(now - 7 * 24 * HOUR)
    .all<{ hour: number; asset: number; downloads: number }>();

  return samples.results.slice(1).map((sample, index) => {
    const previous = samples.results[index];
    const estimate =
      previous &&
      sample.asset === previous.asset &&
      sample.hour - previous.hour === HOUR &&
      sample.downloads >= previous.downloads
        ? Math.round((sample.downloads - previous.downloads) / 12)
        : null;
    return { hour: sample.hour, estimate };
  });
}
