import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { SAFE_ENV } from "@everyos/system";
import type { DiskUtilityJob } from "@everyos/shared";
import {
  verifyUtilityIdentity,
  type InternalDevice,
  type UtilityTools,
} from "./disk-utility-inventory.ts";

export async function pinUtilityDevice(
  node: InternalDevice,
  write: boolean,
  exclusive = write,
): Promise<FileHandle> {
  await verifyUtilityIdentity(node);
  const handle = await open(
    node.path,
    (write ? constants.O_RDWR : constants.O_RDONLY) |
      (exclusive ? constants.O_EXCL : 0) |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isBlockDevice() || info.ino !== node.inode || info.rdev !== node.rdev)
      throw new Error("DISK_TARGET_CHANGED");
    await verifyUtilityIdentity(node);
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Internal tool runner; callers build fixed operation-specific argv. No shell or client argv. */
export function runUtilityTool(
  tools: UtilityTools,
  name: string,
  args: string[],
  options: {
    signal: AbortSignal;
    fd?: number;
    timeoutMs?: number;
    ok?: number[];
    progress?: (line: string) => void;
    input?: string;
  },
): Promise<{ output: string; code: number }> {
  const binary = tools.get(name);
  if (!binary) return Promise.reject(new Error("DISK_DEPENDENCY_MISSING"));
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env: SAFE_ENV,
      stdio: [
        options.input ? "pipe" : "ignore",
        "pipe",
        "pipe",
        ...(options.fd === undefined ? [] : [options.fd]),
      ],
    });
    let tail = "";
    let failure: Error | null = null;
    let killing: NodeJS.Timeout | undefined;
    const stop = () => {
      child.kill("SIGTERM");
      killing ??= setTimeout(() => child.kill("SIGKILL"), 5_000);
      killing.unref();
    };
    const timeout = setTimeout(
      () => {
        failure = new Error("DISK_OPERATION_TIMEOUT");
        stop();
      },
      options.timeoutMs ?? 6 * 60 * 60_000,
    );
    timeout.unref();
    const output = (data: Buffer) => {
      const value = data.toString("utf8");
      tail = (tail + value).slice(-32_768);
      for (const line of value.split(/[\r\n]/).filter(Boolean))
        options.progress?.(line.slice(0, 512));
    };
    child.stdout?.on("data", output);
    child.stderr?.on("data", output);
    child.stdin?.on("error", () => undefined);
    if (options.input) child.stdin?.end(options.input);
    options.signal.addEventListener("abort", stop, { once: true });
    if (options.signal.aborted) stop();
    const cleanup = () => {
      clearTimeout(timeout);
      if (killing) clearTimeout(killing);
      options.signal.removeEventListener("abort", stop);
    };
    child.once("error", () => {
      cleanup();
      reject(new Error("DISK_TOOL_START_FAILED"));
    });
    child.once("close", (code) => {
      cleanup();
      if (failure) reject(Object.assign(failure, { output: tail }));
      else if (options.signal.aborted)
        reject(
          Object.assign(
            options.signal.reason instanceof Error
              ? options.signal.reason
              : new Error("DISK_CANCELLED"),
            { output: tail },
          ),
        );
      else if (!(options.ok ?? [0]).includes(code ?? -1))
        reject(Object.assign(new Error("DISK_TOOL_FAILED"), { output: tail }));
      else resolve({ output: tail, code: code ?? -1 });
    });
  });
}

export async function copyUtilityBytes(
  source: FileHandle,
  destination: FileHandle,
  size: number,
  options: {
    signal: AbortSignal;
    progress: (bytes: number) => void;
    verify: () => Promise<void>;
  },
): Promise<string> {
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(4 * 1024 ** 2);
  let offset = 0;
  let checkedAt = 0;
  while (offset < size) {
    options.signal.throwIfAborted();
    if (performance.now() - checkedAt >= 500) {
      await options.verify();
      checkedAt = performance.now();
    }
    const { bytesRead } = await source.read(
      buffer,
      0,
      Math.min(buffer.length, size - offset),
      offset,
    );
    if (!bytesRead) throw new Error("DISK_SOURCE_TRUNCATED");
    let written = 0;
    while (written < bytesRead) {
      options.signal.throwIfAborted();
      const result = await destination.write(
        buffer,
        written,
        bytesRead - written,
        offset + written,
      );
      if (!result.bytesWritten) throw new Error("DISK_WRITE_FAILED");
      written += result.bytesWritten;
    }
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
    options.progress(offset);
  }
  await destination.sync();
  await options.verify();
  return hash.digest("hex");
}

/** Read-only sequential throughput and random 4K IOPS, explicitly including the OS cache. */
export async function benchmarkUtilityDevice(
  source: FileHandle,
  size: number,
  job: DiskUtilityJob,
  signal: AbortSignal,
) {
  const buffer = Buffer.alloc(1024 ** 2);
  const total = Math.min(size, 256 * 1024 ** 2);
  const start = performance.now();
  let bytes = 0;
  while (bytes < total && performance.now() - start < 10_000) {
    signal.throwIfAborted();
    const read = await source.read(buffer, 0, Math.min(buffer.length, total - bytes), bytes);
    if (!read.bytesRead) break;
    bytes += read.bytesRead;
    job.bytesDone = bytes;
    job.bytesTotal = total;
    job.percent = total ? (bytes / total) * 100 : null;
  }
  if (!bytes) throw new Error("DISK_READ_FAILED");
  const duration = Math.max(0.001, (performance.now() - start) / 1000);
  const randomStart = performance.now();
  let reads = 0;
  for (; reads < 512 && size >= 4096 && performance.now() - randomStart < 5_000; reads++) {
    signal.throwIfAborted();
    const offset = Math.floor(Math.random() * Math.floor(size / 4096)) * 4096;
    const result = await source.read(buffer, 0, 4096, offset);
    if (result.bytesRead !== 4096) throw new Error("DISK_READ_FAILED");
  }
  job.result = {
    sequentialBytesPerSecond: bytes / duration,
    randomReadIops: reads / Math.max(0.001, (performance.now() - randomStart) / 1000),
    bytesRead: bytes + reads * 4096,
    includesCache: true,
  };
}
