import { expect, test } from "@playwright/test";
import { signIn } from "./helpers.ts";
import type { AiAgentView, SelfUpdateStatus } from "../../packages/shared/src/index.ts";

test("EveryOS installation confirms and prepares a backup without requesting a password", async ({
  page,
}) => {
  await signIn(page);
  const status = (await (await page.request.get("/api/self-update")).json()) as SelfUpdateStatus;
  // Only discovery is a fixture: backup and install requests reach the real development API.
  const discovery = {
    ...status,
    configured: true,
    reason: null,
    job: null,
    available: {
      version: "0.2.0",
      minVersion: status.installedVersion,
      schemaVersion: 1,
      notes: "Browser test release discovery fixture",
      publishedAt: Date.now(),
    },
  } satisfies SelfUpdateStatus;
  await page.route("**/api/self-update", (route) => route.fulfill({ json: discovery }));
  await page.route("**/api/events?**", (route) => {
    const topics = new URL(route.request().url()).searchParams.get("topics")?.split(",") ?? [];
    return topics.includes("release")
      ? route.fulfill({
          contentType: "text/event-stream",
          body: `event: ready\ndata: {}\n\nevent: release.status\ndata: ${JSON.stringify(discovery)}\n\n`,
        })
      : route.continue();
  });
  await page.getByTestId("dock").getByRole("button", { name: "Ayarlar", exact: true }).click();
  const settings = page.locator('[data-app-id="everyos.settings"]');
  await settings.getByRole("button", { name: "Hakkında", exact: true }).click();
  const panel = settings.getByTestId("self-update-panel");
  await expect(panel).toContainText("Yeni sürümler beş dakikada bir otomatik denetlenir");
  await expect(panel).toContainText("Son denetim");
  await expect(panel.locator('input[type="password"]')).toHaveCount(0);
  const install = panel.getByRole("button", { name: "Güncellemeyi yükle", exact: true });
  await expect(install).toBeEnabled();
  const request = page.waitForRequest((value) => value.url().endsWith("/api/self-update/install"));
  const response = page.waitForResponse((value) =>
    value.url().endsWith("/api/self-update/install"),
  );
  await install.click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("0.2.0");
  await confirm.getByRole("button", { name: "Güncellemeyi yükle", exact: true }).click();
  expect((await request).postDataJSON()).toEqual({
    version: "0.2.0",
    backupId: expect.stringMatching(/^\d{8}-\d{6}-[a-f0-9]{6}$/),
    confirm: true,
  });
  // The production-only agent policy must still deny actual package installation here.
  expect((await response).status()).toBe(403);
  await expect(install).toBeEnabled();
});

