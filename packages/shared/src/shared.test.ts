import { describe, expect, it } from "vitest";
import {
  debianReleaseVersion,
  isDebianReleaseVersion,
  negotiateLocale,
  isLocale,
  SUPPORTED_LOCALES,
  PERMISSIONS,
  permissionsForRole,
  roleHasPermission,
  ROLE_PERMISSIONS,
} from "./index.ts";

describe("roles", () => {
  it("gives administrators every permission", () => {
    expect(permissionsForRole("admin").sort()).toEqual([...PERMISSIONS].sort());
  });

  it("keeps viewers read-only on host resources while allowing personal preferences", () => {
    expect(roleHasPermission("viewer", "preferences:manage")).toBe(true);
    for (const permission of ROLE_PERMISSIONS.viewer) {
      if (permission === "preferences:manage") continue;
      expect(permission.endsWith(":read")).toBe(true);
    }
  });

  it("does not give operators administrative or terminal access", () => {
    for (const permission of [
      "users:manage",
      "settings:manage",
      "catalogs:manage",
      "terminal:access",
      "audit:read",
    ] as const) {
      expect(roleHasPermission("operator", permission)).toBe(false);
    }
    expect(roleHasPermission("operator", "docker:manage")).toBe(true);
  });

  it("makes every viewer permission available to operators", () => {
    for (const permission of ROLE_PERMISSIONS.viewer)
      expect(roleHasPermission("operator", permission)).toBe(true);
  });
});

describe("locale negotiation", () => {
  it("picks the first supported language and defaults to English", () => {
    expect(negotiateLocale(["de-DE", "en-US"])).toBe("de");
    expect(negotiateLocale(["tr"])).toBe("tr");
    expect(negotiateLocale(["fr"])).toBe("fr");
    expect(negotiateLocale(["ar", "en-US"])).toBe("en");
    expect(negotiateLocale(["ar"])).toBe("en");
  });

  it.each(SUPPORTED_LOCALES)("accepts %s and its regional browser tag", (locale) => {
    expect(isLocale(locale)).toBe(true);
    expect(negotiateLocale([`${locale.toUpperCase()}-XX`])).toBe(locale);
  });
});

describe("Debian release versions", () => {
  it("accepts every version that EveryOS packages use and rejects other forms", () => {
    for (const version of ["0.1.63", "0.1.63-beta.2", "2026.12.1", "2026.12.1-beta.10"])
      expect(isDebianReleaseVersion(debianReleaseVersion(version))).toBe(true);
    // Packages never contain the SemVer spelling: Debian would read it as a package revision.
    for (const version of ["2026.12.1-beta.1", "2026.12.1~beta.0", "2026.12.1~beta", "", "1.0"])
      expect(isDebianReleaseVersion(version)).toBe(false);
  });
});
