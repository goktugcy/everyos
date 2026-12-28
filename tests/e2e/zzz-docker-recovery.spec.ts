import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  CSRF_HEADER,
  type AppJobView,
  type CatalogAppView,
  type InstalledAppView,
} from "../../packages/shared/src/index.ts";
import { PASSWORD, signIn, stateDir } from "./helpers.ts";

// Run after the Store tests. The shared throwaway stack starts those with an empty catalog.
test("Docker recovery restores only the selected managed app and preserves a safety copy", async ({
  page,
}) => {
  const session = await signIn(page);
  const headers = { [CSRF_HEADER]: session.csrfToken };
  const port = Number(process.env.EVERYOS_E2E_PORT ?? 7480);
  const create = await page.request.post("/api/catalogs", {
    headers,
    data: {
      name: "Recovery E2E",
      url: "http://127.0.0.1:" + (port + 1) + "/catalog.yml",
      allowPrivate: true,
    },
  });
  expect(create.status()).toBe(201);
  const catalog = (await create.json()) as { id: string };
  expect(
    (await page.request.post("/api/catalogs/" + catalog.id + "/sync", { headers, data: {} })).ok(),
  ).toBe(true);
  const { apps } = (await (await page.request.get("/api/catalogs/apps")).json()) as {
    apps: CatalogAppView[];
  };
  const fixture = apps.find((entry) => entry.name.tr_TR === "Deneme Uygulaması")!;
  const install = await page.request.post("/api/apps/install", {
    headers,
    data: {
      appId: fixture.id,
      snapshot: fixture.source.ref,
      variables: { APP_TOKEN: "recovery-fixture", SERVICE_PASSWORD_64_DEMO: "fixture-password" },
      acknowledgeRisks: true,
    },
  });
  expect(install.status()).toBe(202);
  const { appId } = (await install.json()) as AppJobView;
  await expect
    .poll(async () => {
      const installed = (await (await page.request.get("/api/apps")).json()) as {
        apps: InstalledAppView[];
      };
      return installed.apps.find((app) => app.id === appId)?.lastJob?.stage;
    })
    .toBe("succeeded");
  const marker = join(stateDir, "agent-apps", appId, "data", "recovery-marker.txt");
  await writeFile(marker, "before", { flag: "wx" });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Uygulama veya komut ara…" }).fill("docker");
  await page.keyboard.press("Enter");
  const docker = page.locator('[data-app-id="everyos.docker"]');
  await docker.getByRole("tab", { name: "Yedekleme ve Kurtarma" }).click();
  const app = docker.getByTestId("docker-recovery");
  const source = app.getByTestId("recovery-source").filter({ hasText: "Deneme Uygulaması" });
  await source.getByRole("button", { name: "Yedekle", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Not", { exact: true }).fill("Docker E2E");
  await dialog.getByRole("button", { name: "Yedeklemeyi başlat" }).click();
  await expect(source).toContainText("Docker E2E", { timeout: 15_000 });
  await writeFile(marker, "after");
  await source.getByRole("button", { name: "Geri yükle", exact: true }).click();
  await expect(dialog).toContainText("Deneme Uygulaması");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await dialog.getByLabel("Parolanız", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("checkbox").check();
  const restore = page.waitForRequest(
    (req) => req.method() === "POST" && req.url().endsWith("/restore"),
  );
  await dialog.getByRole("button", { name: "Geri yükle", exact: true }).click();
  expect((await restore).postDataJSON()).toMatchObject({
    settings: "none",
    homes: false,
    apps: [appId],
  });
  await expect(app).toContainText("Uygulama verileri geri yüklendi.", { timeout: 15_000 });
  expect(await readFile(marker, "utf8")).toBe("before");
  await expect(source.getByRole("button", { name: "Geri yükle", exact: true })).toHaveCount(2);
  await page.screenshot({
    path: test.info().outputPath("docker-app-recovery.png"),
    animations: "disabled",
  });
});
