import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { dirname, join } from "node:path";
import { tmpdir, uptime } from "node:os";
import { fileURLToPath } from "node:url";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { capabilityInfo, type AppCapability } from "../../packages/app-manifest/src/index.ts";
import { CSRF_HEADER } from "../../packages/shared/src/index.ts";
import { utilityDevice, utilitySnapshot } from "../../official-apps/disk/test/fixture.ts";
import { makePdf } from "../../official-apps/pdf/test/make-pdf.ts";
import { signIn } from "./helpers.ts";
import { startDnsFixture } from "./dns-fixture.ts";
import { startTlsFixture } from "./tls-fixture.ts";
import { startHttpFixture } from "./http-fixture.ts";
import { startSqlFixture } from "./database-fixture.ts";
import { makeImage } from "./image-fixture.ts";
import { appMeasurementEnvironment, measureAppLaunch } from "./app-measurements.ts";

/*
 * EveryOS's official apps (official-apps/*), built and signed into the fixture's official registry,
 * installed and used in a real browser on a real EveryOS: in their sandbox, through the bridge.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "../../official-apps");
const OFFICIAL = readdirSync(root)
  .filter((slug) => existsSync(join(root, slug, "manifest.json")))
  .sort()
  .map((slug) => {
    const manifest = JSON.parse(readFileSync(join(root, slug, "manifest.json"), "utf8")) as {
      id: string;
      permissions: AppCapability[];
    };
    const tr = JSON.parse(readFileSync(join(root, slug, "public/locales/tr.json"), "utf8")) as {
      app: { name: string };
    };
    return { slug, id: manifest.id, permissions: manifest.permissions, name: tr.app.name };
  });

/** An API call made by the signed-in page itself (so it also works over EVERYOS_E2E_HTTP_HOST). */
function api(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; text: string }> {
  return page.evaluate(
    async ({ method, path, body, header }) => {
      const session = (await (await fetch("/api/auth/session")).json()) as { csrfToken: string };
      const response = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json", [header]: session.csrfToken },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, text: await response.text() };
    },
    { method, path, body, header: CSRF_HEADER },
  );
}

/** Installs through the API, then reloads so the desktop lists the app (the store UI does both). */
async function install(page: Page, app: (typeof OFFICIAL)[number]) {
  const approve = app.permissions.filter(
    (capability) => capabilityInfo(capability).risk !== "standard",
  );
  const response = await api(page, "POST", "/api/desktop-apps/installed", {
    registryId: "official",
    appId: app.id,
    approve,
  });
  expect(response.status, response.text).toBe(201);
  await page.reload();
  await expect(page.getByTestId("desktop").or(page.getByTestId("mobile-shell"))).toBeVisible();
}

async function open(page: Page, name: string, appId: string) {
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Uygulama veya komut ara…" }).fill(name);
  await page.getByRole("option").filter({ hasText: name }).first().click();
  const window = page.locator(`[data-app-id="everyos.desktop.${appId}"]`);
  await expect(window).toBeVisible();
  await expect(window.getByTestId("desktop-app-frame")).toHaveAttribute("data-phase", "ready");
  return { window, frame: window.frameLocator('[data-testid="desktop-app-frame"]') };
}

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
  expect((await api(page, "POST", "/api/desktop-apps/registries/official/sync", {})).status).toBe(
    200,
  );
});

test("every official app installs, starts in its sandbox and shows no error", async ({
  page,
  browser,
}) => {
  test.setTimeout(60_000 + OFFICIAL.length * 20_000);
  const errors: string[] = [];
  const measurements: {
    appId: string;
    observation: Awaited<ReturnType<ReturnType<typeof measureAppLaunch>["ready"]>>;
  }[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const app of OFFICIAL) {
    await test.step(app.slug, async () => {
      await install(page, app);
      const measurement =
        process.env.EVERYOS_APP_MEASUREMENTS === "1" ? measureAppLaunch(page) : null;
      try {
        const { window, frame } = await open(page, app.name, app.id);
        await expect(frame.locator("#app > *").first()).toBeVisible();
        await expect(frame.getByTestId("error-state")).toHaveCount(0);
        await expect(frame.locator("body")).not.toContainText("EveryOS did not connect");
        if (measurement)
          measurements.push({ appId: app.id, observation: await measurement.ready(window) });
        await window.getByRole("button", { name: "Kapat" }).first().click();
        await expect(window).toHaveCount(0);
      } finally {
        measurement?.stop();
        await api(page, "DELETE", `/api/desktop-apps/installed/${app.id}`, { confirm: true });
      }
    });
  }
  expect(errors).toEqual([]);
  if (process.env.EVERYOS_APP_MEASUREMENTS === "1") {
    expect(measurements).toHaveLength(OFFICIAL.length);
    const path = test.info().outputPath("official-app-measurements.json");
    writeFileSync(
      path,
      JSON.stringify(
        {
          format: "everyos-official-app-measurements/1",
          observedAt: new Date().toISOString(),
          environment: appMeasurementEnvironment(browser.version()),
          measurements,
        },
        null,
        2,
      ) + "\n",
    );
    await test
      .info()
      .attach("official-app-measurements", { path, contentType: "application/json" });
  }
});

test.describe("Notes", () => {
  const notes = OFFICIAL.find((app) => app.slug === "notes")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${notes.id}`, { confirm: true });
  });

  const editor = (frame: FrameLocator) => frame.getByRole("textbox", { name: "Not metni" });

  test("writes Markdown, keeps it across reloads and adds notes from its widget", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await install(page, notes);

    let { window, frame } = await open(page, notes.name, notes.id);
    await expect(frame.getByText("Henüz not yok")).toBeVisible();
    await frame.getByRole("button", { name: "Yeni not" }).first().click();
    await editor(frame).fill(
      "# Alışveriş\n\n- [ ] süt\n- **ekmek**\n\n<img src=x onerror=alert(1)>",
    );
    // Rendered in the sandbox, raw HTML shown as text.
    const preview = frame.locator(".notes-preview");
    await expect(preview.locator("h1")).toHaveText("Alışveriş");
    await expect(preview.locator("input[type=checkbox]")).toBeDisabled();
    await expect(preview.locator("strong")).toHaveText("ekmek");
    await expect(preview.locator("img")).toHaveCount(0);
    await expect(preview).toContainText("<img src=x onerror=alert(1)>");
    await expect(frame.getByRole("status").filter({ hasText: "Kaydedildi" })).toBeVisible();
    // The window is titled after the note.
    await expect(window).toContainText("Alışveriş");

    // After a reload, the window comes back at the same note.
    await page.reload();
    await expect(page.getByTestId("desktop")).toBeVisible();
    window = page.locator(`[data-app-id="everyos.desktop.${notes.id}"]`);
    await expect(window).toBeVisible();
    frame = window.frameLocator('[data-testid="desktop-app-frame"]');
    await expect(editor(frame)).toHaveValue(/# Alışveriş/);

    // The Quick note widget adds a note the app then lists, and opens it there.
    const sidebar = page.getByTestId("widget-sidebar");
    if (!(await sidebar.isVisible())) await page.getByTestId("widget-sidebar-toggle").click();
    await sidebar.getByRole("button", { name: "Widget ekle…" }).first().click();
    const gallery = page.getByRole("dialog", { name: "Widget galerisi" });
    await gallery.getByRole("tab", { name: "Uygulamalar", exact: true }).click();
    await gallery.getByRole("button", { name: "Ekle: Hızlı not" }).click();
    await page.keyboard.press("Escape");
    const widget = sidebar.locator(`[data-testid="widget"][data-widget="${notes.id}#quick"]`);
    await expect(widget).toBeVisible();
    const quick = widget.frameLocator('[data-testid="desktop-app-frame"]');
    await quick.getByRole("textbox", { name: "Hızlı bir not yazın…" }).fill("Tesisatçıyı ara");
    await quick.getByRole("button", { name: "Not ekle" }).click();
    await expect(quick.getByRole("status")).toHaveText("Not eklendi");
    await quick.getByRole("button", { name: "Tesisatçıyı ara" }).click();
    await expect(editor(frame)).toHaveValue("Tesisatçıyı ara");
    await expect(frame.locator(".notes-row-title")).toHaveText(["Tesisatçıyı ara", "Alışveriş"]);
  });
});

test.describe("Regex Tester", () => {
  const regex = OFFICIAL.find((app) => app.slug === "regex")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${regex.id}`, { confirm: true });
  });

  test("matches in its worker and stops runaway expressions", async ({ page }) => {
    test.setTimeout(60_000);
    await install(page, regex);
    const { frame } = await open(page, regex.name, regex.id);
    const pattern = frame.getByRole("textbox", { name: "Düzenli ifade" });
    const text = frame.getByRole("textbox", { name: "Test metni" });
    await pattern.fill(String.raw`(\d+)-(\d+)`);
    await text.fill("10-20 ve 3-4");
    await expect(frame.locator(".rx-highlight mark")).toHaveText(["10-20", "3-4"]);
    // Catastrophic backtracking: the worker is stopped, the window stays responsive.
    await pattern.fill("(a+)+$");
    await text.fill(`${"a".repeat(40)}!`);
    await expect(frame.locator(".rx-status")).toContainText("Durduruldu", { timeout: 10_000 });
    await pattern.fill("a");
    await expect(frame.locator(".rx-status")).toContainText("40 eşleşme");
  });
});

test.describe("Diff Viewer", () => {
  const diff = OFFICIAL.find((app) => app.slug === "diff")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${diff.id}`, { confirm: true });
  });

  test("compares side by side and inline, and moves between changes", async ({ page }) => {
    test.setTimeout(60_000);
    await install(page, diff);
    const { frame } = await open(page, diff.name, diff.id);
    const original = frame.getByRole("textbox", { name: "Özgün" });
    const changed = frame.getByRole("textbox", { name: "Değişmiş" });
    await original.fill("bir\niki\nüç\ndört\n");
    await changed.fill("bir\nİKİ\nüç\ndört\nbeş\n");
    await expect(frame.locator(".diff-position")).toHaveText("2 değişiklik");
    await expect(frame.locator(".diff-added")).toHaveText("+2");
    await expect(frame.locator(".diff-removed")).toHaveText("−1");
    // Two aligned editors next to each other, with the changed words marked.
    const [left, right] = await Promise.all([
      frame.locator(".cm-merge-a").boundingBox(),
      frame.locator(".cm-merge-b").boundingBox(),
    ]);
    expect(left!.width).toBeGreaterThan(200);
    expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width - 1);
    await expect(frame.locator(".cm-merge-b .cm-changedText").first()).toHaveText("İKİ");
    await frame.getByRole("button", { name: "Sonraki değişiklik (F7)" }).click();
    await expect(frame.locator(".diff-position")).toHaveText("1 / 2");
    await page.keyboard.press("F7");
    await expect(frame.locator(".diff-position")).toHaveText("2 / 2");
    await frame.getByRole("tab", { name: "Satır içi" }).click();
    // The removed line is shown above its replacement (pure insertions get an empty widget).
    await expect(frame.locator(".cm-deletedChunk", { hasText: "iki" })).toHaveCount(1);
    await expect(frame.locator(".cm-editor")).toHaveCount(1);
  });
});

test.describe("Code Editor", () => {
  const code = OFFICIAL.find((app) => app.slug === "code")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${code.id}`, { confirm: true });
  });

  test("opens a workspace folder the person picks, edits and saves a file in it", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await install(page, code);
    const project = `kod-projesi-${test.info().retry}-${Date.now()}`;
    for (const [path, name] of [
      ["Belgeler", project],
      [`Belgeler/${project}`, "src"],
    ])
      expect(
        (await api(page, "POST", "/api/files/mkdir", { root: "home", path, name })).status,
      ).toBe(201);
    expect(
      await page.evaluate(
        async ({ header, project }) => {
          const session = (await (await fetch("/api/auth/session")).json()) as {
            csrfToken: string;
          };
          const response = await fetch(
            `/api/files/upload?root=home&path=Belgeler/${project}/src&name=main.ts`,
            {
              method: "POST",
              headers: { [header]: session.csrfToken },
              body: "export const answer = 42;\n",
            },
          );
          return response.status;
        },
        { header: CSRF_HEADER, project },
      ),
    ).toBe(201);

    const { window, frame } = await open(page, code.name, code.id);
    await frame.getByRole("button", { name: "Klasör aç…" }).first().click();
    const picker = window.getByTestId("desktop-app-file-picker");
    await expect(picker).toContainText("Klasör seç");
    await picker.getByRole("option", { name: project }).click();
    await picker.getByRole("button", { name: "Bu klasörü seç" }).click();

    await frame.getByRole("treeitem", { name: "src" }).click();
    await frame.getByRole("treeitem", { name: "main.ts" }).click();
    await expect(frame.getByRole("tab", { name: "main.ts" })).toBeVisible();
    const content = frame.getByRole("textbox", { name: "main.ts içeriği" });
    await expect(content).toContainText("export const answer = 42;");
    // Highlighted as TypeScript, with the minimap drawn next to the text.
    await expect(content.locator("span").first()).toBeVisible();
    const minimap = frame.locator(".cm-minimap-gutter canvas");
    await expect(minimap).toBeVisible();
    expect((await minimap.boundingBox())!.width).toBeGreaterThan(20);

    await content.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("// e2e");
    // Screen readers hear the unsaved mark as words.
    await expect(
      frame.getByRole("tab", { name: "Kaydedilmemiş değişiklikler main.ts" }),
    ).toBeVisible();
    await page.keyboard.press("ControlOrMeta+s");
    await expect(frame.getByRole("tab", { name: "main.ts", exact: true })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(async (project) => {
          const response = await fetch(
            `/api/files/text?root=home&path=Belgeler/${project}/src/main.ts`,
          );
          return ((await response.json()) as { content: string }).content;
        }, project),
      )
      .toBe("export const answer = 42;\n// e2e");
  });
});

