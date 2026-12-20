import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import sharp from "sharp";
import { getFrame } from "../config/frames";
import { DEFAULT_WALL_THEME, WALL_THEMES, getWallTheme } from "../config/wall-themes";
import { WALL_FIT, planWallFit, themeCuts } from "../lib/wall/fit";
import { ENROLL_SECRET, PORT, USE_SUPABASE } from "./env";
import { answerForQr, enrollKiosk, shootAllWithMock, toConsent } from "./helpers";

/**
 * Media-wall themes (D85) and the wall address without enrollment (D86), end to end:
 *
 * - a clean browser opens the wall at once; it is sent photos only when the public wall is on,
 *   and then only photos whose consent covered the public address;
 * - an enrolled venue display keeps seeing every approved photo;
 * - staff change the background for every screen from /admin → 설정, and each theme hangs
 *   photos of every format inside its picture, clear of its wordmark;
 * - the emergency switches reach the public audience too.
 *
 * Photos are the real composed frames in docs/screenshots (strip, 2×2, landscape, film).
 * SCREENSHOTS=1 saves each theme at 3840 × 1080 to docs/screenshots/wall-theme-<id>.jpg.
 */
test.skip(USE_SUPABASE, "reads photo ids from the local store");
test.describe.configure({ mode: "serial" });

const ORIGIN = `http://127.0.0.1:${PORT}`;
// The booth's frames (틀 선택 v2): the Figma results the booth is measured against
// (tests/fixtures/figma-parity/ref-*.webp, the booth's own output size), so the wall hangs exactly
// what a guest takes. Strips, the polaroid (1200 × 1459) and the lace oval (1200 × 1500).
const PUBLIC_FRAMES = ["polaroid1", "film35-natural", "lace1", "verse4", "check2-red"];
const VENUE_FRAMES = ["film4-cream", "polaroid3"];
let admin: APIRequestContext;
let booth: Page;
const publicIds: string[] = [];
const venueIds: string[] = [];

const post = (url: string, data: unknown) => admin.post(url, { data, headers: { origin: ORIGIN } });
async function settings(patch: Record<string, unknown>) {
  const res = await post("/api/admin/settings", patch);
  expect(res.status(), await res.text()).toBe(200);
}
const look = (theme: string, rotation: string[] = [], rotateMinutes = 15) =>
  settings({ wallLook: { theme, rotate: rotation.length >= 2, rotateMinutes, rotation } });

async function photoId(sessionId: string) {
  const db = JSON.parse(await readFile(".data-e2e/db.json", "utf8")) as {
    photos: { id: string; sessionId: string }[];
  };
  return db.photos.find((p) => p.sessionId === sessionId)!.id;
}

/** One approved wall photo, consented with or without the public-wall notice. */
async function approvedPhoto(frame: string, scope: "public" | "venue") {
  const sessionId = randomUUID();
  const data = await sharp(await readFile(`tests/fixtures/figma-parity/ref-${frame}.webp`))
    .jpeg({ quality: 92 })
    .toBuffer();
  const up = await booth.request.post("/api/photos", {
    data,
    headers: {
      "content-type": "image/jpeg",
      "x-session-id": sessionId,
      "x-frame-id": frame,
      origin: ORIGIN,
    },
  });
  expect(up.status(), await up.text()).toBe(201);
  const consent = await booth.request.post("/api/photos/consent", {
    data: { sessionId, consent: true, ...(scope === "public" ? { scope: "public" } : {}) },
    headers: { origin: ORIGIN },
  });
  expect(consent.status()).toBe(200);
  const id = await photoId(sessionId);
  const ok = await post(`/api/admin/photos/${id}/moderate`, { action: "approve" });
  expect(ok.status(), await ok.text()).toBe(200);
  return id;
}

/** A browser with no cookies at all: what anyone on the internet gets. */
async function cleanWall(browser: Browser, size = { width: 1920, height: 540 }) {
  const context = await browser.newContext({ viewport: size });
  const page = await context.newPage();
  await page.goto("/wall");
  await expect(page.getByTestId("wall")).toHaveAttribute("data-wall-audience", "public");
  return page;
}
const shownIds = (page: Page) =>
  page
    .getByTestId("wall-photo")
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.photoId!));

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  // Administrator: the shared password, as an API client (the form itself is admin-password.spec).
  admin = await playwright.request.newContext({ baseURL: ORIGIN });
  const login = await admin.post("/api/admin/auth/password", {
    data: { password: ENROLL_SECRET },
    headers: { origin: ORIGIN },
  });
  expect(login.status()).toBe(200);
  booth = await (await browser.newContext()).newPage();
  await enrollKiosk(booth);

  await settings({ wallPublic: true, pauseWall: false, showHoldingScreen: false });
  await look(DEFAULT_WALL_THEME);
  for (const frame of PUBLIC_FRAMES) publicIds.push(await approvedPhoto(frame, "public"));
  for (const frame of VENUE_FRAMES) venueIds.push(await approvedPhoto(frame, "venue"));
});

test.afterAll(async () => {
  // Leave the shared store as other specs expect it: default background, wall not public.
  await settings({ wallPublic: false, pauseWall: false, showHoldingScreen: false });
  await look(DEFAULT_WALL_THEME);
  await admin.dispose();
});

test("D131: an unenrolled venue screen (public) puts a just-approved photo up at once", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const anon = await cleanWall(browser);
  await expect
    .poll(() => anon.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]').count(), {
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(1);
  const id = await approvedPhoto("film35-natural", "public");
  publicIds.push(id);
  const approvedAt = Date.now();
  await expect(anon.locator(`[data-testid="wall-photo"][data-photo-id="${id}"]`)).toBeVisible({
    timeout: 10_000,
  });
  console.log(`D131 public: approved → on the wall ${Date.now() - approvedAt} ms`);
  await anon.context().close();
});

