import { createHash } from "node:crypto";
import jsQR from "jsqr";
import sharp from "sharp";
import { expect, test, type Page } from "@playwright/test";
import {
  answerForQr,
  enrollKiosk,
  nextGuest,
  photoForToken,
  selectDefaultPhotos,
  shootAllWithMock,
  storedPhotos,
  toConsent,
  tokenFromUrl,
} from "./helpers";

/**
 * 「QR을 찍었더니 다른 사람 사진이 나왔다」 (a report from the venue, 2026-12-05).
 *
 * The whole chain in a real browser against the real server, checked at its two ends: the
 * picture the guest saw on the booth, and the bytes their phone gets from the address that the
 * QR ON THE SCREEN really encodes (the QR is photographed and decoded here: `data-url` is not
 * trusted). A status of 200 is never the test: the picture has to be the right one.
 *
 * The races are forced, not waited for: uploads are held or cut at the network (page.route).
 */

test.beforeEach(async ({ page }) => {
  await enrollKiosk(page);
});

const sha = (bytes: Uint8Array | Buffer) => createHash("sha256").update(bytes).digest("hex");

/** The print on the booth's screen: the very JPEG the booth is about to send. */
async function printOnScreen(page: Page): Promise<string> {
  const print = page.getByTestId("final-image");
  await expect(print).toBeVisible();
  const bytes = await print.evaluate(async (img: HTMLImageElement) => {
    const buffer = await (await fetch(img.src)).arrayBuffer();
    return Array.from(new Uint8Array(buffer));
  });
  expect(bytes.length).toBeGreaterThan(10_000);
  return sha(Uint8Array.from(bytes));
}

/** What a phone camera reads from the QR that is on the screen right now. */
async function scanQrOnScreen(page: Page): Promise<string> {
  const qr = page.getByTestId("qr-code");
  await expect(qr.locator("svg")).toBeVisible();
  const png = await qr.screenshot();
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const read = jsQR(new Uint8ClampedArray(data), info.width, info.height);
  if (!read) throw new Error("the QR on screen could not be read");
  return read.data;
}

/** The picture a phone gets from a guest link, and how the server said to cache it. */
async function download(page: Page, url: string) {
  const response = await page.request.get(`${new URL(url).pathname}/image`);
  return {
    status: response.status(),
    sha: response.ok() ? sha(await response.body()) : null,
    cache: response.headers()["cache-control"],
  };
}

test("three guests in a row: each QR, decoded, opens that guest's own picture", async ({
  page,
}) => {
  // Three whole sessions, one after another: more than the default minute on a slow runner.
  test.setTimeout(240_000);
  const guests: { print: string; url: string }[] = [];
  for (const color of ["cream", "red", "mono"] as const) {
    await shootAllWithMock(page, "film", { color });
    await toConsent(page);
    const print = await printOnScreen(page);
    const shown = await answerForQr(page, "no");
    const scanned = await scanQrOnScreen(page);
    // The QR encodes the link the booth holds for this session, and nothing else.
    expect(scanned).toBe(shown);
    expect(new URL(scanned).pathname).toMatch(/^\/p\/[A-Za-z0-9_-]{32}$/);
    const got = await download(page, scanned);
    expect(got.status).toBe(200);
    expect(got.sha).toBe(print); // the bytes on the phone are the print this guest saw
    expect(got.cache).toBe("private, no-store");
    guests.push({ print, url: scanned });
    await nextGuest(page);
    // The cover keeps nothing of the guest who left.
    await expect(page.getByTestId("qr-code")).toHaveCount(0);
    await expect(page.getByTestId("final-image")).toHaveCount(0);
    expect(await page.content()).not.toContain(tokenFromUrl(scanned));
  }
  expect(new Set(guests.map((g) => g.url)).size).toBe(3);
  expect(new Set(guests.map((g) => g.print)).size).toBe(3);
  // Scanned again afterwards, one after another in the same browser (one phone, three QRs):
  // every link still gives its own picture, never the one opened before it.
  for (const g of [...guests].reverse()) expect((await download(page, g.url)).sha).toBe(g.print);
  // Three links, three different photo rows.
  const rows = await Promise.all(guests.map((g) => photoForToken(tokenFromUrl(g.url))));
  expect(new Set(rows.map((r) => r!.id)).size).toBe(3);
  expect(new Set(rows.map((r) => r!.sessionId)).size).toBe(3);
});