test.describe("Mobile text editor", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 812 } });
  const editor = OFFICIAL.find((app) => app.slug === "text")!;
  const installed = `/api/desktop-apps/installed/${editor.id}`;

  test.beforeEach(async ({ page }) => {
    await api(page, "DELETE", installed, { confirm: true });
    await install(page, editor);
  });
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", installed, { confirm: true });
  });

  test("opens from the launcher and from a text file, then returns to Files", async ({ page }) => {
    const name = `mobile-${Date.now()}.txt`;
    try {
      const written = await api(page, "PUT", "/api/files/text", {
        root: "dev",
        path: name,
        content: "Selected on mobile",
        etag: null,
      });
      expect(written.status).toBe(200);
      const shell = page.getByTestId("mobile-shell");
      const frame = shell.frameLocator('[data-testid="desktop-app-frame"]');
      await shell.getByRole("button", { name: editor.name, exact: true }).tap();
      // A loaded frame alone does not prove that the editor fetched its translations.
      await expect(frame.getByRole("textbox", { name: "Adsız 1 metni" })).toBeVisible();
      await shell.getByRole("button", { name: "Geri", exact: true }).tap();
      await shell.getByRole("button", { name: "Dosyalar", exact: true }).tap();
      await shell.getByRole("button", { name: "Konumlar", exact: true }).tap();
      await page.getByRole("dialog").getByRole("button", { name: "Development files" }).tap();
      const file = shell.getByTestId("file-row").filter({ hasText: name });
      await file.tap();
      await expect(frame.getByRole("textbox", { name: `${name} metni` })).toContainText(
        "Selected on mobile",
      );
      await expect(frame.getByRole("tab")).toHaveCount(1);
      const save = frame.getByRole("button", { name: "Kaydet", exact: true });
      await expect(save).toBeVisible();
      expect((await save.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      expect((await save.boundingBox())?.width).toBeGreaterThanOrEqual(44);
      await page.screenshot({
        path: test.info().outputPath("mobile-official.png"),
        animations: "disabled",
      });
      await shell.getByRole("button", { name: "Geri", exact: true }).tap();
      await expect(file).toBeVisible();
    } finally {
      await api(page, "POST", "/api/files/delete", { root: "dev", paths: [name], confirm: true });
    }
  });

  test("a stalled editor offers retry and a selected file opens in the built-in editor", async ({
    page,
  }) => {
    const name = `mobile-fallback-${Date.now()}.txt`;
    const shell = page.getByTestId("mobile-shell");
    const written = await api(page, "PUT", "/api/files/text", {
      root: "dev",
      path: name,
      content: "Recover this document",
      etag: null,
    });
    expect(written.status).toBe(200);
    try {
      await page.clock.install();
      await page.route("**/app-runtime/**/app.js", (route) => route.abort());
      const loading = page.waitForRequest("**/app-runtime/**/app.js");
      await shell.getByRole("button", { name: editor.name, exact: true }).tap();
      await loading;
      await expect(shell.getByTestId("desktop-app-frame")).toBeVisible();
      await page.clock.fastForward(16_000);
      await expect(shell.getByRole("button", { name: "Yeniden yükle" })).toBeVisible();
      await shell.getByRole("button", { name: "Geri", exact: true }).tap();
      await shell.getByRole("button", { name: "Dosyalar", exact: true }).tap();
      await shell.getByRole("button", { name: "Konumlar", exact: true }).tap();
      await page.getByRole("dialog").getByRole("button", { name: "Development files" }).tap();
      const file = shell.getByTestId("file-row").filter({ hasText: name });
      const granted = page.waitForResponse("**/api/app-sdk/files/grants");
      await file.tap();
      await (await granted).finished();
      await page.clock.fastForward(16_000);
      await expect(shell.getByTestId("editor-app").getByRole("textbox")).toHaveValue(
        "Recover this document",
      );
      await shell.getByRole("button", { name: "Geri", exact: true }).tap();
      await expect(file).toBeVisible();
    } finally {
      await api(page, "POST", "/api/files/delete", { root: "dev", paths: [name], confirm: true });
    }
  });
});

test.describe("PDF Viewer", () => {
  const pdf = OFFICIAL.find((app) => app.slug === "pdf")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${pdf.id}`, { confirm: true });
  });

  test("Files offers installation for PDFs and opens selected documents in the same viewer", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await api(page, "DELETE", `/api/desktop-apps/installed/${pdf.id}`, { confirm: true });
    const suffix = Date.now();
    const firstName = `default-first-${suffix}.pdf`;
    const secondName = `default-second-${suffix}.pdf`;
    for (const [name, title] of [
      [firstName, "First selected PDF"],
      [secondName, "Second selected PDF"],
    ]) {
      const bytes = makePdf({ pages: [[title!]] });
      expect(
        await page.evaluate(
          async ({ name, data, header }) => {
            const session = (await (await fetch("/api/auth/session")).json()) as {
              csrfToken: string;
            };
            return (
              await fetch(`/api/files/upload?root=home&path=Belgeler&name=${name}`, {
                method: "POST",
                headers: { [header]: session.csrfToken },
                body: new Uint8Array(data),
              })
            ).status;
          },
          { name, data: [...bytes], header: CSRF_HEADER },
        ),
      ).toBe(201);
    }
    await page.reload();
    const showFiles = async () => {
      await expect(page.getByTestId("desktop")).toBeVisible();
      await page.getByTestId("dock").locator('[data-dock-item="everyos.files"] button').click();
    };
    await showFiles();
    const files = page.locator('[data-app-id="everyos.files"]');
    await files
      .getByTestId("files-sidebar")
      .getByRole("button", { name: "Belgeler", exact: true })
      .click();
    const downloads: string[] = [];
    page.on("download", (download) => downloads.push(download.suggestedFilename()));
    await files.locator(`[data-name="${firstName}"]`).dblclick();
    const dialog = page.getByRole("dialog").filter({ has: page.getByTestId("desktop-app-dialog") });
    await expect(dialog).toContainText("PDF Viewer");
    const before = JSON.parse((await api(page, "GET", "/api/desktop-apps/installed")).text) as {
      apps: Array<{ appId: string }>;
    };
    expect(before.apps.some((app) => app.appId === pdf.id)).toBe(false);
    expect(downloads).toEqual([]);
    await dialog.getByRole("button", { name: "Kur", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Aç", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "Kapat", exact: true }).first().click();
    await showFiles();
    await files.locator(`[data-name="${firstName}"]`).dblclick();
    const window = page.locator(`[data-app-id="everyos.desktop.${pdf.id}"]`);
    const frame = window.frameLocator('[data-testid="desktop-app-frame"]');
    await expect(frame.locator(".textLayer")).toContainText("First selected PDF");
    await showFiles();
    await files.locator(`[data-name="${secondName}"]`).dblclick();
    await expect(window).toHaveCount(1);
    await expect(frame.locator(".textLayer")).toContainText("Second selected PDF");
    await expect(page.getByTestId("desktop-app-file-picker")).toHaveCount(0);
    expect(downloads).toEqual([]);
  });

  test("renders, searches, navigates, remembers the place and prints a document", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await install(page, pdf);
    const bytes = makePdf({
      // Five pages: the third can scroll to the top (the current page is the first one in view).
      pages: [
        ["Hello EveryOS"],
        ["Second page", "search target"],
        ["Third page"],
        ["Four"],
        ["Five"],
      ],
      outline: [
        { title: "Chapter 1", page: 1 },
        { title: "Chapter 3", page: 3 },
      ],
    });
    expect(
      await page.evaluate(
        async ({ header, data }) => {
          const session = (await (await fetch("/api/auth/session")).json()) as {
            csrfToken: string;
          };
          const response = await fetch(
            "/api/files/upload?root=home&path=Belgeler&name=kilavuz.pdf",
            {
              method: "POST",
              headers: { [header]: session.csrfToken },
              body: new Uint8Array(data),
            },
          );
          return response.status;
        },
        { header: CSRF_HEADER, data: [...bytes] },
      ),
    ).toBe(201);

    const opened = await open(page, pdf.name, pdf.id);
    const window = opened.window;
    let frame = opened.frame;
    await frame.getByRole("button", { name: "PDF aç…" }).first().click();
    const picker = window.getByTestId("desktop-app-file-picker");
    await picker.getByRole("option", { name: "kilavuz.pdf" }).click();
    await picker.getByRole("button", { name: "Aç" }).click();

    // pdf.js in its worker: drawn pages with a selectable text layer, and thumbnails.
    await expect(frame.locator(".pdf-page-count")).toHaveText("/ 5");
    await expect(frame.locator(".textLayer").first()).toContainText("Hello EveryOS");
    const firstPage = frame.locator(".pdfViewer .page canvas").first();
    await expect(firstPage).toBeVisible();
    expect((await firstPage.boundingBox())!.width).toBeGreaterThan(200);
    await expect(frame.locator(".pdf-thumb-canvas")).toHaveCount(5);
    await expect(frame.locator(".pdf-thumb-canvas").first()).toHaveAttribute("height", "155");

    await frame.getByRole("button", { name: "Sonraki sayfa" }).click();
    await expect(frame.getByRole("textbox", { name: "Sayfa numarası" })).toHaveValue("2");

    await frame
      .getByRole("button", { name: "Belgede bul (Ctrl+F)" })
      .or(frame.getByRole("button", { name: "Belgede bul (⌘F)" }))
      .click();
    await frame.getByRole("textbox", { name: "Bul" }).fill("target");
    await expect(frame.locator(".pdf-find-status")).toHaveText("1 / 1 eşleşme");
    await expect(frame.locator(".textLayer .highlight").first()).toBeVisible();
    await frame.getByRole("button", { name: "Aramayı kapat" }).click();

    await frame.getByRole("tab", { name: "Ana hatlar" }).click();
    await frame.getByRole("button", { name: "Chapter 3" }).click();
    await expect(frame.getByRole("textbox", { name: "Sayfa numarası" })).toHaveValue("3");

    await frame.getByRole("button", { name: "Sağa döndür" }).click();
    const third = frame.locator('.pdfViewer .page[data-page-number="3"]');
    await expect
      .poll(async () => {
        const box = await third.boundingBox();
        return box ? box.width > box.height : false;
      })
      .toBe(true);
    await frame.getByRole("button", { name: "Bu sayfaya yer imi ekle" }).click();
    await frame.getByRole("tab", { name: "Yer imleri" }).click();
    await expect(frame.locator(".pdf-bookmark-label")).toHaveText(["Sayfa 3"]);

    // Printing: every page is drawn for the print dialog (the dialog itself is the browser's).
    const app = page.frames().find((candidate) => candidate.url().includes("/app-runtime/"))!;
    await app.evaluate(() => {
      // `globalThis`: the page's window (`window` here is the app window's locator).
      const target = globalThis as unknown as { print: () => void; printed: number };
      target.print = () => {
        target.printed = document.querySelectorAll(".pdf-print img").length;
      };
    });
    await frame.getByRole("button", { name: /^Yazdır/ }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { printed?: number }).printed))
      .toBe(5);

    // Reopened from the recent list: the same page, rotation and bookmark.
    await window.getByRole("button", { name: "Kapat" }).first().click();
    ({ frame } = await open(page, pdf.name, pdf.id));
    await frame.getByRole("button", { name: /kilavuz\.pdf/ }).click();
    await expect(frame.getByRole("textbox", { name: "Sayfa numarası" })).toHaveValue("3");
    await frame.getByRole("tab", { name: "Yer imleri" }).click();
    await expect(frame.locator(".pdf-bookmark-label")).toHaveText(["Sayfa 3"]);
    await expect
      .poll(async () => {
        const box = await frame.locator('.pdfViewer .page[data-page-number="3"]').boundingBox();
        return box ? box.width > box.height : false;
      })
      .toBe(true);
  });
});

test.describe("Calendar", () => {
  const calendar = OFFICIAL.find((app) => app.slug === "calendar")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${calendar.id}`, { confirm: true });
  });

  test("adds a repeating event and shows it in the month and week views", async ({ page }) => {
    test.setTimeout(60_000);
    await install(page, calendar);
    const { frame } = await open(page, calendar.name, calendar.id);
    await frame.getByRole("button", { name: "Yeni etkinlik" }).first().click();
    const dialog = frame.getByRole("dialog", { name: "Yeni etkinlik" });
    await dialog.getByRole("textbox", { name: "Başlık" }).fill("Spor");
    await dialog.locator('input[type="time"]').first().fill("18:00");
    await dialog.getByRole("combobox", { name: "Yinele" }).selectOption("daily");
    await dialog.getByRole("button", { name: "Kaydet" }).click();
    await expect(dialog).toHaveCount(0);
    // Every day from today on: a chip in each remaining day of the month grid.
    await expect(frame.locator(".cal-chip-title", { hasText: "Spor" }).first()).toBeVisible();
    expect(await frame.locator(".cal-chip-title", { hasText: "Spor" }).count()).toBeGreaterThan(5);

    await frame.getByRole("tab", { name: "Hafta" }).click();
    const block = frame.locator(".cal-block", { hasText: "Spor" }).first();
    await expect(block).toBeVisible();
    // 18:00 → 19:00: an hour tall in the time grid, below the 17:00 line.
    const box = (await block.boundingBox())!;
    expect(box.height).toBeGreaterThan(40);
    expect(await block.evaluate((element) => (element as HTMLElement).style.top)).toBe("864px");
  });
});

