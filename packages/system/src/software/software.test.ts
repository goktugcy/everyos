import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SoftwarePlanRequest } from "@everyos/shared";
import { describe, expect, it } from "vitest";
import { createSoftwareSimulator } from "../simulated/software-simulator.ts";
import { aptProtection, aptWarnings, isAptApplication, snapProtection } from "./classify.ts";
import { aptPlan, combineUsage, planDigest } from "./manager.ts";
import {
  canonicalPackagePath,
  fileAccessTracking,
  flatpakOfProcess,
  flatpakRef,
  isAutoInstalled,
  isProgramPath,
  parseAptSimulation,
  parseDependsNames,
  parseDpkgPackages,
  parseExtendedStates,
  parseFlatpakList,
  parseFlatpakUpdates,
  parseFormattedSize,
  parseSnapList,
  parseSnapRefreshList,
  parseUnitActivity,
  serviceUnitOf,
  snapOfProcess,
  type DpkgPackage,
} from "./parse.ts";
import { SoftwareUsageTracker } from "./usage.ts";

const DPKG = [
  "ii \thtop\thtop\tarm64\t3.3.0-4build1\t434\t\toptional\tutils\tinteractive processes viewer",
  "hi \tnginx\tnginx\tarm64\t1.24.0-2ubuntu7.1\t1387\t\toptional\thttpd\tsmall, powerful, scalable web/proxy server",
  "ii \tbash\tbash\tarm64\t5.2.21-2ubuntu4\t1800\tyes\trequired\tshells\tGNU Bourne Again SHell",
  "ii \tlibc6:armhf\tlibc6\tarmhf\t2.39-0ubuntu8.4\t9000\t\toptional\tlibs\tGNU C Library: Shared libraries",
  "ii \tlinux-image-6.8.0-1015-raspi\tlinux-image-6.8.0-1015-raspi\tarm64\t6.8.0-1015.17\t15800\t\toptional\tkernel\tLinux kernel image",
  "rc \told-tool\told-tool\tarm64\t1.0\t12\t\toptional\tutils\tremoved, config files kept",
  "iU \thalf\thalf\tarm64\t1.0\t12\t\toptional\tutils\tunpacked only",
  "ii \tBad Name\tBad Name\tarm64\t1.0\t12\t\toptional\tutils\tnot a package name",
  "truncated line",
].join("\n");

const pkg = (overrides: Partial<DpkgPackage>): DpkgPackage => ({
  id: "tool",
  name: "tool",
  arch: "arm64",
  version: "1.0",
  size: 1024,
  essential: false,
  priority: "optional",
  section: "utils",
  summary: "",
  held: false,
  ...overrides,
});

const RULES = { everyosDependencies: new Set(["python3", "sudo"]), kernel: "6.8.0-1015-raspi" };

