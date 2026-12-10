import { readFile, writeFile } from "node:fs/promises";
import { URL } from "node:url";
import { parseArgs } from "node:util";
import JSON5 from "json5";
import { z } from "zod";

const { values } = parseArgs({
  options: {
    "database-id": { type: "string" },
    hostname: { type: "string", default: "diagnostics.everyos.net" },
    mode: { type: "string", default: "counter" },
    "access-team-domain": { type: "string" },
    "access-audience": { type: "string" },
    "access-operator-email": { type: "string" },
    replace: { type: "boolean" },
  },
});
const deployment = z
  .strictObject({
    databaseId: z.uuid(),
    hostname: z.hostname(),
    mode: z.enum(["counter", "full", "delete-only"]),
    team: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/)
      .optional(),
    audience: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    email: z.email().optional(),
  })
  .parse({
    databaseId: values["database-id"],
    hostname: values.hostname,
    mode: values.mode,
    team: values["access-team-domain"],
    audience: values["access-audience"],
    email: values["access-operator-email"],
  });
const { databaseId, hostname, mode, team, audience, email } = deployment;
if (databaseId === "00000000-0000-0000-0000-000000000000")
  throw new Error("Pass a dedicated production database ID");
if ((!team || !audience || !email) && (team || audience || email || mode !== "counter"))
  throw new Error("Supply all three Cloudflare Access settings");

const base = JSON5.parse<Record<string, unknown>>(
  await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
);
const production = {
  ...base,
  secrets: mode === "counter" ? { required: [] } : base.secrets,
  routes: [{ pattern: hostname, custom_domain: true }],
  d1_databases: [
    {
      binding: "DB",
      database_name: "everyos-diagnostics",
      database_id: databaseId,
      migrations_dir: "migrations",
    },
  ],
  vars: {
    DIAGNOSTICS_MODE: mode,
    ACCESS_TEAM_DOMAIN: team ?? "",
    ACCESS_AUDIENCE: audience ?? "",
    ACCESS_OPERATOR_EMAIL: email ?? "",
  },
};
await writeFile(
  new URL("../wrangler.production.jsonc", import.meta.url),
  JSON.stringify(production, null, 2) + "\n",
  { flag: values.replace ? "w" : "wx", mode: 0o600 },
);
process.stdout.write("Created wrangler.production.jsonc.\n");