test("D133 등장 효과: a new photo arrives the way its template is set; staff choose it for 지금 띄우기", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const anon = await cleanWall(browser);
  await expect
    .poll(() => anon.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]').count(), {
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(1);
  const figure = (id: string) => anon.locator(`[data-testid="wall-photo"][data-photo-id="${id}"]`);
  const shots = process.env.FX_SHOTS;
  // FX_SHOTS=<dir>: frames of each entrance for a person to look through (not an assertion).
  const film = async (name: string) => {
    if (!shots) return;
    const from = Date.now();
    while (Date.now() - from < 4600)
      await anon.screenshot({
        path: `${shots}/${name}-${String(Date.now() - from).padStart(4, "0")}.jpg`,
        type: "jpeg",
        quality: 70,
      });
  };
  /** The effect's own picture goes away and the real photo is what is left, fully there. */
  const settled = async (id: string) => {
    await expect(figure(id).getByTestId("wall-entrance")).toHaveCount(0, { timeout: 10_000 });
    await expect
      .poll(() =>
        figure(id)
          .getByTestId("wall-photo-image")
          .evaluate((el) => Number(getComputedStyle(el).opacity)),
      )
      .toBe(1);
  };

  // A photos in a four-cut strip: the default matching gives it 네 컷, cut by the frame's slots.
  const strip = await approvedPhoto("film4-cream", "public");
  publicIds.push(strip);
  await expect(figure(strip)).toHaveAttribute("data-entrance", "cuts", { timeout: 10_000 });
  await expect(figure(strip).getByTestId("wall-entrance")).toHaveAttribute("data-effect", "cuts");
  await expect(figure(strip).locator('[data-fx="band"]')).toHaveCount(4);
  await film("cuts");
  await settled(strip);

  // Staff match templates and effects in /admin → 설정: 필름 now just hangs.
  await settings({
    wallEntrance: { default: "carry", cards: { film: "hang", polaroid1: "wipe" } },
  });
  const plain = await approvedPhoto("film4-red", "public");
  publicIds.push(plain);
  await expect(figure(plain)).toBeVisible({ timeout: 10_000 });
  await expect(figure(plain)).not.toHaveAttribute("data-entrance", /.+/);
  await expect(figure(plain).getByTestId("wall-entrance")).toHaveCount(0);

  // 지금 띄우기 with an effect of its own, on the public address (which cannot acknowledge):
  // a photo that is resting comes back with that effect, once.
  const onWall = new Set(await shownIds(anon));
  const called = publicIds.find((id) => !onWall.has(id))!;
  expect(called).toBeTruthy();
  const ask = await post(`/api/admin/photos/${called}/show-now`, { effect: "carry" });
  expect(ask.status(), await ask.text()).toBe(200);
  await expect(figure(called)).toHaveAttribute("data-entrance", "carry", { timeout: 20_000 });
  await film("carry");
  await settled(called);
  // Asked again while it still hangs: it is not served by hanging there; it leaves in its
  // turn and comes back for the asking, with the new effect.
  expect((await post(`/api/admin/photos/${called}/show-now`, { effect: "wipe" })).status()).toBe(
    200,
  );
  try {
    await expect(figure(called)).toHaveAttribute("data-entrance", "wipe", { timeout: 45_000 });
  } catch (error) {
    // What the wall was told and what it holds, for whoever reads the failure.
    const res = await anon.request.get("/api/wall/feed");
    const f = (res.ok() ? await res.json() : {}) as Partial<{
      showNow: string[];
      showNowAt: Record<string, string>;
      effects: Record<string, string>;
      photos: { id: string }[];
    }>;
    const image = await anon.request.get(`/api/wall/photos/${called}/image`);
    console.log("D133 re-ask failed", {
      feedStatus: res.status(),
      imageStatus: image.status(),
      asked: f.showNow?.includes(called),
      at: f.showNowAt?.[called],
      effect: f.effects?.[called],
      listed: f.photos?.some((p) => p.id === called),
      wall: await anon.getByTestId("wall-photo").evaluateAll((els) =>
        els.map((e) => {
          const d = (e as HTMLElement).dataset;
          return `${d.photoId?.slice(0, 4)}/${d.phase}/${d.entrance ?? "-"}/${d.pair ?? "-"}`;
        }),
      ),
      state: await anon.getByTestId("wall").getAttribute("data-wall-state"),
    });
    throw error;
  }
  // Without an effect of its own it follows the template (폴라로이드 → 막 열림 above). With this
  // few photos nothing leaves the wall by itself (D136), so it may well be hanging: then it
  // leaves when its turn is over and arrives again for the asking. Seen arriving, not just
  // carrying the attribute: `called` above may be this very photo.
  const polaroid = publicIds[0]!;
  const arriving = (id: string, effect: string) =>
    anon.locator(
      `[data-testid="wall-photo"][data-photo-id="${id}"][data-phase="ENTER"][data-entrance="${effect}"]`,
    );
  expect((await post(`/api/admin/photos/${polaroid}/show-now`, {})).status()).toBe(200);
  await expect(arriving(polaroid, "wipe")).toHaveCount(1, { timeout: 45_000 });
  await film("wipe");
  await settled(polaroid);
  // Served once: the same asking does not bring it in a second time. Longer than a whole turn
  // (14 s) with its leaving and arriving; a photo that left in its turn rests far longer.
  const watchUntil = Date.now() + 24_000;
  while (Date.now() < watchUntil) {
    await expect(arriving(polaroid, "wipe")).toHaveCount(0);
    await anon.waitForTimeout(400);
  }

  // 혜성 낙하 and 핵폭탄: only where staff choose them. Each ends with the photo on the wall
  // and the stage back where it was.
  const thrown: string[] = [];
  for (const effect of ["comet", "nuke"] as const) {
    // One that is not hanging right now if there is one; with few photos every one hangs
    // (D136), and then the photo asked for leaves in its turn and arrives again.
    const now = new Set(await shownIds(anon));
    const others = publicIds.filter((id) => id !== polaroid && !thrown.includes(id));
    const pick = others.find((id) => !now.has(id)) ?? others[0]!;
    expect(pick).toBeTruthy();
    thrown.push(pick);
    expect((await post(`/api/admin/photos/${pick}/show-now`, { effect })).status()).toBe(200);
    await expect(figure(pick)).toHaveAttribute("data-entrance", effect, { timeout: 45_000 });
    await film(effect);
    await expect(figure(pick).getByTestId("wall-entrance")).toHaveCount(0, { timeout: 10_000 });
    await expect
      .poll(() =>
        figure(pick)
          .locator("> div")
          .first()
          .evaluate((el) => Number(getComputedStyle(el).opacity)),
      )
      .toBe(1);
    await expect
      .poll(() =>
        anon.getByTestId("wall-stage-box").evaluate((el) => getComputedStyle(el).translate),
      )
      .toBe("none");
  }

  // Reduced motion: the same new photo simply hangs, no light.
  const calm = await (
    await browser.newContext({ viewport: { width: 1920, height: 540 }, reducedMotion: "reduce" })
  ).newPage();
  await calm.goto("/wall");
  await expect
    .poll(() => calm.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]').count(), {
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(1);
  const quiet = await approvedPhoto("check2-red", "public");
  publicIds.push(quiet);
  const still = calm.locator(`[data-testid="wall-photo"][data-photo-id="${quiet}"]`);
  await expect(still).toBeVisible({ timeout: 10_000 });
  await expect(still).not.toHaveAttribute("data-entrance", /.+/);
  await expect(calm.getByTestId("wall-entrance")).toHaveCount(0);
  await calm.context().close();

  // Refused: an effect that does not exist.
  expect(
    (
      await post("/api/admin/settings", { wallEntrance: { default: "lasers", cards: {} } })
    ).status(),
  ).toBe(400);
  expect((await post(`/api/admin/photos/${called}/show-now`, { effect: "lasers" })).status()).toBe(
    400,
  );
  await settings({
    wallEntrance: {
      default: "carry",
      cards: { film: "cuts", film35: "cuts", meme4: "cuts", check2: "wipe", polaroid1: "carry" },
    },
  });
  await anon.context().close();
});