describe("software parsers", () => {
  it("reads installed dpkg packages and skips removed, half-installed and malformed lines", () => {
    const packages = parseDpkgPackages(DPKG);
    expect(packages.map((entry) => entry.id)).toEqual([
      "htop",
      "nginx",
      "bash",
      "libc6:armhf",
      "linux-image-6.8.0-1015-raspi",
    ]);
    expect(packages[0]).toMatchObject({ size: 434 * 1024, held: false, section: "utils" });
    expect(packages[1]).toMatchObject({
      held: true,
      summary: "small, powerful, scalable web/proxy server",
    });
    expect(packages[2]).toMatchObject({ essential: true, priority: "required" });
    expect(packages[3]).toMatchObject({ name: "libc6", arch: "armhf" });
  });

  it("finds automatically installed packages per architecture", () => {
    const auto = parseExtendedStates(
      [
        "Package: libpcre2-8-0\nArchitecture: arm64\nAuto-Installed: 1",
        "Package: htop\nArchitecture: arm64\nAuto-Installed: 0",
        "Package: libc6\nArchitecture: armhf\nAuto-Installed: 1",
      ].join("\n\n"),
    );
    expect(isAutoInstalled(auto, pkg({ name: "libpcre2-8-0" }))).toBe(true);
    expect(isAutoInstalled(auto, pkg({ name: "htop" }))).toBe(false);
    expect(isAutoInstalled(auto, pkg({ name: "libc6", arch: "armhf" }))).toBe(true);
    expect(isAutoInstalled(auto, pkg({ name: "libc6", arch: "arm64" }))).toBe(false);
  });

  it("reads dependency names and apt simulations", () => {
    expect(
      parseDependsNames("libc6 (>= 2.34), python3:any | python3-minimal, ca-certificates"),
    ).toEqual(["libc6", "python3", "python3-minimal", "ca-certificates"]);
    const simulation = parseAptSimulation(
      [
        "NOTE: This is only a simulation!",
        "Remv nginx-extras [1.24.0-2ubuntu7.1] [nginx:arm64 ]",
        "Remv nginx [1.24.0-2ubuntu7.1]",
        "Purg nginx [1.24.0-2ubuntu7.1]",
        "Inst libfoo:armhf (1.0 Ubuntu:24.04/noble [armhf])",
        "Conf libfoo:armhf (1.0 Ubuntu:24.04/noble [armhf])",
      ].join("\n"),
    );
    expect(simulation).toEqual({
      removed: [
        { id: "nginx-extras", version: "1.24.0-2ubuntu7.1" },
        { id: "nginx", version: "1.24.0-2ubuntu7.1" },
      ],
      installed: ["libfoo:armhf"],
    });
  });

  it("reads how a mount records file access times", () => {
    const mountinfo = [
      "22 1 179:2 / / rw,relatime shared:1 - ext4 /dev/mmcblk0p2 rw",
      "30 22 179:1 / /boot/firmware rw,noatime shared:2 - vfat /dev/mmcblk0p1 rw",
      "31 22 8:1 / /srv/my\\040data rw,strictatime shared:3 - ext4 /dev/sda1 rw",
      "32 22 8:2 / /usr rw,noatime shared:4 - ext4 /dev/sda2 rw",
    ].join("\n");
    expect(fileAccessTracking(mountinfo, "/var/lib/dpkg")).toBe("relative");
    expect(fileAccessTracking(mountinfo, "/usr/bin/htop")).toBe("disabled");
    expect(fileAccessTracking(mountinfo, "/srv/my data/app")).toBe("strict");
    expect(fileAccessTracking(mountinfo, "/usrlocal")).toBe("relative");
    expect(fileAccessTracking("", "/usr")).toBe("unknown");
  });

  it("reads snaps from snapd and their pending refreshes", () => {
    const snaps = parseSnapList({
      result: [
        {
          name: "lxd",
          version: "5.21.2",
          type: "app",
          summary: "LXD",
          "installed-size": 98_000_000,
          "install-date": "2026-09-01T10:00:00Z",
          apps: [
            { name: "daemon", daemon: "simple", active: true },
            { name: "activate", daemon: "oneshot", active: false },
            { name: "lxc" },
          ],
        },
        { name: "core22", type: "base", version: "20241001" },
        { name: "../escape", type: "app" },
        null,
      ],
    });
    expect(snaps).toHaveLength(2);
    expect(snaps[0]).toMatchObject({
      name: "lxd",
      size: 98_000_000,
      installedAt: Date.parse("2026-09-01T10:00:00Z"),
      services: 2,
      activeServices: 1,
    });
    expect(snaps[1]).toMatchObject({ name: "core22", type: "base", size: null });
    expect(parseSnapList({ type: "error" })).toEqual([]);
    expect(
      parseSnapRefreshList(
        "Name         Version  Rev   Size  Publisher  Notes\nhello-world  6.5      42    20kB  canonical  -\n",
      ),
    ).toEqual(new Map([["hello-world", "6.5"]]));
  });

  it("reads flatpak refs, sizes and updates", () => {
    expect(parseFormattedSize("1.2 MB")).toBe(1_200_000);
    expect(parseFormattedSize("512 bytes")).toBe(512);
    expect(parseFormattedSize("1,5 GB")).toBe(1_500_000_000);
    expect(parseFormattedSize("lots")).toBeNull();
    expect(flatpakRef("app", "org.gnome.Calculator/aarch64/stable")).toBe(
      "app/org.gnome.Calculator/aarch64/stable",
    );
    expect(flatpakRef("app", "../../etc/passwd")).toBeNull();
    const apps = parseFlatpakList(
      "org.gnome.Calculator/aarch64/stable\torg.gnome.Calculator\tCalculator\t46.1\t6.2 MB\nbroken\n",
      "app",
    );
    expect(apps).toEqual([
      {
        ref: "app/org.gnome.Calculator/aarch64/stable",
        application: "org.gnome.Calculator",
        name: "Calculator",
        version: "46.1",
        size: 6_200_000,
      },
    ]);
    expect(parseFlatpakUpdates("org.gnome.Calculator/aarch64/stable\t46.2\n")).toEqual(
      new Map([["org.gnome.Calculator/aarch64/stable", "46.2"]]),
    );
  });

  it("reads unit activity and process owners", () => {
    const units = parseUnitActivity(
      [
        "Id=nginx.service\nActiveState=active\nInactiveEnterTimestampMonotonic=0",
        "Id=cups.service\nActiveState=inactive\nInactiveEnterTimestampMonotonic=5000000",
      ].join("\n\n"),
    );
    expect(units.get("nginx.service")).toEqual({ active: true, inactiveSince: 0 });
    expect(units.get("cups.service")).toEqual({ active: false, inactiveSince: 5_000_000 });

    expect(snapOfProcess("0::/system.slice/snap.lxd.daemon.service", "/usr/bin/lxd")).toBe("lxd");
    expect(snapOfProcess("0::/user.slice/user-1000.slice", "/snap/hello-world/42/bin/hello")).toBe(
      "hello-world",
    );
    expect(snapOfProcess("0::/user.slice", "/usr/bin/htop")).toBeNull();
    expect(
      flatpakOfProcess(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-flatpak-org.gnome.Calculator-123.scope",
      ),
    ).toBe("org.gnome.Calculator");

    expect(canonicalPackagePath("/bin/ls")).toBe("/usr/bin/ls");
    expect(canonicalPackagePath("/usr/bin/ls")).toBe("/usr/bin/ls");
    expect(isProgramPath("/usr/bin/htop")).toBe(true);
    expect(isProgramPath("/usr/libexec/cups/filter/x")).toBe(true);
    expect(isProgramPath("/usr/share/doc/htop/README")).toBe(false);
    expect(serviceUnitOf("/lib/systemd/system/nginx.service")).toBe("nginx.service");
    expect(serviceUnitOf("/usr/lib/systemd/system/getty@.service")).toBeNull();
  });
});