test("pending updates are listed, inspected and upgraded only after confirmation", async ({
  page,
}) => {
  await signIn(page);
  await page.getByTestId("dock").getByRole("button", { name: "Ayarlar", exact: true }).click();
  const settings = page.locator('[data-app-id="everyos.settings"]');
  await settings.getByRole("button", { name: "Hakkında", exact: true }).click();
  const aboutUpdate = settings.getByTestId("settings-about").getByTestId("self-update-panel");
  const status = (await (await page.request.get("/api/self-update")).json()) as SelfUpdateStatus;
  await expect(aboutUpdate.getByText(status.installedVersion, { exact: true })).toBeVisible();
  await expect(aboutUpdate).toContainText("Sürüm güncellemeleri geliştirme modunda kullanılamaz.");
  await expect(
    aboutUpdate.getByRole("button", { name: "Güncellemeleri denetle", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Uygulama veya komut ara…" }).fill("güncelleme");
  await page.getByRole("option", { name: "Güncellemeler" }).click();
  const app = page.locator('[data-app-id="everyos.updates"]');
  await app.getByRole("tab", { name: "EveryOS", exact: true }).click();
  await expect(app.getByTestId("self-update-panel")).toContainText(
    "Sürüm güncellemeleri geliştirme modunda kullanılamaz.",
  );
  await expect(
    app.getByRole("button", { name: "Güncellemeleri denetle", exact: true }),
  ).toBeDisabled();
  await app.getByRole("tab", { name: "Paketler", exact: true }).click();
  await expect(app.getByTestId("updates-app")).toContainText("5 güncelleme bekliyor");
  await expect(app).toContainText("2 güvenlik");
  // The e2e agent answers from the apt simulator and says so.
  await expect(app.getByTestId("simulated-badge")).toBeVisible();

  const rows = app.getByTestId("update-row");
  await rows.filter({ hasText: "openssl" }).click();
  await expect(app.getByTestId("package-details")).toContainText("3.0.13-0ubuntu3.6");
  await expect(app.getByTestId("package-details")).toContainText("Güvenlik güncellemesi");

  await app.getByRole("checkbox", { name: "curl paketini seç" }).check();
  await app.getByRole("button", { name: "Seçilenleri güncelle (1)" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("hiçbir paket kaldırılmaz");
  await confirm.getByRole("button", { name: "Güncelle", exact: true }).click();
  const job = app.getByTestId("update-job");
  const output = job.locator("pre");
  await expect(job).toContainText("1 paket güncellendi");
  await expect(output).toContainText("Setting up curl");
  await job.getByRole("button", { name: "Çıktıyı gizle" }).click();
  await expect(output).toBeHidden();
  await expect(job.getByRole("status")).toHaveText("1 paket güncellendi");
  await job.getByRole("button", { name: "Çıktıyı göster" }).click();
  await expect(output).toBeVisible();
  await expect(output).toContainText("Setting up curl");
  await job.getByRole("button", { name: "Çıktıyı gizle" }).click();
  await app.getByRole("tab", { name: "Kurulu programlar", exact: true }).click();
  await expect(job.getByRole("button", { name: "Çıktıyı göster" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await app.getByRole("tab", { name: "Paketler", exact: true }).click();
  await expect(output).toBeHidden();
  await expect(rows.filter({ hasText: "curl" })).toHaveCount(0);
  await expect(app.getByTestId("updates-app")).toContainText("4 güncelleme bekliyor");
  await expect(app.getByRole("button", { name: "Listeleri yenile", exact: true })).toBeEnabled();
  await expect(app.getByRole("button", { name: "Tümünü güncelle", exact: true })).toBeEnabled();

  // A new job opens output again; completion still reaches the parent without SSE.
  await page.route("**/api/updates/jobs/*/events", (route) => route.abort());
  await app.getByRole("button", { name: "Listeleri yenile", exact: true }).click();
  await app.getByRole("tab", { name: "Geçmiş" }).click();
  await expect(app).toContainText("Paket listeleri yenilendi");
  await app.getByRole("tab", { name: "Paketler", exact: true }).click();
  await expect(job).toContainText("Paket listeleri yenilendi");
  await expect(output).toBeVisible();
  await expect(app.getByRole("button", { name: "Listeleri yenile", exact: true })).toBeEnabled();
  await expect(app.getByRole("button", { name: "Tümünü güncelle", exact: true })).toBeEnabled();
  await app.getByRole("checkbox", { name: "tzdata paketini seç" }).check();
  await app.getByRole("button", { name: "Seçilenleri güncelle (1)" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Güncelle", exact: true })
    .click();
  await expect(app.getByTestId("update-job")).toContainText("1 paket güncellendi");
  await expect(rows.filter({ hasText: "tzdata" })).toHaveCount(0);
  await expect(app.getByRole("button", { name: "Listeleri yenile", exact: true })).toBeEnabled();

  await app.getByRole("tab", { name: "Geçmiş" }).click();
  await expect(app).toContainText("1 paket güncellendi");
  const history = app.getByTestId("update-history");
  await expect(history).toHaveRole("table");
  await expect(history.getByRole("columnheader")).toHaveText([
    "İşlem",
    "Kaynak",
    "Kullanıcı",
    "Zaman",
  ]);
  // The first curl job is the older of the two single-package upgrades.
  const curlJob = history
    .getByTestId("update-history-job")
    .filter({ hasText: "1 paket güncellendi" })
    .last();
  await expect(curlJob).toHaveAttribute("aria-expanded", "false");
  await curlJob.focus();
  await page.keyboard.press("Enter");
  await expect(curlJob).toHaveAttribute("aria-expanded", "true");
  await history.locator("summary").filter({ hasText: "Güncellenen paketler" }).click();
  await history.locator("summary").filter({ hasText: "curl" }).click();
  await expect(history).toContainText("8.5.0-2ubuntu10.6");
  await expect(history).toContainText("8.5.0-2ubuntu10.7");
  await expect(history).toContainText("Sürüm notları");
  await expect(history).toContainText("Simulated package update for local testing.");
  await history.screenshot({
    path: test.info().outputPath("desktop-history.png"),
    animations: "disabled",
  });
  const timestamp = history
    .getByRole("row")
    .filter({ has: page.locator('[aria-expanded="true"]') })
    .getByRole("cell")
    .last();
  const timeBox = (await timestamp.boundingBox())!;
  await page.mouse.click(timeBox.x + timeBox.width / 2, timeBox.y + timeBox.height / 2);
  await expect(curlJob).toHaveAttribute("aria-expanded", "false");
  await expect(history.getByText("Sürüm notları", { exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page
    .getByTestId("mobile-shell")
    .getByRole("button", { name: "Güncellemeler", exact: true })
    .click();
  const mobile = page.getByTestId("updates-app");
  await mobile.getByRole("tab", { name: "Geçmiş" }).click();
  const mobileHistory = mobile.getByTestId("update-history");
  await expect(mobileHistory.getByRole("columnheader")).toHaveText(["İşlem", "Zaman"]);
  await mobileHistory
    .getByTestId("update-history-job")
    .filter({ hasText: "1 paket güncellendi" })
    .last()
    .click();
  await mobileHistory.locator("summary").filter({ hasText: "Güncellenen paketler" }).click();
  await mobileHistory.locator("summary").filter({ hasText: "curl" }).click();
  await expect(mobileHistory).toContainText("Simulated package update for local testing.");
  const jobWidth = await mobileHistory
    .getByRole("rowheader")
    .first()
    .evaluate((el) => el.clientWidth);
  expect(jobWidth).toBeGreaterThan(240);
  await page.screenshot({
    path: test.info().outputPath("mobile-history.png"),
    animations: "disabled",
  });
  await expect(mobileHistory.getByText("Sürüm notları", { exact: true })).toBeVisible();
  expect(await mobile.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("installed programs show their last use and are removed only after a previewed plan", async ({
  page,
}) => {
  await signIn(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Uygulama veya komut ara…" }).fill("güncelleme");
  await page.getByRole("option", { name: "Güncellemeler" }).click();
  const app = page.locator('[data-app-id="everyos.updates"]');
  await app.getByRole("tab", { name: "Kurulu programlar", exact: true }).click();
  const list = app.getByTestId("installed-software");
  // The e2e agent answers from the software simulator and says so.
  await expect(list.getByTestId("simulated-badge")).toBeVisible();
  await expect(list).toContainText("gün hassasiyetinde");
  const rows = list.getByTestId("software-row");
  await expect(rows.filter({ hasText: "openssh-server" })).toContainText("Şu an çalışıyor");
  await expect(rows.filter({ hasText: "cowsay" })).toContainText("Kurulumdan beri kullanılmadı");
  // The running kernel stays locked.
  const kernel = rows.filter({ hasText: "linux-image-6.8.0-1015-raspi" });
  await expect(
    kernel.getByRole("button", { name: "linux-image-6.8.0-1015-raspi programını kaldır" }),
  ).toBeDisabled();
  await kernel
    .getByText("linux-image-6.8.0-1015-raspi", { exact: true })
    .click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Kaldır", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");

  await list.getByRole("searchbox", { name: "Program ara" }).fill("cow");
  await expect(rows).toHaveCount(1);
  await rows.getByText("cowsay", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Kaldır", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("cowsay kaldırılsın mı?");
  await expect(dialog.getByTestId("software-plan")).toContainText("Kaldırılacak paket: 1");
  await expect(dialog).toContainText("Yapılandırma dosyaları /etc altında kalır");
  const request = page.waitForRequest((value) =>
    value.url().endsWith("/api/updates/software/remove"),
  );
  await dialog.getByTestId("software-remove-confirm").click();
  expect((await request).postDataJSON()).toMatchObject({
    request: { kind: "remove", manager: "apt", ids: ["cowsay"], purge: false },
    digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    confirm: true,
  });
  await expect(app.getByTestId("update-job")).toContainText("Kaldırılan paket: 1");
  await expect(app.getByTestId("update-job")).toContainText("Removing cowsay");
  await expect(list).toContainText("Bu filtreyle eşleşen program yok.");

  await app.getByRole("tab", { name: "Geçmiş" }).click();
  const history = app.getByTestId("update-history");
  await history
    .getByTestId("update-history-job")
    .filter({ hasText: "Kaldırılan paket: 1" })
    .first()
    .click();
  await history.locator("summary").filter({ hasText: "Kaldırılan paketler" }).click();
  await expect(history.getByText("cowsay", { exact: true })).toBeVisible();
  await expect(history.getByText("3.03+dfsg2-8", { exact: true })).toBeVisible();
});

test("installed programs support bulk selection, click details, context actions and an explicit AI summary", async ({
  page,
}) => {
  await signIn(page);
  const { agents } = (await (await page.request.get("/api/ai-agents")).json()) as {
    agents: AiAgentView[];
  };
  const local = agents.find((agent) => agent.kind === "local")!;
  await page.route("**/api/ai-agents", (route) =>
    route.fulfill({
      json: { agents: [{ ...local, configured: true, busy: false, status: "running" }] },
    }),
  );
  let summaryRequest: unknown = null;
  const answer = "htop, çalışan işlemleri ve kaynak kullanımını izlemeye yarar.";
  await page.route("**/api/ai-agents/local/software-explanation", (route) => {
    summaryRequest = route.request().postDataJSON();
    return route.fulfill({
      contentType: "text/event-stream",
      body: `event: complete\ndata: ${JSON.stringify({ answer, model: null, name: "htop", source: "simulated" })}\n\n`,
    });
  });

  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Uygulama veya komut ara…" }).fill("güncelleme");
  await page.getByRole("option", { name: "Güncellemeler" }).click();
  const app = page.locator('[data-app-id="everyos.updates"]');
  await app.getByRole("tab", { name: "Kurulu programlar", exact: true }).click();
  const list = app.getByTestId("installed-software");
  const program = (name: string) => list.getByRole("checkbox", { name: `${name} programını seç` });
  const selectAll = list.getByRole("checkbox", {
    name: "Görünen kaldırılabilir programların tümünü seç",
  });
  await selectAll.check();
  await expect(program("vim")).toBeChecked();
  await expect(program("python3")).toBeDisabled();
  await expect(program("python3")).not.toBeChecked();
  await selectAll.uncheck();
  await program("vim").check();
  await program("htop").check();
  await program("hello-world").check();
  await expect(selectAll).toHaveJSProperty("indeterminate", true);
  await expect(list).toContainText("3 program seçildi");
  await expect(list.getByRole("button", { name: "Snap · Kaldırmayı incele (1)" })).toBeEnabled();

  const previewRequest = page.waitForRequest((request) =>
    request.url().endsWith("/api/updates/software/plan"),
  );
  await list.getByRole("button", { name: "APT · Kaldırmayı incele (2)" }).click();
  const preview = page.getByRole("dialog");
  const payload = (await previewRequest).postDataJSON() as { ids: string[] };
  expect(payload).toMatchObject({
    manager: "apt",
    ids: expect.arrayContaining(["vim", "htop"]),
  });
  expect(payload.ids).toHaveLength(2);
  await expect(preview).toContainText("Kaldırılacak paket: 2");
  await preview.getByRole("button", { name: "Vazgeç" }).click();

  const row = list
    .getByTestId("software-row")
    .filter({ has: page.getByText("htop", { exact: true }) });
  const name = row.getByText("htop", { exact: true });
  await name.click();
  const details = page.getByRole("dialog", { name: "htop" });
  await expect(details.getByTestId("software-details")).toContainText("3.3.0-4build1");
  await expect(details).toContainText("interactive processes viewer");
  await details.getByRole("button", { name: "Kapat" }).click();

  await name.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect(details).toHaveCount(0);
  await expect(menu.getByRole("menuitem", { name: "Kaldır", exact: true })).toBeEnabled();
  await menu.getByRole("menuitem", { name: "Güncelle", exact: true }).click();
  const upgrade = page.getByRole("alertdialog", { name: "htop güncellensin mi?" });
  await expect(upgrade).toBeVisible();
  await upgrade.getByRole("button", { name: "Vazgeç" }).click();
  await name.click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Bilgi", exact: true }).click();
  await expect(details).toBeVisible();
  expect(summaryRequest).toBeNull();
  await details.getByRole("button", { name: "Yapay zekâ özeti oluştur" }).click();
  await expect(details.getByTestId("ai-chat-messages")).toContainText(answer);
  expect(summaryRequest).toEqual({ manager: "apt", id: "htop", scope: "apps", locale: "tr" });
  await details.getByRole("button", { name: "Kapat" }).click();
  await expect(
    list.getByRole("button", { name: "htop programının ayrıntılarını aç" }),
  ).toBeFocused();
  await list.getByRole("searchbox", { name: "Program ara" }).fill("htop");
  await expect(list.getByTestId("software-row")).toHaveCount(1);
  await expect(program("htop")).not.toBeChecked();
});
