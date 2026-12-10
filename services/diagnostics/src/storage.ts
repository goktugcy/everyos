import { HTTPException } from "hono/http-exception";

export const DAY = 86_400_000;
export const HOUR = 3_600_000;
export const RETENTION = 90 * DAY;

export async function installationSubject(request: Request, installation: string, secret: string) {
  const credential = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!credential) throw new HTTPException(401);
  return hmacSubject(`installation:${installation}:${credential}`, secret);
}

export function rateLimitSubject(address: string, secret: string) {
  return hmacSubject(`rate-limit:${address}`, secret);
}

async function hmacSubject(input: string, secret: string) {
  if (secret.length < 43) throw new HTTPException(503);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(`everyos-diagnostics-v1:${input}`),
  );
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export async function storeSubmission(
  db: D1Database,
  kind: "report" | "feedback",
  subject: string,
  data: { installation: string; id: string },
  now: number,
) {
  const { installation: _, id, ...payload } = data;
  const dailyLimit = kind === "report" ? 24 : 6;
  const date = now - (now % DAY);
  // The conditional insert applies the quota and deletion checks atomically even across locations.
  const [, status] = await db.batch<{ stored: number; forgotten: number }>([
    db
      .prepare(
        `INSERT INTO submissions (subject, id, kind, received_at, payload)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE NOT EXISTS (SELECT 1 FROM forgotten_installations WHERE subject = ?1)
         AND (SELECT COUNT(*) FROM submissions WHERE subject = ?1 AND kind = ?3 AND received_at >= ?6) < ?7
       ON CONFLICT (subject, id) DO NOTHING`,
      )
      .bind(subject, id, kind, now, JSON.stringify(payload), date, dailyLimit),
    db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM submissions WHERE subject = ?1 AND id = ?2 AND kind = ?3) AS stored,
              EXISTS (SELECT 1 FROM forgotten_installations WHERE subject = ?1) AS forgotten`,
      )
      .bind(subject, id, kind),
  ]);
  const result = status?.results[0];
  if (!result) throw new HTTPException(503);
  if (result.forgotten) throw new HTTPException(410);
  if (!result.stored) throw new HTTPException(429);
}

export async function forgetInstallation(db: D1Database, subject: string, now: number) {
  await db.batch([
    db
      .prepare(
        "INSERT OR IGNORE INTO forgotten_installations (subject, forgotten_at) VALUES (?, ?)",
      )
      .bind(subject, now),
    db.prepare("DELETE FROM submissions WHERE subject = ?").bind(subject),
  ]);
}

export async function expireData(db: D1Database, now: number) {
  const cutoff = now - RETENTION;
  await db.batch([
    db.prepare("DELETE FROM submissions WHERE received_at <= ?").bind(cutoff),
    db.prepare("DELETE FROM forgotten_installations WHERE forgotten_at <= ?").bind(cutoff),
    db.prepare("DELETE FROM release_download_samples WHERE sampled_hour <= ?").bind(cutoff),
  ]);
}
