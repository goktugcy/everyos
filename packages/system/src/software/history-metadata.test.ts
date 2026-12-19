import { describe, expect, it } from "vitest";
import { appStreamReleaseNotes, debianReleaseNotes } from "./history-metadata.ts";

describe("package history release notes", () => {
  it("selects the exact Debian package version, including its epoch", () => {
    const changelog = `curl (2:8.9.1-1) stable; urgency=medium

  * A newer release.

 -- Maintainer <dev@example.test>  Tue, 01 Dec 2026 12:00:00 +0000

curl (2:8.9.0-2) stable; urgency=high

  * Fixed a connection issue.

 -- Maintainer <dev@example.test>  Mon, 30 Nov 2026 12:00:00 +0000
`;
    expect(debianReleaseNotes(changelog, "2:8.9.0-2")).toContain("Fixed a connection issue.");
    expect(debianReleaseNotes(changelog, "2:8.9.0-2")).not.toContain("A newer release.");
    expect(debianReleaseNotes(changelog, "8.9.0-2")).toBeNull();
  });

  it("extracts Flatpak AppStream descriptions as plain version-matched text", () => {
    const data = `<releases>
      <release version="3.0" />
      <release version="2.0"><description><p>Added export &amp; import.</p><ul><li>Smaller files.</li></ul></description></release>
      <release version="1.0"><description><p>Initial release.</p></description></release>
    </releases>`;
    expect(appStreamReleaseNotes(data, "2.0")).toBe("Added export & import.\n• Smaller files.");
    expect(appStreamReleaseNotes(data, "3.0")).toBeNull();
  });
});