test("a clean browser sees only photos consented for the public wall; a venue display sees all", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const anon = await cleanWall(browser);
  const feed = (await (await anon.request.get("/api/wall/feed")).json()) as {
    audience: string;
    photos: { id: string }[];
  };
  expect(feed.audience).toBe("public");
  const sent = feed.photos.map((p) => p.id);
  for (const id of publicIds) expect(sent).toContain(id);
  for (const id of venueIds) expect(sent).not.toContain(id);
  // The image route agrees, photo by photo.
  expect((await anon.request.get(`/api/wall/photos/${publicIds[0]}/image`)).status()).toBe(200);
  expect((await anon.request.get(`/api/wall/photos/${venueIds[0]}/image`)).status()).toBe(404);

  await expect
    .poll(() => anon.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]').count(), {
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(Math.min(5, publicIds.length));
  for (const id of await shownIds(anon)) expect(venueIds).not.toContain(id);

  // The same address from an enrolled screen: every approved photo is in its feed.
  const display = await (await browser.newContext()).newPage();
  await enrollKiosk(display);
  const full = (await (await display.request.get("/api/wall/feed?slots=12")).json()) as {
    audience: string;
    photos: { id: string }[];
  };
  expect(full.audience).toBe("display");
  for (const id of [...publicIds, ...venueIds]) expect(full.photos.map((p) => p.id)).toContain(id);
  await display.context().close();

  // Public wall off: the scene stays, the photos go (within one poll), the images are refused.
  await settings({ wallPublic: false });
  await expect(anon.getByTestId("wall-photo")).toHaveCount(0, { timeout: 15_000 });
  await expect(anon.getByTestId("wall-empty")).toBeVisible();
  await expect(anon.getByTestId("wall-background")).toBeVisible();
  expect((await anon.request.get(`/api/wall/photos/${publicIds[0]}/image`)).status()).toBe(404);
  await settings({ wallPublic: true });
  await anon.context().close();
});

test("hiding or deleting a photo takes it off the public wall within one poll", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const anon = await cleanWall(browser);
  const victim = publicIds[0]!;
  const onWall = anon.locator(`[data-testid="wall-photo"][data-photo-id="${victim}"]`);
  await expect(onWall).toBeVisible({ timeout: 90_000 });
  expect((await post(`/api/admin/photos/${victim}/moderate`, { action: "hide" })).status()).toBe(
    200,
  );
  await expect(onWall).toHaveCount(0, { timeout: 15_000 });
  expect((await anon.request.get(`/api/wall/photos/${victim}/image`)).status()).toBe(404);
  expect((await post(`/api/admin/photos/${victim}/moderate`, { action: "unhide" })).status()).toBe(
    200,
  );
  expect((await anon.request.get(`/api/wall/photos/${victim}/image`)).status()).toBe(200);

  // Deleted: terminal, and refused for good.
  const doomed = await approvedPhoto("film3-mono-logo", "public");
  await expect
    .poll(async () =>
      (
        (await (await anon.request.get("/api/wall/feed")).json()) as { photos: { id: string }[] }
      ).photos.map((p) => p.id),
    )
    .toContain(doomed);
  expect(
    (
      await post(`/api/admin/photos/${doomed}/moderate`, { action: "delete", confirm: "DELETE" })
    ).status(),
  ).toBe(200);
  expect((await anon.request.get(`/api/wall/photos/${doomed}/image`)).status()).toBe(404);
  await expect
    .poll(async () =>
      (
        (await (await anon.request.get("/api/wall/feed")).json()) as { photos: { id: string }[] }
      ).photos.map((p) => p.id),
    )
    .not.toContain(doomed);
  await anon.context().close();
});

test("pause, holding screen and re-open reach the public audience", async ({ browser }) => {
  const anon = await cleanWall(browser);
  const wall = anon.getByTestId("wall");
  await expect(wall).toHaveAttribute("data-wall-mode", "live");
  await settings({ showHoldingScreen: true });
  await expect(wall).toHaveAttribute("data-wall-mode", "holding", { timeout: 15_000 });
  await expect(anon.getByTestId("wall-holding")).toBeVisible();
  await expect(anon.getByTestId("wall-photo")).toHaveCount(0);
  await settings({ showHoldingScreen: false, pauseWall: true });
  await expect(wall).toHaveAttribute("data-wall-mode", "paused", { timeout: 15_000 });
  await expect(anon.getByTestId("wall-photo")).toHaveCount(0);
  expect((await anon.request.get(`/api/wall/photos/${publicIds[1]}/image`)).status()).toBe(404);
  await settings({ pauseWall: false });
  await expect(wall).toHaveAttribute("data-wall-mode", "live", { timeout: 15_000 });
  await anon.context().close();
});

