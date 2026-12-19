import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { SoftwareManager } from "@everyos/shared";
import { hostPath, type HostPaths } from "../host-paths.ts";
import { flatpakRef } from "./parse.ts";

const DOC_LIMIT = 2 * 1024 * 1024;
const decompress = promisify(gunzip);
const ICON_LIMIT = 64 * 1024;
const NOTES_LIMIT = 8000;
const PNG_HEADER = Buffer.from("89504e470d0a1a0a", "hex");
const APT_ID = /^[a-z0-9][a-z0-9+.-]{0,127}(?::[a-z0-9-]{1,64})?$/;
const SNAP_ID = /^[a-z0-9](?:-?[a-z0-9]){0,39}$/;

export interface HistoryMetadataRequest {
  manager: SoftwareManager;
  id: string;
  kind: "notes" | "icon";
  version: string | null;
}

/** Only read system-owned package assets inside allowed trees, including bounded symlink targets. */
async function readAsset(
  paths: HostPaths,
  file: string,
  roots: string[],
  limit: number,
): Promise<Buffer | null> {
  try {
    const resolved = await realpath(hostPath(paths, file));
    if (!roots.some((root) => resolved.startsWith(`${hostPath(paths, root)}/`))) return null;
    const handle = await open(
      resolved,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.uid !== 0 || info.mode & 0o022 || info.size > limit) return null;
      const buffer = Buffer.allocUnsafe(info.size + 1);
      const { bytesRead } = await handle.read(buffer);
      return bytesRead === info.size ? buffer.subarray(0, bytesRead) : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export function debianReleaseNotes(text: string, version: string): string | null {
  const headings = /^\S+ \(([^)\n]+)\) [^\n]+;[^\n]*urgency=[^\n]*$/gm;
  let start: number | undefined;
  for (const entry of text.matchAll(headings)) {
    if (start !== undefined) return text.slice(start, entry.index).trim().slice(0, NOTES_LIMIT);
    if (entry[1] === version) start = entry.index;
  }
  return start === undefined ? null : text.slice(start).trim().slice(0, NOTES_LIMIT);
}

export function appStreamReleaseNotes(text: string, version: string): string | null {
  const releases = /<release\s+([^>]*[^/>])>([\s\S]*?)<\/release\s*>/g;
  for (const release of text.replace(/<!--[\s\S]*?-->/g, "").matchAll(releases)) {
    const attributes = release[1] ?? "";
    if (/\bversion=(["'])(.*?)\1/.exec(attributes)?.[2] !== version) continue;
    const description = /<description(?:\s[^>]*)?>([\s\S]*?)<\/description\s*>/.exec(
      release[2] ?? "",
    )?.[1];
    if (!description) continue;
    const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    return (
      description
        .replace(/<li(?:\s[^>]*)?>/g, "\n• ")
        .replace(/<\/(?:p|ul|ol)>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&(amp|lt|gt|quot|apos);/g, (_match: string, entity: string) => entities[entity]!)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .join("\n")
        .slice(0, NOTES_LIMIT) || null
    );
  }
  return null;
}

function appIcons(root: string, name: string): string[] {
  return [
    ...[48, 64, 32, 128, 96, 256].map((size) => `${root}/hicolor/${size}x${size}/apps/${name}.png`),
    `${root}/hicolor/scalable/apps/${name}.png`,
  ];
}

async function firstPng(
  paths: HostPaths,
  files: string[],
  roots: string[],
): Promise<string | null> {
  for (const file of files) {
    const asset = await readAsset(paths, file, roots, ICON_LIMIT);
    if (
      asset &&
      asset.length >= 33 &&
      asset.subarray(0, 8).equals(PNG_HEADER) &&
      asset.toString("ascii", 12, 16) === "IHDR" &&
      asset.readUInt32BE(16) <= 512 &&
      asset.readUInt32BE(20) <= 512
    )
      return asset.toString("base64");
  }
  return null;
}

async function appStreamNotes(paths: HostPaths, root: string, files: string[], version: string) {
  for (const file of files) {
    const bytes = await readAsset(paths, file, [root], DOC_LIMIT);
    const notes = bytes && appStreamReleaseNotes(bytes.toString("utf8"), version);
    if (notes) return notes;
  }
  return null;
}

export async function packageHistoryMetadata(
  request: HistoryMetadataRequest,
  paths: HostPaths,
  signal: AbortSignal,
): Promise<string | null> {
  const { manager, id, kind, version } = request;
  if (manager === "apt" && APT_ID.test(id)) {
    const name = id.split(":")[0]!;
    if (kind === "notes") {
      if (!version) return null;
      const root = "/usr/share/doc";
      for (const basename of [
        "changelog.Debian.gz",
        "changelog.gz",
        "changelog.Debian",
        "changelog",
      ]) {
        signal.throwIfAborted();
        const bytes = await readAsset(paths, `${root}/${name}/${basename}`, [root], DOC_LIMIT);
        if (!bytes) continue;
        try {
          const content = basename.endsWith(".gz")
            ? await decompress(bytes, { maxOutputLength: 4 * DOC_LIMIT })
            : bytes;
          const notes = debianReleaseNotes(content.toString("utf8"), version);
          if (notes) return notes;
        } catch {
          // The package may ship another readable changelog.
        }
      }
      return null;
    }
    const roots = ["/usr/share/icons", "/usr/share/pixmaps"];
    const standard = [...appIcons(roots[0]!, name), `${roots[1]}/${name}.png`];
    const icon = await firstPng(paths, standard, roots);
    if (icon) return icon;
    // Some applications install a reverse-DNS icon name. Avoid launching dpkg-query per row.
    const info = "/var/lib/dpkg/info";
    const owned = await readAsset(paths, `${info}/${id}.list`, [info], 512 * 1024);
    if (!owned) return null;
    const icons = owned
      .toString("utf8")
      .split("\n")
      .filter((file) =>
        /^\/usr\/share\/(?:icons\/hicolor\/\d+x\d+\/apps\/|pixmaps\/)[a-zA-Z0-9_.+-]+\.png$/.test(
          file,
        ),
      );
    return firstPng(paths, icons.slice(0, 20), roots);
  }
  if (manager === "snap" && SNAP_ID.test(id)) {
    const roots = [`/snap/${id}`, `/var/lib/snapd/snap/${id}`];
    if (kind === "icon")
      return firstPng(
        paths,
        roots.map((root) => `${root}/current/meta/gui/icon.png`),
        roots,
      );
    if (!version) return null;
    for (const root of roots) {
      const notes = await appStreamNotes(
        paths,
        root,
        [
          `${root}/current/meta/gui/${id}.metainfo.xml`,
          `${root}/current/usr/share/metainfo/${id}.metainfo.xml`,
          `${root}/current/usr/share/appdata/${id}.appdata.xml`,
        ],
        version,
      );
      if (notes) return notes;
    }
  }
  if (manager === "flatpak" && id.startsWith("app/") && flatpakRef("app", id) === id) {
    const [, name] = id.split("/");
    const root = `/var/lib/flatpak/${id}`;
    if (kind === "icon")
      return firstPng(paths, appIcons(`${root}/active/export/share/icons`, name!), [root]);
    if (!version) return null;
    return appStreamNotes(
      paths,
      root,
      [
        `${root}/active/files/share/metainfo/${name}.metainfo.xml`,
        `${root}/active/files/share/appdata/${name}.appdata.xml`,
      ],
      version,
    );
  }
  return null;
}
