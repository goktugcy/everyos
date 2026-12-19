import { writeFile } from "node:fs/promises";
import { CSRF_HEADER } from "../../packages/shared/src/index.ts";
import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";

test("files can be created, uploaded, edited, moved, duplicated, downloaded and deleted", async ({
  page,
}) => {
  await signIn(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Uygulama veya komut ara…" }).fill("dosyalar");
  await page.keyboard.press("Enter");
  const files = page.locator('[data-app-id="everyos.files"]');
  await expect(files.getByTestId("files-app")).toBeVisible();
  // Work in the configured location; the home's standard folders are fixed.
  await files
    .getByTestId("files-sidebar")
    .getByRole("button", { name: "Development files" })
    .click();
  const rows = files.getByTestId("file-row");
  const row = (name: string) => rows.filter({ has: page.getByText(name, { exact: true }) });

  // New folder with inline rename.
  await files.getByRole("button", { name: "Yeni klasör" }).click();
  const rename = files.getByRole("textbox", { name: "Yeniden adlandır" });
  await rename.fill("Arşiv");
  await rename.press("Enter");
  await expect(row("Arşiv")).toBeVisible();

  // Upload through the file picker (streamed, with progress in the status bar).
  await files.locator('input[type="file"]').setInputFiles({
    name: "rapor",
    mimeType: "text/plain",
    buffer: Buffer.from("İlk satır\n"),
  });
  await expect(files.getByTestId("upload-status")).toContainText("Yükleme tamamlandı: 1/1");
  await expect(row("rapor")).toBeVisible();

  // Unassociated extensionless text keeps the built-in editor fallback; Ctrl+S saves.
  await row("rapor").dblclick();
  const editor = page.locator('[data-app-id="everyos.editor"]');
  const text = editor.getByRole("textbox", { name: "rapor içeriği" });
  await expect(text).toHaveValue("İlk satır\n");
  await text.focus();
  await text.evaluate((el: HTMLTextAreaElement) =>
    el.setSelectionRange(el.value.length, el.value.length),
  );
  await text.pressSequentially("ikinci satır");
  await text.press("Control+s");
  await expect(editor).toContainText("Kaydedildi");
  const saved = (await (await page.request.get("/api/files/text?root=dev&path=rapor")).json()) as {
    content: string;
  };
  expect(saved.content).toBe("İlk satır\nikinci satır");
  await editor.getByRole("button", { name: "Kapat", exact: true }).first().click();

  // Drag the file onto the folder to move it.
  await row("rapor").dragTo(row("Arşiv"));
  await expect(row("rapor")).toHaveCount(0);
  await row("Arşiv").dblclick();
  await expect(files.getByRole("button", { name: "Arşiv" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(row("rapor")).toBeVisible();

  // Context menu: duplicate, properties, download.
  await row("rapor").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Çoğalt" }).click();
  await expect(row("rapor (kopya)")).toBeVisible();
  await row("rapor").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Özellikler" }).click();
  const properties = page.getByRole("dialog", { name: "rapor" });
  await expect(properties).toContainText("/Arşiv/rapor");
  await expect(properties).toContainText("rw-");
  await page.keyboard.press("Escape");
  const download = page.waitForEvent("download");
  await row("rapor").click({ button: "right" });
  await page.getByRole("menuitem", { name: "İndir" }).click();
  expect((await download).suggestedFilename()).toBe("rapor");

  // Search from the root finds both copies.
  await files.getByRole("button", { name: "Development files" }).first().click();
  await files.getByLabel("Bu klasörde ara").fill("rapor");
  await files.getByLabel("Bu klasörde ara").press("Enter");
  await expect(files.getByTestId("file-search-results")).toContainText("2 sonuç");
  await files.getByRole("button", { name: "Aramayı temizle" }).click();

  // Deleting asks for confirmation and moves the whole folder to recoverable trash.
  await row("Arşiv").click();
  await files.getByTestId("file-list").press("Delete");
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Arşiv");
  await confirm.getByRole("button", { name: "Çöp kutusuna taşı" }).click();
  await expect(row("Arşiv")).toHaveCount(0);
  await expect(files).toContainText("Bu klasör boş.");
});

test("file changes made in the app are recorded in the audit log", async ({ page }) => {
  await signIn(page);
  const audit = (await (await page.request.get("/api/audit?limit=200")).json()) as {
    events: Array<{ action: string }>;
  };
  expect(audit.events.map((e) => e.action).filter((a) => a.startsWith("files."))).toEqual(
    expect.arrayContaining([
      "files.mkdir",
      "files.upload",
      "files.write",
      "files.move",
      "files.copy",
      "files.delete",
    ]),
  );
});

test("desktop files create and unlock encrypted ZIPs without reloading", async ({
  page,
}, testInfo) => {
  await signIn(page);
  const call = (method: string, path: string, body?: unknown) =>
    page.evaluate(
      async ({ method, path, body, header }) => {
        const session = (await (await fetch("/api/auth/session")).json()) as { csrfToken: string };
        const response = await fetch(path, {
          method,
          headers: { "Content-Type": "application/json", [header]: session.csrfToken },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return { status: response.status, data: text ? (JSON.parse(text) as unknown) : null };
      },
      { method, path, body, header: CSRF_HEADER },
    );
  const suffix = Date.now().toString(36);
  const names = [`zip-one-${suffix}.txt`, `zip-two-${suffix}.txt`];
  const archive = `zip-${suffix}.zip`;
  const folder = `zip-out-${suffix}`;
  const password = "Synthetic ZIP password 🌷";
  const path = (name: string) => `Masaüstü/${name}`;
  const targets = [...names, archive, folder].map(path);
  try {
    for (const name of names)
      expect(
        (
          await call("PUT", "/api/files/text", {
            root: "home",
            path: path(name),
            content: `exact ${name}`,
            etag: null,
          })
        ).status,
      ).toBe(200);
    await page.reload();
    const desktop = page.getByTestId("desktop-surface");
    const origin = await page.evaluate(() => performance.timeOrigin);
    await desktop.getByRole("button", { name: names[0]!, exact: true }).click();
    await desktop
      .getByRole("button", { name: names[1]!, exact: true })
      .click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
    await desktop.getByRole("button", { name: names[0]!, exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "ZIP olarak sıkıştır…", exact: true }).click();
    let dialog = page.getByRole("dialog", { name: "ZIP oluştur", exact: true });
    await dialog.getByLabel("ZIP dosyasının adı", { exact: true }).fill(archive);
    await dialog.getByLabel("Parola (isteğe bağlı)", { exact: true }).fill(password);
    await expect(dialog.getByRole("button", { name: "ZIP oluştur", exact: true })).toBeDisabled();
    await dialog.getByLabel("Parolayı tekrar girin", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "ZIP oluştur", exact: true }).click();
    await expect(dialog.getByTestId("transfer")).toHaveAttribute("data-state", "done");
    await dialog.getByRole("button", { name: "Kapat", exact: true }).click();
    await expect(desktop.getByRole("button", { name: archive, exact: true })).toBeVisible();
    const download = await page.request.get(
      `/api/files/download?root=home&path=${encodeURIComponent(path(archive))}`,
    );
    expect(download.ok()).toBe(true);
    const archiveFile = testInfo.outputPath("encrypted.zip");
    await writeFile(archiveFile, await download.body());
    await testInfo.attach("encrypted-zip", {
      path: archiveFile,
      contentType: "application/zip",
    });
    await desktop.getByRole("button", { name: archive, exact: true }).dblclick();
    dialog = page.getByRole("dialog", { name: "ZIP arşivini aç", exact: true });
    await expect(dialog.getByRole("list", { name: "Arşiv içeriği" })).toContainText(names[1]!);
    await dialog.getByLabel("Çıkarılacak yeni klasörün adı", { exact: true }).fill(folder);
    await expect(
      dialog.getByRole("button", { name: "Yeni klasöre çıkar", exact: true }),
    ).toBeDisabled();
    await dialog.getByLabel("Arşiv parolası", { exact: true }).fill("incorrect password");
    await dialog.getByRole("button", { name: "Yeni klasöre çıkar", exact: true }).click();
    await expect(dialog.getByTestId("transfer")).toHaveAttribute("data-state", "failed");
    await dialog.getByRole("button", { name: "Tekrar dene", exact: true }).click();
    await dialog.getByLabel("Arşiv parolası", { exact: true }).fill(password);
    await dialog.getByRole("button", { name: "Yeni klasöre çıkar", exact: true }).click();
    await expect(dialog.getByTestId("transfer")).toHaveAttribute("data-state", "done");
    await dialog.getByRole("button", { name: "Kapat", exact: true }).click();
    await expect(desktop.getByRole("button", { name: folder, exact: true })).toBeVisible();
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    const result = await call(
      "GET",
      `/api/files/text?root=home&path=${encodeURIComponent(path(`${folder}/${names[1]}`))}`,
    );
    expect(result.status).toBe(200);
    expect((result.data as { content: string }).content).toBe(`exact ${names[1]}`);
    await expect(page.locator('[data-app-id="everyos.store"]')).toHaveCount(0);
  } finally {
    const existing: string[] = [];
    for (const target of targets)
      if (
        (await call("GET", `/api/files/properties?root=home&path=${encodeURIComponent(target)}`))
          .status === 200
      )
        existing.push(target);
    if (existing.length)
      await call("POST", "/api/files/delete", { root: "home", paths: existing, confirm: true });
  }
});

test.describe("mobile files", () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });

  test("distinguishes taps, scrolling and holds in the grid and list", async ({ page }) => {
    const { csrfToken } = await signIn(page);
    const folder = "Mobile files";
    const name = "touch.txt";
    const path = `${folder}/${name}`;
    const headers = { [CSRF_HEADER]: csrfToken };
    expect(
      (
        await page.request.post("/api/files/mkdir", {
          headers,
          data: { root: "dev", path: "", name: folder },
        })
      ).ok(),
    ).toBe(true);
    try {
      expect(
        (
          await page.request.put("/api/files/text", {
            headers,
            data: { root: "dev", path, content: "Mobile text", etag: null },
          })
        ).ok(),
      ).toBe(true);

      const shell = page.getByTestId("mobile-shell");
      await shell.getByRole("button", { name: "Dosyalar", exact: true }).tap();
      const files = shell.getByTestId("files-app");
      await files.getByRole("button", { name: "Konumlar", exact: true }).tap();
      await page.getByRole("dialog").getByRole("button", { name: "Development files" }).tap();

      const input = await page.context().newCDPSession(page);
      const touch = async (row: ReturnType<typeof files.getByTestId>, hold: boolean) => {
        await expect(row).toBeVisible();
        const box = (await row.boundingBox())!;
        const x = box.x + 25;
        const y = box.y + box.height / 2;
        await input.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x, y }],
        });
        if (hold) await expect(page.getByRole("dialog")).toBeVisible();
        else {
          await input.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x, y: y + 48 }],
          });
        }
        await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      const folderRow = files.getByTestId("file-row").filter({ hasText: folder });
      await touch(folderRow, true);
      const folderActions = page.getByRole("dialog", { name: folder });
      await expect(folderActions).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("mobile-sheet.png"),
        animations: "disabled",
      });
      await folderActions.getByRole("button", { name: "Kapat", exact: true }).tap();
      await folderRow.getByRole("button", { name: `${folder} için işlemler` }).tap();
      await folderActions.getByRole("button", { name: "Aç", exact: true }).tap();
      const file = files.getByTestId("file-row").filter({ hasText: name });
      await touch(file, false);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(file).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("mobile-grid.png"),
        animations: "disabled",
      });
      await file.getByTitle(name, { exact: true }).tap();

      const editor = shell.getByTestId("editor-app");
      const contents = editor.getByRole("textbox");
      await expect(contents).toHaveValue("Mobile text");
      await page.screenshot({
        path: test.info().outputPath("mobile-editor.png"),
        animations: "disabled",
      });
      await contents.fill("Updated on mobile");
      await shell.getByRole("button", { name: "Geri", exact: true }).tap();
      const leave = page.getByRole("alertdialog");
      await expect(leave).toContainText("Kaydedilmemiş değişiklikler var");
      await leave.getByRole("button", { name: "Vazgeç" }).tap();
      await expect(contents).toHaveValue("Updated on mobile");
      await editor.getByRole("button", { name: "Kaydet", exact: true }).tap();
      await expect(editor.getByRole("status")).toContainText("Kaydedildi");
      await shell.getByRole("button", { name: "Geri", exact: true }).tap();
      await expect(file).toBeVisible();

      await files.getByRole("button", { name: "Liste", exact: true }).tap();
      await touch(file, true);
      const fileActions = page.getByRole("dialog", { name });
      await expect(fileActions).toBeVisible();
      await fileActions.getByRole("button", { name: "Kapat", exact: true }).tap();
      await file.getByRole("button", { name: `${name} için işlemler` }).tap();
      await fileActions.getByRole("button", { name: "Yeniden adlandır", exact: true }).tap();
      const rename = files.getByRole("textbox", { name: "Yeniden adlandır" });
      await expect(rename).toHaveValue(name);
      await rename.fill("renamed.txt");
      await rename.press("Enter");
      await expect(files.getByTestId("file-row").filter({ hasText: "renamed.txt" })).toBeVisible();
      await page.setViewportSize({ width: 320, height: 568 });
      await files.getByRole("button", { name: `${folder} için işlemler` }).tap();
      await folderActions.getByRole("button", { name: "Yeni metin belgesi" }).tap();
      await expect(rename).toHaveValue("Yeni metin belgesi.txt");
      await rename.fill("new.txt");
      await rename.press("Enter");
      await expect(files.getByTestId("file-row").filter({ hasText: "new.txt" })).toBeVisible();
      expect(await files.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.setViewportSize({ width: 667, height: 375 });
      await page.screenshot({
        path: test.info().outputPath("mobile-list.png"),
        animations: "disabled",
      });
      await expect(files.getByTestId("file-row").filter({ hasText: "renamed.txt" })).toBeVisible();
      expect(
        await files.getByTestId("file-list").evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
      await input.detach();
    } finally {
      await page.request.post("/api/files/delete", {
        headers,
        data: { root: "dev", paths: [folder], confirm: true },
      });
    }
  });
});
