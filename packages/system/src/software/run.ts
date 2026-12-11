import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { SAFE_ENV } from "../exec.ts";

export type CommandLine = { type: "line"; text: string } | { type: "exit"; code: number | null };

/**
 * Runs a fixed tool by absolute path and yields its stdout and stderr lines,
 * then its exit code. The process is stopped when the consumer stops or
 * `signal` aborts.
 */
export async function* streamCommand(
  file: string,
  args: readonly string[],
  options: { signal: AbortSignal; env?: Record<string, string> },
): AsyncGenerator<CommandLine> {
  options.signal.throwIfAborted();
  const child = spawn(file, [...args], {
    env: options.env ?? SAFE_ENV,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const kill = () => {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
  };
  options.signal.addEventListener("abort", kill, { once: true });
  const exit = new Promise<number | null>((resolve) => {
    child.once("close", (code) => resolve(code));
    child.once("error", () => resolve(null));
  });
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let open = 2;
  for (const stream of [child.stdout, child.stderr]) {
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    lines.on("line", (line) => {
      // Progress output redraws one line with carriage returns; keep its final state.
      const text = line.slice(line.lastIndexOf("\r") + 1).trimEnd();
      if (text) queue.push(text.slice(0, 2000));
      wake?.();
    });
    lines.on("close", () => {
      open--;
      wake?.();
    });
  }
  try {
    while (open > 0 || queue.length > 0) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = null;
        continue;
      }
      yield { type: "line", text: queue.shift()! };
    }
    yield { type: "exit", code: await exit };
  } finally {
    options.signal.removeEventListener("abort", kill);
    kill();
  }
}