test("staff change the background in 설정; an open wall follows without a reload", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const anon = await cleanWall(browser);
  const scene = anon.getByTestId("wall-scene");
  await expect(scene).toHaveAttribute("data-theme", DEFAULT_WALL_THEME);

  // The real settings page, as the shared operator.
  const staff = await (
    await browser.newContext({ viewport: { width: 820, height: 1180 } })
  ).newPage();
  await staff.goto("/admin/login");
  await staff.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await staff.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(staff).toHaveURL(/\/admin$/);
  await staff.goto("/admin/settings");
  const form = staff.getByTestId("wall-look");
  await expect(form.getByTestId("wall-theme")).toHaveCount(WALL_THEMES.length);
  await expect(form.locator(`[data-theme="${DEFAULT_WALL_THEME}"]`)).toHaveAttribute(
    "data-selected",
    "true",
  );
  if (process.env.SCREENSHOTS === "1") {
    await form.screenshot({
      path: "docs/screenshots/admin-820x1180-05-wall-look.jpg",
      type: "jpeg",
      quality: 80,
    });
    await staff.getByTestId("public-wall").screenshot({
      path: "docs/screenshots/admin-820x1180-06-public-wall.jpg",
      type: "jpeg",
      quality: 80,
    });
  }
  // Every card shows its bundled preview. The pictures load lazily: a card below the fold
  // (the settings page grew a switch on 2026-11-27) loads once it is scrolled to.
  for (const img of await form.locator("img").all()) {
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
      .toBe(640);
  }

  // One tap puts it on the wall: there is no save step for a single background (2026-12-13).
  await expect(form.getByTestId("wall-look-save")).toHaveCount(0);
  await form.locator('[data-theme="bethlehem"]').getByRole("radio").click();
  await expect(form.getByTestId("wall-look-message")).toContainText("바꿨어요");
  await expect(scene).toHaveAttribute("data-theme", "bethlehem", { timeout: 15_000 });
  await expect(scene).toHaveAttribute(
    "data-slots",
    String(
      planWallFit(getWallTheme("bethlehem"), { width: 1920, height: 540 })!.slotIndexes.length,
    ),
  );
  await expect(form.getByTestId("wall-look-active")).toHaveText(/베들레헴/);
  await expect(
    form.locator('[data-theme="bethlehem"]').getByTestId("wall-theme-live"),
  ).toBeVisible();

  // The same from 개요, the first page: a tap there changes the wall too.
  await staff.goto("/admin");
  const quick = staff.getByTestId("wall-theme-quick");
  await quick.locator('[data-theme="winter-sea"]').click();
  await expect(quick.getByTestId("wall-theme-quick-message")).toContainText("바꿨어요");
  await expect(scene).toHaveAttribute("data-theme", "winter-sea", { timeout: 15_000 });
  await expect(quick.locator('[data-theme="winter-sea"]')).toHaveAttribute("data-selected", "true");
  await quick.locator('[data-theme="bethlehem"]').click();
  await expect(scene).toHaveAttribute("data-theme", "bethlehem", { timeout: 15_000 });
  await staff.goto("/admin/settings");

  // Rotation: two ticked themes; the wall shows one of them, and saving needs at least two.
  await form.getByTestId("wall-rotate").check();
  await expect(form.getByTestId("wall-look-save")).toBeDisabled(); // only "bethlehem" ticked
  await form.getByTestId("wall-rotation-winter-sea").check();
  await form.getByTestId("wall-rotate-minutes").selectOption("5");
  await form.getByTestId("wall-look-save").click();
  await expect(form.getByTestId("wall-look-message")).toContainText("저장했어요");
  await expect
    .poll(() => scene.getAttribute("data-theme"), { timeout: 15_000 })
    .toMatch(/^(bethlehem|winter-sea)$/);

  // Back to the default in one tap; photos, moderation and the booth were never touched.
  await form.getByTestId("wall-look-reset").click();
  await expect(scene).toHaveAttribute("data-theme", DEFAULT_WALL_THEME, { timeout: 15_000 });
  const feed = (await (await anon.request.get("/api/wall/feed")).json()) as {
    photos: { id: string }[];
  };
  for (const id of publicIds) expect(feed.photos.map((p) => p.id)).toContain(id);

  // The change is in the audit log under the shared operator.
  await staff.goto("/admin/audit");
  await expect(staff.locator('[data-action="update_settings"]').first()).toContainText(
    "공용 관리자",
  );
  await staff.context().close();
  await anon.context().close();
});

for (const theme of WALL_THEMES) {
  test(`theme ${theme.id}: its picture, its slots, photos inside and clear of the wordmark`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    await look(theme.id);
    const page = await cleanWall(browser, { width: 3840, height: 1080 });
    const scene = page.getByTestId("wall-scene");
    await expect(scene).toHaveAttribute("data-theme", theme.id, { timeout: 15_000 });
    await expect(scene).toHaveAttribute("data-slots", String(theme.scene.slots.length));
    // The bundled 3840 × 1080 picture, fitted and never stretched.
    const background = page.getByTestId("wall-background");
    await expect
      .poll(() => background.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(3840);
    expect(await background.getAttribute("src")).toBe(theme.background);
    const bg = (await background.boundingBox())!;
    expect(bg.width / bg.height).toBeCloseTo(3840 / 1080, 2);
    await expect(page.getByTestId("wall-rope")).toHaveCount(theme.rope ? 1 : 0);
    await expect(page.getByTestId("wall-wordmark")).toHaveCount(theme.wordmark ? 1 : 0);
    await expect(page.getByTestId("wall-loop")).toHaveCount(theme.loop ? 1 : 0);

    const visible = page.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]');
    await expect
      .poll(() => visible.count(), { timeout: 60_000 })
      .toBeGreaterThanOrEqual(Math.min(theme.scene.slots.length, publicIds.length));
    await page.waitForTimeout(2_600); // let the last photo finish swinging

    // Every photo keeps its own proportions and stays inside the picture.
    const photos = await page.getByTestId("wall-photo-image").evaluateAll((imgs) =>
      (imgs as HTMLImageElement[]).map((img) => {
        const r = img.getBoundingClientRect();
        // Layout size, before the slot's tilt and the scene's scale (a turned box is wider).
        const pad = parseFloat(getComputedStyle(img).paddingTop) || 0;
        return {
          frameId: img.closest("figure")?.dataset.frameId ?? "",
          natural: img.naturalWidth / img.naturalHeight,
          box: img.offsetWidth / (img.offsetHeight - pad),
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          fit: getComputedStyle(img).objectFit,
        };
      }),
    );
    expect(photos.length).toBeGreaterThan(0);
    for (const p of photos) {
      expect(p.fit).toBe("contain"); // never stretched, never cropped
      // The booth's frame, recognised: the picture is the booth's output at its own shape, and
      // the wall gives it a box of exactly that shape (no stamp inside a strip box, no bars).
      const frame = getFrame(p.frameId);
      expect(p.frameId, "the wall knows the booth frame").toBe(frame.id);
      expect(p.natural).toBeCloseTo(frame.outputWidth / frame.outputHeight, 2);
      expect(Math.abs(p.box / p.natural - 1), `${p.frameId} box shape`).toBeLessThan(0.03);
      expect(p.left).toBeGreaterThanOrEqual(bg.x);
      expect(p.right).toBeLessThanOrEqual(bg.x + bg.width);
      expect(p.bottom).toBeLessThanOrEqual(bg.y + bg.height);
    }
    // No photo is ever in front of the wordmark.
    if (theme.wordmark) {
      const mark = (await page.getByTestId("wall-wordmark").boundingBox())!;
      for (const el of await page.getByTestId("wall-photo").all()) {
        const b = (await el.boundingBox())!;
        const apart =
          b.x >= mark.x + mark.width ||
          mark.x >= b.x + b.width ||
          b.y >= mark.y + mark.height ||
          mark.y >= b.y + b.height;
        expect(apart, `${theme.id}: a photo covers the wordmark`).toBe(true);
      }
    }
    if (process.env.SCREENSHOTS === "1")
      await page.screenshot({
        path: `docs/screenshots/wall-theme-${theme.id}.jpg`,
        type: "jpeg",
        quality: 80,
      });
    await page.context().close();
  });
}