test("A's upload answers late, while B is at the booth: B's QR is B's, A's photo is A's", async ({
  page,
}) => {
  test.setTimeout(240_000);
  // ── Guest A: the server stores the photo, the answer is lost on the way back ──
  let sessionA = "";
  let releaseA: () => void = () => {};
  const aMayRetry = new Promise<void>((resolve) => (releaseA = resolve));
  let aRetried = false;
  await page.route("**/api/photos", async (route) => {
    const session = route.request().headers()["x-session-id"] ?? "";
    if (!sessionA) {
      sessionA = session;
      await route.fetch(); // the server has A's photo now
      await route.abort("connectionreset"); // …but the booth never hears
      return;
    }
    if (session === sessionA) {
      // A's retries: held until B's QR is on the screen, then let through. One the booth gave
      // up on while it was held (its 20 s limit) has nobody left to answer.
      await aMayRetry;
      aRetried = true;
      await route.continue().catch(() => {});
      return;
    }
    await route.continue();
  });

  await shootAllWithMock(page, "film", { color: "cream" });
  await toConsent(page);
  const printA = await printOnScreen(page);
  await page.getByTestId("consent-no").click();
  await expect(page.getByTestId("delivery-queued")).toBeVisible();
  await expect(page.getByTestId("qr-code")).toHaveCount(0); // no QR without a real answer
  const before = (await storedPhotos()).filter((p) => p.sessionId === sessionA);
  expect(before).toHaveLength(1);
  await page.getByRole("button", { name: "QR 없이 처음으로" }).click();
  await expect(page.getByTestId("screen-attract")).toBeVisible();

  // ── Guest B, another frame colour so the two prints cannot be confused ──
  await page.getByTestId("attract-start").click();
  await page.getByTestId("frame-option-film").click();
  await page.getByTestId("option-color-red").click();
  await page.getByTestId("confirm-options").click();
  await expect(page.getByTestId("screen-select")).toBeVisible({ timeout: 45_000 });
  await selectDefaultPhotos(page);
  await expect(page.getByTestId("screen-consent")).toBeVisible();
  const printB = await printOnScreen(page);
  expect(printB).not.toBe(printA);
  const shownB = await answerForQr(page, "no");

  // ── A's held retry lands now, with B's QR on the screen ──
  const answered = page.waitForResponse(
    (r) => r.url().endsWith("/api/photos") && r.request().headers()["x-session-id"] === sessionA,
    { timeout: 90_000 },
  );
  releaseA();
  expect((await answered).status()).toBe(200); // a repeat of a stored photo: a fresh link, not shown
  expect(aRetried).toBe(true);
  // The booth has taken A's answer in (its queue is empty again) and the screen has not moved.
  await expect(page.getByTestId("queue-badge")).toHaveCount(0);
  await expect(page.getByTestId("delivery-ready")).toBeVisible();
  const scanned = await scanQrOnScreen(page);
  expect(scanned).toBe(shownB);
  const got = await download(page, scanned);
  expect(got.sha).toBe(printB);
  expect(got.sha).not.toBe(printA);

  // A's photo is stored once, under A's session, apart from B's.
  const all = await storedPhotos();
  const rowA = all.filter((p) => p.sessionId === sessionA);
  const rowB = await photoForToken(tokenFromUrl(scanned));
  expect(rowA).toHaveLength(1);
  expect(rowA[0]!.id).toBe(before[0]!.id);
  expect(rowB!.sessionId).not.toBe(sessionA);
  expect(rowB!.id).not.toBe(rowA[0]!.id);
});

test("a link that is not this photo's own address draws no QR", async ({ page }) => {
  // The server's answer is tampered with on the way: the token of one photo, the URL of
  // another. The booth must refuse to draw it and offer the retry instead.
  let tampered = false;
  await page.route("**/api/photos", async (route) => {
    if (tampered) return route.continue();
    tampered = true;
    const response = await route.fetch();
    const body = (await response.json()) as { token: string; url: string };
    const other = "A".repeat(32);
    await route.fulfill({
      response,
      json: { ...body, url: body.url.replace(body.token, other) },
    });
  });
  await shootAllWithMock(page);
  await toConsent(page);
  const print = await printOnScreen(page);
  await page.getByTestId("consent-no").click();
  await expect(page.getByTestId("delivery-failed")).toBeVisible();
  await expect(page.getByTestId("qr-code")).toHaveCount(0);
  // The retry asks again for the same photo and gets an honest link.
  await page.getByRole("button", { name: "다시 시도" }).click();
  await expect(page.getByTestId("delivery-ready")).toBeVisible();
  const got = await download(page, await scanQrOnScreen(page));
  expect(got.sha).toBe(print);
});

test("guest links: a wrong one gives nothing, and nothing is cacheable", async ({ page }) => {
  await shootAllWithMock(page);
  await toConsent(page);
  const print = await printOnScreen(page);
  const url = await answerForQr(page, "no");
  const token = tokenFromUrl(url);

  const pageResponse = await page.request.get(new URL(url).pathname);
  expect(pageResponse.status()).toBe(200);
  expect(pageResponse.headers()["cache-control"]).toMatch(/no-store/);
  expect((await download(page, url)).sha).toBe(print);

  // One character off, a longer one, an older shape: all the same 404, never a neighbour.
  const flipped = (token[0] === "A" ? "B" : "A") + token.slice(1);
  for (const wrong of [flipped, `${token}x`, token.slice(0, 31), "latest", "0"]) {
    const image = await page.request.get(`/p/${wrong}/image`);
    expect(image.status()).toBe(404);
    expect(image.headers()["cache-control"]).toMatch(/no-store/);
    expect((await page.request.get(`/p/${wrong}`)).status()).toBe(404);
  }
  // The wall's image address is another door with another key: a guest token opens nothing there.
  const wall = await page.request.get(`/api/wall/photos/${token}/image`);
  expect(wall.status()).toBeGreaterThanOrEqual(400);
});
