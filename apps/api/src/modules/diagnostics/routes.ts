import { Hono } from "hono";
import {
  DiagnosticsBrowserEventSchema,
  DiagnosticsConsentSchema,
  DiagnosticsFeedbackDraftSchema,
  DiagnosticsFeedbackSendSchema,
} from "@everyos/shared/schemas";
import { z } from "zod";
import type { AppEnv } from "../../context.ts";
import { parseJsonBody, parseQuery } from "../../http/validation.ts";
import { requireAuth, requirePermission } from "../../middleware/auth.ts";
import type { Services } from "../../services.ts";

export function diagnosticsRoutes(services: Services) {
  const app = new Hono<AppEnv>();
  const read = requirePermission("system:read");
  const manage = requirePermission("system:manage");
  app.get("/", read, (c) => {
    parseQuery(c, z.strictObject({}));
    return c.json(services.diagnostics.settings(requireAuth(c).user.role === "admin"));
  });
  app.post("/consent", manage, async (c) => {
    const input = await parseJsonBody(c, DiagnosticsConsentSchema);
    const { user } = requireAuth(c);
    if (services.diagnostics.setConsent(input.enabled, user.username, input.prompt)) {
      services.audit.record({
        action: "diagnostics.consent",
        outcome: "success",
        actor: { userId: user.id, username: user.username },
        ip: c.get("client").ip,
        details: { enabled: input.enabled },
      });
    }
    return c.json(services.diagnostics.settings(true));
  });
  app.post("/browser", read, async (c) => {
    const input = await parseJsonBody(c, DiagnosticsBrowserEventSchema);
    services.diagnostics.recordBrowser(input);
    return c.body(null, 204);
  });
  app.post("/feedback/preview", manage, async (c) => {
    const draft = await parseJsonBody(c, DiagnosticsFeedbackDraftSchema);
    return c.json(services.diagnostics.previewFeedback(draft, requireAuth(c).user.id));
  });
  app.post("/feedback", manage, async (c) => {
    const { id } = await parseJsonBody(c, DiagnosticsFeedbackSendSchema);
    const { user } = requireAuth(c);
    await services.diagnostics.sendFeedback(id, user.id);
    services.audit.record({
      action: "diagnostics.feedback",
      outcome: "success",
      actor: { userId: user.id, username: user.username },
      ip: c.get("client").ip,
    });
    return c.body(null, 204);
  });
  app.post("/forget", manage, async (c) => {
    await parseJsonBody(c, z.strictObject({}));
    const { user } = requireAuth(c);
    await services.diagnostics.forget();
    services.audit.record({
      action: "diagnostics.forget",
      outcome: "success",
      actor: { userId: user.id, username: user.username },
      ip: c.get("client").ip,
    });
    return c.json(services.diagnostics.settings(true));
  });
  return app;
}