test.describe("Whiteboard", () => {
  const whiteboard = OFFICIAL.find((app) => app.slug === "whiteboard")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${whiteboard.id}`, { confirm: true });
  });

  test("draws, keeps the board, and exports it as SVG and PNG", async ({ page }) => {
    test.setTimeout(120_000);
    const problems: string[] = [];
    page.on("console", (message) => {
      // Excalidraw's in-browser glyph subsetting needs eval, which apps may not use: it embeds
      // the whole font files instead (and says so). Anything else the policy blocks is a problem.
      if (
        /Content Security Policy|Refused to/.test(message.text()) &&
        !message.text().startsWith("Skipped glyph subsetting")
      )
        problems.push(message.text());
    });
    page.on("requestfailed", (request) =>
      problems.push(`${request.url()} ${request.failure()?.errorText}`),
    );
    await install(page, whiteboard);
    let { window, frame } = await open(page, whiteboard.name, whiteboard.id);
    const canvas = frame.locator("canvas.interactive");
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;
    // A rectangle with the keyboard tool and a drag, then text.
    await canvas.click({ position: { x: 20, y: 20 } });
    await page.keyboard.press("r");
    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 360, box.y + 300, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.press("t");
    await page.mouse.click(box.x + 420, box.y + 240);
    await page.keyboard.type("Merhaba");
    await page.keyboard.press("Escape");

    // Closed at once, before the pause that saves: the drawing is stashed as the window closes.
    // Reopened: the same drawing, exported as SVG through the desktop's save dialog.
    await window.getByRole("button", { name: "Kapat" }).first().click();
    ({ window, frame } = await open(page, whiteboard.name, whiteboard.id));
    await expect(frame.locator("canvas.interactive")).toBeVisible();
    await frame.getByRole("button", { name: "SVG" }).click();
    const picker = window.getByTestId("desktop-app-file-picker");
    await picker.getByRole("button", { name: "Kaydet" }).click();
    await expect(frame.getByText("Tahtam.svg kaydedildi")).toBeVisible({ timeout: 20_000 });
    const svg = await page.evaluate(async () => {
      const response = await fetch("/api/files/text?root=home&path=Belgeler/Tahtam.svg");
      return ((await response.json()) as { content: string }).content;
    });
    expect(svg).toContain("<svg");
    expect(svg).toContain("Merhaba");
    expect(svg).toMatch(/<path|<rect/);
    // The handwriting font travels inside the SVG.
    expect(svg).toContain("@font-face");

    await frame.getByRole("button", { name: "PNG" }).click();
    await picker.getByRole("button", { name: "Kaydet" }).click();
    await expect(frame.getByText("Tahtam.png kaydedildi")).toBeVisible({ timeout: 20_000 });
    expect(problems).toEqual([]);
  });
});

test.describe("DNS Lookup", () => {
  const dnsApp = OFFICIAL.find((app) => app.slug === "dns")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${dnsApp.id}`, { confirm: true });
  });

  test("queries an approved resolver over UDP, recovers from a blocked target and keeps history", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const dns = await startDnsFixture();
    try {
      await install(page, dnsApp);
      let { window, frame } = await open(page, dnsApp.name, dnsApp.id);
      await frame
        .getByRole("textbox", { name: "Ad veya PTR için IP adresi" })
        .fill("printer.home.arpa");
      await frame.getByRole("combobox", { name: "Kayıt türü" }).selectOption("A");
      await frame
        .getByRole("combobox", { name: "Çözümleyici", exact: true })
        .selectOption("custom");
      await frame.getByRole("textbox", { name: "Çözümleyici IP adresi" }).fill("127.0.0.1");
      await frame.getByRole("spinbutton", { name: "DNS portu" }).fill(String(dns.port));
      await frame.getByRole("button", { name: "Sorgula", exact: true }).click();
      await expect(frame.getByRole("alert")).toContainText(`127.0.0.1:${dns.port}`);
      await expect(frame.getByRole("alert")).toContainText("Uygulama Mağazası");
      expect(dns.queries).toEqual([]);
      const rule = await api(page, "POST", "/api/desktop-apps/network-rules", {
        kind: "cidr",
        pattern: "127.0.0.1/32",
        ports: [dns.port],
        appId: dnsApp.id,
      });
      expect(rule.status, rule.text).toBe(201);
      await frame.getByRole("button", { name: "Sorgula", exact: true }).click();
      await expect(frame.getByRole("table", { name: "A kayıtları" })).toContainText("192.0.2.40");
      await expect(frame.getByRole("table", { name: "A kayıtları" })).toContainText("300");
      expect(dns.queries).toEqual(["printer.home.arpa"]);
      await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
      ({ window, frame } = await open(page, dnsApp.name, dnsApp.id));
      await expect(frame.getByRole("textbox", { name: "Çözümleyici IP adresi" })).toHaveValue(
        "127.0.0.1",
      );
      await expect(frame.getByRole("spinbutton", { name: "DNS portu" })).toHaveValue(
        String(dns.port),
      );
      await frame.getByRole("button", { name: /printer.home.arpa/ }).click();
      await expect(frame.getByRole("table", { name: "A kayıtları" })).toContainText("192.0.2.40");
      expect(dns.queries).toHaveLength(2);
      await page.setViewportSize({ width: 390, height: 844 });
      // The responsive host replaces desktop windows with its mobile launcher.
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: dnsApp.name, exact: true })
        .click();
      frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${dnsApp.id}"]`);
      await frame.getByRole("button", { name: /printer.home.arpa/ }).click();
      await expect(frame.getByRole("button", { name: "Sorgula", exact: true })).toBeVisible();
      await expect(frame.getByRole("table", { name: "A kayıtları" })).toContainText("192.0.2.40");
      expect(dns.queries).toHaveLength(3);
      const overflow = await frame
        .locator(".dns-layout")
        .evaluate((element) => element.scrollWidth > element.clientWidth);
      expect(overflow).toBe(false);
      await page.screenshot({ path: test.info().outputPath("dns-mobile.png") });
    } finally {
      await dns.close();
    }
  });
});

test.describe("SSL Inspector", () => {
  const sslApp = OFFICIAL.find((app) => app.slug === "ssl")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${sslApp.id}`, { confirm: true });
  });

  test("inspects a real TLS certificate, distinguishes trust from identity and remembers endpoints", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const tls = await startTlsFixture();
    try {
      await install(page, sslApp);
      const rule = await api(page, "POST", "/api/desktop-apps/network-rules", {
        kind: "cidr",
        pattern: "127.0.0.1/32",
        ports: [tls.port],
        appId: sslApp.id,
      });
      expect(rule.status, rule.text).toBe(201);
      let { window, frame } = await open(page, sslApp.name, sslApp.id);
      await frame
        .getByRole("textbox", { name: "Ana bilgisayar adı veya IP adresi" })
        .fill("127.0.0.1");
      await frame.getByRole("spinbutton", { name: "TLS portu" }).fill(String(tls.port));
      await frame
        .getByRole("textbox", { name: "Sunucu adı (SNI), isteğe bağlı" })
        .fill("everyos-ssl-test.home.arpa");
      await frame.getByRole("button", { name: "İncele", exact: true }).click();
      await expect(frame.getByText("Ad sertifikayla eşleşiyor", { exact: true })).toBeVisible();
      await expect(
        frame.getByText("Zincir, bu sunucunun güvenilen kök sertifikalarıyla doğrulanamadı.", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(frame.getByText("Kendinden imzalı", { exact: true })).toBeVisible();
      await expect(
        frame.getByText("Sertifikanın süresi 30 gün içinde dolacak", { exact: true }),
      ).toBeVisible();
      await expect(frame.locator(".ssl-results")).toContainText("DNS:everyos-ssl-test.home.arpa");
      await expect(frame.locator(".ssl-results")).toContainText(/TLSv1\.[23]/);
      await expect(
        frame.locator(".ssl-certificate dd").filter({ hasText: /^[A-F0-9]{2}(:[A-F0-9]{2}){31}$/ }),
      ).toBeVisible();
      await frame.getByRole("button", { name: "Hedefi kaydet", exact: true }).click();
      await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
      ({ window, frame } = await open(page, sslApp.name, sslApp.id));
      await frame
        .locator(".ssl-endpoint > .eui-item")
        .filter({ hasText: `127.0.0.1:${tls.port}` })
        .click();
      await expect(frame.getByText("Ad sertifikayla eşleşiyor", { exact: true })).toBeVisible();
      await frame
        .getByRole("textbox", { name: "Sunucu adı (SNI), isteğe bağlı" })
        .fill("mismatch.test");
      await frame.getByRole("button", { name: "İncele", exact: true }).click();
      await expect(
        frame.getByText("Sertifika, istenen sunucu adıyla eşleşmiyor.", { exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("ssl-desktop.png") });
      await page.setViewportSize({ width: 360, height: 800 });
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: sslApp.name, exact: true })
        .click();
      frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${sslApp.id}"]`);
      await frame
        .locator(".ssl-endpoint > .eui-item")
        .filter({ hasText: `127.0.0.1:${tls.port}` })
        .click();
      await expect(frame.getByText("Ad sertifikayla eşleşiyor", { exact: true })).toBeVisible();
      const overflow = await frame
        .locator(".ssl-layout")
        .evaluate((element) => element.scrollWidth > element.clientWidth);
      expect(overflow).toBe(false);
      await page.screenshot({ path: test.info().outputPath("ssl-mobile.png") });
    } finally {
      await tls.close();
    }
  });
});

