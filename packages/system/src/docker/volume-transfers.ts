import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import { VOLUME_NAME_PATTERN, type VolumeBackupError } from "@everyos/shared";
import type { CallOptions } from "./client.ts";

/** Consent to pause running containers for one copy, and the record that outlives the agent. */
export interface VolumePause {
  /** Names of the running containers that may be paused. Any other running one refuses the copy. */
  containers: readonly string[];
  /** Must be durable when it resolves: only then is the first container paused. */
  begin(ids: readonly string[]): Promise<void>;
  /** Every container runs again. */
  end(): Promise<void>;
}

export interface VolumeTransfers {
  /**
   * Without `pause`, a volume that any container is using is refused. With it, the copy shows one
   * moment of the volume, like after a power cut, and containers continue as soon as it is read.
   */
  export(
    name: string,
    save: (archive: Readable) => Promise<void>,
    signal: AbortSignal,
    pause?: VolumePause,
  ): Promise<void>;
  /** Lets containers continue that an export paused. Removed or restarted ones are fine. */
  resume(ids: readonly string[]): Promise<void>;
  restore(name: string, read: () => Readable, signal: AbortSignal): Promise<void>;
  /** Removes helper containers of a killed agent. Never call it while a transfer is running. */
  cleanup(): Promise<number>;
}

export class VolumeTransferError extends Error {
  readonly reason: VolumeBackupError;
  constructor(reason: VolumeBackupError) {
    super(reason);
    this.reason = reason;
  }
}

interface Transport {
  json(path: string, options?: CallOptions): Promise<unknown>;
  open(path: string, options?: CallOptions): Promise<IncomingMessage>;
}

const label = "net.everyos.volume-recovery";
// Part of the archive format: every entry is stored below this directory name.
const target = "/" + label;
const noExecutable = "/everyos-no-executable-";
const containerId = /^[a-f0-9]{64}$/;
const fail = (reason: VolumeBackupError): never => {
  throw new VolumeTransferError(reason);
};
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail("unavailable");

const isMissing = (error: unknown) =>
  Boolean(error && typeof error === "object" && "kind" in error && error.kind === "not-found");

interface Expected {
  /** Label of a volume EveryOS just created: nothing but the helper may use it. */
  owner?: string | undefined;
  helperId?: string | undefined;
  /** Before pausing: names of running containers that are allowed. */
  consent?: readonly string[] | undefined;
  /** While paused: exactly these containers must stay paused. */
  held?: ReadonlySet<string> | undefined;
}

// A stream can fail after Docker has already sent HTTP 200. Require the two
// terminating tar blocks before publishing a checksum for the downloaded bytes.
async function* checkedTar(response: IncomingMessage) {
  const end = Buffer.alloc(1024);
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    const length = Math.min(chunk.length, end.length);
    if (length < end.length) end.copyWithin(0, length);
    chunk.copy(end, end.length - length, chunk.length - length);
    yield chunk;
  }
  if (!response.complete || size < end.length || size % 512 || end.some((byte) => byte !== 0))
    fail("integrity");
}