describe("software rules", () => {
  it("protects the system, EveryOS and the running kernel", () => {
    expect(aptProtection(pkg({ essential: true }), RULES)).toBe("essential");
    expect(aptProtection(pkg({ name: "everyos" }), RULES)).toBe("everyos");
    expect(aptProtection(pkg({ name: "python3" }), RULES)).toBe("everyos");
    expect(aptProtection(pkg({ name: "linux-image-6.8.0-1015-raspi" }), RULES)).toBe(
      "running-kernel",
    );
    expect(aptProtection(pkg({ name: "linux-image-6.8.0-1012-raspi" }), RULES)).toBeNull();
    expect(aptProtection(pkg({ priority: "important" }), RULES)).toBe("base-system");
    expect(aptProtection(pkg({}), RULES)).toBeNull();

    expect(isAptApplication(pkg({}), false, null)).toBe(true);
    expect(isAptApplication(pkg({}), true, null)).toBe(false);
    expect(isAptApplication(pkg({ section: "libs" }), false, null)).toBe(false);
    expect(isAptApplication(pkg({}), false, "base-system")).toBe(false);
    // Packages EveryOS needs stay visible, locked, so the administrator sees why.
    expect(isAptApplication(pkg({ name: "python3" }), false, "everyos")).toBe(true);

    expect(aptWarnings(pkg({ name: "openssh-server" }))).toEqual(["remote-access"]);
    expect(aptWarnings(pkg({ name: "ubuntu-server", section: "metapackages" }))).toEqual([
      "metapackage",
    ]);
    expect(aptWarnings(pkg({ name: "linux-image-6.8.0-1012-raspi" }))).toEqual(["kernel"]);
    expect(snapProtection("core22", "base")).toBe("snap-system");
    expect(snapProtection("snapd", "app")).toBe("snap-system");
    expect(snapProtection("lxd", "app")).toBeNull();
  });

  it("combines usage evidence", () => {
    expect(combineUsage(1_000, [])).toEqual({});
    expect(
      combineUsage(1_000, [
        { at: 200, by: "file" },
        { at: 600, by: "process" },
        { at: null, by: "service" },
      ]),
    ).toEqual({ usedAt: 600, usedBy: "process" });
    expect(combineUsage(1_000, [{ at: 5_000, by: "file" }])).toEqual({
      usedAt: 1_000,
      usedBy: "file",
    });
    expect(
      combineUsage(1_000, [
        { at: 900, by: "file" },
        { at: null, by: "service", running: true },
      ]),
    ).toEqual({ usedAt: 1_000, usedBy: "service", running: true });
  });

  it("plans APT removals from a simulation with protections, warnings and a stable digest", () => {
    const installed = parseDpkgPackages(DPKG);
    const find = (id: string) => installed.find((entry) => entry.id === id);
    const request: SoftwarePlanRequest = {
      kind: "remove",
      manager: "apt",
      ids: ["nginx"],
      purge: false,
    };
    const base = {
      request,
      find,
      rules: RULES,
      running: (entry: DpkgPackage) => entry.name === "nginx",
      source: "host" as const,
    };
    const plan = aptPlan({
      ...base,
      simulation: parseAptSimulation("Remv nginx [1.24.0-2ubuntu7.1]\nRemv htop [3.3.0-4build1]\n"),
    });
    expect(plan.packages).toEqual([
      { id: "nginx", version: "1.24.0-2ubuntu7.1", size: 1387 * 1024, reason: "selected" },
      { id: "htop", version: "3.3.0-4build1", size: 434 * 1024, reason: "dependent" },
    ]);
    expect(plan.freedBytes).toBe((1387 + 434) * 1024);
    expect(plan.blocked).toEqual([]);
    expect(plan.warnings).toEqual([{ id: "nginx", reason: "running" }]);
    // Same outcome, same digest; ids are compared as a set.
    expect(plan.digest).toBe(planDigest({ ...plan, request: { ...request, ids: ["nginx"] } }));

    const essential = aptPlan({
      ...base,
      simulation: parseAptSimulation(
        "Remv nginx [1.24.0-2ubuntu7.1]\nRemv bash [5.2.21-2ubuntu4]\n",
      ),
    });
    expect(essential.blocked).toEqual([{ id: "bash", reason: "essential" }]);
    expect(essential.digest).not.toBe(plan.digest);

    const installs = aptPlan({
      ...base,
      simulation: parseAptSimulation("Remv nginx [1.24.0-2ubuntu7.1]\nInst nginx-light (1.24)\n"),
    });
    expect(installs.blocked).toEqual([{ id: "nginx-light", reason: "installs-packages" }]);
    expect(aptPlan({ ...base, simulation: parseAptSimulation("") }).blocked).toEqual([
      { id: "apt", reason: "nothing-to-remove" },
    ]);
  });
});