// D91 + D110 + D134: on a 2.4:1 board (성안교회 3096 × 1290) every theme covers the board with its
// own picture and no blurred band (2026-12-05): the 3:1 themes by their board cut, with four
// places (D145), the 32:9 themes cropped to their window. Photos, logo and crosses
// stay on screen.
for (const id of WALL_THEMES.map((t) => t.id)) {
  test(`board 3096x1290: ${id} covers the board, photos on screen`, async ({ browser }) => {
    test.setTimeout(120_000);
    await look(id);
    // Half size, same shape: the choice depends on the shape, not the pixel count.
    const size = { width: 1548, height: 645 };
    const plan = planWallFit(getWallTheme(id), size)!;
    const shown = plan.theme;
    const page = await cleanWall(browser, size);
    const scene = page.getByTestId("wall-scene");
    await expect(scene).toHaveAttribute("data-theme", id, { timeout: 15_000 });
    await expect(page.getByTestId("wall")).toHaveAttribute("data-fit", plan.key);
    await expect(scene).toHaveAttribute(
      "data-scene-size",
      `${shown.scene.width}x${shown.scene.height}`,
    );
    await expect(scene).toHaveAttribute("data-slots", String(plan.slotIndexes.length));
    const background = page.getByTestId("wall-background");
    expect(await background.getAttribute("src")).toBe(shown.background);
    await expect
      .poll(() => background.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(shown.scene.width);
    const bg = (await background.boundingBox())!;
    expect(bg.width / bg.height).toBeCloseTo(shown.scene.width / shown.scene.height, 2);
    for (const region of shown.protectedScenery ?? []) {
      const scale = bg.width / shown.scene.width;
      expect(bg.x + region.x * scale).toBeGreaterThanOrEqual(-1);
      expect(bg.y + region.y * scale).toBeGreaterThanOrEqual(-1);
      expect(bg.x + (region.x + region.width) * scale).toBeLessThanOrEqual(size.width + 1);
      expect(bg.y + (region.y + region.height) * scale).toBeLessThanOrEqual(size.height + 1);
    }
    expect(plan.coverage, id).toBeCloseTo(1, 3);
    // Every place of the board's picture: as many as the theme's own, or four where the board cut
    // hangs one fewer for larger strips (평화의 벽, 눈 덮인 예배당, D145). Never fewer than four.
    expect(plan.slotIndexes.length, id).toBe(shown.scene.slots.length);
    expect(plan.slotIndexes.length, id).toBeGreaterThanOrEqual(4);
    await expect(page.getByTestId("wall-ambient")).toHaveCount(0);
    const cutPlaces = Math.max(
      ...themeCuts(getWallTheme(id)).map((c) => c.theme.scene.slots.length),
    );
    if (plan.coverage < 1 - 1e-6) {
      // More photos than the board cut: the picture is smaller than the board on one axis only,
      // centred there, and still covers enough of it.
      expect(plan.slotIndexes.length).toBe(cutPlaces);
      expect(plan.coverage).toBeGreaterThanOrEqual(WALL_FIT.morePhotosMinCoverage);
      const coversX = bg.x <= 1 && bg.x + bg.width >= size.width - 1;
      const coversY = bg.y <= 1 && bg.y + bg.height >= size.height - 1;
      expect(coversX || coversY).toBe(true);
      if (!coversX) expect(Math.abs(bg.x - (size.width - bg.x - bg.width))).toBeLessThanOrEqual(2);
      if (!coversY)
        expect(Math.abs(bg.y - (size.height - bg.y - bg.height))).toBeLessThanOrEqual(2);
    } else {
      expect(bg.x).toBeLessThanOrEqual(1);
      expect(bg.y).toBeLessThanOrEqual(1);
      expect(bg.x + bg.width).toBeGreaterThanOrEqual(size.width - 1);
      expect(bg.y + bg.height).toBeGreaterThanOrEqual(size.height - 1);
    }

    const visible = page.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]');
    await expect
      .poll(() => visible.count(), { timeout: 60_000 })
      .toBeGreaterThanOrEqual(Math.min(plan.slotIndexes.length, publicIds.length));
    await page.waitForTimeout(3_300);
    for (const el of await page.getByTestId("wall-photo-image").all()) {
      const b = (await el.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(Math.max(bg.x, -1));
      expect(b.x + b.width).toBeLessThanOrEqual(Math.min(bg.x + bg.width, size.width + 1));
      expect(b.y + b.height).toBeLessThanOrEqual(Math.min(bg.y + bg.height, size.height + 1));
    }
    if (shown.wordmark) {
      const mark = (await page.getByTestId("wall-wordmark").boundingBox())!;
      expect(mark.x).toBeGreaterThanOrEqual(-1);
      expect(mark.x + mark.width).toBeLessThanOrEqual(size.width + 1);
      for (const el of await page.getByTestId("wall-photo").all()) {
        const b = (await el.boundingBox())!;
        const apart =
          b.x >= mark.x + mark.width ||
          mark.x >= b.x + b.width ||
          b.y >= mark.y + mark.height ||
          mark.y >= b.y + b.height;
        expect(apart, `${id}: a photo covers the wordmark`).toBe(true);
      }
    }
    if (process.env.SCREENSHOTS === "1")
      await page.screenshot({
        path: `docs/screenshots/wall-board-${id}.jpg`,
        type: "jpeg",
        quality: 80,
      });
    await page.context().close();
    // Leave the wall as the next test expects it: the last theme of the loop would otherwise stay.
    await look(DEFAULT_WALL_THEME);
  });
}

// 2026-12-13 (a user request: every theme as full as 베들레헴): a window whose shape left a band
// at full photo size hangs the same places with slightly smaller photos and has no band.
for (const [id, size] of [
  ["peace-wall", { width: 1920, height: 600 }], // 3.2:1
  ["sunset-window", { width: 1840, height: 800 }], // 2.3:1
] as const) {
  test(`${id} at ${size.width}x${size.height}: smaller photos instead of a band`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    await look(id);
    const plan = planWallFit(getWallTheme(id), size)!;
    if (id === "peace-wall") expect(plan.shrink).toBeLessThan(1);
    else expect(plan.shrink).toBe(1);
    expect(plan.coverage).toBeCloseTo(1, 3);
    const page = await cleanWall(browser, size);
    const scene = page.getByTestId("wall-scene");
    await expect(scene).toHaveAttribute("data-theme", id, { timeout: 15_000 });
    await expect(page.getByTestId("wall")).toHaveAttribute("data-fit", plan.key);
    await expect(page.getByTestId("wall-ambient")).toHaveCount(0);
    const bg = (await page.getByTestId("wall-background").boundingBox())!;
    expect(bg.x).toBeLessThanOrEqual(1);
    expect(bg.y).toBeLessThanOrEqual(1);
    expect(bg.x + bg.width).toBeGreaterThanOrEqual(size.width - 1);
    expect(bg.y + bg.height).toBeGreaterThanOrEqual(size.height - 1);
    const visible = page.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]');
    await expect
      .poll(() => visible.count(), { timeout: 60_000 })
      .toBeGreaterThanOrEqual(Math.min(plan.slotIndexes.length, publicIds.length));
    await page.waitForTimeout(3_300);
    for (const el of await page.getByTestId("wall-photo-image").all()) {
      const b = (await el.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(-1);
      expect(b.y).toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width).toBeLessThanOrEqual(size.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(size.height + 1);
    }
    if (process.env.SCREENSHOTS === "1")
      await page.screenshot({
        path: `docs/screenshots/wall-fuller-${id}.jpg`,
        type: "jpeg",
        quality: 80,
      });
    await page.context().close();
    await look(DEFAULT_WALL_THEME);
  });
}

