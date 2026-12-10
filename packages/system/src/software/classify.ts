import type { SoftwareProtection, SoftwareWarning } from "@everyos/shared";
import type { DpkgPackage } from "./parse.ts";

/*
 * Removal rules. Protections are absolute: EveryOS never removes these
 * packages. Warnings only explain consequences before the administrator
 * confirms. Names cover APT, Snap and Flatpak spellings of the same software.
 */

const REMOTE_ACCESS = new Set([
  "openssh-server",
  "openssh-sftp-server",
  "ssh",
  "dropbear",
  "dropbear-bin",
  "tailscale",
  "netbird",
  "zerotier-one",
  "wireguard",
  "wireguard-tools",
  "cloudflared",
  "openvpn",
]);

const NETWORK = new Set([
  "network-manager",
  "netplan.io",
  "ifupdown",
  "dhcpcd",
  "dhcpcd5",
  "dhcpcd-base",
  "isc-dhcp-client",
  "wpasupplicant",
  "systemd-resolved",
  "resolvconf",
  "nftables",
  "iptables",
  "ufw",
  "firewalld",
]);

const CONTAINERS = new Set([
  "docker",
  "docker-ce",
  "docker-ce-cli",
  "docker.io",
  "docker-compose-plugin",
  "docker-buildx-plugin",
  "containerd",
  "containerd.io",
  "podman",
  "runc",
  "crun",
  "lxd",
  "microk8s",
]);

const KERNEL =
  /^(?:linux-(?:image|modules|headers)-|raspberrypi-kernel|raspi-firmware|linux-firmware)/;

const baseName = (id: string) => id.split(":")[0]!;

export interface AptRules {
  /** Names EveryOS depends on (alternatives included). */
  everyosDependencies: ReadonlySet<string>;
  /** `uname -r` of the running kernel. */
  kernel: string;
}

export function aptProtection(pkg: DpkgPackage, rules: AptRules): SoftwareProtection | null {
  if (pkg.essential) return "essential";
  if (pkg.name === "everyos" || rules.everyosDependencies.has(pkg.name)) return "everyos";
  if (pkg.name === "raspberrypi-kernel" || (rules.kernel && pkg.name.endsWith(`-${rules.kernel}`)))
    return "running-kernel";
  if (pkg.priority === "required" || pkg.priority === "important") return "base-system";
  return null;
}

/** What an administrator installed, as opposed to libraries and the base system. */
export function isAptApplication(
  pkg: DpkgPackage,
  automatic: boolean,
  protection: SoftwareProtection | null,
): boolean {
  return (
    !automatic &&
    protection !== "essential" &&
    protection !== "base-system" &&
    !/(?:^|\/)(?:libs|oldlibs|metapackages)$/.test(pkg.section)
  );
}

export function aptWarnings(pkg: DpkgPackage): SoftwareWarning[] {
  const warnings = nameWarnings(pkg.name);
  if (/(?:^|\/)metapackages$/.test(pkg.section)) warnings.push("metapackage");
  if (KERNEL.test(pkg.name)) warnings.push("kernel");
  return warnings;
}

export function nameWarnings(id: string): SoftwareWarning[] {
  const name = baseName(id);
  const warnings: SoftwareWarning[] = [];
  if (REMOTE_ACCESS.has(name)) warnings.push("remote-access");
  if (NETWORK.has(name)) warnings.push("network");
  if (CONTAINERS.has(name)) warnings.push("containers");
  return warnings;
}

/** Snap types that other snaps or the system itself need. */
export function snapProtection(name: string, type: string): SoftwareProtection | null {
  return name === "snapd" || ["base", "os", "snapd", "kernel", "gadget", "core"].includes(type)
    ? "snap-system"
    : null;
}