describe("software usage tracker", () => {
  function host() {
    const root = mkdtempSync(join(tmpdir(), "everyos-usage-"));
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    };
    const proc = (pid: number, exe: string, cgroup = "0::/system.slice", cmdline = "") => {
      mkdirSync(join(root, "proc", String(pid)), { recursive: true });
      symlinkSync(exe, join(root, "proc", String(pid), "exe"));
      write(`/proc/${pid}/cgroup`, cgroup);
      write(`/proc/${pid}/cmdline`, cmdline);
    };
    write("/var/lib/dpkg/status", "");
    write("/var/lib/dpkg/info/htop.list", "/.\n/usr\n/usr/bin/htop\n");
    write("/var/lib/dpkg/info/coreutils.list", "/bin/sleep\n");
    write("/var/lib/dpkg/info/unattended-upgrades.list", "/usr/bin/unattended-upgrade\n");
    write("/var/lib/dpkg/info/python3.12.list", "/usr/bin/python3.12\n");
    return { root, write, proc };
  }

  it("records which packages run without keeping commands, users or paths", async () => {
    const { root, proc } = host();
    proc(10, "/usr/bin/htop");
    proc(11, "/usr/bin/sleep");
    proc(12, "/snap/lxd/31333/bin/lxd", "0::/system.slice/snap.lxd.daemon.service");
    proc(
      13,
      "/usr/bin/python3.12",
      "0::/system.slice",
      "/usr/bin/python3\0-u\0/usr/bin/unattended-upgrade\0--secret\0",
    );
    proc(14, "/home/alice/bin/private-tool");
    let now = 1_000_000;
    const statePath = join(root, "state", "software-usage.json");
    const tracker = new SoftwareUsageTracker({
      statePath,
      paths: { root, platform: "linux" },
      now: () => now,
    });
    await tracker.start();
    const snapshot = tracker.snapshot();
    expect(snapshot.observedSince).toBe(1_000_000);
    expect([...snapshot.running].sort()).toEqual([
      "apt:coreutils",
      "apt:htop",
      "apt:python3.12",
      "apt:unattended-upgrades",
      "snap:lxd",
    ]);
    await tracker.stop();

    const saved = readFileSync(statePath, "utf8");
    expect(JSON.parse(saved)).toEqual({
      version: 1,
      observedSince: 1_000_000,
      lastSeen: {
        "apt:coreutils": 1_000_000,
        "apt:htop": 1_000_000,
        "apt:python3.12": 1_000_000,
        "apt:unattended-upgrades": 1_000_000,
        "snap:lxd": 1_000_000,
      },
    });
    expect(saved).not.toContain("secret");
    expect(saved).not.toContain("alice");
    expect(statSync(statePath).mode & 0o777).toBe(0o600);

    // A restart keeps the record and when observation began.
    now = 2_000_000;
    const restarted = new SoftwareUsageTracker({
      statePath,
      paths: { root: join(root, "empty"), platform: "linux" },
      now: () => now,
    });
    await restarted.start();
    expect(restarted.snapshot().observedSince).toBe(1_000_000);
    expect(restarted.snapshot().lastSeen.get("apt:htop")).toBe(1_000_000);
    expect(restarted.snapshot().running.size).toBe(0);
    await restarted.stop();
  });

  it("ignores a damaged or foreign state file", async () => {
    const { root, write } = host();
    write(
      "/state.json",
      JSON.stringify({
        version: 1,
        observedSince: 50,
        lastSeen: { "apt:htop": 40, "shell:rm -rf": 40, "apt:future": 9e15 },
      }),
    );
    const tracker = new SoftwareUsageTracker({
      statePath: join(root, "state.json"),
      paths: { root: join(root, "empty"), platform: "linux" },
      now: () => 100,
    });
    await tracker.start();
    expect([...tracker.snapshot().lastSeen.keys()]).toEqual(["apt:htop"]);
    await tracker.stop();

    write("/broken.json", "{not json");
    const fresh = new SoftwareUsageTracker({
      statePath: join(root, "broken.json"),
      paths: { root: join(root, "empty"), platform: "linux" },
      now: () => 100,
    });
    await fresh.start();
    expect(fresh.snapshot()).toMatchObject({ observedSince: 100 });
    await fresh.stop();
  });
});

