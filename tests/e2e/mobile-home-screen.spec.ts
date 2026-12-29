import { expect, test, type Locator, type Page } from "@playwright/test";
import type { RebootStatus } from "../../packages/shared/src/index.ts";
import { signIn } from "./helpers.ts";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Element is not rendered");
  return bounds;
}

/** The parts of the packages tab, which must follow each other without overlapping. */
async function expectStacked(parts: Locator[]) {
  const boxes = await Promise.all(parts.map(box));
  boxes.sort((a, b) => a.y - b.y);
  for (const [index, next] of boxes.slice(1).entries())
    expect(next.y).toBeGreaterThanOrEqual(boxes[index]!.y + boxes[index]!.height - 1);
}

async function requireReboot(page: Page) {
  const status: RebootStatus = {
    source: "simulated",
    required: true,
    reasons: ["flag", "kernel"],
    packages: ["linux-image", "linux-base", "libc6", "systemd", "dbus"],
    kernel: "6.12.0",
  };
  await page.route("**/api/system/power/reboot", (route) => route.fulfill({ json: status }));
}

test("update results never cover the restart notice on small screens", async ({ page }) => {
  await signIn(page);
  await requireReboot(page);
  for (const viewport of [
    { width: 393, height: 660 },
    { width: 320, height: 568 },
    { width: 844, height: 390 },
  ]) {
    await page.setViewportSize({ width: Math.min(viewport.width, 760), height: viewport.height });
    await page.goto("/");
    const shell = page.getByTestId("mobile-shell");
    await shell.getByRole("button", { name: "Güncellemeler", exact: true }).click();
    const app = page.getByTestId("updates-app");
    const refresh = app.getByRole("button", { name: "Listeleri yenile", exact: true });
    await refresh.click();
    const job = app.getByTestId("update-job");
    await expect(job.getByRole("button", { name: "Çıktıyı gizle", exact: true })).toBeVisible();
    const notice = app.getByTestId("reboot-required");
    const table = app.getByTestId("update-table");
    await expectStacked([notice, job, table, refresh]);
    // Everything can be reached by scrolling.
    const restart = notice.getByRole("button", { name: "Şimdi yeniden başlat", exact: true });
    await restart.scrollIntoViewIfNeeded();
    await restart.click({ trial: true });
    await app.getByTestId("update-row").last().scrollIntoViewIfNeeded();
    await expect(app.getByTestId("update-row").last()).toBeInViewport();
    await page.screenshot({
      path: test.info().outputPath(`updates-${viewport.width}.png`),
      animations: "disabled",
    });

    // Leaving the tab removes the job panel; the window must survive it.
    await app.getByRole("tab", { name: "Geçmiş", exact: true }).click();
    await expect(app.getByTestId("update-history")).toBeVisible();
    await expect(job).toHaveCount(0);
    await app.getByRole("tab", { name: "Kurulu programlar", exact: true }).click();
    await expect(app.getByTestId("software-table")).toBeVisible();
    await expectStacked([
      job,
      app.getByTestId("software-table"),
      app.getByTestId("installed-software").getByRole("searchbox"),
    ]);
  }
});

test("a small updates window scrolls instead of overlapping", async ({ page }) => {
  await signIn(page);
  await requireReboot(page);
  await page.setViewportSize({ width: 1024, height: 520 });
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox").fill("Güncellemeler");
  await page.keyboard.press("Enter");
  const app = page.getByTestId("updates-app");
  await app.getByRole("button", { name: "Listeleri yenile", exact: true }).click();
  const job = app.getByTestId("update-job");
  await expect(job.getByRole("button", { name: "Çıktıyı gizle", exact: true })).toBeVisible();
  const row = app.getByTestId("update-row").first();
  await expectStacked([app.getByTestId("reboot-required"), row, job]);
  await job.getByRole("button", { name: "Çıktıyı gizle", exact: true }).click();
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await expect(app.getByTestId("package-details")).toBeVisible();
});

