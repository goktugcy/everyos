import { createHash, randomBytes } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import {
  type FileHandle,
  lstat,
  open,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  statfs,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGzip, createGunzip } from "node:zlib";
import { OperationError } from "@everyos/agent-protocol";
import type { VolumeArchive, VolumeArchives, VolumeBackupAction } from "@everyos/shared";
import { VolumeArchiveSchema, VolumeBackupActionSchema } from "@everyos/shared/schemas";
import { VolumeTransferError, type DockerApi } from "@everyos/system";

const reserve = 256 * 1024 ** 2;
const checkpoint = 16 * 1024 ** 2;
const archiveFile = "volume.tar.gz";
const metadataFile = "manifest.json";
const partialPrefix = ".partial-";
const partialPattern = /^\.partial-[a-f0-9]{32}$/;
const flags = constants.O_RDONLY | constants.O_NOFOLLOW;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function freeBytes(dir: string) {
  const stats = await statfs(dir);
  return stats.bsize * stats.bavail;
}

async function privateDirectory(dir: string, create: boolean) {
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 });
  const st = await lstat(dir);
  if (
    !st.isDirectory() ||
    st.uid !== process.getuid?.() ||
    st.mode & 0o077 ||
    (await realpath(dir)) !== dir
  )
    throw new OperationError("policy_denied", "Unsafe volume backup directory");
}

async function metadata(dir: string, id: string) {
  await privateDirectory(dir, false);
  const file = join(dir, metadataFile);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 4096) throw new VolumeTransferError("integrity");
  const archive = VolumeArchiveSchema.parse(JSON.parse(await readFile(file, "utf8")));
  if (archive.id !== id) throw new VolumeTransferError("integrity");
  return archive;
}

async function verify(
  dir: string,
  archive: VolumeArchive,
  signal: AbortSignal,
  restore?: (file: FileHandle) => Promise<void>,
) {
  const file = join(dir, archiveFile);
  const st = await lstat(file);
  if (!st.isFile() || st.size !== archive.size) throw new VolumeTransferError("integrity");
  const hash = createHash("sha256");
  const handle = await open(file, flags);
  try {
    for await (const chunk of handle.createReadStream({
      autoClose: false,
      signal,
    }) as AsyncIterable<Buffer>)
      hash.update(chunk);
    if (hash.digest("hex") !== archive.sha256) throw new VolumeTransferError("integrity");
    signal.throwIfAborted();
    // Restore from the same descriptor we verified, even if the path changes.
    if (restore) await restore(handle);
  } finally {
    await handle.close();
  }
}

/** Only the agent can write these archives. Neither file paths nor archive bytes cross the API. */
export class DockerBackups {
  readonly #root: string;
  readonly #docker: DockerApi;
  readonly #closing = new AbortController();
  #job: Promise<unknown> | null = null;

  constructor(root: string, docker: DockerApi) {
    this.#root = root;
    this.#docker = docker;
  }

  get #dir() {
    return join(this.#root, ".volume-backups-" + this.#docker.source);
  }