test.describe("HTTP Monitor", () => {
  test.use({ actionTimeout: 20000 });
  const monitorApp = OFFICIAL.find((app) => app.slug === "httpmonitor")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${monitorApp.id}`, { confirm: true });
  });

  test("checks an approved endpoint, keeps monitoring while closed and restores real failure history on mobile", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const upstream = await startHttpFixture();
    try {
      await install(page, monitorApp);
      let { window, frame } = await open(page, monitorApp.name, monitorApp.id);
      await frame.getByRole("button", { name: "Yeni izleyici", exact: true }).click();
      await frame.getByRole("textbox", { name: "Ad", exact: true }).fill("Ev servisi");
      await frame.getByRole("textbox", { name: "HTTP veya HTTPS adresi" }).fill(upstream.url);
      await frame
        .getByRole("textbox", { name: "Yanıtta bulunması gereken metin (isteğe bağlı)" })
        .fill("ready");
      await frame.getByRole("button", { name: "İzleyiciyi kaydet", exact: true }).click();
      await expect(frame.getByRole("dialog").getByRole("alert")).toContainText(
        `127.0.0.1:${upstream.port}`,
      );
      expect(upstream.checks).toEqual([]);
      const rule = await api(page, "POST", "/api/desktop-apps/network-rules", {
        kind: "cidr",
        pattern: "127.0.0.1/32",
        ports: [upstream.port],
        appId: monitorApp.id,
      });
      expect(rule.status, rule.text).toBe(201);
      await frame.getByRole("button", { name: "İzleyiciyi kaydet", exact: true }).click();
      await expect(frame.getByRole("heading", { name: "Ev servisi", exact: true })).toBeVisible();
      await frame.getByRole("button", { name: "Şimdi kontrol et", exact: true }).click();
      await expect(frame.getByRole("table", { name: "Kontrol geçmişi" })).toContainText("200");
      expect(upstream.checks.some((check) => check.method === "GET" && check.status === 200)).toBe(
        true,
      );
      await page.screenshot({ path: test.info().outputPath("http-monitor-desktop.png") });
      await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
      upstream.setStatus(503);
      // Wait for the real 60-second server schedule with no app frame alive.
      await expect
        .poll(() => upstream.checks.some((check) => check.status === 503), {
          timeout: 80000,
          intervals: [1000],
        })
        .toBe(true);
      ({ window, frame } = await open(page, monitorApp.name, monitorApp.id));
      await expect(frame.getByRole("table", { name: "Kontrol geçmişi" })).toContainText("503");
      await expect(
        frame.getByText("Beklenmeyen HTTP durumu", { exact: true }).first(),
      ).toBeVisible();
      await expect(frame.locator(".monitor-heading")).toContainText("Kesinti");
      const notifications = await api(page, "GET", "/api/notifications?limit=100");
      expect(notifications.status).toBe(200);
      expect(notifications.text).toContain("app-monitor-down");
      expect(notifications.text).toContain("Ev servisi");
      await frame.getByRole("button", { name: "CSV dışa aktar", exact: true }).click();
      const picker = window.getByTestId("desktop-app-file-picker");
      await expect(picker).toContainText("Farklı kaydet");
      const exportName = `http-monitor-test-${Date.now()}.csv`;
      await picker.getByRole("textbox", { name: "Ad", exact: true }).fill(exportName);
      await picker.getByRole("button", { name: "Kaydet", exact: true }).click();
      await expect
        .poll(async () => {
          const response = await api(
            page,
            "GET",
            `/api/files/text?root=home&path=Belgeler/${exportName}`,
          );
          return response.status === 200
            ? (JSON.parse(response.text) as { content: string }).content
            : null;
        })
        .toContain('"false","503"');
      await frame.getByRole("button", { name: "Duraklat", exact: true }).click();
      await expect(frame.locator(".monitor-heading")).toContainText("Duraklatıldı");
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: monitorApp.name, exact: true })
        .click();
      frame = page.frameLocator(
        `[data-testid="desktop-app-frame"][data-app-id="${monitorApp.id}"]`,
      );
      await expect(frame.getByRole("table", { name: "Kontrol geçmişi" })).toContainText("503");
      expect(
        await frame
          .locator(".monitor-main")
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      await page.screenshot({ path: test.info().outputPath("http-monitor-mobile.png") });
    } finally {
      await upstream.close();
    }
  });
});

test.describe("Port Inspector", () => {
  const portsApp = OFFICIAL.find((app) => app.slug === "ports")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${portsApp.id}`, { confirm: true });
  });

  test("reads actual Linux listeners or explains host unavailability, preserves filters and fits mobile", async ({
    page,
  }) => {
    test.setTimeout(90000);
    const upstream = await startHttpFixture();
    try {
      await install(page, portsApp);
      let { window, frame } = await open(page, portsApp.name, portsApp.id);
      const search = frame.getByRole("searchbox", { name: "Dinleyicilerde ara" });
      await expect(search).toBeVisible();
      if (process.platform === "linux") {
        // The fixture listens in the same real host namespace as the agent's /proc collector.
        // A previous read may still be in the agent's 30-second cache.
        await search.fill(String(upstream.port));
        await expect
          .poll(
            async () => {
              await frame.getByRole("button", { name: "Yenile", exact: true }).click();
              return frame.locator("tbody").innerText();
            },
            { timeout: 45000, intervals: [1000, 5000] },
          )
          .toContain(String(upstream.port));
        await expect(frame.getByText("Host verisi", { exact: true })).toBeVisible();
        await expect(frame.getByRole("table", { name: "Dinleme soketleri" })).toContainText("TCP");
        await expect(frame.getByRole("table", { name: "Dinleme soketleri" })).toContainText(
          "127.0.0.1",
        );
        await frame.getByRole("button", { name: "CSV dışa aktar", exact: true }).click();
        const picker = window.getByTestId("desktop-app-file-picker");
        const exportName = `listening-ports-test-${Date.now()}.csv`;
        await picker.getByRole("textbox", { name: "Ad", exact: true }).fill(exportName);
        await picker.getByRole("button", { name: "Kaydet", exact: true }).click();
        await expect
          .poll(async () => {
            const response = await api(
              page,
              "GET",
              `/api/files/text?root=home&path=Belgeler/${exportName}`,
            );
            return response.status === 200
              ? (JSON.parse(response.text) as { content: string }).content
              : null;
          })
          .toContain(`"tcp","127.0.0.1","${upstream.port}"`);
        expect(upstream.checks).toEqual([]);
      } else {
        await expect(frame.getByRole("alert")).toContainText("Linux ve okunabilir /proc");
        await expect(frame.getByRole("table", { name: "Dinleme soketleri" })).toHaveCount(0);
        await search.fill("8080");
      }
      await expect(frame.getByRole("combobox", { name: "Protokol", exact: true })).toBeVisible();
      await frame.getByRole("combobox", { name: "Protokol", exact: true }).selectOption("tcp");
      await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
      ({ window, frame } = await open(page, portsApp.name, portsApp.id));
      await expect(frame.getByRole("searchbox", { name: "Dinleyicilerde ara" })).toHaveValue(
        process.platform === "linux" ? String(upstream.port) : "8080",
      );
      await expect(frame.getByRole("combobox", { name: "Protokol", exact: true })).toHaveValue(
        "tcp",
      );
      await page.screenshot({ path: test.info().outputPath("ports-desktop.png") });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: portsApp.name, exact: true })
        .click();
      frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${portsApp.id}"]`);
      await expect(frame.getByRole("combobox", { name: "Protokol", exact: true })).toHaveValue(
        "tcp",
      );
      expect(
        await frame
          .locator(".ports-main")
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      await page.screenshot({ path: test.info().outputPath("ports-mobile.png") });
    } finally {
      await upstream.close();
    }
  });
});

test.describe("Network Tools", () => {
  const networkApp = OFFICIAL.find((app) => app.slug === "network")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${networkApp.id}`, { confirm: true });
  });

  test("reads host interfaces, checks an approved endpoint, exports diagnostics and restores the mobile draft", async ({
    page,
  }) => {
    test.setTimeout(90000);
    const upstream = await startHttpFixture();
    try {
      await install(page, networkApp);
      let { window, frame } = await open(page, networkApp.name, networkApp.id);
      await expect(frame.locator(".network-interface").first()).toBeVisible();
      await frame
        .getByRole("combobox", { name: "Arayüz", exact: true })
        .selectOption(process.platform === "linux" ? "lo" : "lo0");
      await expect(frame.getByText("127.0.0.1/8", { exact: true })).toBeVisible();
      await expect(frame.getByText("Host verisi", { exact: true }).first()).toBeVisible();
      await frame.getByRole("textbox", { name: "HTTP veya HTTPS adresi" }).fill(upstream.url);
      await frame.getByRole("button", { name: "Hedefi kontrol et", exact: true }).click();
      await expect(
        frame.getByRole("alert").filter({ hasText: `127.0.0.1:${upstream.port}` }),
      ).toContainText("Uygulama Mağazası");
      expect(upstream.checks).toEqual([]);
      const rule = await api(page, "POST", "/api/desktop-apps/network-rules", {
        kind: "cidr",
        pattern: "127.0.0.1/32",
        ports: [upstream.port],
        appId: networkApp.id,
      });
      expect(rule.status, rule.text).toBe(201);
      await frame.getByRole("button", { name: "Hedefi kontrol et", exact: true }).click();
      await expect(frame.getByText("HTTP yanıtı alındı", { exact: true })).toBeVisible();
      await expect(frame.locator(".network-probe-result")).toContainText("200 OK");
      expect(upstream.checks).toEqual([{ method: "HEAD", status: 200 }]);
      await frame.getByRole("button", { name: "Raporu dışa aktar", exact: true }).click();
      const picker = window.getByTestId("desktop-app-file-picker");
      const exportName = `network-diagnostics-test-${Date.now()}.json`;
      await picker.getByRole("textbox", { name: "Ad", exact: true }).fill(exportName);
      await picker.getByRole("button", { name: "Kaydet", exact: true }).click();
      await expect
        .poll(async () => {
          const saved = await api(
            page,
            "GET",
            `/api/files/text?root=home&path=Belgeler/${exportName}`,
          );
          if (saved.status !== 200) return null;
          try {
            const file = JSON.parse(saved.text) as { content: string };
            return (JSON.parse(file.content) as { probe: { response: { status: number } } }).probe
              .response.status;
          } catch {
            return null;
          }
        })
        .toBe(200);
      const saved = await api(page, "GET", `/api/files/text?root=home&path=Belgeler/${exportName}`);
      const content = (JSON.parse(saved.text) as { content: string }).content;
      const diagnostics = JSON.parse(content) as {
        network: { value: { source: string; interfaces: unknown[] } };
        probe: { response: { status: number; headers?: unknown; body?: unknown } };
      };
      expect(diagnostics.network.value.source).toBe("host");
      expect(diagnostics.network.value.interfaces.length).toBeGreaterThan(0);
      expect(diagnostics.probe.response.status).toBe(200);
      expect(diagnostics.probe.response).not.toHaveProperty("headers");
      expect(diagnostics.probe.response).not.toHaveProperty("body");
      await frame.locator(".eui-content").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ path: test.info().outputPath("network-desktop.png") });
      await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
      ({ window, frame } = await open(page, networkApp.name, networkApp.id));
      await expect(frame.getByRole("textbox", { name: "HTTP veya HTTPS adresi" })).toHaveValue(
        upstream.url,
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: networkApp.name, exact: true })
        .click();
      frame = page.frameLocator(
        `[data-testid="desktop-app-frame"][data-app-id="${networkApp.id}"]`,
      );
      await frame.getByRole("button", { name: "Hedefi kontrol et", exact: true }).click();
      await expect(frame.getByText("HTTP yanıtı alındı", { exact: true })).toBeVisible();
      expect(
        await frame
          .locator(".network-main")
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      expect(upstream.checks).toHaveLength(2);
      await frame.locator(".eui-content").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ path: test.info().outputPath("network-mobile.png") });
    } finally {
      await upstream.close();
    }
  });
});

test.describe("Log Viewer", () => {
  test.use({ actionTimeout: 20000 });
  const logsApp = OFFICIAL.find((app) => app.slug === "logs")!;
  test.afterEach(async ({ page }) => {
    await page.evaluate(() =>
      (window as Window & { __sdkLogFixture?: EventSource }).__sdkLogFixture?.close(),
    );
    await api(page, "DELETE", `/api/desktop-apps/installed/${logsApp.id}`, { confirm: true });
  });

  test("labels simulated journal data, polls live, pauses, saves a filter and exports loaded records through the sandbox", async ({
    page,
  }) => {
    test.setTimeout(90000);
    await install(page, logsApp);
    const opened = await open(page, logsApp.name, logsApp.id);
    const { window } = opened;
    let { frame } = opened;
    const records = () => frame.getByRole("table", { name: "Günlük kayıtları" });
    await expect(frame.getByText("Simüle veri", { exact: true })).toBeVisible();
    await expect(frame.getByRole("status")).toContainText("simüle edilir");
    await expect(records().locator("tbody tr")).toHaveCount(100);
    // The read-only development stream produces explicitly simulated records for the SDK poller.
    await page.evaluate(() => {
      (globalThis as typeof globalThis & { __sdkLogFixture?: EventSource }).__sdkLogFixture =
        new EventSource("/api/logs/stream");
    });
    const before = await records().locator("tbody tr").first().innerText();
    await frame.getByRole("button", { name: "Canlı yenilemeyi başlat", exact: true }).click();
    await expect
      .poll(() => records().locator("tbody tr").first().innerText(), { timeout: 15000 })
      .not.toBe(before);
    await frame.getByRole("button", { name: "Canlı yenilemeyi duraklat", exact: true }).click();
    await expect(frame.getByText("Yenileme duraklatıldı", { exact: true })).toBeVisible();
    const paused = await records().locator("tbody tr").first().innerText();
    await page.waitForTimeout(6500);
    expect(await records().locator("tbody tr").first().innerText()).toBe(paused);
    await page.evaluate(() =>
      (
        globalThis as typeof globalThis & { __sdkLogFixture?: EventSource }
      ).__sdkLogFixture?.close(),
    );
    const sample = JSON.parse((await api(page, "GET", "/api/logs?limit=1")).text) as {
      source: string;
      entries: { unit: string | null; priority: number; message: string }[];
    };
    expect(sample.source).toBe("simulated");
    const entry = sample.entries[0]!;
    const search = entry.message.slice(0, 30);
    await frame.getByRole("searchbox", { name: "Mesajlarda ara" }).fill(search);
    await frame.getByRole("textbox", { name: "Systemd birimi" }).fill(entry.unit ?? "");
    await frame
      .getByRole("combobox", { name: "Önem düzeyi", exact: true })
      .selectOption(String(entry.priority));
    await frame.getByRole("button", { name: "Uygula", exact: true }).click();
    await expect(records()).toContainText(search);
    await frame.getByRole("button", { name: "Filtreyi kaydet", exact: true }).click();
    const prompt = window.getByRole("alertdialog", { name: "Geçerli filtreyi kaydet" });
    await prompt
      .getByRole("textbox", { name: "Geçerli filtreyi kaydet" })
      .fill("Tarayıcı günlük filtresi");
    await prompt.getByRole("button", { name: "Onayla", exact: true }).click();
    await expect(prompt).toHaveCount(0);
    await frame.getByRole("button", { name: "JSON dışa aktar", exact: true }).click();
    const picker = window.getByTestId("desktop-app-file-picker");
    const exportName = `journal-test-${Date.now()}.json`;
    await picker.getByRole("textbox", { name: "Ad", exact: true }).fill(exportName);
    await picker.getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect
      .poll(async () => {
        const saved = await api(
          page,
          "GET",
          `/api/files/text?root=home&path=Belgeler/${exportName}`,
        );
        if (saved.status !== 200) return null;
        try {
          return (
            JSON.parse((JSON.parse(saved.text) as { content: string }).content) as {
              source: string;
            }
          ).source;
        } catch {
          return null;
        }
      })
      .toBe("simulated");
    const saved = await api(page, "GET", `/api/files/text?root=home&path=Belgeler/${exportName}`);
    const report = JSON.parse((JSON.parse(saved.text) as { content: string }).content) as {
      entries: { message: string; priority: number }[];
      filter: { search: string };
    };
    expect(report.entries.length).toBeGreaterThan(0);
    expect(report.filter.search).toBe(search);
    expect(
      report.entries.every(
        (row) =>
          row.message.toLowerCase().includes(search.toLowerCase()) &&
          row.priority <= entry.priority,
      ),
    ).toBe(true);
    await frame.locator(".eui-content").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: test.info().outputPath("logs-desktop.png") });
    await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
    ({ frame } = await open(page, logsApp.name, logsApp.id));
    await expect(frame.getByRole("searchbox", { name: "Mesajlarda ara" })).toHaveValue(search);
    await expect(
      frame.getByRole("button", { name: "Tarayıcı günlük filtresi", exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: logsApp.name, exact: true })
      .click();
    frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${logsApp.id}"]`);
    await expect(frame.getByRole("searchbox", { name: "Mesajlarda ara" })).toHaveValue(search);
    await expect(frame.getByRole("table", { name: "Günlük kayıtları" })).toContainText(search);
    expect(
      await frame
        .locator(".logs-main")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    await page.screenshot({ path: test.info().outputPath("logs-mobile.png") });
  });
});

