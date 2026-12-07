import path from "node:path";
import { request as apiRequest, expect, test, type Page } from "@playwright/test";
import { ENROLL_SECRET, PORT } from "./env";
import {
  SHOOT_TIMEOUT,
  answerForQr,
  enrollKiosk,
  nextGuest,
  selectDefaultPhotos,
  shootAllWithMock,
  startSession,
} from "./helpers";

/**
 * 「배경 설정」 on the booth: off by default (no row, nothing loaded), and with the staff switch on
 * the photo choice screen offers the backdrops. Chromium's fake webcam plays a photograph of a
 * person (the skin-retouch sample), so this is the real camera path, the real person model and
 * the real print.
 *
 * Desktop Chromium: it says nothing about how fast or how clean the edge is on an iPad mini 4.
 */
const chromiumPath = process.env.E2E_CHROMIUM_PATH;

/** The staff switch 「배경 설정」, set as e2e/global-setup.ts sets its switches. */
async function setBackdropSwitch(on: boolean) {
  const origin = `http://127.0.0.1:${PORT}`;
  const api = await apiRequest.newContext({ baseURL: origin, extraHTTPHeaders: { origin } });
  try {
    const login = await api.post("/api/admin/auth/password", { data: { password: ENROLL_SECRET } });
    expect(login.ok(), "staff login for the switch").toBe(true);
    const res = await api.post("/api/admin/settings", { data: { virtualBackdrop: on } });
    expect(res.ok(), "배경 설정").toBe(true);
  } finally {
    await api.dispose();
  }
}

/** The mean colour of a band across the top of a tile picture (the backdrop behind a person). */
function topBand(page: Page, index: number) {
  return page
    .getByTestId(`select-shot-${index}`)
    .locator("img")
    .evaluate(async (img: HTMLImageElement) => {
      if (!img.complete) await new Promise((r) => (img.onload = r));
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 48;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, 64, 48);
      const d = ctx.getImageData(0, 0, 64, 6).data;
      const sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) sum[k]! += d[i + k]!;
      return sum.map((v) => v / (d.length / 4));
    });
}

// One worker, launch options for the whole file: the off test uses the mock camera anyway.
test.use({
  permissions: ["camera"],
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${path.resolve("tests/fixtures/skin-retouch/webcam.mjpeg")}`,
    ],
    ...(chromiumPath ? { executablePath: chromiumPath } : {}),
  },
});

test("off by default: the choice screen offers no backdrop", async ({ page }) => {
  await enrollKiosk(page);
  await page.goto("/kiosk?camera=mock");
  await expect(page.locator("main[data-backdrop]")).toHaveAttribute("data-backdrop", "off");
  await shootAllWithMock(page, "film35");
  await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
  await expect(page.getByTestId("look-row")).toBeVisible();
  await expect(page.getByTestId("decor-tab-backdrop")).toHaveCount(0);
  await expect(page.getByTestId("backdrop-row")).toHaveCount(0);
});

test.describe("with the staff switch on", () => {
  test("a backdrop goes behind the person on the choice screen and in the print", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await enrollKiosk(page);
    await setBackdropSwitch(true);
    try {
      await page.goto("/kiosk?retouch=off");
      await expect(page.locator("main[data-backdrop]")).toHaveAttribute("data-backdrop", "on");
      await startSession(page, "film35");
      await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });

      // The looks and the backdrops share the row: a tab for each.
      await page.getByTestId("decor-tab-backdrop").click({ timeout: 30_000 });
      await expect(page.getByTestId("backdrop-row")).toBeVisible();
      await expect(page.getByTestId("backdrop-none")).toHaveAttribute("aria-checked", "true");

      const before = await topBand(page, 0);
      const firstSrc = await page.getByTestId("select-shot-0").locator("img").getAttribute("src");
      await page.getByTestId("backdrop-ocean-room").click();
      await expect(page.getByTestId("backdrop-ocean-room")).toHaveAttribute("aria-checked", "true");
      await expect
        .poll(() => page.getByTestId("select-shot-0").locator("img").getAttribute("src"), {
          timeout: 30_000,
        })
        .not.toBe(firstSrc);
      await expect(page.getByTestId("confirm-selection")).toBeEnabled({ timeout: 30_000 });
      const after = await topBand(page, 0);
      // The backdrop is behind the person: the top of the picture is not what the camera saw.
      const moved = Math.hypot(...before.map((v, k) => v - after[k]!));
      expect(moved, `top band ${before} → ${after}`).toBeGreaterThan(20);

      // 배경 없음 gives the photos back as taken.
      await page.getByTestId("backdrop-none").click();
      await expect
        .poll(() => page.getByTestId("select-shot-0").locator("img").getAttribute("src"))
        .toBe(firstSrc);
      await page.getByTestId("backdrop-ocean-room").click();
      await expect(page.getByTestId("confirm-selection")).toBeEnabled({ timeout: 30_000 });

      await selectDefaultPhotos(page);
      const final = page.getByTestId("final-image");
      await expect(final).toBeVisible({ timeout: 30_000 });
      const size = await final.evaluate((img: HTMLImageElement) => [
        img.naturalWidth,
        img.naturalHeight,
      ]);
      expect(size[0]).toBeGreaterThan(0);
      await answerForQr(page, "no");
    } finally {
      await setBackdropSwitch(false);
    }
  });

  test("a load that failed is tried again for the next guest", async ({ page }) => {
    test.setTimeout(150_000);
    await enrollKiosk(page);
    await setBackdropSwitch(true);
    try {
      // The person model cannot be fetched (a network moment): this guest gets no backdrop row.
      await page.route("**/backdrops/model/**", (route) => route.abort());
      await page.goto("/kiosk?retouch=off");
      await startSession(page, "film35");
      await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
      await expect(page.getByTestId("look-row")).toBeVisible();
      await expect(page.getByTestId("decor-tab-backdrop")).toHaveCount(0);
      await selectDefaultPhotos(page);
      await answerForQr(page, "no");

      // The network is back: the next guest's session tries again, and the row is offered.
      await page.unroute("**/backdrops/model/**");
      await nextGuest(page);
      await startSession(page, "film35");
      await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
      await page.getByTestId("decor-tab-backdrop").click({ timeout: 30_000 });
      await expect(page.getByTestId("backdrop-row")).toBeVisible();
    } finally {
      await setBackdropSwitch(false);
    }
  });
});
