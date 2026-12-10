import {
  DiagnosticsFeedbackSchema,
  DiagnosticsForgetSchema,
  DiagnosticsReportSchema,
} from "@everyos/shared/schemas";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { isOperator } from "./access.ts";
import { dashboard } from "./dashboard.ts";
import { readJson } from "./http.ts";
import { sampleStableDownloads } from "./github-counter.ts";
import {
  expireData,
  forgetInstallation,
  installationSubject,
  rateLimitSubject,
  storeSubmission,
} from "./storage.ts";

interface DiagnosticsEnv extends Env {
  GITHUB_READ_TOKEN?: string;
}

const app = new Hono<{ Bindings: Env }>();
app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  await next();
});
app.onError((error, c) =>
  c.json(
    {
      error:
        error instanceof HTTPException && error.status < 500 ? "request-rejected" : "unavailable",
    },
    error instanceof HTTPException ? error.status : 503,
  ),
);
app.get("/health", (c) => c.json({ status: "ok", intake: c.env.DIAGNOSTICS_MODE === "full" }));
app.use("/admin/*", async (c, next) => {
  if (!(await isOperator(c.req.raw, c.env))) throw new HTTPException(403);
  c.header(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  await next();
});
app.get("/admin", (c) => c.redirect("/admin/", 308));
app.get("/admin/", async (c) =>
  c.html(await dashboard(c.env, c.req.header("accept-language") ?? "", Date.now())),
);
app.use("/v1/*", async (c, next) => {
  // The aggregate counter can run before accepting telemetry. Deletion remains available.
  if (
    c.env.DIAGNOSTICS_MODE !== "full" &&
    !(c.env.DIAGNOSTICS_MODE === "delete-only" && c.req.path === "/v1/forget")
  )
    throw new HTTPException(503);
  const address = c.req.header("cf-connecting-ip") ?? "local";
  const rateKey = await rateLimitSubject(address, c.env.INSTALLATION_HMAC_KEY);
  if (!(await c.env.INTAKE_RATE_LIMIT.limit({ key: rateKey })).success)
    throw new HTTPException(429);
  await next();
});
app.post("/v1/reports", async (c) => {
  const report = await readJson(c.req.raw, DiagnosticsReportSchema, 64 * 1024);
  const subject = await installationSubject(
    c.req.raw,
    report.installation,
    c.env.INSTALLATION_HMAC_KEY,
  );
  await storeSubmission(c.env.DB, "report", subject, report, Date.now());
  return c.body(null, 204);
});
app.post("/v1/feedback", async (c) => {
  const feedback = await readJson(c.req.raw, DiagnosticsFeedbackSchema, 20 * 1024);
  const subject = await installationSubject(
    c.req.raw,
    feedback.installation,
    c.env.INSTALLATION_HMAC_KEY,
  );
  await storeSubmission(c.env.DB, "feedback", subject, feedback, Date.now());
  return c.body(null, 204);
});
app.post("/v1/forget", async (c) => {
  const input = await readJson(c.req.raw, DiagnosticsForgetSchema, 1024);
  const subject = await installationSubject(
    c.req.raw,
    input.installation,
    c.env.INSTALLATION_HMAC_KEY,
  );
  await forgetInstallation(c.env.DB, subject, Date.now());
  return c.body(null, 204);
});

export default {
  fetch: app.fetch,
  async scheduled(event, env) {
    if (event.cron === "29 3 * * *") await expireData(env.DB, event.scheduledTime);
    else if (event.cron === "15 * * * *")
      await sampleStableDownloads(env.DB, event.scheduledTime, fetch, env.GITHUB_READ_TOKEN);
  },
} satisfies ExportedHandler<DiagnosticsEnv>;
