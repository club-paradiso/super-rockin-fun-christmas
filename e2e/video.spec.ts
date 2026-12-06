import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Browser } from "@playwright/test";
import {
  answerForQr,
  enrollKiosk,
  shootAllWithMock,
  SHOOT_TIMEOUT,
  toConsent,
  openPicker,
  confirmFrame,
} from "./helpers";

/**
 * Session video (D72, D130) with the mock camera: the booth records the shooting silently, in the
 * frame's slot shape, and
 * the guest's link offers it next to the photo — only when the server really has it. Without
 * MediaRecorder the photo flow is exactly what it was.
 */
test.beforeEach(async ({ page }) => {
  await enrollKiosk(page);
});

test("shoot → QR → the guest page offers the video and the server serves it (with byte ranges)", async ({
  page,
  browser,
}) => {
  await verifyGuestVideo(page, browser, 720);
});

test.describe("iPadOS 15 recording budget in Chromium", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 15_8_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.8 Mobile/15E148 Safari/604.1",
    hasTouch: true,
  });
  test("the legacy booth delivers a 576 px clip", async ({ page, browser }) => {
    await verifyGuestVideo(page, browser, 576);
  });
});

async function verifyGuestVideo(page: Page, browser: Browser, longEdge: number) {
  test.setTimeout(120_000);
  const recordable = await page.evaluate(
    () =>
      typeof MediaRecorder !== "undefined" &&
      ["video/mp4", "video/webm"].some((m) => MediaRecorder.isTypeSupported(m)),
  );
  // A Chromium gate must fail, not silently skip, if its recording capability regresses.
  expect(recordable, "Chromium kiosk must support silent MediaRecorder").toBe(true);

  // Hold the video upload while the guest first opens the QR. This reproduces the race
  // where the photo arrives first and the server-rendered page initially has no video.
  const videoGate: { release: (() => void) | null } = { release: null };
  await page.route("**/api/photos/video", async (route) => {
    await new Promise<void>((resolve) => {
      videoGate.release = resolve;
    });
    await route.continue();
  });
  await page.goto("/kiosk?camera=mock");
  await openPicker(page);
  await confirmFrame(page);
  // The guest is told while the first shot counts down (shooting starts by itself), in one line.
  await expect(page.getByTestId("video-notice")).toHaveText(
    "촬영 과정은 소리 없이 짧은 영상으로도 저장돼요.",
  );
  // The booth never asks for a microphone.
  const audioTracks = await page.evaluate(() => {
    const video = document.querySelector<HTMLVideoElement>('[data-testid="camera-preview"]');
    return (video?.srcObject as MediaStream | null)?.getAudioTracks().length ?? -1;
  });
  expect(audioTracks).toBe(0);
  // D130: the video is cut to the frame's slot like the preview window (and mirrored, unit-tested).
  const windowAspect = Number(
    await page.getByTestId("camera-preview-box").getAttribute("data-aspect"),
  );
  expect(windowAspect).toBeGreaterThan(0);

  await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
  await toConsent(page);
  const url = await answerForQr(page, "no");

  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await phoneContext.newPage();
  // The page initially has only the photo. Releasing the upload must reveal the video
  // automatically, without a page refresh or a second scan of the QR.
  const transfers: number[] = [];
  phone.on("response", (response) => {
    if (response.url().startsWith(url + "/video") && response.ok())
      transfers.push(response.status());
  });
  await phone.goto(url);
  await expect(phone.getByTestId("video-status")).toBeVisible();
  await expect.poll(() => videoGate.release !== null).toBe(true);
  videoGate.release?.();
  await expect(phone.getByTestId("video-download-button")).toBeVisible({ timeout: 30_000 });
  await expect(phone.getByTestId("video-preview")).toBeVisible();
  await expect(phone.getByTestId("video-file-download")).toBeVisible();
  await expect(phone.getByTestId("video-download-button")).toHaveText("영상 저장");
  const preview = phone.getByTestId("video-preview");
  await expect(preview).toHaveAttribute("src", /^blob:/);
  expect(transfers).toEqual([200]);
  // Other clients can still use HEAD, Range and the explicit attachment fallback.
  const head = await phone.request.head(`${url}/video`);
  expect(head.status()).toBe(200);
  expect(["video/mp4", "video/webm"]).toContain(head.headers()["content-type"]);
  const attachment = await phone.request.get(`${url}/video?download=1`);
  expect(attachment.status()).toBe(200);
  expect(attachment.headers()["content-disposition"]).toContain("attachment");
  // The photo stays the one primary action.
  await expect(phone.getByTestId("download-button")).toBeVisible();
  await expect(phone.locator(".btn-primary")).toHaveCount(1);
  expect(await phone.content()).not.toMatch(/objects\/|\.video\.|supabase\.co|[0-9a-f]{64}/);

  const full = await phone.request.get(`${url}/video`);
  expect(full.status()).toBe(200);
  const type = full.headers()["content-type"]!;
  expect(["video/mp4", "video/webm"]).toContain(type);
  expect(full.headers()["accept-ranges"]).toBe("bytes");
  expect(full.headers()["cache-control"]).toBe("private, no-store");
  // The handler sets Content-Length (unit-tested); Next's own Node server sends route responses
  // chunked and drops it, as it does for the photo. The size is on the wire in Content-Range.
  const bytes = await full.body();
  expect(bytes.byteLength).toBeGreaterThan(1000);
  expect(bytes.byteLength).toBeLessThanOrEqual(3_500_000);
  // A real container: EBML for WebM, an ftyp box for MP4.
  if (type === "video/webm") expect(bytes.subarray(0, 4).toString("hex")).toBe("1a45dfa3");
  else expect(bytes.subarray(4, 8).toString("latin1")).toBe("ftyp");

  const range = await phone.request.get(`${url}/video`, { headers: { range: "bytes=0-1" } });
  expect(range.status()).toBe(206);
  expect(range.headers()["content-range"]).toBe(`bytes 0-1/${bytes.byteLength}`);
  expect((await range.body()).byteLength).toBe(2);

  // After a single successful transfer, even offline playback, seeking and saving work.
  await phoneContext.setOffline(true);
  const playable = await preview.evaluate(async (video: HTMLVideoElement) => {
    video.muted = true;
    await video.play();
    await new Promise<void>((resolve, reject) => {
      video.onseeked = () => resolve();
      video.onerror = () => reject(new Error("local video did not seek"));
      video.currentTime = 1;
    });
    const audio = (video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number })
      .webkitAudioDecodedByteCount;
    return { width: video.videoWidth, height: video.videoHeight, audio: audio ?? 0 };
  });
  expect(playable.width).toBeGreaterThan(0);
  expect(playable.height).toBeGreaterThan(0);
  expect(Math.max(playable.width, playable.height)).toBe(longEdge);
  expect(Math.abs(playable.width / playable.height - windowAspect) / windowAspect).toBeLessThan(
    0.02,
  );
  expect(playable.audio).toBe(0);

  const download = phone.waitForEvent("download");
  await phone.getByTestId("video-download-button").click();
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/^studio-shalom-.+\.(mp4|webm)$/);
  expect((await readFile(await saved.path())).equals(bytes)).toBe(true);
  expect(transfers).toEqual([200]);
  await phoneContext.close();
}