test.describe("Disk Utility", () => {
  test.use({ actionTimeout: 20000 });
  const diskApp = OFFICIAL.find((app) => app.slug === "disk")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${diskApp.id}`, { confirm: true });
  });

  test("keeps the selected volume and format draft when the desktop refreshes app metadata", async ({
    page,
  }) => {
    await install(page, diskApp);
    const part = {
      ...utilityDevice,
      id: "b".repeat(32),
      parentId: utilityDevice.id,
      kind: "part",
      path: "/dev/sdb1",
      name: "sdb1",
      fsType: "ext4",
      mountpoints: ["/media/external-fixture"],
      readOnly: true,
      writeProtected: false,
      actions: ["format", "mount", "unmount"],
      formats: ["ext4", "exfat"],
    };
    await page.route("**/api/app-sdk/host/disk.utility.inspect", (route) =>
      route.fulfill({
        json: {
          result: { ...utilitySnapshot, devices: [{ ...utilityDevice, actions: [] }, part] },
        },
      }),
    );
    const opened = await open(page, diskApp.name, diskApp.id);
    await opened.frame.locator(".utility-partition").click();
    await opened.frame.getByRole("combobox", { name: "İşlem", exact: true }).selectOption("format");
    const label = opened.frame.getByRole("textbox", { name: "Disk etiketi", exact: true });
    await label.fill("KEEP THIS DRAFT");
    await expect(
      opened.frame.getByText(/\/media\/external-fixture.*Açık dosyaları kapat/),
    ).toBeVisible();
    await opened.frame
      .locator(".utility")
      .evaluate((element) => element.setAttribute("data-session-marker", "same-document"));
    const element = opened.window.getByTestId("desktop-app-frame");
    const url = await element.getAttribute("src");
    expect(url).toBeTruthy();
    const localeUrl = new URL("locales/tr.json", new URL(url!, page.url())).href;
    const messages = JSON.parse(
      readFileSync(join(root, diskApp.slug, "public/locales/tr.json"), "utf8"),
    ) as { app: { name: string } };
    messages.app.name = "Disk İzlencesi · metadata refreshed";
    await page.route(localeUrl, async (route) => {
      await route.fulfill({ json: messages });
    });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(element).toHaveAttribute("title", "Disk İzlencesi · metadata refreshed");
    await expect(opened.frame.locator(".utility")).toHaveAttribute(
      "data-session-marker",
      "same-document",
    );
    await expect(label).toHaveValue("KEEP THIS DRAFT");
    await expect(opened.frame.getByRole("combobox", { name: "İşlem", exact: true })).toHaveValue(
      "format",
    );
    await opened.frame.getByRole("button", { name: "Yenile", exact: true }).click();
    await expect(label).toHaveValue("KEEP THIS DRAFT");
  });

  test("shows unavailable development mutations and renders protected partition fixtures responsively", async ({
    page,
  }) => {
    test.setTimeout(90000);
    await install(page, diskApp);
    const opened = await open(page, diskApp.name, diskApp.id);
    await expect(
      opened.frame.getByRole("heading", { name: "Fiziksel diskler", exact: true }),
    ).toBeVisible();
    await expect(
      opened.frame.getByRole("button", { name: "İşlemi gözden geçir", exact: true }),
    ).toHaveCount(0);
    await expect(opened.frame.locator(".disk-warning")).toContainText(/Linux|geliştirme/);
    // Deliberate browser-test fixtures, never a production inventory provider.
    const partition = {
      ...utilityDevice,
      id: "b".repeat(32),
      kind: "part",
      parentId: utilityDevice.id,
      path: "/dev/sdb1",
      name: "sdb1",
      fsType: "ext4",
      label: "FIXTURE DATA",
      startBytes: 128 * 1024 ** 2,
      sizeBytes: 512 * 1024 ** 2,
      writeProtected: true,
      readOnly: true,
      actions: ["benchmark", "check"],
    };
    await page.route("**/api/app-sdk/host/disk.utility.inspect", (route) =>
      route.fulfill({
        json: {
          result: { ...utilitySnapshot, devices: [{ ...utilityDevice, actions: [] }, partition] },
        },
      }),
    );
    await opened.frame.getByRole("button", { name: "Yenile", exact: true }).click();
    const fixturePartition = opened.frame
      .getByTestId("utility-disk")
      .filter({ hasText: utilityDevice.model! })
      .locator(".utility-partition")
      .filter({ hasText: partition.label });
    await expect(fixturePartition).toBeVisible();
    await fixturePartition.click();
    await expect(opened.frame.getByText("Yazma korumalı", { exact: true })).toBeVisible();
    await expect(
      opened.frame.getByRole("combobox", { name: "İşlem", exact: true }),
    ).not.toContainText("Biçimlendir");
    await opened.window.screenshot({
      path: test.info().outputPath("disk-utility-desktop-fixture.png"),
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: diskApp.name, exact: true })
      .click();
    const mobileFrame = page.frameLocator(
      `[data-testid="desktop-app-frame"][data-app-id="${diskApp.id}"]`,
    );
    await expect(
      mobileFrame
        .getByTestId("utility-disk")
        .filter({ hasText: utilityDevice.model! })
        .locator(".utility-partition")
        .filter({ hasText: partition.label }),
    ).toBeVisible();
    const overflows = await mobileFrame
      .locator(".disk-main")
      .evaluate((body) => body.scrollWidth > body.clientWidth + 1);
    expect(overflows).toBe(false);
    await page.screenshot({ path: test.info().outputPath("disk-utility-mobile-fixture.png") });
  });

  test("measures a shared folder, records real growth, exports its scope and restores navigation on mobile", async ({
    page,
  }) => {
    test.setTimeout(90000);
    await install(page, diskApp);
    const name = `disk-test-${Date.now()}`;
    const base = `Belgeler/${name}`;
    for (const [path, child] of [
      ["Belgeler", name],
      [base, "media"],
    ]) {
      const created = await api(page, "POST", "/api/files/mkdir", {
        root: "home",
        path,
        name: child,
      });
      expect(created.status, created.text).toBe(201);
    }
    const upload = async (path: string, fileName: string, size: number) => {
      expect(
        await page.evaluate(
          async ({ path, fileName, size, header }) => {
            const session = (await (await fetch("/api/auth/session")).json()) as {
              csrfToken: string;
            };
            return (
              await fetch(
                `/api/files/upload?root=home&path=${encodeURIComponent(path)}&name=${encodeURIComponent(fileName)}`,
                {
                  method: "POST",
                  headers: { [header]: session.csrfToken },
                  body: "x".repeat(size),
                },
              )
            ).status;
          },
          { path, fileName, size, header: CSRF_HEADER },
        ),
      ).toBe(201);
    };
    await upload(base, "readme.txt", 128);
    await upload(`${base}/media`, "large.bin", 4096);
    await upload(`${base}/media`, "photo.jpg", 2048);
    await upload("Belgeler", `${name}-outside.txt`, 10000);
    const opened = await open(page, diskApp.name, diskApp.id);
    const { window } = opened;
    let { frame } = opened;
    await frame.getByRole("button", { name: "Klasör seç", exact: true }).first().click();
    const picker = window.getByTestId("desktop-app-file-picker");
    await picker.getByRole("option", { name, exact: true }).click();
    await picker.getByRole("button", { name: "Bu klasörü seç", exact: true }).click();
    const table = () => frame.getByRole("table", { name: "Dosyalar ve klasörler", exact: true });
    await expect(table().locator("tbody tr")).toHaveCount(2);
    await expect(
      frame.getByRole("table", { name: "En büyük dosyalar", exact: true }),
    ).toContainText("media/large.bin");
    await expect(
      frame.getByRole("table", { name: "Dosya türü istatistikleri", exact: true }),
    ).toContainText(".jpg");
    await frame.getByRole("button", { name: "media", exact: true }).click();
    await expect(table()).toContainText("large.bin");
    await expect(table()).not.toContainText("readme.txt");
    await frame.getByRole("button", { name: "Üst klasör", exact: true }).click();
    await expect(table()).toContainText("readme.txt");
    await upload(base, "growth.bin", 512);
    // The app keeps at most one actual observation per 15-second interval.
    await page.waitForTimeout(16000);
    await frame.getByRole("button", { name: "Yenile", exact: true }).click();
    await expect(table().locator("tbody tr")).toHaveCount(3);
    await expect(
      frame.getByRole("img", { name: "Ölçülen depolama eğilimi", exact: true }),
    ).toBeVisible();
    await frame.getByRole("button", { name: "Raporu dışa aktar", exact: true }).click();
    const save = window.getByTestId("desktop-app-file-picker");
    const exportName = `${name}.json`;
    await save.getByRole("textbox", { name: "Ad", exact: true }).fill(exportName);
    await save.getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect(save).toHaveCount(0);
    let exported = "";
    await expect
      .poll(async () => {
        const response = await api(
          page,
          "GET",
          `/api/files/text?root=home&path=Belgeler/${exportName}`,
        );
        if (response.status !== 200) return null;
        try {
          exported = (JSON.parse(response.text) as { content: string }).content;
          return JSON.parse(exported) as unknown;
        } catch {
          // The picker creates the destination before the bridge finishes writing its contents.
          return null;
        }
      })
      .toMatchObject({
        folder: {
          name,
          path: "",
          source: "host",
          total: 6784,
          files: 4,
          folders: 1,
          truncated: false,
        },
        storage: { value: { source: "host" } },
      });
    const report = JSON.parse(exported) as {
      history: { scope: { kind: string; path?: string }; samples: { bytes: number }[] }[];
    };
    const trend = report.history.find(
      (value) => value.scope.kind === "folder" && value.scope.path === "",
    );
    expect(trend!.samples.map((value) => value.bytes)).toEqual([6272, 6784]);
    expect(exported).not.toContain(`${name}-outside.txt`);
    await frame.getByRole("tab", { name: "Bağlı depolama", exact: true }).click();
    await expect(
      frame.getByRole("combobox", { name: "Bağlama noktası", exact: true }),
    ).toBeVisible();
    await expect(frame.getByRole("meter", { name: "Kullanılan alan", exact: true })).toBeVisible();
    await frame.getByRole("tab", { name: "Klasör", exact: true }).click();
    await frame.locator(".eui-content").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: test.info().outputPath("disk-desktop.png") });
    await frame.getByRole("button", { name: "media", exact: true }).click();
    await expect(table()).toContainText("large.bin");
    await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
    ({ frame } = await open(page, diskApp.name, diskApp.id));
    await expect(table()).toContainText("large.bin");
    await expect(table()).not.toContainText("readme.txt");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: diskApp.name, exact: true })
      .click();
    frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${diskApp.id}"]`);
    await expect(table()).toContainText("large.bin");
    expect(
      await frame
        .locator(".disk-main")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    await page.screenshot({ path: test.info().outputPath("disk-mobile.png") });
  });
});

