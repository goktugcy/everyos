import type { UpdatePackageChange } from "@everyos/shared";

export const HISTORY_PACKAGE_LIMIT = 2000;

const PACKAGE = "([a-z0-9][a-z0-9+.-]{0,127}(?::[a-z0-9-]{1,64})?)";
const VERSION = "([0-9A-Za-z.+:~_-]{1,128})";
const UNPACK = new RegExp(
  `^Unpacking ${PACKAGE} \\(${VERSION}\\)(?: over \\(${VERSION}\\))? \\.\\.\\.$`,
);
const CONFIGURE = new RegExp(`^Setting up ${PACKAGE} \\(${VERSION}\\) \\.\\.\\.$`);
const REMOVE = new RegExp(`^(?:Removing|Purging) ${PACKAGE} \\(${VERSION}\\) \\.\\.\\.$`);

/** APT emits the versions before configuring; ignore unpack-only operations and triggers. */
export class AptPackageHistory {
  readonly #unpacked = new Map<string, UpdatePackageChange>();
  readonly #changes = new Map<string, UpdatePackageChange>();

  line(text: string): void {
    const unpack = UNPACK.exec(text);
    if (unpack && this.#unpacked.size < HISTORY_PACKAGE_LIMIT) {
      const [, id, after, before] = unpack;
      this.#unpacked.set(id!, {
        id: id!,
        kind: before ? "upgraded" : "installed",
        before: before ?? null,
        after: after!,
      });
      return;
    }
    const configured = CONFIGURE.exec(text);
    const unpacked = configured && this.#unpacked.get(configured[1]!);
    if (unpacked && unpacked.after === configured?.[2]) {
      this.#changes.set(unpacked.id, unpacked);
      return;
    }
    const removed = REMOVE.exec(text);
    if (removed && this.#changes.size < HISTORY_PACKAGE_LIMIT) {
      const [, id, before] = removed;
      this.#changes.set(id!, { id: id!, kind: "removed", before: before!, after: null });
    }
  }

  changes(): UpdatePackageChange[] {
    return [...this.#changes.values()];
  }
}
