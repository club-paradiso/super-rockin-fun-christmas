import { readFile } from "node:fs/promises";
import sharp from "sharp";
import {
  devices,
  expect,
  request as apiRequest,
  test,
  type Browser,
  type Page,
} from "@playwright/test";
import { ENROLL_SECRET, PORT, USE_SUPABASE } from "./env";
import { enrollKiosk } from "./helpers";
import { getFrame } from "../config/frames";

/**
 * 「배경 설정」 on the phone page (「내 사진으로 참여하기」, 2026-12-07, a user request): off, the
 * page offers no backdrop and loads nothing of it; on, the photo step offers the booth's
 * backdrops, and the picture saved or sent is the one with the backdrop in it.
 *
 * The photos are a licensed sample of the skin-retouch lab (public/retouch/samples, README),
 * cut upright so the square person model is the one at work. Desktop Chromium on a phone-sized
 * page: it says nothing about speed or edge quality on a real phone.
 */
test.skip(USE_SUPABASE, "hub flow runs on the local store (FTL_ROLE=hub)");
test.describe.configure({ mode: "serial" });

const ORIGIN = `http://127.0.0.1:${PORT}`;

async function setBackdropSwitch(on: boolean) {
  const api = await apiRequest.newContext({
    baseURL: ORIGIN,
    extraHTTPHeaders: { origin: ORIGIN },
  });
  try {
    const login = await api.post("/api/admin/auth/password", { data: { password: ENROLL_SECRET } });
    expect(login.ok(), "staff login for the switch").toBe(true);
    const res = await api.post("/api/admin/settings", { data: { virtualBackdrop: on } });
    expect(res.ok(), "배경 설정").toBe(true);
  } finally {
    await api.dispose();
  }
}

async function phone(browser: Browser) {
  const context = await browser.newContext({ ...devices["Pixel 7"] });
  return context.newPage();
}

/** An upright cut (3:4) of a sample portrait: one person against a plain wall. */
async function uprightPortrait() {
  const source = await readFile("public/retouch/samples/light-woman.jpg");
  const buffer = await sharp(source)
    .extract({ left: 350, top: 0, width: 900, height: 1200 })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { name: "IMG_upright.jpg", mimeType: "image/jpeg", buffer };
}

/**
 * Mean brightness (0–255) of a picture on the page. The sample's wall is black; the white wall
 * (`milk`) behind her makes the picture much brighter.
 */
function brightness(page: Page, testId: string) {
  return page
    .getByTestId(testId)
    .locator("img")
    .or(page.locator(`img[data-testid="${testId}"]`))
    .first()
    .evaluate(async (img: HTMLImageElement) => {
      if (!img.complete) await new Promise((r) => (img.onload = r));
      const c = document.createElement("canvas");
      c.width = 60;
      c.height = 60;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0, 60, 60);
      const d = ctx.getImageData(0, 0, 60, 60).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
      return sum / (d.length / 4);
    });
}

async function openPhonePage(browser: Browser, kiosk: Page) {
  await kiosk.goto("/kiosk?camera=mock");
  await expect(kiosk.getByTestId("screen-attract")).toBeVisible();
  await kiosk.getByTestId("start-mobile").click();
  const url = (await kiosk.getByTestId("mobile-qr").getAttribute("data-url"))!;
  const guest = await phone(browser);
  const asked: string[] = [];
  guest.on("request", (r) => asked.push(new URL(r.url()).pathname));
  await guest.goto(url);
  return { guest, asked, sessionId: decodeURIComponent(url.split("/m/")[1]!).split(".")[1]! };
}

/** 폴라로이드 1컷 (one square photo), the upright portrait in it. */
async function onePhoto(guest: Page) {
  await guest.locator('[data-frame-id="polaroid1"]').click();
  await guest.getByTestId("mobile-frame-confirm").click();
  await guest.getByTestId("mobile-file").setInputFiles(await uprightPortrait());
  await expect(guest.getByTestId("mobile-photo-0")).toHaveAttribute("data-order", "1");
}

test("off (the default): the phone page offers no backdrop and loads nothing of it", async ({
  browser,
  page,
}) => {
  await enrollKiosk(page);
  await setBackdropSwitch(false);
  const { guest, asked } = await openPhonePage(browser, page);
  await onePhoto(guest);
  await expect(guest.getByTestId("mobile-placement")).toBeVisible();
  await expect(guest.getByTestId("mobile-backdrops")).toHaveCount(0);
  expect(asked.filter((p) => p.startsWith("/backdrops/"))).toEqual([]);
  await guest.context().close();
});