test.describe("Uptime", () => {
  test.use({ actionTimeout: 20000 });
  const uptimeApp = OFFICIAL.find((app) => app.slug === "uptime")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${uptimeApp.id}`, { confirm: true });
  });
  test("reads real host uptime, observes approved endpoint failures, notifies and shares health with its widget", async ({
    page,
  }) => {
    test.setTimeout(120000);
    const upstream = await startHttpFixture();
    try {
      await install(page, uptimeApp);
      const opened = await open(page, uptimeApp.name, uptimeApp.id);
      const appWindow = opened.window;
      let { frame } = opened;
      const duration = frame.locator(".uptime-duration");
      await expect(duration).toHaveText(/^\d+g \d+sa \d+dk \d+sn$/);
      const parts = (await duration.innerText()).match(/^(\d+)g (\d+)sa (\d+)dk (\d+)sn$/)!;
      const measuredSeconds =
        Number(parts[1]) * 86400 +
        Number(parts[2]) * 3600 +
        Number(parts[3]) * 60 +
        Number(parts[4]);
      expect(Math.abs(uptime() - measuredSeconds)).toBeLessThan(30);
      await expect(frame.getByText("Simüle veri", { exact: true })).toBeVisible();
      await expect(frame.getByText("Yetersiz veri", { exact: true })).toBeVisible();
      await frame.getByRole("button", { name: "Yeni izleyici", exact: true }).click();
      await frame.getByRole("textbox", { name: "Ad", exact: true }).fill("Yerel sağlık");
      await frame
        .getByRole("textbox", { name: "HTTP veya HTTPS adresi", exact: true })
        .fill(upstream.url);
      await frame.getByRole("button", { name: "İzleyiciyi kaydet", exact: true }).click();
      await expect(frame.getByRole("dialog").getByRole("alert")).toContainText(
        `127.0.0.1:${upstream.port}`,
      );
      expect(upstream.checks).toEqual([]);
      const rule = await api(page, "POST", "/api/desktop-apps/network-rules", {
        kind: "cidr",
        pattern: "127.0.0.1/32",
        ports: [upstream.port],
        appId: uptimeApp.id,
      });
      expect(rule.status, rule.text).toBe(201);
      await frame.getByRole("button", { name: "İzleyiciyi kaydet", exact: true }).click();
      await expect(frame.getByRole("heading", { name: "Yerel sağlık", exact: true })).toBeVisible();
      await frame.getByRole("button", { name: "Şimdi kontrol et", exact: true }).click();
      await expect(
        frame.getByRole("table", { name: "Kontrol geçmişi", exact: true }),
      ).toContainText("200");
      expect(upstream.checks.some((check) => check.status === 200 && check.method === "GET")).toBe(
        true,
      );
      upstream.setStatus(503);
      await frame.getByRole("button", { name: "Şimdi kontrol et", exact: true }).click();
      await expect(
        frame.getByRole("table", { name: "Kontrol geçmişi", exact: true }),
      ).toContainText("503");
      await expect(frame.getByText("İlk hata gözlendi", { exact: true })).toBeVisible();
      await expect(frame.getByText("Hata gözlendi", { exact: true })).toBeVisible();
      const notifications = await api(page, "GET", "/api/notifications?limit=100");
      expect(notifications.status).toBe(200);
      expect(notifications.text).toContain("app-monitor-down");
      expect(notifications.text).toContain("Yerel sağlık");
      await frame.locator(".eui-content").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ path: test.info().outputPath("uptime-desktop.png") });
      const sidebar = page.getByTestId("widget-sidebar");
      if (!(await sidebar.isVisible())) await page.getByTestId("widget-sidebar-toggle").click();
      await sidebar.getByRole("button", { name: "Widget ekle…" }).first().click();
      const gallery = page.getByRole("dialog", { name: "Widget galerisi" });
      await gallery.getByRole("tab", { name: "Uygulamalar", exact: true }).click();
      await gallery
        .getByRole("button", { name: "Ekle: Çalışma süresi özeti", exact: true })
        .click();
      await page.keyboard.press("Escape");
      const widget = sidebar.locator(
        `[data-testid="widget"][data-widget="${uptimeApp.id}#health"]`,
      );
      await expect(widget).toBeVisible();
      const health = widget.frameLocator('[data-testid="desktop-app-frame"]');
      await expect(health.getByText("Hata gözlendi", { exact: true })).toBeVisible();
      await expect(health.getByText("Simüle veri", { exact: true })).toBeVisible();
      await expect(health.getByText("Simüle veri", { exact: true })).toBeInViewport();
      await appWindow.getByRole("button", { name: "Kapat", exact: true }).first().click();
      await expect(appWindow).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("uptime-widget.png") });
      await health.getByRole("button", { name: "Çalışma Süresi’ni aç", exact: true }).click();
      const reopened = page.locator(`[data-app-id="everyos.desktop.${uptimeApp.id}"]`);
      await expect(reopened).toBeVisible();
      frame = reopened.frameLocator('[data-testid="desktop-app-frame"]');
      await expect(frame.getByRole("heading", { name: "Yerel sağlık", exact: true })).toBeVisible();
      await frame.getByRole("button", { name: "Duraklat", exact: true }).click();
      await expect(frame.getByRole("button", { name: "Etkinleştir", exact: true })).toBeVisible();
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: uptimeApp.name, exact: true })
        .click();
      frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${uptimeApp.id}"]`);
      await expect(frame.getByRole("heading", { name: "Yerel sağlık", exact: true })).toBeVisible();
      expect(
        await frame
          .locator(".uptime-main")
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      await page.screenshot({ path: test.info().outputPath("uptime-mobile.png") });
    } finally {
      await upstream.close();
    }
  });
});

test.describe("SSH Keys", () => {
  test.use({ actionTimeout: 20000 });
  const keysApp = OFFICIAL.find((app) => app.slug === "sshkeys")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${keysApp.id}`, { confirm: true });
  });

  test("generates real keys, confirms protected exports in EveryOS, imports public keys and deletes safely on mobile", async ({
    page,
  }) => {
    test.setTimeout(150000);
    await install(page, keysApp);
    const opened = await open(page, keysApp.name, keysApp.id);
    const { window } = opened;
    let { frame } = opened;
    const name = `Browser SSH ${Date.now()}`;
    const renamed = `${name} renamed`;
    const passphrase = "browser-test-only-passphrase-ü";
    const records = () => frame.getByRole("table", { name: "SSH anahtarları" });
    await frame.getByRole("button", { name: "Anahtar üret", exact: true }).click();
    let form = frame.getByRole("dialog", { name: "Anahtar üret", exact: true });
    await form.getByRole("textbox", { name: "Ad", exact: true }).fill(name);
    await form.getByRole("textbox", { name: "Açıklama", exact: true }).fill("Browser key fixture");
    await form.getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect(records()).toContainText(name);
    await expect(records()).toContainText("ssh-ed25519");
    await expect(form).not.toBeVisible();
    const fingerprint = await frame.locator(".keys-detail .keys-fingerprint").innerText();
    expect(fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
    await frame.getByRole("button", { name: "Düzenle", exact: true }).click();
    form = frame.getByRole("dialog", { name: "Düzenle", exact: true });
    await form.getByRole("textbox", { name: "Ad", exact: true }).fill(renamed);
    await form
      .getByRole("textbox", { name: "Açıklama", exact: true })
      .fill("Updated browser comment");
    await form.getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect(records()).toContainText(renamed);
    await expect(frame.locator(".keys-detail")).toContainText("Updated browser comment");
    const publicKey = await frame.locator(".keys-detail textarea").inputValue();
    const identity = (value: string) => value.trim().split(/\s+/).slice(0, 2).join(" ");
    const picker = () => page.getByTestId("desktop-app-file-picker");
    const savedText = async (file: string) => {
      const saved = await api(page, "GET", `/api/files/text?root=home&path=Belgeler/${file}`);
      if (saved.status !== 200) return "";
      try {
        return (JSON.parse(saved.text) as { content: string }).content;
      } catch {
        return "";
      }
    };
    const saveAs = async (file: string) => {
      await picker().getByRole("textbox", { name: "Ad", exact: true }).fill(file);
      await picker().getByRole("button", { name: "Kaydet", exact: true }).click();
      await expect(picker()).toHaveCount(0);
    };
    const publicFile = `ssh-browser-${Date.now()}.pub`;
    await frame.getByRole("button", { name: "Açık anahtarı dışa aktar", exact: true }).click();
    await saveAs(publicFile);
    await expect.poll(() => savedText(publicFile)).toBe(publicKey + "\n");
    await frame.locator(".eui-content").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: test.info().outputPath("sshkeys-desktop.png") });

    const openPrivate = async () => {
      await frame
        .getByRole("button", { name: "Korumalı özel anahtarı dışa aktar", exact: true })
        .click();
      const dialog = frame.getByRole("dialog", {
        name: "Korumalı özel anahtarı dışa aktar",
        exact: true,
      });
      await dialog.getByLabel("Dışa aktarma parolası", { exact: true }).fill(passphrase);
      await dialog.getByLabel("Parolayı tekrarla", { exact: true }).fill(passphrase);
      await dialog.getByRole("button", { name: "Devam et", exact: true }).click();
      await expect(dialog).not.toBeVisible();
      return page.getByRole("alertdialog", {
        name: `“${renamed}” özel anahtarı dışa aktarılsın mı?`,
        exact: true,
      });
    };
    let approval = await openPrivate();
    await expect(approval).toContainText(fingerprint);
    await expect(approval).toContainText("EveryOS, SSH Anahtarları için soruyor");
    await expect(approval).not.toContainText(passphrase);
    await expect(frame.locator('input[type="password"]')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("sshkeys-private-approval.png") });
    await approval.getByRole("button", { name: "Vazgeç", exact: true }).click();
    await expect(approval).toHaveCount(0);
    await expect(picker()).toHaveCount(0);
    await expect(frame.getByRole("alert")).toHaveCount(0);
    approval = await openPrivate();
    await approval.getByRole("button", { name: "Özel anahtarı dışa aktar", exact: true }).click();
    const privateFile = `ssh-browser-${Date.now()}.key`;
    await saveAs(privateFile);
    await expect
      .poll(() => savedText(privateFile))
      .toContain("-----BEGIN OPENSSH PRIVATE KEY-----");
    const protectedKey = await savedText(privateFile);
    const blob = Buffer.from(
      protectedKey.replace(/-----[^\n]+-----/g, "").replace(/\s/g, ""),
      "base64",
    );
    expect(blob.subarray(0, 15).toString()).toBe("openssh-key-v1\0");
    const cipherLength = blob.readUInt32BE(15);
    expect(blob.subarray(19, 19 + cipherLength).toString()).not.toBe("none");
    const directory = mkdtempSync(join(tmpdir(), "everyos-ssh-browser-"));
    try {
      const file = join(directory, "export.key");
      writeFileSync(file, protectedKey, { mode: 0o600 });
      // A disposable fixture passphrase verifies native OpenSSH interoperability, not host keys.
      const derived = execFileSync("ssh-keygen", ["-y", "-P", passphrase, "-f", file], {
        encoding: "utf8",
      });
      expect(identity(derived)).toBe(identity(publicKey));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    await expect(frame.locator("body")).not.toContainText(passphrase);
    await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
    ({ frame } = await open(page, keysApp.name, keysApp.id));
    await expect(records()).toContainText(renamed);
    await expect(frame.locator(".keys-detail .keys-fingerprint")).toHaveText(fingerprint);

    const generated = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });
    const field = (data: Buffer) => {
      const size = Buffer.alloc(4);
      size.writeUInt32BE(data.length);
      return Buffer.concat([size, data]);
    };
    const imported = `ssh-ed25519 ${Buffer.concat([field(Buffer.from("ssh-ed25519")), field(Buffer.from(generated.x!, "base64url"))]).toString("base64")} Imported fixture`;
    const importedName = `${name} public`;
    await frame.getByRole("button", { name: "Açık anahtar içe aktar", exact: true }).click();
    form = frame.getByRole("dialog", { name: "Açık anahtar içe aktar", exact: true });
    await form.getByRole("textbox", { name: "Ad", exact: true }).fill(importedName);
    await form.getByRole("textbox", { name: "Açık anahtar", exact: true }).fill(imported);
    await form.getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect(records()).toContainText(importedName);
    await expect(frame.locator(".keys-detail textarea")).toHaveValue(imported);
    await expect(
      frame.getByRole("button", { name: "Korumalı özel anahtarı dışa aktar", exact: true }),
    ).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: keysApp.name, exact: true })
      .click();
    frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${keysApp.id}"]`);
    await expect(records()).toContainText(importedName);
    await expect(frame.locator(".keys-detail")).toContainText("ssh-ed25519 · 256 Bit");
    expect(
      await frame
        .locator(".keys-main")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    await page.screenshot({ path: test.info().outputPath("sshkeys-mobile.png") });
    await frame.getByRole("button", { name: "Sil", exact: true }).click();
    let deletion = page.getByRole("alertdialog", { name: "Anahtar silinsin mi?", exact: true });
    await expect(deletion).toContainText(importedName);
    await deletion.getByRole("button", { name: "Vazgeç", exact: true }).click();
    await expect(deletion).toHaveCount(0);
    await expect(records()).toContainText(importedName);
    await frame.getByRole("button", { name: "Sil", exact: true }).click();
    await deletion.getByRole("button", { name: "Sil", exact: true }).click();
    await expect(records()).not.toContainText(importedName);
    await expect(frame.locator(".keys-detail .keys-fingerprint")).toHaveText(fingerprint);
    await frame.getByRole("button", { name: "Sil", exact: true }).click();
    deletion = page.getByRole("alertdialog", {
      name: `“${renamed}” anahtarı silinsin mi?`,
      exact: true,
    });
    await expect(deletion).toContainText(fingerprint);
    await expect(deletion).toContainText("EveryOS, SSH Anahtarları için soruyor");
    await deletion.getByRole("button", { name: "Vazgeç", exact: true }).click();
    await expect(deletion).toHaveCount(0);
    await expect(records()).toContainText(renamed);
    await frame.getByRole("button", { name: "Sil", exact: true }).click();
    await deletion.getByRole("button", { name: "Anahtarı sil", exact: true }).click();
    await expect(records()).toHaveCount(0);
    await expect(frame.getByText("Eşleşen anahtar yok", { exact: true })).toBeVisible();
  });
});