// The booth end of D86: the public-wall line is on the consent screen only while staff have the
// public wall on, and a YES given under it is the only way a photo becomes public.
for (const size of [
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
]) {
  test(`booth consent at ${size.width}x${size.height}: the public-wall line decides the scope`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({ viewport: size });
    const page = await context.newPage();
    await enrollKiosk(page);
    const sessionOnScreen = async () => {
      const short = (await page.getByTestId("session-code").textContent())!
        .replace("세션", "")
        .trim();
      const db = JSON.parse(await readFile(".data-e2e/db.json", "utf8")) as {
        photos: { sessionId: string; wallConsent: boolean; wallPublic: boolean }[];
      };
      return db.photos.find((p) => p.sessionId.startsWith(short))!;
    };

    // Public wall on: the line is there, both answers stay on screen at equal size.
    await settings({ wallPublic: true });
    await shootAllWithMock(page);
    await toConsent(page);
    const note = page.getByTestId("consent-public-note");
    await expect(note).toHaveText("미디어월은 행사장 화면과 온라인 주소에서 함께 보여요.");
    const yes = (await page.getByTestId("consent-yes").boundingBox())!;
    const no = (await page.getByTestId("consent-no").boundingBox())!;
    expect(yes.width).toBeCloseTo(no.width, 0);
    expect(yes.height).toBeCloseTo(no.height, 0);
    for (const box of [yes, no, (await note.boundingBox())!]) {
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    }
    // The line is read before the buttons, in the lead's size, not in the small print.
    expect((await note.boundingBox())!.y).toBeLessThan(yes.y);
    expect(
      await note.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    ).toBeGreaterThanOrEqual(18);
    if (process.env.SCREENSHOTS === "1")
      await page.screenshot({
        path: `docs/screenshots/tablet/${size.width}x${size.height}-07-consent-public.jpg`,
        type: "jpeg",
        quality: 70,
      });
    await answerForQr(page, "yes");
    await expect
      .poll(async () => (await sessionOnScreen()).wallPublic, { timeout: 20_000 })
      .toBe(true);
    await page.getByRole("button", { name: "다음 분 차례예요" }).click();

    // Public wall off: no line, and the same YES is for the venue wall only.
    await settings({ wallPublic: false });
    await shootAllWithMock(page);
    await toConsent(page);
    await expect(page.getByTestId("consent-public-note")).toHaveCount(0);
    await answerForQr(page, "yes");
    await expect
      .poll(async () => (await sessionOnScreen()).wallConsent, { timeout: 20_000 })
      .toBe(true);
    expect((await sessionOnScreen()).wallPublic).toBe(false);
    await page.getByRole("button", { name: "다음 분 차례예요" }).click();
    await settings({ wallPublic: true });
    await context.close();
  });
}