async function drain<T>(events: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const event of events) result.push(event);
  return result;
}

describe("software simulator", () => {
  it("removes only a confirmed plan and refuses protected packages", async () => {
    const simulator = createSoftwareSimulator(() => 1_000_000);
    const signal = new AbortController().signal;
    const request: SoftwarePlanRequest = {
      kind: "remove",
      manager: "apt",
      ids: ["cowsay"],
      purge: false,
    };
    const plan = await simulator.plan(request);
    await expect(
      drain(simulator.apply({ action: "remove", request, digest: "0".repeat(64) }, signal)),
    ).rejects.toMatchObject({ kind: "conflict", message: "SOFTWARE_PLAN_CHANGED" });

    const events = await drain(
      simulator.apply({ action: "remove", request, digest: plan.digest }, signal),
    );
    expect(events.at(-1)).toEqual({
      type: "done",
      ok: true,
      exitCode: 0,
      changed: 1,
      busy: false,
      changes: [{ id: "cowsay", kind: "removed", before: "3.03+dfsg2-8", after: null }],
    });
    const inventory = await simulator.inventory("all");
    expect(inventory.entries.some((entry) => entry.id === "cowsay")).toBe(false);
    expect((await simulator.plan(request)).blocked).toEqual([
      { id: "cowsay", reason: "not-installed" },
    ]);

    const python: SoftwarePlanRequest = { ...request, ids: ["python3"] };
    const blocked = await simulator.plan(python);
    await expect(
      drain(simulator.apply({ action: "remove", request: python, digest: blocked.digest }, signal)),
    ).rejects.toMatchObject({ kind: "blocked" });
  });
});
