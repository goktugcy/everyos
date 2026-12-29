import type * as ChildProcessModule from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as ExecModule from "../exec.ts";

const state = vi.hoisted(() => ({ current: "0.1.63", spawn: vi.fn() }));
vi.mock("./safety.ts", () => ({ assertPackageMutationSafe: vi.fn(() => Promise.resolve()) }));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof ChildProcessModule>()),
  spawn: state.spawn,
}));
vi.mock("../exec.ts", async (original) => ({
  ...(await original<typeof ExecModule>()),
  findExecutable: vi.fn((name: string) => Promise.resolve(`/fixture/bin/${name}`)),
  runCapture: vi.fn((file: string) =>
    Promise.resolve({ exitCode: 0, output: file.endsWith("dpkg-query") ? state.current : "" }),
  ),
}));
import { createAptManager } from "./manager.ts";

function aptProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    kill: vi.fn(),
  });
  setImmediate(() => {
    child.stdout.end("2 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n");
    child.stderr.end();
    child.exitCode = 0;
    child.emit("close", 0);
  });
  return child;
}

async function upgrade(packages: string[]) {
  const events = [];
  for await (const event of createAptManager().upgrade(packages, new AbortController().signal))
    events.push(event);
  return events;
}

describe("system package upgrades", () => {
  beforeEach(() => {
    state.spawn.mockReset().mockImplementation(aptProcess);
  });

  it.each(["0.1.63", "2026.12.1", "2026.12.1~beta.1", "2026.12.1~beta.12"])(
    "upgrades packages and pins EveryOS when dpkg reports %s",
    async (version) => {
      state.current = version;
      expect((await upgrade(["netbird", "sudo"])).at(-1)).toEqual({
        type: "done",
        ok: true,
        exitCode: 0,
        upgraded: 2,
        busy: false,
      });
      expect(state.spawn).toHaveBeenCalledOnce();
      const [file, args] = state.spawn.mock.calls[0] as [string, string[]];
      expect(file).toBe("/fixture/bin/apt-get");
      expect(args).toContain("--no-remove");
      expect(args.slice(args.indexOf("install"))).toEqual([
        "install",
        "--only-upgrade",
        "--",
        "netbird",
        "sudo",
        `everyos=${version}`,
      ]);
    },
  );

  it.each(["2026.12.1~beta", "2026.12.1~rc.1", "2026.12.1-1", "2026.12.1~beta.1 --force"])(
    "refuses the unrecognized EveryOS version %s before starting APT",
    async (version) => {
      state.current = version;
      await expect(upgrade(["sudo"])).rejects.toThrow("Unsupported installed EveryOS version");
      expect(state.spawn).not.toHaveBeenCalled();
    },
  );
});