test.describe("SQL Client", () => {
  test.use({ actionTimeout: 20000 });
  const sqlApp = OFFICIAL.find((app) => app.slug === "sql")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${sqlApp.id}`, { confirm: true });
  });
  test("queries real PostgreSQL read-only, confirms the complete write statement, exports CSV and fits mobile", async ({
    page,
  }) => {
    test.setTimeout(150000);
    const database = await startSqlFixture();
    let connectionId: string | null = null;
    try {
      await install(page, sqlApp);
      const created = await api(
        page,
        "POST",
        "/api/desktop-apps/db-connections",
        database.connection,
      );
      expect(created.status, created.text).toBe(201);
      expect(created.text).not.toContain(database.connection.password);
      connectionId = (JSON.parse(created.text) as { id: string }).id;
      const opened = await open(page, sqlApp.name, sqlApp.id);
      const { window } = opened;
      let { frame } = opened;
      await frame.getByRole("button", { name: "public.contacts", exact: true }).click();
      await expect(frame.locator(".sql-schema")).toContainText("integer");
      await frame.getByRole("button", { name: "Bağlantıyı test et", exact: true }).click();
      await expect(frame.getByRole("status")).toContainText("PostgreSQL");
      await frame.getByRole("button", { name: "Sorguyu çalıştır", exact: true }).click();
      const results = () => frame.getByRole("table", { name: "Sorgu sonuçları", exact: true });
      await expect(results()).toContainText("Ada");
      await expect(results()).toContainText("Grace");
      const editor = () => frame.getByRole("textbox", { name: "SQL sorgusu", exact: true });
      // The approval must include the end of a statement beyond the former 20,000-character cut.
      const write = `UPDATE contacts SET name = $1 WHERE id = 1 RETURNING name /* ${"x".repeat(20500)} NATIVE_QUERY_END */`;
      await editor().fill(write);
      await frame
        .getByRole("textbox", { name: "JSON dizisi olarak parametreler", exact: true })
        .fill('["Updated"]');
      await frame.getByRole("button", { name: "Sorguyu çalıştır", exact: true }).click();
      await expect(frame.getByRole("alert")).toContainText("salt okunur modda reddedildi");
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      await expect(results()).toContainText("Ada");
      await frame.getByRole("checkbox", { name: "Bu sorgu için yazma iste", exact: true }).check();
      const approval = () =>
        page.getByRole("alertdialog", {
          name: "SQL browser fixture içindeki veriler değiştirilsin mi?",
          exact: true,
        });
      await frame.getByRole("button", { name: "Sorguyu çalıştır", exact: true }).click();
      await expect(approval().locator("pre")).toHaveText(write);
      await expect(approval()).not.toContainText(database.connection.password);
      await approval().getByRole("button", { name: "Vazgeç", exact: true }).click();
      await expect(approval()).toHaveCount(0);
      await expect(results()).toContainText("Ada");
      await frame.getByRole("button", { name: "Sorguyu çalıştır", exact: true }).click();
      await approval().getByRole("button", { name: "Değişikliği çalıştır", exact: true }).click();
      await expect(results()).toContainText("Updated");
      const file = `sql-results-${Date.now()}.csv`;
      await frame.getByRole("button", { name: "Sonuçları CSV dışa aktar", exact: true }).click();
      const picker = page.getByTestId("desktop-app-file-picker");
      await picker.getByRole("textbox", { name: "Ad", exact: true }).fill(file);
      await picker.getByRole("button", { name: "Kaydet", exact: true }).click();
      await expect
        .poll(async () => {
          const saved = await api(page, "GET", `/api/files/text?root=home&path=Belgeler/${file}`);
          return saved.status === 200
            ? (JSON.parse(saved.text) as { content: string }).content
            : "";
        })
        .toContain('"Updated"');
      await editor().fill("SELECT name FROM contacts ORDER BY id");
      await frame
        .getByRole("textbox", { name: "JSON dizisi olarak parametreler", exact: true })
        .fill("[]");
      await frame
        .getByRole("checkbox", { name: "Bu sorgu için yazma iste", exact: true })
        .uncheck();
      await frame.getByRole("button", { name: "Sorguyu çalıştır", exact: true }).click();
      await expect(results()).toContainText("Updated");
      await expect(results()).toContainText("Grace");
      await frame.locator(".eui-content").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ path: test.info().outputPath("sql-desktop.png") });
      await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
      ({ frame } = await open(page, sqlApp.name, sqlApp.id));
      await expect(editor()).toHaveText("");
      await expect(frame.locator(".sql-history button")).toHaveCount(0);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId("mobile-shell")).toBeVisible();
      await page
        .getByTestId("mobile-shell")
        .getByRole("button", { name: sqlApp.name, exact: true })
        .click();
      frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${sqlApp.id}"]`);
      await frame.getByRole("button", { name: "public.contacts", exact: true }).click();
      await frame.getByRole("button", { name: "Sorguyu çalıştır", exact: true }).click();
      await expect(results()).toContainText("Updated");
      expect(
        await frame
          .locator(".sql-main")
          .evaluate((element) => element.scrollWidth > element.clientWidth),
      ).toBe(false);
      await frame.locator(".eui-content").evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.screenshot({ path: test.info().outputPath("sql-mobile.png") });
    } finally {
      if (connectionId)
        await api(page, "DELETE", `/api/desktop-apps/db-connections/${connectionId}`, {
          confirm: true,
        });
      await database.close();
    }
  });
});

test.describe("Image Viewer", () => {
  test.use({ actionTimeout: 20000 });
  const imagesApp = OFFICIAL.find((app) => app.slug === "images")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${imagesApp.id}`, { confirm: true });
  });
  test("decodes selected images, zooms, pans, rotates, saves originals and restores a mobile slideshow", async ({
    page,
  }) => {
    test.setTimeout(120000);
    await install(page, imagesApp);
    const suffix = Date.now();
    const firstName = `viewer-first-${suffix}.png`;
    const secondName = `viewer-second-${suffix}.png`;
    const damagedName = `viewer-damaged-${suffix}.png`;
    const first = makeImage(640, 360, [30, 130, 90], "EveryOS fixture camera");
    const second = makeImage(320, 480, [140, 70, 180]);
    for (const [name, bytes] of [
      [firstName, first],
      [secondName, second],
      [damagedName, Buffer.from([1, 2, 3])],
    ] as const) {
      const uploaded = await page.evaluate(
        async ({ name, bytes, header }) => {
          const session = (await (await fetch("/api/auth/session")).json()) as {
            csrfToken: string;
          };
          return (
            await fetch(`/api/files/upload?root=home&path=Belgeler&name=${name}`, {
              method: "POST",
              headers: { [header]: session.csrfToken },
              body: new Uint8Array(bytes),
            })
          ).status;
        },
        { name, bytes: [...bytes], header: CSRF_HEADER },
      );
      expect(uploaded).toBe(201);
    }
    const opened = await open(page, imagesApp.name, imagesApp.id);
    const { window } = opened;
    let { frame } = opened;
    await frame.getByRole("button", { name: "Görselleri aç", exact: true }).click();
    const picker = () => page.getByTestId("desktop-app-file-picker");
    await picker().getByRole("option", { name: firstName, exact: true }).click();
    await picker().getByRole("option", { name: secondName, exact: true }).click();
    await picker().getByRole("button", { name: "Aç", exact: true }).click();
    await expect(frame.getByRole("img", { name: firstName, exact: true })).toBeVisible();
    await expect(frame.locator(".image-metadata")).toContainText("640 × 360 px");
    await expect(frame.locator(".image-metadata")).toContainText("EveryOS fixture camera");
    await frame.getByRole("button", { name: "Yakınlaştır", exact: true }).click();
    await frame.getByRole("button", { name: "Sağa döndür", exact: true }).click();
    const canvas = () => frame.getByRole("region", { name: "Görsel önizlemesi", exact: true });
    await expect(canvas()).toHaveAttribute("data-rotation", "90");
    await expect(canvas()).toHaveAttribute("data-zoom", "1.25");
    await canvas().press("Alt+ArrowRight");
    await expect(frame.getByRole("img", { name: firstName, exact: true })).toHaveAttribute(
      "style",
      /translate\(30px, 0px\)/,
    );
    await frame.getByRole("button", { name: "Özgün görseli kaydet", exact: true }).click();
    const copyName = `viewer-copy-${Date.now()}.png`;
    await picker().getByRole("textbox", { name: "Ad", exact: true }).fill(copyName);
    await picker().getByRole("button", { name: "Kaydet", exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(async (name) => {
          const response = await fetch(`/api/files/download?root=home&path=Belgeler/${name}`);
          return response.ok
            ? btoa(String.fromCharCode(...new Uint8Array(await response.arrayBuffer())))
            : "";
        }, copyName),
      )
      .toBe(first.toString("base64"));
    await frame.getByRole("button", { name: "Sığdır ve sıfırla", exact: true }).click();
    await expect(canvas()).toHaveAttribute("data-rotation", "0");
    await frame.getByRole("button", { name: "Sonraki görsel", exact: true }).click();
    await expect(frame.getByRole("img", { name: secondName, exact: true })).toBeVisible();
    await frame.locator(".eui-content").evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.screenshot({ path: test.info().outputPath("images-desktop.png") });
    await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
    ({ frame } = await open(page, imagesApp.name, imagesApp.id));
    await expect(frame.getByRole("img", { name: secondName, exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: imagesApp.name, exact: true })
      .click();
    frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${imagesApp.id}"]`);
    await expect(frame.getByRole("img", { name: secondName, exact: true })).toBeVisible();
    await frame.getByRole("combobox", { name: "Slayt aralığı", exact: true }).selectOption("2000");
    await frame.getByRole("button", { name: "Slayt gösterisini başlat", exact: true }).click();
    await expect(frame.getByRole("img", { name: firstName, exact: true })).toBeVisible({
      timeout: 6000,
    });
    await frame.getByRole("button", { name: "Slayt gösterisini durdur", exact: true }).click();
    expect(
      await frame
        .locator(".images-main")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    await page.screenshot({ path: test.info().outputPath("images-mobile.png") });
    await frame.getByRole("button", { name: "Görselleri aç", exact: true }).click();
    await picker().getByRole("option", { name: damagedName, exact: true }).click();
    await picker().getByRole("button", { name: "Aç", exact: true }).click();
    await expect(frame.getByRole("alert")).toContainText("tarayıcı tarafından desteklenmiyor");
  });
});