// The Engine mounts the volume for its archive endpoints. No image code is ever
// started and no host mount path is exposed. Existing containers are only ever paused, with the
// user's consent, and resumed; they are never stopped, restarted or changed.
export function volumeTransfers(
  transport: Transport,
  protectedName: (name: string) => boolean,
): VolumeTransfers {
  /** Checks the volume and its containers; returns the running ones that `consent` names. */
  async function inspect(
    name: string,
    signal: AbortSignal,
    { owner, helperId, consent, held }: Expected = {},
  ) {
    if (!VOLUME_NAME_PATTERN.test(name)) fail("unsupported");
    const volume = record(await transport.json("/volumes/" + encodeURIComponent(name), { signal }));
    if (
      volume.Name !== name ||
      volume.Driver !== "local" ||
      volume.Scope !== "local" ||
      (volume.Options !== null &&
        volume.Options !== undefined &&
        Object.keys(record(volume.Options)).length)
    )
      fail("unsupported");
    if (owner && (!volume.Labels || record(volume.Labels)[label] !== owner)) fail("exists");
    const consumers = await transport.json("/containers/json", {
      query: { all: "1", filters: JSON.stringify({ volume: [name] }) },
      signal,
    });
    if (!Array.isArray(consumers)) return fail("unavailable");
    const running: string[] = [];
    const paused = new Set<string>();
    for (const raw of consumers) {
      const c = record(raw);
      const names = Array.isArray(c.Names)
        ? c.Names.map((value) => (typeof value === "string" ? value.replace(/^\//, "") : null))
        : [null];
      if (names.some((value) => value === null || protectedName(value))) fail("unsupported");
      if (owner && (!helperId || c.Id !== helperId)) fail("in-use");
      if (c.State === "created" || c.State === "exited") continue;
      if (typeof c.Id !== "string" || !containerId.test(c.Id)) return fail("in-use");
      if (c.State === "paused" && (consent || held)) paused.add(c.Id);
      else if (c.State === "running" && names.some((value) => value && consent?.includes(value)))
        running.push(c.Id);
      else fail("in-use");
    }
    // Someone let a container continue, or paused another one, while the copy was running.
    if (held && (held.size !== paused.size || [...held].some((id) => !paused.has(id))))
      fail("in-use");
    return { createdAt: volume.CreatedAt, running, paused };
  }

  async function resume(ids: readonly string[]) {
    const waiting = new Set(ids);
    for (let attempt = 0; waiting.size && attempt < 5; attempt++) {
      if (attempt) await delay(500 * attempt);
      for (const id of waiting) {
        const path = "/containers/" + id;
        try {
          const state = record(record(await transport.json(path + "/json")).State);
          if (state.Paused === true) await transport.json(path + "/unpause", { method: "POST" });
          waiting.delete(id);
        } catch (error) {
          if (isMissing(error)) waiting.delete(id);
        }
      }
    }
    if (waiting.size) fail("paused");
  }

  async function localImage(signal: AbortSignal) {
    const images = await transport.json("/images/json", { signal });
    if (!Array.isArray(images)) return fail("unavailable");
    for (const image of images.slice(0, 64)) {
      const id = record(image).Id;
      if (typeof id !== "string" || !/^sha256:[a-f0-9]{64}$/.test(id)) continue;
      const detail = record(await transport.json("/images/" + id + "/json", { signal }));
      if (!detail.Config) continue;
      const volumes = record(detail.Config).Volumes;
      if (volumes === null || volumes === undefined || !Object.keys(record(volumes)).length)
        return id;
    }
    return fail("no-image");
  }

  interface TransferIo {
    save?: (archive: Readable) => Promise<void>;
    read?: () => Readable;
    pause?: VolumePause | undefined;
  }
  async function transfer(name: string, signal: AbortSignal, { save, read, pause }: TransferIo) {
    if (!VOLUME_NAME_PATTERN.test(name)) fail("unsupported");
    const key = randomUUID();
    const owner = read ? key : undefined;
    if (read) {
      try {
        await transport.json("/volumes/" + encodeURIComponent(name), { signal });
        fail("exists");
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    } else await inspect(name, signal, { consent: pause?.containers });
    const image = await localImage(signal);
    if (read) {
      const volume = record(
        await transport.json("/volumes/create", {
          method: "POST",
          signal,
          body: { Name: name, Driver: "local", Labels: { [label]: key } },
        }),
      );
      if (volume.Name !== name || !volume.Labels || record(volume.Labels)[label] !== key)
        fail("exists");
    }
    const { createdAt } = await inspect(name, signal, { owner, consent: pause?.containers });
    signal.throwIfAborted();
    // Once submitted, wait for the ID even if the caller cancels so cleanup can run.
    const helper = record(
      await transport.json("/containers/create", {
        method: "POST",
        body: {
          Image: image,
          Entrypoint: [noExecutable + key],
          Cmd: [],
          NetworkDisabled: true,
          Labels: { [label]: key },
          HostConfig: {
            NetworkMode: "none",
            // Docker refuses to unpack into the parent of the mount on a read-only root.
            ReadonlyRootfs: !read,
            CapDrop: ["ALL"],
            Mounts: [
              {
                Type: "volume",
                Source: name,
                Target: target,
                ReadOnly: !read,
                VolumeOptions: { NoCopy: true },
              },
            ],
          },
        },
      }),
    );
    if (typeof helper.Id !== "string" || !containerId.test(helper.Id)) return fail("unavailable");
    const path = "/containers/" + helper.Id;
    const expected: Expected = { owner, helperId: helper.Id };
    const check = async () => {
      if ((await inspect(name, signal, expected)).createdAt !== createdAt) fail("in-use");
    };
    let holding: readonly string[] = [];
    try {
      const detail = record(await transport.json(path + "/json", { signal }));
      const mounts = detail.Mounts;
      if (!Array.isArray(mounts) || mounts.length !== 1) return fail("unsupported");
      const mount = record(mounts[0]);
      if (
        mount.Type !== "volume" ||
        mount.Name !== name ||
        mount.Destination !== target ||
        mount.RW !== Boolean(read)
      )
        fail("unsupported");
      if (pause) {
        // Everything slow is done: containers only wait while their data is being read.
        const { running, paused } = await inspect(name, signal, {
          ...expected,
          consent: pause.containers,
        });
        if (running.length) {
          await pause.begin(running);
          holding = running;
          for (const id of running) {
            signal.throwIfAborted();
            // Not cancellable: an unanswered request could still pause the container later.
            await transport.json("/containers/" + id + "/pause", { method: "POST" });
          }
        }
        expected.held = new Set([...paused, ...running]);
      }
      await check();
      const opts = { signal, timeoutMs: 120_000 };
      if (save) {
        // Archive the mount itself, not "/.": Docker skips a "./" entry when unpacking, which
        // would lose the owner and mode of the volume's root.
        const archive = await transport.open(path + "/archive", {
          ...opts,
          query: { path: target },
        });
        try {
          await save(Readable.from(checkedTar(archive), { objectMode: false }));
        } finally {
          archive.destroy();
        }
      } else if (read) {
        const stream = read();
        try {
          await transport.json(path + "/archive", {
            ...opts,
            method: "PUT",
            query: { path: "/", noOverwriteDirNonDir: "1" },
            archive: stream,
          });
        } finally {
          stream.destroy();
        }
      }
      await check();
    } finally {
      try {
        if (pause && holding.length) {
          await resume(holding);
          await pause.end();
        }
      } finally {
        // Never force-remove a running container or delete a user's volume, even on failure.
        await transport.json(path, { method: "DELETE" });
      }
    }
  }
  async function cleanup() {
    const listed = await transport.json("/containers/json", {
      query: { all: "1", filters: JSON.stringify({ label: [label], status: ["created"] }) },
    });
    if (!Array.isArray(listed)) return fail("unavailable");
    let removed = 0;
    for (const raw of listed) {
      const id = record(raw).Id;
      if (typeof id !== "string" || !containerId.test(id)) continue;
      const detail = record(await transport.json("/containers/" + id + "/json"));
      const config = record(detail.Config);
      const key = record(config.Labels ?? {})[label];
      const mounts = detail.Mounts;
      // Anyone can set a label. Remove only what matches a helper exactly: never started,
      // unable to start, and holding nothing but the one mount.
      if (
        typeof key !== "string" ||
        record(detail.State).Status !== "created" ||
        !Array.isArray(config.Entrypoint) ||
        config.Entrypoint.length !== 1 ||
        config.Entrypoint[0] !== noExecutable + key ||
        !Array.isArray(mounts) ||
        mounts.length !== 1 ||
        record(mounts[0]).Type !== "volume" ||
        record(mounts[0]).Destination !== target
      )
        continue;
      await transport.json("/containers/" + id, { method: "DELETE" });
      removed++;
    }
    return removed;
  }
  return {
    cleanup,
    resume,
    export: (name, save, signal, pause) => transfer(name, signal, { save, pause }),
    restore: (name, read, signal) => transfer(name, signal, { read }),
  };
}