test("on: the guest puts a backdrop behind the person, and the picture sent has it", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  await enrollKiosk(page);
  await setBackdropSwitch(true);
  try {
    const { guest, asked, sessionId } = await openPhonePage(browser, page);
    await onePhoto(guest);
    const row = guest.getByTestId("mobile-backdrops");
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(guest.getByTestId("mobile-backdrop-none")).toHaveAttribute("aria-checked", "true");
    const plain = await brightness(guest, "mobile-place-0");

    // The white wall: the placement window shows it behind the person before the guest finishes.
    await guest.getByTestId("mobile-backdrop-milk").click();
    await expect(guest.getByTestId("mobile-backdrop-milk")).toHaveAttribute("aria-checked", "true");
    await expect
      .poll(() => brightness(guest, "mobile-place-0"), { timeout: 30_000 })
      .toBeGreaterThan(plain + 20);
    // An upright photo goes to the square person model (lib/backdrop/segmenter.ts).
    expect(asked).toContain("/backdrops/model/selfie_segmenter.tflite");

    await guest.getByTestId("mobile-select-confirm").click();
    await expect(guest.getByTestId("mobile-preview")).toBeVisible({ timeout: 15_000 });
    // The finished picture is the one with the white wall (preview = result).
    expect(await brightness(guest, "mobile-preview")).toBeGreaterThan(plain + 10);
    const previewBytes = await guest
      .getByTestId("mobile-preview")
      .evaluate(async (img: HTMLImageElement) => {
        const blob = await (await fetch(img.src)).blob();
        return blob.size;
      });
    expect(previewBytes).toBeGreaterThan(0);

    await guest.getByTestId("mobile-yes").click();
    await expect(guest.getByTestId("mobile-done")).toBeVisible({ timeout: 15_000 });
    await guest.context().close();

    // What the server keeps: the framed picture, with the white wall in it.
    await expect(page.getByTestId("mobile-received")).toBeVisible({ timeout: 15_000 });
    const db = JSON.parse(await readFile(".data-e2e/db.json", "utf8")) as {
      photos: { sessionId: string; frameId: string; objectPath: string }[];
    };
    const stored = db.photos.find((p) => p.sessionId === sessionId)!;
    expect(stored.frameId).toBe("phone-polaroid1");
    // The top-left corner of the photo's slot: the sample's black wall, now the white one.
    const file = await readFile(`.data-e2e/objects/${stored.objectPath}`);
    const meta = await sharp(file).metadata();
    const frame = getFrame("polaroid1");
    const slot = frame.slots[0]!;
    const k = meta.width! / frame.outputWidth;
    const { data, info } = await sharp(file)
      .extract({
        left: Math.round((slot.x + slot.width * 0.03) * k),
        top: Math.round((slot.y + slot.height * 0.03) * k),
        width: Math.round(slot.width * 0.12 * k),
        height: Math.round(slot.height * 0.12 * k),
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let sum = 0;
    for (let i = 0; i < data.length; i += info.channels)
      sum += (data[i]! + data[i + 1]! + data[i + 2]!) / 3;
    expect(sum / (data.length / info.channels)).toBeGreaterThan(170);
  } finally {
    await setBackdropSwitch(false);
  }
});

test("on: back to 배경 없음 gives the photo as it was", async ({ browser, page }) => {
  test.setTimeout(120_000);
  await enrollKiosk(page);
  await setBackdropSwitch(true);
  try {
    const { guest } = await openPhonePage(browser, page);
    await onePhoto(guest);
    await expect(guest.getByTestId("mobile-backdrops")).toBeVisible({ timeout: 30_000 });
    const plain = await brightness(guest, "mobile-place-0");
    await guest.getByTestId("mobile-backdrop-milk").click();
    await expect
      .poll(() => brightness(guest, "mobile-place-0"), { timeout: 30_000 })
      .toBeGreaterThan(plain + 20);
    await guest.getByTestId("mobile-backdrop-none").click();
    await expect
      .poll(() => brightness(guest, "mobile-place-0"), { timeout: 10_000 })
      .toBeLessThan(plain + 3);
    await expect(guest.getByTestId("mobile-select-confirm")).toBeEnabled();
    await guest.context().close();
  } finally {
    await setBackdropSwitch(false);
  }
});