test("the browser gets a valid web app manifest and icons", async ({ request }) => {
  const response = await request.get("/manifest.webmanifest");
  expect(response.headers()["content-type"]).toContain("application/manifest+json");
  const manifest = (await response.json()) as {
    display: string;
    start_url: string;
    icons: Array<{ src: string; sizes: string }>;
  };
  expect(manifest).toMatchObject({ display: "standalone", start_url: "/" });
  for (const icon of [...manifest.icons, { src: "/apple-touch-icon.png", sizes: "180x180" }]) {
    const png = await (await request.get(icon.src)).body();
    // Width and height from the PNG header.
    expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(icon.sizes);
  }
});

test.describe("on an iPhone", () => {
  test.use({ userAgent: IPHONE, viewport: { width: 393, height: 660 }, hasTouch: true });

  test("the home screen card explains the steps and stays closed", async ({ page }) => {
    await signIn(page);
    const card = page.getByTestId("mobile-shell").getByTestId("install-app");
    await expect(card.getByText("Tarayıcının Paylaş menüsünü açın.")).toBeVisible();
    await expect(card.getByRole("button", { name: "Ana ekrana ekle", exact: true })).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath("install-ios.png"),
      animations: "disabled",
    });
    await card.getByRole("button", { name: "Kapat", exact: true }).click();
    await expect(card).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId("mobile-shell")).toBeVisible();
    await expect(card).toHaveCount(0);
    // The steps stay available in Settings.
    await page.getByRole("button", { name: "Ayarlar", exact: true }).click();
    await page.getByRole("button", { name: "Hakkında", exact: true }).click();
    await expect(page.getByTestId("settings-about").getByTestId("install-app")).toBeVisible();
  });

  test("the header leaves room for the status bar when opened as an app", async ({ page }) => {
    const client = await page.context().newCDPSession(page);
    await client.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 59, bottom: 34 } });
    await page.addInitScript(() =>
      Object.defineProperty(navigator, "standalone", { value: true, configurable: true }),
    );
    await signIn(page);
    const shell = page.getByTestId("mobile-shell");
    await expect(shell.getByTestId("install-app")).toHaveCount(0);
    await shell.getByRole("button", { name: "Güncellemeler", exact: true }).click();
    const home = await box(shell.getByRole("button", { name: "Geri", exact: true }));
    expect(home.y).toBeGreaterThanOrEqual(59);
    const tabs = await box(shell.getByRole("tablist"));
    expect(tabs.y).toBeGreaterThanOrEqual(home.y + home.height);
    const app = await box(shell.getByTestId("updates-app"));
    expect(app.y + app.height).toBeLessThanOrEqual(660 - 34);
  });
});

test.describe("on Android", () => {
  test.use({ userAgent: ANDROID, viewport: { width: 412, height: 760 }, hasTouch: true });

  test("the card opens the browser's own install dialog", async ({ page }) => {
    await signIn(page);
    const card = page.getByTestId("mobile-shell").getByTestId("install-app");
    await expect(card).toBeVisible();
    // Headless browsers never offer installation, so the offer itself is a fixture.
    await page.evaluate(() => {
      const offer = new Event("beforeinstallprompt", { cancelable: true });
      Object.assign(offer, {
        prompt: () => {
          document.documentElement.dataset.installPrompt = String(offer.defaultPrevented);
          return Promise.resolve();
        },
      });
      window.dispatchEvent(offer);
    });
    await card.getByRole("button", { name: "Ana ekrana ekle", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-install-prompt", "true");
    await expect(card.getByText("Tarayıcı menüsünü (⋮) açın.")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await expect(card).toHaveCount(0);
  });
});

test("computers do not see the home screen card", async ({ page }) => {
  await signIn(page);
  await page.setViewportSize({ width: 393, height: 660 });
  await expect(page.getByTestId("mobile-shell")).toBeVisible();
  await expect(page.getByTestId("install-app")).toHaveCount(0);
});
