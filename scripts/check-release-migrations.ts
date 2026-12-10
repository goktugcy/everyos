import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { EVERYOS_MIGRATIONS } from "../packages/database/src/migrations/index.ts";
import { compareVersions } from "../packages/release/src/manifest.ts";
import { ReleaseVersionSchema } from "../packages/shared/src/schemas/self-update.ts";

const tagsFile = process.argv[2];
if (!tagsFile) throw new Error("Pass a file containing published GitHub release tags");
const root = "packages/database/src/migrations";
const { migrationFreezeFrom } = JSON.parse(
  readFileSync(new URL("../packaging/release-policy.json", import.meta.url), "utf8"),
) as { migrationFreezeFrom: string };
const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8" });
const filesAt = (revision: string) => {
  const files = git(["ls-tree", "--full-tree", "-r", revision, "--", root]).trim();
  const migrations = new Map<string, string>();
  for (const line of files.split("\n")) {
    const match =
      /^100644 blob ([a-f0-9]+)\t(packages\/database\/src\/migrations\/\d{4}-[a-z0-9-]+\.ts)$/.exec(
        line,
      );
    if (match?.[1] && match[2]) migrations.set(match[2], match[1]);
  }
  return migrations;
};

const current = filesAt("HEAD");
for (const file of current.keys()) {
  const number = file.slice(root.length + 1, root.length + 5);
  const migrations = (await import(new URL(`../${file}`, import.meta.url).href)) as Record<
    string,
    unknown
  >;
  const registered = EVERYOS_MIGRATIONS[Number(number) - 1];
  if (!registered || migrations[`migration${number}`] !== registered)
    throw new Error(`Database migration is missing from its release position: ${file}`);
}
let checked = 0;
for (const tag of new Set(readFileSync(tagsFile, "utf8").split(/\r?\n/))) {
  if (!tag.startsWith("v")) continue;
  const parsed = ReleaseVersionSchema.safeParse(tag.slice(1));
  if (!parsed.success || compareVersions(parsed.data, migrationFreezeFrom) < 0) continue;
  const published = filesAt(`refs/tags/${tag}`);
  if (!published.size) throw new Error(`Published release ${tag} has no recorded migrations`);
  for (const [file, hash] of published) {
    if (current.get(file) !== hash)
      throw new Error(`Published migration changed since ${tag}: ${file}`);
  }
  checked++;
}
if (checked === 0) throw new Error("No published migration baseline was found");
console.log(`Verified published migrations against ${checked} release tag(s)`);