test.describe("Gallery", () => {
  test.use({ actionTimeout: 20000 });
  const galleryApp = OFFICIAL.find((app) => app.slug === "gallery")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${galleryApp.id}`, { confirm: true });
  });
  test("indexes only an approved folder, restores favorites and albums, and removes references without deleting photos", async ({
    page,
  }) => {
    test.setTimeout(150000);
    await install(page, galleryApp);
    const folder = `gallery-${Date.now()}`;
    const base = `Belgeler/${folder}`;
    expect(
      (
        await api(page, "POST", "/api/files/mkdir", {
          root: "home",
          path: "Belgeler",
          name: folder,
        })
      ).status,
    ).toBe(201);
    expect(
      (await api(page, "POST", "/api/files/mkdir", { root: "home", path: base, name: "walks" }))
        .status,
    ).toBe(201);
    const upload = async (path: string, name: string, bytes: Buffer) => {
      expect(
        await page.evaluate(
          async ({ path, name, bytes, header }) => {
            const session = (await (await fetch("/api/auth/session")).json()) as {
              csrfToken: string;
            };
            return (
              await fetch(
                `/api/files/upload?root=home&path=${encodeURIComponent(path)}&name=${encodeURIComponent(name)}`,
                {
                  method: "POST",
                  headers: { [header]: session.csrfToken },
                  body: new Uint8Array(bytes),
                },
              )
            ).status;
          },
          { path, name, bytes: [...bytes], header: CSRF_HEADER },
        ),
      ).toBe(201);
    };
    await upload(base, "winter.png", makeImage(640, 360, [30, 130, 90]));
    await upload(`${base}/walks`, "summer.png", makeImage(320, 480, [140, 70, 180]));
    await upload("Belgeler", `${folder}-outside.png`, makeImage(32, 32, [10, 10, 10]));
    const opened = await open(page, galleryApp.name, galleryApp.id);
    const { window } = opened;
    let { frame } = opened;
    await frame.getByRole("button", { name: "Yeni albüm", exact: true }).click();
    let prompt = page.getByRole("alertdialog", { name: "Yeni albüm", exact: true });
    await prompt.getByRole("textbox", { name: "Yeni albüm", exact: true }).fill("Geziler");
    await prompt.getByRole("button", { name: "Onayla", exact: true }).click();
    await frame
      .getByRole("button", { name: "İzin verilen klasörü dizine al", exact: true })
      .click();
    const picker = page.getByTestId("desktop-app-file-picker");
    await picker.getByRole("option", { name: folder, exact: true }).click();
    await picker.getByRole("button", { name: "Bu klasörü seç", exact: true }).click();
    const cards = () => frame.locator(".gallery-photo");
    await expect(cards()).toHaveCount(2);
    await expect(frame.locator(".gallery-grid")).not.toContainText(`${folder}-outside.png`);
    await expect
      .poll(() =>
        frame
          .getByRole("img", { name: "winter.png", exact: true })
          .evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBe(640);
    await cards()
      .filter({ hasText: "winter.png" })
      .getByRole("button", { name: "Favorilere ekle", exact: true })
      .click();
    await frame.getByRole("checkbox", { name: "Yalnızca favoriler", exact: true }).check();
    await expect(cards()).toHaveCount(1);
    await expect(cards()).toContainText("winter.png");
    await frame.getByRole("checkbox", { name: "Yalnızca favoriler", exact: true }).uncheck();
    await frame
      .getByRole("searchbox", { name: "Medya adı ve yollarında ara", exact: true })
      .fill("walks");
    await expect(cards()).toHaveCount(1);
    await expect(cards()).toContainText("summer.png");
    await frame
      .getByRole("searchbox", { name: "Medya adı ve yollarında ara", exact: true })
      .fill("");
    await upload(base, "spring.png", makeImage(80, 80, [180, 130, 20]));
    await frame.getByRole("button", { name: "Klasör dizinlerini yenile", exact: true }).click();
    await expect(cards()).toHaveCount(3);
    await expect(
      cards()
        .filter({ hasText: "winter.png" })
        .getByRole("button", { name: "Favorilerden çıkar", exact: true }),
    ).toBeVisible();
    await frame.getByRole("button", { name: "Albümü yeniden adlandır", exact: true }).click();
    prompt = page.getByRole("alertdialog", { name: "Albümü yeniden adlandır", exact: true });
    await prompt
      .getByRole("textbox", { name: "Albümü yeniden adlandır", exact: true })
      .fill("Geziler 2026");
    await prompt.getByRole("button", { name: "Onayla", exact: true }).click();
    await expect(frame.getByRole("combobox", { name: "Albüm", exact: true })).toContainText(
      "Geziler 2026",
    );
    await cards().first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("gallery-desktop.png") });
    await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
    ({ frame } = await open(page, galleryApp.name, galleryApp.id));
    await expect(cards()).toHaveCount(3);
    await expect(
      cards()
        .filter({ hasText: "winter.png" })
        .getByRole("button", { name: "Favorilerden çıkar", exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: galleryApp.name, exact: true })
      .click();
    frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${galleryApp.id}"]`);
    await expect(cards()).toHaveCount(3);
    expect(
      await frame
        .locator(".gallery-main")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    await cards().first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("gallery-mobile.png") });
    await frame.getByRole("button", { name: "winter.png önizle", exact: true }).click();
    await expect(frame.locator(".image-canvas img")).toBeVisible();
    await frame.getByRole("combobox", { name: "Slayt aralığı", exact: true }).selectOption("2000");
    await frame.getByRole("button", { name: "Slayt gösterisini başlat", exact: true }).click();
    await expect(frame.locator(".gallery-preview h2")).not.toHaveText("winter.png", {
      timeout: 6000,
    });
    await frame.getByRole("button", { name: "Slayt gösterisini durdur", exact: true }).click();
    await frame.getByRole("button", { name: "Önizlemeyi kapat", exact: true }).click();
    await frame.getByRole("checkbox", { name: "Yalnızca favoriler", exact: true }).check();
    await frame.getByRole("button", { name: "Bu sayfayı seç", exact: true }).click();
    await frame.getByRole("button", { name: "Seçilenleri albümden çıkar", exact: true }).click();
    let confirm = page.getByRole("alertdialog", {
      name: "Seçilenleri albümden çıkar",
      exact: true,
    });
    await confirm.getByRole("button", { name: "Onayla", exact: true }).click();
    await expect(cards()).toHaveCount(0);
    await frame.getByRole("checkbox", { name: "Yalnızca favoriler", exact: true }).uncheck();
    await expect(cards()).toHaveCount(2);
    await frame.getByRole("button", { name: "Albümü sil", exact: true }).click();
    confirm = page.getByRole("alertdialog", { name: "Albümü sil", exact: true });
    await confirm.getByRole("button", { name: "Vazgeç", exact: true }).click();
    await expect(cards()).toHaveCount(2);
    await frame.getByRole("button", { name: "Albümü sil", exact: true }).click();
    await confirm.getByRole("button", { name: "Onayla", exact: true }).click();
    await expect(frame.getByText("Henüz albüm yok", { exact: true })).toBeVisible();
    const actual = await api(
      page,
      "GET",
      `/api/files/list?root=home&path=${encodeURIComponent(base)}`,
    );
    expect(actual.status).toBe(200);
    expect(actual.text).toContain("winter.png");
    expect(actual.text).toContain("spring.png");
    const nested = await api(
      page,
      "GET",
      `/api/files/list?root=home&path=${encodeURIComponent(base + "/walks")}`,
    );
    expect(nested.status).toBe(200);
    expect(nested.text).toContain("summer.png");
  });
});

test.describe("Video Player", () => {
  test.use({ actionTimeout: 20000 });
  const videoApp = OFFICIAL.find((app) => app.slug === "video")!;
  test.afterEach(async ({ page }) => {
    await api(page, "DELETE", `/api/desktop-apps/installed/${videoApp.id}`, { confirm: true });
  });
  test("plays real streamed video, loads safe subtitles, enters fullscreen and restores positions and named playlists", async ({
    page,
  }) => {
    test.setTimeout(150000);
    await install(page, videoApp);
    const suffix = Date.now();
    const firstName = `clip-first-${suffix}.webm`;
    const secondName = `clip-second-${suffix}.webm`;
    const subtitleName = `captions-${suffix}.srt`;
    const badName = `unsupported-${suffix}.avi`;
    const bytes = readFileSync(join(root, "../tests/e2e/fixtures/media/demo.webm"));
    const srt = Buffer.from(
      "1\n00:00:00,000 --> 00:00:07,500\nEveryOS caption fixture\n\n2\n00:00:07,500 --> 00:00:07,800\n<script>never execute</script>\n",
    );
    for (const [name, data] of [
      [firstName, bytes],
      [secondName, bytes],
      [subtitleName, srt],
      [badName, Buffer.from([1, 2, 3])],
    ] as const) {
      expect(
        await page.evaluate(
          async ({ name, data, header }) => {
            const session = (await (await fetch("/api/auth/session")).json()) as {
              csrfToken: string;
            };
            return (
              await fetch(
                `/api/files/upload?root=home&path=Belgeler&name=${encodeURIComponent(name)}`,
                {
                  method: "POST",
                  headers: { [header]: session.csrfToken },
                  body: new Uint8Array(data),
                },
              )
            ).status;
          },
          { name, data: [...data], header: CSRF_HEADER },
        ),
      ).toBe(201);
    }
    let ranges = 0;
    page.on("response", (response) => {
      if (response.status() === 206 && response.headers()["content-type"]?.startsWith("video/"))
        ranges++;
    });
    const opened = await open(page, videoApp.name, videoApp.id);
    const { window } = opened;
    let { frame } = opened;
    await frame.getByRole("button", { name: "Video ekle", exact: true }).click();
    const picker = () => page.getByTestId("desktop-app-file-picker");
    await picker().getByRole("option", { name: firstName, exact: true }).click();
    await picker().getByRole("option", { name: secondName, exact: true }).click();
    await picker().getByRole("button", { name: "Aç", exact: true }).click();
    const player = () => frame.getByLabel("Video oynatma", { exact: true });
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.videoWidth))
      .toBe(640);
    await expect
      .poll(() =>
        player().evaluate(
          (node: HTMLVideoElement) => Number.isFinite(node.duration) && node.duration > 7,
        ),
      )
      .toBe(true);
    await frame.getByRole("button", { name: "Oynat", exact: true }).click();
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.currentTime))
      .toBeGreaterThan(0.3);
    await frame.getByRole("button", { name: "Duraklat", exact: true }).click();
    await expect.poll(() => player().evaluate((node: HTMLVideoElement) => node.paused)).toBe(true);
    await frame.getByRole("combobox", { name: "Oynatma hızı", exact: true }).selectOption("1.5");
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.playbackRate))
      .toBe(1.5);
    await player().evaluate((node: HTMLVideoElement) => {
      node.currentTime = 2.5;
      node.volume = 0.4;
      node.muted = true;
    });
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => Math.abs(node.currentTime - 2.5) < 0.15),
      )
      .toBe(true);
    await frame.getByRole("button", { name: "Tam ekran", exact: true }).click();
    await expect
      .poll(() => player().evaluate((node) => node.ownerDocument.fullscreenElement === node))
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect
      .poll(() => player().evaluate((node) => node.ownerDocument.fullscreenElement === null))
      .toBe(true);
    await frame.getByRole("button", { name: "Altyazı aç", exact: true }).click();
    await picker().getByRole("option", { name: subtitleName, exact: true }).click();
    await picker().getByRole("button", { name: "Aç", exact: true }).click();
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => node.textTracks[0]?.cues?.length ?? 0),
      )
      .toBe(2);
    expect(
      await player().evaluate(
        (node: HTMLVideoElement) => (node.textTracks[0]!.cues![1] as VTTCue).text,
      ),
    ).toBe("&lt;script&gt;never execute&lt;/script&gt;");
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.textTracks[0]?.mode))
      .toBe("showing");
    await frame.getByRole("button", { name: "Altyazıları gizle", exact: true }).click();
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.textTracks[0]?.mode))
      .toBe("disabled");
    await frame.getByRole("button", { name: "Altyazıları göster", exact: true }).click();
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => Math.abs(node.currentTime - 2.5) < 0.15),
      )
      .toBe(true);
    await frame.locator(".eui-content").evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => !node.seeking && node.readyState >= 3),
      )
      .toBe(true);
    await page.screenshot({ path: test.info().outputPath("video-desktop.png") });
    await window.getByRole("button", { name: "Kapat", exact: true }).first().click();
    ({ frame } = await open(page, videoApp.name, videoApp.id));
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => Math.abs(node.currentTime - 2.5) < 0.15),
      )
      .toBe(true);
    expect(
      await player().evaluate((node: HTMLVideoElement) => ({
        rate: node.playbackRate,
        volume: node.volume,
        muted: node.muted,
      })),
    ).toEqual({ rate: 1.5, volume: 0.4, muted: true });
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => node.textTracks[0]?.cues?.length ?? 0),
      )
      .toBe(2);
    await frame.getByRole("button", { name: "Listeyi yeniden adlandır", exact: true }).click();
    let prompt = page.getByRole("alertdialog", { name: "Listeyi yeniden adlandır", exact: true });
    await prompt
      .getByRole("textbox", { name: "Listeyi yeniden adlandır", exact: true })
      .fill("Filmler");
    await prompt.getByRole("button", { name: "Onayla", exact: true }).click();
    await frame.getByRole("button", { name: "Yeni oynatma listesi", exact: true }).click();
    prompt = page.getByRole("alertdialog", { name: "Yeni oynatma listesi", exact: true });
    await prompt
      .getByRole("textbox", { name: "Yeni oynatma listesi", exact: true })
      .fill("Kısa klipler");
    await prompt.getByRole("button", { name: "Onayla", exact: true }).click();
    await expect(frame.getByText("Video seçilmedi", { exact: true })).toBeVisible();
    await frame.getByRole("button", { name: "Listeyi sil", exact: true }).click();
    const confirmation = page.getByRole("alertdialog", { name: "Listeyi sil", exact: true });
    await confirmation.getByRole("button", { name: "Onayla", exact: true }).click();
    await expect(
      frame.getByRole("combobox", { name: "Oynatma listesi", exact: true }),
    ).toContainText("Filmler");
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.videoWidth))
      .toBe(640);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await page
      .getByTestId("mobile-shell")
      .getByRole("button", { name: videoApp.name, exact: true })
      .click();
    frame = page.frameLocator(`[data-testid="desktop-app-frame"][data-app-id="${videoApp.id}"]`);
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => Math.abs(node.currentTime - 2.5) < 0.15),
      )
      .toBe(true);
    expect(
      await frame
        .locator(".video-main")
        .evaluate((element) => element.scrollWidth > element.clientWidth),
    ).toBe(false);
    await player().scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => !node.seeking && node.readyState >= 3),
      )
      .toBe(true);
    await page.screenshot({ path: test.info().outputPath("video-mobile.png") });
    await player().evaluate((node: HTMLVideoElement) => {
      node.currentTime = node.duration - 0.15;
    });
    await frame.getByRole("button", { name: "Oynat", exact: true }).click();
    await expect(
      frame.getByRole("combobox", { name: "Seçili video", exact: true }).locator("option:checked"),
    ).toHaveText(secondName);
    await expect
      .poll(() =>
        player().evaluate((node: HTMLVideoElement) => !node.paused && node.currentTime > 0.1),
      )
      .toBe(true);
    await player().evaluate((node: HTMLVideoElement) => {
      node.currentTime = node.duration - 0.15;
    });
    await expect
      .poll(() => player().evaluate((node: HTMLVideoElement) => node.ended && node.paused))
      .toBe(true);
    await expect(
      frame.getByRole("combobox", { name: "Seçili video", exact: true }).locator("option:checked"),
    ).toHaveText(secondName);
    await frame.getByRole("button", { name: "Video ekle", exact: true }).click();
    await picker().getByRole("option", { name: badName, exact: true }).click();
    await picker().getByRole("button", { name: "Aç", exact: true }).click();
    await frame
      .getByRole("combobox", { name: "Seçili video", exact: true })
      .selectOption({ label: badName });
    await expect(frame.getByRole("alert")).toContainText("Bu dosya oynatılamadı");
    expect(ranges).toBeGreaterThan(0);
  });
});