test("staff set the wall's order and pace in 설정, with defaults and checks (D92, D125)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const anon = await cleanWall(browser);
  const feed = async () =>
    (await (await anon.request.get("/api/wall/feed")).json()) as {
      pace: unknown;
      priority: unknown;
      photos: { id: string }[];
    };
  const defaults = {
    todayRatio: 70,
    minTodayCount: 15,
    newPhotoShows: 2,
    noRepeatWindow: 10,
    halfLifeDays: 3,
  };
  expect((await feed()).pace).toEqual({ visibleMs: 14_000 });
  expect((await feed()).priority).toEqual(defaults);

  const staff = await (
    await browser.newContext({ viewport: { width: 820, height: 1180 } })
  ).newPage();
  await staff.goto("/admin/login");
  await staff.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await staff.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(staff).toHaveURL(/\/admin$/);
  await staff.goto("/admin/settings");
  const form = staff.getByTestId("wall-priority");
  const field = (f: string) => form.getByTestId(`wall-priority-${f}`);
  await expect(field("showSeconds")).toHaveValue("14");
  await expect(field("todayRatio")).toHaveValue("70");
  await expect(field("halfLifeDays")).toHaveValue("3");
  await expect(form.getByTestId("wall-priority-save")).toBeDisabled();
  await expect(form.getByTestId("wall-priority-problem")).toHaveCount(0);

  // Out of range or not on its step: said in words, and nothing can be saved.
  await field("noRepeatWindow").fill("101");
  await expect(form.getByTestId("wall-priority-noRepeatWindow-error")).toContainText(
    "0부터 100까지",
  );
  await expect(form.getByTestId("wall-priority-save")).toBeDisabled();
  await field("noRepeatWindow").fill("12");
  await field("halfLifeDays").fill("1.2");
  await expect(form.getByTestId("wall-priority-halfLifeDays-error")).toContainText("0.5 단위");
  await field("halfLifeDays").fill("1.5");
  await field("todayRatio").fill("85");
  await field("showSeconds").fill("30");
  if (process.env.SCREENSHOTS === "1")
    await form.screenshot({
      path: "docs/screenshots/admin-820x1180-07-wall-priority.jpg",
      type: "jpeg",
      quality: 80,
    });
  await form.getByTestId("wall-priority-save").click();
  await expect(form.getByTestId("wall-priority-message")).toContainText("저장했어요");
  const saved = { ...defaults, todayRatio: 85, noRepeatWindow: 12, halfLifeDays: 1.5 };
  expect((await feed()).pace).toEqual({ visibleMs: 30_000 });
  expect((await feed()).priority).toEqual(saved);
  await staff.reload();
  await expect(field("showSeconds")).toHaveValue("30");
  await expect(field("todayRatio")).toHaveValue("85");

  // Changing the background keeps the order and pace, and the photos on the wall are the same.
  const lookForm = staff.getByTestId("wall-look");
  await lookForm.locator('[data-theme="winter-sea"]').getByRole("radio").click();
  await expect(lookForm.getByTestId("wall-look-message")).toContainText("바꿨어요");
  expect((await feed()).priority).toEqual(saved);
  expect((await feed()).pace).toEqual({ visibleMs: 30_000 });
  const ids = (await feed()).photos.map((p) => p.id);
  for (const id of publicIds) expect(ids).toContain(id);
  await lookForm.getByTestId("wall-look-reset").click();
  await expect(lookForm.getByTestId("wall-look-message")).toContainText("되돌렸어요");

  // The help says when to change what.
  await form.getByTestId("wall-priority-help").locator("summary").click();
  await expect(form.getByTestId("wall-priority-help")).toContainText("자정이 지나면");

  await form.getByTestId("wall-priority-reset").click();
  await expect(form.getByTestId("wall-priority-message")).toContainText("저장했어요");
  expect((await feed()).pace).toEqual({ visibleMs: 14_000 });
  expect((await feed()).priority).toEqual(defaults);
  await staff.context().close();
  await anon.context().close();
});

test("staff turn on 「오래된 사진 내리기」 in 설정: checked, saved, kept; fresh photos stay up (D132)", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const anon = await cleanWall(browser);
  const feedIds = async () =>
    (
      (await (await anon.request.get("/api/wall/feed")).json()) as { photos: { id: string }[] }
    ).photos.map((p) => p.id);
  const before = await feedIds();
  expect(before.length).toBeGreaterThan(0);

  const staff = await (
    await browser.newContext({ viewport: { width: 820, height: 1180 } })
  ).newPage();
  await staff.goto("/admin/login");
  await staff.getByLabel("비밀번호", { exact: true }).fill(ENROLL_SECRET);
  await staff.getByRole("button", { name: "관리자 화면 열기" }).click();
  await expect(staff).toHaveURL(/\/admin$/);
  await staff.goto("/admin/settings");
  const form = staff.getByTestId("wall-max-age");
  await expect(form.getByTestId("wall-max-age-enabled")).not.toBeChecked();
  await expect(form.getByTestId("wall-max-age-count")).toContainText("모두 나올 수 있어요");
  await expect(form.getByTestId("wall-max-age-save")).toBeDisabled();

  await form.getByTestId("wall-max-age-enabled").check();
  const days = form.getByTestId("wall-max-age-days");
  await days.fill("1.2");
  await expect(form.getByTestId("wall-max-age-error")).toContainText("0.5일 단위");
  await expect(form.getByTestId("wall-max-age-save")).toBeDisabled();
  await days.fill("31");
  await expect(form.getByTestId("wall-max-age-error")).toContainText("30 이하");
  await form.getByTestId("wall-max-age-preset-1").click();
  await expect(days).toHaveValue("1");
  // Every photo of this run was taken minutes ago: none comes down.
  await expect(form.getByTestId("wall-max-age-count")).toContainText("약 0장이 내려가요");
  if (process.env.SCREENSHOTS === "1")
    await form.screenshot({
      path: "docs/screenshots/admin-820x1180-08-wall-max-age.jpg",
      type: "jpeg",
      quality: 80,
    });
  await form.getByTestId("wall-max-age-save").click();
  await expect(form.getByTestId("wall-max-age-message")).toContainText("1일 지난 사진");
  expect(new Set(await feedIds())).toEqual(new Set(before));
  await staff.reload();
  await expect(form.getByTestId("wall-max-age-enabled")).toBeChecked();
  await expect(days).toHaveValue("1");

  await form.getByTestId("wall-max-age-enabled").uncheck();
  await form.getByTestId("wall-max-age-save").click();
  await expect(form.getByTestId("wall-max-age-message")).toContainText("모든 사진");
  await staff.reload();
  await expect(form.getByTestId("wall-max-age-enabled")).not.toBeChecked();

  // 「등장 효과」 (D133) on the same page: one choice per template, saved and kept.
  const entrance = staff.getByTestId("wall-entrance");
  const box = (card: string, effect: string) =>
    entrance.getByTestId(`wall-entrance-${card}-${effect}`);
  const chosen = (card: string) => entrance.getByTestId(`wall-entrance-${card}`);
  await expect(chosen("film")).toHaveAttribute("data-effects", "cuts");
  await expect(chosen("default")).toHaveAttribute("data-effects", "carry");
  await expect(entrance.getByTestId("wall-entrance-save")).toBeDisabled();
  // Two or more for one template: each arrival draws one of them.
  await box("film", "wipe").check();
  await box("film", "comet").check();
  await expect(entrance.getByTestId("wall-entrance-film-note")).toContainText("3개 중 하나");
  await box("default", "carry").uncheck();
  await expect(entrance.getByTestId("wall-entrance-default-note")).toContainText("하나 이상");
  await expect(entrance.getByTestId("wall-entrance-save")).toBeDisabled();
  await box("default", "hang").check();
  if (process.env.SCREENSHOTS === "1")
    await entrance.screenshot({
      path: "docs/screenshots/admin-820x1180-09-wall-entrance.jpg",
      type: "jpeg",
      quality: 80,
    });
  // A request lost before reaching the server must preserve every selected checkbox.
  const settingsUrl = "**/api/admin/settings";
  await staff.route(
    settingsUrl,
    async (route) => {
      await route.abort("failed");
    },
    { times: 1 },
  );
  await entrance.getByTestId("wall-entrance-save").click();
  await expect(entrance.getByTestId("wall-entrance-message")).toContainText("변경값이 확인되지");
  await expect(chosen("film")).toHaveAttribute("data-effects", "wipe,cuts,comet");
  await expect(chosen("default")).toHaveAttribute("data-effects", "hang");
  await expect(entrance.getByTestId("wall-entrance-save")).toBeEnabled();

  // The server commits, but the browser loses the response. Read back instead of writing twice.
  await staff.route(
    settingsUrl,
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBeTruthy();
      await route.abort("failed");
    },
    { times: 1 },
  );
  await entrance.getByTestId("wall-entrance-save").click();
  await expect(entrance.getByTestId("wall-entrance-message")).toContainText("저장했어요");
  await expect(entrance.getByTestId("wall-entrance-save")).toBeDisabled();
  await staff.reload();
  await expect(chosen("film")).toHaveAttribute("data-effects", "wipe,cuts,comet");
  await expect(chosen("default")).toHaveAttribute("data-effects", "hang");
  await expect(chosen("check2")).toHaveAttribute("data-effects", "wipe");
  // A new strip arrives with one of the three, and nothing else.
  const drawn = await approvedPhoto("film4-cream", "public");
  publicIds.push(drawn);
  const hung = anon.locator(`[data-testid="wall-photo"][data-photo-id="${drawn}"]`);
  await expect(hung).toHaveAttribute("data-entrance", /^(wipe|cuts|comet)$/, { timeout: 15_000 });
  await entrance.getByTestId("wall-entrance-reset").click();
  await entrance.getByTestId("wall-entrance-save").click();
  await expect(entrance.getByTestId("wall-entrance-message")).toContainText("저장했어요");
  await staff.reload();
  await expect(chosen("film")).toHaveAttribute("data-effects", "cuts");
  await staff.context().close();
  await anon.context().close();
});