test("no MediaRecorder: the same photo flow, no video notice, no video button, 404 for the video", async ({
  page,
  browser,
}) => {
  await page.addInitScript(() => {
    // A browser without recording support.
    delete (window as { MediaRecorder?: unknown }).MediaRecorder;
  });
  const videoUploads: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/photos/video")) videoUploads.push(r.url());
  });
  await page.goto("/kiosk?camera=mock");
  await openPicker(page);
  await confirmFrame(page);
  await expect(page.getByTestId("countdown-number")).toBeVisible();
  await expect(page.getByTestId("video-notice")).toHaveCount(0);

  await shootAllWithMock(page);
  await toConsent(page);
  const url = await answerForQr(page, "no");

  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await phoneContext.newPage();
  await phone.goto(url);
  await expect(phone.getByTestId("download-button")).toBeVisible();
  expect((await phone.request.get(`${url}/image`)).status()).toBe(200);
  await expect(phone.getByTestId("video-status")).toBeVisible();
  await expect(phone.getByTestId("video-download-button")).toHaveCount(0);
  const missing = await phone.request.get(`${url}/video`);
  const unknown = await phone.request.get(`${new URL(url).origin}/p/${"A".repeat(32)}/video`);
  expect(missing.status()).toBe(404);
  expect(await missing.text()).toBe(await unknown.text());
  expect(videoUploads).toEqual([]);
  await phoneContext.close();
});

test("a failing video upload never touches the photo, the wall answer or the QR", async ({
  page,
  browser,
}) => {
  let attempts = 0;
  await page.route("**/api/photos/video", (route) => {
    attempts++;
    return route.fulfill({ status: 500, body: "{}" });
  });
  await shootAllWithMock(page);
  await toConsent(page);
  const url = await answerForQr(page, "yes");
  const phoneContext = await browser.newContext();
  const phone = await phoneContext.newPage();
  await phone.goto(url);
  await expect(phone.getByTestId("download-button")).toBeVisible();
  expect((await phone.request.get(`${url}/image`)).status()).toBe(200);
  expect((await phone.request.get(`${url}/video`)).status()).toBe(404);
  await expect(phone.getByTestId("video-status")).toBeVisible();
  await expect(phone.getByTestId("video-download-button")).toHaveCount(0);
  await phoneContext.close();
  // Nothing on the booth mentions the video.
  await expect(page.getByTestId("delivery-ready")).toBeVisible();
  await expect(page.getByText(/영상/)).toHaveCount(0);
  expect(attempts).toBeLessThanOrEqual(3);
  await page.getByRole("button", { name: "다음 분 차례예요" }).click();
  await expect(page.getByTestId("screen-attract")).toBeVisible();
});