  async list(): Promise<VolumeArchives> {
    const archives: VolumeArchive[] = [];
    const result: VolumeArchives = {
      source: this.#docker.source,
      archives,
      freeBytes: null,
      unreadable: 0,
    };
    try {
      await privateDirectory(this.#root, false);
      result.freeBytes = await freeBytes(this.#root);
      await privateDirectory(this.#dir, false);
    } catch (error) {
      if (missing(error)) return result;
      throw error;
    }
    for (const id of await readdir(this.#dir)) {
      if (!/^[a-f0-9]{32}$/.test(id)) continue;
      try {
        archives.push(await metadata(join(this.#dir, id), id));
      } catch {
        result.unreadable++;
      }
    }
    archives.sort((a, b) => b.createdAt - a.createdAt);
    return result;
  }

  /**
   * Deletes captures and helper containers a previous agent process left behind. Call it only
   * once this process owns the agent socket: until then another agent may still be using them.
   */
  cleanup(): Promise<{ captures: number; containers: number }> {
    return this.#exclusive(async () => {
      const captures = await this.#removePartials();
      return { captures, containers: await this.#docker.volumeTransfers.cleanup() };
    });
  }

  async #removePartials() {
    try {
      await privateDirectory(this.#root, false);
      await privateDirectory(this.#dir, false);
    } catch (error) {
      if (missing(error)) return 0;
      throw error;
    }
    const partials = (await readdir(this.#dir)).filter((name) => partialPattern.test(name));
    for (const name of partials) await rm(join(this.#dir, name), { recursive: true });
    return partials.length;
  }

  /** Cancels the current job and waits until its files and temporary container are gone. */
  async close(): Promise<void> {
    this.#closing.abort();
    await this.#job?.catch(() => undefined);
  }

  async run(input: VolumeBackupAction, signal: AbortSignal) {
    const request = VolumeBackupActionSchema.parse(input);
    return this.#exclusive(() =>
      this.#execute(request, AbortSignal.any([signal, this.#closing.signal])),
    );
  }

  async #exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.#job) throw new OperationError("busy", "Volume job already running");
    const job = work();
    this.#job = job;
    try {
      return await job;
    } finally {
      this.#job = null;
    }
  }

  async #execute(request: VolumeBackupAction, signal: AbortSignal) {
    try {
      signal.throwIfAborted();
      await privateDirectory(this.#root, true);
      await privateDirectory(this.#dir, true);
      // Docker may not have been up yet when the agent started. Leftovers never block a job.
      if (request.action === "create" || request.action === "restore")
        await this.#docker.volumeTransfers.cleanup().catch(() => 0);
      if (request.action === "create") return { id: await this.#create(request.name, signal) };
      const dir = join(this.#dir, request.id);
      const archive = await metadata(dir, request.id);
      if (request.action === "delete") {
        await rm(dir, { recursive: true });
      } else if (request.action === "restore") {
        await verify(dir, archive, signal, (handle) =>
          this.#docker.volumeTransfers.restore(
            request.name,
            () => {
              const source = handle.createReadStream({ start: 0, autoClose: false, signal });
              const gunzip = createGunzip();
              source.on("error", (error) => gunzip.destroy(error));
              gunzip.once("close", () => source.destroy());
              return source.pipe(gunzip);
            },
            signal,
          ),
        );
      } else await verify(dir, archive, signal);
      return { id: request.id };
    } catch (error) {
      if (error instanceof OperationError) throw error;
      const reason =
        error instanceof VolumeTransferError
          ? error.reason
          : missing(error)
            ? "unavailable"
            : (error as NodeJS.ErrnoException).code === "ENOSPC"
              ? "space"
              : "failed";
      throw new OperationError("conflict", reason);
    }
  }

  async #create(name: string, signal: AbortSignal) {
    const list = await this.list();
    if (list.archives.length + list.unreadable >= 500) throw new VolumeTransferError("limit");
    const id = randomBytes(16).toString("hex");
    const work = join(this.#dir, partialPrefix + id);
    await mkdir(work, { mode: 0o700 });
    try {
      const hash = createHash("sha256");
      let size = 0;
      let next = 0;
      let remaining = 0;
      await this.#docker.volumeTransfers.export(
        name,
        async (stream) => {
          await pipeline(
            stream,
            createGzip({ level: 4 }),
            async function* (chunks: AsyncIterable<Buffer>) {
              for await (const chunk of chunks) {
                if (size >= next) {
                  remaining = (await freeBytes(work)) - reserve;
                  next = size + checkpoint;
                }
                remaining -= chunk.length;
                if (remaining < 0) throw new VolumeTransferError("space");
                hash.update(chunk);
                size += chunk.length;
                yield chunk;
              }
            },
            createWriteStream(join(work, archiveFile), { flags: "wx", mode: 0o600 }),
            { signal },
          );
        },
        signal,
      );
      const archive: VolumeArchive = {
        id,
        name,
        size,
        sha256: hash.digest("hex"),
        createdAt: Date.now(),
      };
      await verify(work, archive, signal);
      await writeFile(join(work, metadataFile), JSON.stringify(archive), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(work, join(this.#dir, id));
      return id;
    } catch (error) {
      await rm(work, { recursive: true, force: true });
      throw error;
    }
  }
}