test("an empty public wall says so on a paper note, on any background", async ({ browser }) => {
  await settings({ wallPublic: false });
  await look("bethlehem");
  const page = await cleanWall(browser);
  await expect(page.getByTestId("wall-scene")).toHaveAttribute("data-theme", "bethlehem", {
    timeout: 15_000,
  });
  const note = page.getByTestId("wall-empty");
  await expect(note).toHaveText("사진을 찍고 미디어월에 함께해 주세요");
  // On screen, whatever part of the picture the screen shows (D110).
  const screen = (await page.getByTestId("wall").boundingBox())!;
  const box = (await note.boundingBox())!;
  expect(box.x).toBeGreaterThan(screen.x);
  expect(box.x + box.width).toBeLessThan(screen.x + screen.width);
  expect(box.y).toBeGreaterThan(screen.y);
  expect(box.y + box.height).toBeLessThan(screen.y + screen.height);
  await page.context().close();
});

// D148: a picture with a moving part plays it over the same still picture, silent, in its box;
// low-spec mode and reduced motion show the still picture alone.
test("the waterfall flows: the loop plays in its box, muted; never in low-spec or reduced motion", async ({
  browser,
}) => {
  await settings({ wallPublic: true });
  await look("waterfall-sanctuary");
  const theme = getWallTheme("waterfall-sanctuary");
  const page = await cleanWall(browser, { width: 3840, height: 1080 });
  const scene = page.getByTestId("wall-scene");
  await expect(scene).toHaveAttribute("data-theme", theme.id, { timeout: 15_000 });
  const loop = page.getByTestId("wall-loop");
  await expect(loop).toHaveCount(1);
  // It really plays (the browser picked a source it can decode) and has no sound.
  const t0 = await loop.evaluate(async (v: HTMLVideoElement) => {
    for (let i = 0; i < 100 && (v.readyState < 2 || v.paused); i++)
      await new Promise((r) => setTimeout(r, 100));
    return v.currentTime;
  });
  await page.waitForTimeout(700);
  const state = await loop.evaluate((v: HTMLVideoElement) => ({
    t: v.currentTime,
    muted: v.muted,
    loop: v.loop,
    src: v.currentSrc,
    mask: getComputedStyle(v).maskImage || getComputedStyle(v).webkitMaskImage,
  }));
  expect(state.t).toBeGreaterThan(t0);
  expect(state.muted).toBe(true);
  expect(state.loop).toBe(true);
  expect(theme.loop!.sources.map((s) => s.src).some((src) => state.src.endsWith(src))).toBe(true);
  expect(state.mask).toContain(theme.loop!.mask);
  // In its box of the picture (the screen is the scene at 1:1).
  const bg = (await page.getByTestId("wall-background").boundingBox())!;
  const box = (await loop.boundingBox())!;
  const k = bg.width / theme.scene.width;
  expect(box.x - bg.x).toBeCloseTo(theme.loop!.x * k, 0);
  expect(box.y - bg.y).toBeCloseTo(theme.loop!.y * k, 0);
  expect(box.width).toBeCloseTo(theme.loop!.width * k, 0);
  await page.context().close();

  for (const how of ["lite", "reduced"] as const) {
    const context = await browser.newContext({
      viewport: { width: 1600, height: 450 },
      reducedMotion: how === "reduced" ? "reduce" : "no-preference",
    });
    const still = await context.newPage();
    await still.goto(how === "lite" ? "/wall?lite=1" : "/wall");
    await expect(still.getByTestId("wall-scene")).toHaveAttribute("data-theme", theme.id, {
      timeout: 15_000,
    });
    await expect(still.getByTestId("wall-background")).toBeVisible();
    await expect(still.getByTestId("wall-loop")).toHaveCount(0);
    await context.close();
  }
});

test("low-spec mode and reduced motion keep the theme and drop the swing", async ({ browser }) => {
  await settings({ wallPublic: true });
  await look("snowy-chapel");
  const context = await browser.newContext({
    viewport: { width: 1600, height: 450 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  await page.goto("/wall?lite=1");
  const scene = page.getByTestId("wall-scene");
  await expect(scene).toHaveAttribute("data-theme", "snowy-chapel", { timeout: 15_000 });
  await expect(scene).toHaveClass(/wall-lite/);
  await expect(scene).toHaveAttribute(
    "data-slots",
    String(
      planWallFit(getWallTheme("snowy-chapel"), { width: 1600, height: 450 }, { lite: true })!
        .slotIndexes.length,
    ),
  );
  await context.close();
});
