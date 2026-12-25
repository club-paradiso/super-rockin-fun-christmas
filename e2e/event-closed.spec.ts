import { cp, rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { E2E_ENV, PORT, USE_SUPABASE } from "./env";
import { answerForQr, enrollKiosk, shootAllWithMock, storedPhotos, toConsent } from "./helpers";
import { startSideServer } from "./side-server";

/**
 * SHALOM_MODE=public (D155) on a server that has an event behind it: one guest shoots and says yes
 * on the running event, then the same store is served closed. New photos are refused; what that
 * guest has (the link, the right to say no) and the staff side go on.
 */
const DATA = ".data-e2e-closed";
const WALL_HOST = "wall.example.test";

test("the event closed: old links live, nothing new comes in", async ({ page, browser }) => {
  test.skip(USE_SUPABASE, "copies the local store");
  test.setTimeout(150_000);
  await enrollKiosk(page);
  await shootAllWithMock(page);
  await toConsent(page);
  const link = new URL(await answerForQr(page, "yes"));
  const cookies = await page.context().cookies();
  const mine = (await storedPhotos()).filter((p) => p.wallConsent).at(-1)!;
  expect(mine).toBeTruthy();

  await rm(DATA, { recursive: true, force: true });
  await cp(".data-e2e", DATA, { recursive: true });
  const closed = await startSideServer(PORT + 6, {
    ...E2E_ENV,
    FTL_DATA_DIR: DATA,
    PUBLIC_BASE_URL: `http://127.0.0.1:${PORT + 6}`,
    SHALOM_MODE: "public",
    WALL_HOSTS: WALL_HOST,
  });
  const context = await browser.newContext({ baseURL: closed.origin });
  try {
    await context.addCookies(cookies);
    const guest = await context.newPage();
    // Every way into the event booth is the local booth now, a chosen renderer's cookie or not.
    for (const path of ["/", "/kiosk", "/kiosk?camera=mock", "/kiosk/enroll", "/kiosk/legacy"]) {
      await guest.goto(path);
      // (Next names a loopback server "localhost" when it redirects.)
      await expect(guest, path).toHaveURL((url) => url.pathname === "/booth" && !url.search);
      await expect(guest.locator(".kiosk-root")).toHaveAttribute("data-mode", "local");
    }
    // The wall's own address keeps its display's enrollment.
    const wall = await context.request.get("/kiosk/enroll", {
      headers: { host: WALL_HOST },
      maxRedirects: 0,
    });
    expect(wall.status()).toBe(200);

    // The booth that took that photo, still enrolled, still open somewhere: refused.
    const origin = { origin: closed.origin };
    for (const path of [
      "/api/photos",
      "/api/photos/video",
      "/api/mobile/sessions",
      "/api/mobile/upload",
    ])
      expect(
        (await context.request.post(path, { headers: origin, data: "x" })).status(),
        path,
      ).toBe(410);
    const consent = (answer: boolean) =>
      context.request.post("/api/photos/consent", {
        headers: origin,
        data: { sessionId: mine.sessionId, consent: answer },
      });
    expect((await consent(true)).status()).toBe(410);
    expect((await consent(false)).status()).toBe(200);

    // The guest's link, on a phone of their own.
    const phone = await browser.newContext({ baseURL: closed.origin });
    expect((await phone.request.get(link.pathname)).status()).toBe(200);
    const image = await phone.request.get(`${link.pathname}/image`);
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toBe("image/jpeg");
    // Staff, and the clean-up job.
    expect((await phone.request.get("/admin/login")).status()).toBe(200);
    expect((await phone.request.get("/wall")).status()).toBe(200);
    const cron = await phone.request.get("/api/cron/retention", {
      headers: { authorization: `Bearer ${E2E_ENV.CRON_SECRET}` },
    });
    expect(cron.status()).toBe(200);
    await phone.close();
  } finally {
    await context.close();
    await closed.stop();
    await rm(DATA, { recursive: true, force: true });
  }
});
