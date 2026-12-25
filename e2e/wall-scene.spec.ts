import { selectDefaultPhotos, openPicker, confirmFrame } from "./helpers";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { DEFAULT_WALL_THEME, getWallTheme } from "../config/wall-themes";
import { planWallFit } from "../lib/wall/fit";
import { HUB_SETUP_CODE, PORT, USE_SUPABASE } from "./env";
import { SHOOT_TIMEOUT } from "./helpers";
import { createEnrollmentCode, enrollWithCode, newPage } from "./staff-helpers";

/**
 * The Figma wall (D65: one 3840 × 1080 picture, five strips on the line) on the LED shapes we
 * might get. The real LED resolution is not known yet, so each candidate is opened with
 * ?canvas=WxH (as staff would at the LED): the scene must keep its shape (never stretched), cover
 * the screen wherever the plan says it can (D110), and hang the planned photos on screen.
 *
 * Photos: two real booth sessions (mock camera, strip and window frames) plus generated strips
 * uploaded through the kiosk API, all approved by staff. SCREENSHOTS=1 also saves full-size
 * screenshots to docs/screenshots/.
 */
test.skip(USE_SUPABASE, "hub scene runs on the local store");
test.describe.configure({ mode: "serial" });

const ORIGIN = `http://127.0.0.1:${PORT}`;
const PIN = "482913";
// What lib/wall/fit.ts plans for each shape (D110): the cut (D91), the photos, whether bands remain.
const SHAPES = [
  { width: 1920, height: 1080 },
  { width: 3840, height: 1080 },
  { width: 3840, height: 2160 },
  { width: 4000, height: 1000 },
  { width: 3096, height: 1290 },
  { width: 1080, height: 1920 },
].map((s) => {
  const plan = planWallFit(getWallTheme(DEFAULT_WALL_THEME), s)!;
  const { scene } = plan.theme;
  return {
    ...s,
    slots: plan.slotIndexes.length,
    picture: scene.width / scene.height,
    covered: plan.coverage > 0.999,
  };
});
let staff: Page;
let kiosk: Page;
let wallCtx: BrowserContext;
let approved = 0;

async function typePin(page: Page, pin: string) {
  for (const d of pin) await page.getByRole("button", { name: d, exact: true }).click();
}

/** Staff on the hub: first staff on a fresh hub, else the PIN login hub.spec.ts set up. */
async function staffSession(page: Page) {
  await page.goto("/admin/login?staff=1");
  if (await page.getByTestId("hub-setup-form").isVisible()) {
    await page.getByLabel("설정 코드").fill(HUB_SETUP_CODE);
    await page.getByLabel("이름").fill("현장 책임자");
    await typePin(page, PIN);
    await page.getByRole("button", { name: "첫 스태프 만들기" }).click();
  } else {
    await page.getByRole("button", { name: "현장 책임자" }).click();
    await typePin(page, PIN);
    await page.getByRole("button", { name: "로그인" }).click();
  }
  await expect(page).toHaveURL(/\/admin$/);
}

/** A stand-in four-cut strip (1200×3600): four soft panels, like the real frame's layout. */
async function syntheticStrip(n: number): Promise<Buffer> {
  const hues = [18, 205, 140, 330, 45, 260, 95, 0];
  const panels = [0, 1, 2, 3]
    .map((i) => {
      const h = hues[(n + i) % hues.length];
      return `<rect x="60" y="${60 + i * 840}" width="1080" height="810" rx="12" fill="hsl(${h},45%,62%)"/>
        <circle cx="600" cy="${420 + i * 840}" r="190" fill="hsl(${h},35%,82%)"/>`;
    })
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="3600">
    <rect width="1200" height="3600" fill="#101a33"/>${panels}</svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
}

async function photoIdForSession(sessionId: string) {
  const db = JSON.parse(await readFile(".data-e2e/db.json", "utf8")) as {
    photos: { id: string; sessionId: string }[];
  };
  return db.photos.find((p) => p.sessionId === sessionId)!.id;
}

async function approve(request: APIRequestContext, sessionId: string) {
  const id = await photoIdForSession(sessionId);
  // The kiosk's completion screen can appear before its queued consent write
  // finishes. Moderation is only valid after the server persists PENDING.
  await expect
    .poll(
      async () => {
        const db = JSON.parse(await readFile(".data-e2e/db.json", "utf8")) as {
          photos: { id: string; moderationStatus: string }[];
        };
        return db.photos.find((photo) => photo.id === id)?.moderationStatus;
      },
      { timeout: 20_000 },
    )
    .toBe("PENDING");
  const res = await request.post(`/api/admin/photos/${id}/moderate`, {
    data: { action: "approve" },
    headers: { origin: ORIGIN },
  });
  expect(res.status(), await res.text()).toBe(200);
  approved++;
}

async function boothPhoto(frame: "film" | "polaroid1" | "check2") {
  await kiosk.goto("/kiosk?camera=mock");
  await openPicker(kiosk);
  await confirmFrame(kiosk, frame);
  await expect(kiosk.getByTestId("screen-select")).toBeVisible({ timeout: SHOOT_TIMEOUT });
  await selectDefaultPhotos(kiosk);
  await kiosk.getByTestId("consent-yes").click();
  await expect(kiosk.getByTestId("qr-code").locator("svg")).toBeVisible();
  const short = (await kiosk.getByTestId("session-code").textContent())!.replace("세션", "").trim();
  await kiosk.getByRole("button", { name: "다음 분 차례예요" }).click();
  const db = JSON.parse(await readFile(".data-e2e/db.json", "utf8")) as {
    photos: { sessionId: string }[];
  };
  return db.photos.find((p) => p.sessionId.startsWith(short))!.sessionId;
}

test("setup: staff, booth, wall display, and a line's worth of approved photos", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  staff = await newPage(browser);
  await staffSession(staff);
  kiosk = await newPage(browser);
  await enrollWithCode(kiosk, await createEnrollmentCode(staff, "장면 부스"));
  await expect(kiosk).toHaveURL(/\/kiosk$/);

  for (const frame of ["film", "polaroid1"] as const)
    await approve(staff.request, await boothPhoto(frame));

  for (let n = 0; n < 9; n++) {
    const sessionId = randomUUID();
    const up = await kiosk.request.post("/api/photos", {
      data: await syntheticStrip(n),
      headers: {
        "content-type": "image/jpeg",
        "x-session-id": sessionId,
        "x-frame-id": "navy-strip",
        origin: ORIGIN,
      },
    });
    expect(up.status()).toBe(201);
    const consent = await kiosk.request.post("/api/photos/consent", {
      data: { sessionId, consent: true },
      headers: { origin: ORIGIN },
    });
    expect(consent.status()).toBe(200);
    await approve(staff.request, sessionId);
  }

  const wall = await newPage(browser);
  await wall.goto("/kiosk/enroll?next=wall");
  await wall.getByLabel("등록 코드").fill(await createEnrollmentCode(staff, "장면 미디어월"));
  await wall.getByRole("button", { name: "이 기기 등록" }).click();
  await expect(wall).toHaveURL(/\/wall$/);
  // Enrolled: the cookie stays in the context. The page itself leaves the wall, or it would be
  // a second display: whatever it shows first is no longer a debut for the wall under test
  // (the hub counts a showing on any display), and a 2-place 16:9 wall then has no room for it.
  await wall.goto("about:blank");
  wallCtx = wall.context();
});

for (const shape of SHAPES) {
  test(`${shape.width}x${shape.height}: ${shape.slots} photos on the line`, async () => {
    test.setTimeout(120_000);
    const page = await wallCtx.newPage();
    await page.setViewportSize({ width: shape.width, height: shape.height });
    await page.goto(`/wall?canvas=${shape.width}x${shape.height}`);
    const scene = page.getByTestId("wall-scene");
    await expect(scene).toHaveAttribute("data-slots", String(shape.slots));
    await expect(page.getByTestId("wall-background")).toBeVisible();
    // Never stretched: the picture keeps its shape. It covers the screen when the plan says so;
    // otherwise it is centred and the band behind it shows the blurred picture.
    const box = (await page.getByTestId("wall-background").boundingBox())!;
    expect(box.width / box.height).toBeCloseTo(shape.picture, 2);
    await expect(page.getByTestId("wall")).toHaveAttribute(
      "data-fit",
      planWallFit(getWallTheme(DEFAULT_WALL_THEME), shape)!.key,
    );
    if (shape.covered) {
      expect(box.x).toBeLessThanOrEqual(1);
      expect(box.y).toBeLessThanOrEqual(1);
      expect(box.x + box.width).toBeGreaterThanOrEqual(shape.width - 1);
      expect(box.y + box.height).toBeGreaterThanOrEqual(shape.height - 1);
      await expect(page.getByTestId("wall-ambient")).toHaveCount(0);
    } else {
      await expect(page.getByTestId("wall-ambient")).toHaveCount(1);
    }
    // A screen that enlarges the scene gets the 2× picture; the LED at 1:1 keeps the 1× one.
    const plan = planWallFit(getWallTheme(DEFAULT_WALL_THEME), shape)!;
    const src = (await page.getByTestId("wall-background").getAttribute("src"))!;
    if (plan.scale > 1.05) expect(src).toBe(plan.theme.background2x);
    else expect(src).toBe(plan.theme.background);
    // The logo: at its own place in the picture (D116), wherever the screen puts the picture.
    const logo = (await page.getByTestId("wall-wordmark").boundingBox())!;
    const mark = plan.mark!;
    expect(Math.abs(logo.x - (plan.offset.x + plan.scale * mark.x))).toBeLessThan(2);
    expect(Math.abs(logo.y - (plan.offset.y + plan.scale * mark.y))).toBeLessThan(2);
    const expected = Math.min(shape.slots, approved);
    await expect
      .poll(() => page.locator('[data-testid="wall-photo"][data-phase="VISIBLE"]').count(), {
        timeout: 60_000,
      })
      .toBeGreaterThanOrEqual(expected);
    // Every photo is on screen once it has settled, below the logo.
    await page.waitForTimeout(3_300);
    for (const clip of await page.getByTestId("wall-clip").all()) {
      const c = (await clip.boundingBox())!;
      expect(c.y).toBeGreaterThan(logo.y + logo.height);
    }
    for (const img of await page.getByTestId("wall-photo-image").all()) {
      const b = (await img.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(-1);
      expect(b.y).toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width).toBeLessThanOrEqual(shape.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(shape.height + 1);
    }
    // The wall gets its own large copy, not the 640 px staff thumbnail.
    const first = page.getByTestId("wall-photo").first().getByTestId("wall-photo-image");
    const natural = await first.evaluate((img: HTMLImageElement) => img.naturalHeight);
    expect(natural).toBeGreaterThan(640);
    if (process.env.SCREENSHOTS === "1") {
      await page.waitForTimeout(2_500); // let the last photo finish swinging
      await page.screenshot({
        path: `docs/screenshots/wall-${shape.width}x${shape.height}.jpg`,
        type: "jpeg",
        quality: 82,
      });
    }
    await page.close();
  });
}

// D110: going fullscreen, leaving it, moving the window to another screen or rotating it all
// change the window's size without a reload. The wall re-plans on the spot, photos stay on screen.
test("the fit follows the window live: resize, fullscreen, rotate", async () => {
  test.setTimeout(120_000);
  const page = await wallCtx.newPage();
  const theme = getWallTheme(DEFAULT_WALL_THEME);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/wall");
  await expect(page.getByTestId("wall-photo").first()).toBeVisible({ timeout: 30_000 });
  const navigations: string[] = [];
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) navigations.push(f.url());
  });
  for (const size of [
    { width: 3840, height: 1080 },
    { width: 1280, height: 720 },
    { width: 1080, height: 1920 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(size);
    await expect(page.getByTestId("wall")).toHaveAttribute(
      "data-fit",
      planWallFit(theme, size)!.key,
    );
    await page.waitForTimeout(3_400);
    for (const img of await page.getByTestId("wall-photo-image").all()) {
      const b = (await img.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width).toBeLessThanOrEqual(size.width + 1);
      expect(b.y + b.height).toBeLessThanOrEqual(size.height + 1);
    }
    if (process.env.SCREENSHOTS === "1")
      await page.screenshot({
        path: `docs/screenshots/wall-fit-${size.width}x${size.height}.jpg`,
        type: "jpeg",
        quality: 80,
      });
  }
  expect(navigations).toEqual([]);
  await page.close();
});

test("low-spec mode: the low-spec slots only, fades only", async () => {
  const page = await wallCtx.newPage();
  await page.setViewportSize({ width: 1600, height: 400 });
  await page.goto("/wall?canvas=4000x1000&lite=1");
  const scene = page.getByTestId("wall-scene");
  const plan = planWallFit(
    getWallTheme(DEFAULT_WALL_THEME),
    { width: 4000, height: 1000 },
    { lite: true },
  )!;
  await expect(scene).toHaveAttribute("data-slots", String(plan.slotIndexes.length));
  await expect(scene).toHaveClass(/wall-lite/);
  await page.close();
});

// Phase 4 network cut: the wall PC loses the hub (cable out, Wi-Fi gone). A short blip changes
// nothing a guest would notice: the photos already on the line stay. The wall keeps rotating what
// it already has, shows a small staff hint, and once WALL_CONFIG.offlineGraceMs has passed it
// shows nothing at all (it can no longer learn about a hide or a delete). It comes back on its
// own when the hub answers again.
test("network cut between wall and hub: hint, nothing after the grace, recover", async () => {
  test.setTimeout(240_000);
  const page = await wallCtx.newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/wall?canvas=1920x1080");
  await expect(page.getByTestId("wall-photo").first()).toBeVisible({ timeout: 30_000 });

  const cutAt = Date.now();
  await page.route("**/api/wall/**", (route) => route.abort("internetdisconnected"));
  await expect(page.getByTestId("wall-offline")).toBeVisible({ timeout: 20_000 });
  expect(await page.getByTestId("wall-photo").count()).toBeGreaterThan(0);

  // Past the grace (+ one poll + the exit animation), and for a while after: no photo at all.
  await page.waitForTimeout(Math.max(0, cutAt + 120_000 + 5_000 + 2_000 - Date.now()));
  for (let i = 0; i < 5; i++) {
    expect(await page.getByTestId("wall-photo").count()).toBe(0);
    await page.waitForTimeout(2_000);
  }
  await expect(page.getByTestId("wall-offline")).toBeVisible();

  await page.unroute("**/api/wall/**");
  await expect(page.getByTestId("wall-offline")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("wall-photo").first()).toBeVisible({ timeout: 40_000 });
  await page.close();
});

test("staff turn the wall off and back on from /admin; the wall follows within a poll", async () => {
  const page = await wallCtx.newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/wall?canvas=1920x1080");
  await expect(page.getByTestId("wall-photo").first()).toBeVisible({ timeout: 30_000 });

  await staff.goto("/admin");
  await expect(staff.getByTestId("wall-open-status")).toContainText("켜짐");
  await staff.getByTestId("wall-force-off").click();
  await expect(staff.getByTestId("wall-open-status")).toContainText("꺼짐 · 스태프가 꺼 둠");
  await expect(page.getByTestId("wall-closed")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("wall-photo")).toHaveCount(0);

  await staff.getByTestId("wall-force-auto").click();
  await expect(staff.getByTestId("wall-open-status")).toContainText("켜짐");
  await expect(page.getByTestId("wall-closed")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId("wall-photo").first()).toBeVisible({ timeout: 30_000 });

  await staff.goto("/admin/audit");
  await expect(staff.getByTestId("audit-item").first()).toContainText("현장 책임자");
  await page.close();
});

test("a photo just approved goes up at once, even on a full wall (D121)", async () => {
  test.setTimeout(240_000);
  const page = await wallCtx.newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/wall?canvas=1920x1080");
  const slots = Number(await page.getByTestId("wall-scene").getAttribute("data-slots"));
  // A full wall (every place busy; strips may hang two to a place), and no other new photo
  // waiting ahead: the photo below is the only debut.
  const places = page.getByTestId("wall-scene").locator('[data-testid="wall-photo"]');
  await expect.poll(() => places.count(), { timeout: 30_000 }).toBeGreaterThanOrEqual(slots);
  await expect
    .poll(
      async () => {
        const feed = await page.request.get(`/api/wall/feed?slots=${slots}`);
        return ((await feed.json()) as { debut?: string[] }).debut?.length;
      },
      { timeout: 180_000, intervals: [2_000] },
    )
    .toBe(0);

  const sessionId = randomUUID();
  const up = await kiosk.request.post("/api/photos", {
    data: await syntheticStrip(42),
    headers: {
      "content-type": "image/jpeg",
      "x-session-id": sessionId,
      "x-frame-id": "navy-strip",
      origin: ORIGIN,
    },
  });
  expect(up.status()).toBe(201);
  const consent = await kiosk.request.post("/api/photos/consent", {
    data: { sessionId, consent: true },
    headers: { origin: ORIGIN },
  });
  expect(consent.status()).toBe(200);
  await approve(staff.request, sessionId);
  const approvedAt = Date.now();
  const id = await photoIdForSession(sessionId);
  // Every slot is busy, so it only gets on by pushing a photo out.
  expect(await places.count()).toBeGreaterThanOrEqual(slots);
  await expect(page.locator(`[data-testid="wall-photo"][data-photo-id="${id}"]`)).toBeVisible({
    timeout: 15_000,
  });
  console.log(`approved → on the wall: ${Date.now() - approvedAt} ms (full wall, ${slots} slots)`);
  await page.close();
});

test("tall strips hang two to a place, at most eight at once (2026-11-28)", async () => {
  test.setTimeout(120_000);
  const page = await wallCtx.newPage();
  await page.setViewportSize({ width: 1920, height: 540 });
  await page.goto("/wall?canvas=3840x1080");
  const photos = page.getByTestId("wall-photo");
  await expect
    .poll(() => page.locator('[data-pair][data-phase="VISIBLE"]').count(), {
      timeout: 60_000,
    })
    .toBeGreaterThanOrEqual(2);
  const slots = Number(await page.getByTestId("wall-scene").getAttribute("data-slots"));
  let most = 0;
  for (let k = 0; k < 20; k++) {
    const n = await photos.count();
    most = Math.max(most, n);
    expect(n).toBeLessThanOrEqual(8);
    await page.waitForTimeout(500);
  }
  expect(most).toBeGreaterThan(slots);
  // A pair: two strips side by side, apart, the same size, on screen.
  const pair = page.locator('[data-pair][data-phase="VISIBLE"] [data-testid="wall-photo-image"]');
  const boxes = (await pair.all()).slice(0, 2);
  const [a, b] = await Promise.all(boxes.map(async (el) => (await el.boundingBox())!));
  expect(Math.abs(a!.width - b!.width)).toBeLessThanOrEqual(2);
  for (const r of [a!, b!]) {
    expect(r.x).toBeGreaterThanOrEqual(-1);
    expect(r.x + r.width).toBeLessThanOrEqual(1921);
  }
  if (process.env.PAIR_SHOT)
    await page.screenshot({ path: process.env.PAIR_SHOT, type: "jpeg", quality: 85 });
  await page.close();
});

test("D125: new photo up at once, hidden it leaves at once, and staff settings reach the open wall without a reload", async () => {
  test.setTimeout(240_000);
  const page = await wallCtx.newPage();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/wall?canvas=1920x1080");
  await expect(page.getByTestId("wall-photo").first()).toBeVisible({ timeout: 30_000 });
  // A mark on this page load: a reload would wipe it.
  await page.evaluate(() => ((window as unknown as { __sameLoad: number }).__sameLoad = 1));
  const wall = page.getByTestId("wall");
  await expect(wall).toHaveAttribute("data-wall-priority", "70/15/2/10/3");
  await expect(wall).toHaveAttribute("data-wall-show-ms", "14000");

  // 1) Published → on the wall at once.
  const sessionId = randomUUID();
  const up = await kiosk.request.post("/api/photos", {
    data: await syntheticStrip(77),
    headers: {
      "content-type": "image/jpeg",
      "x-session-id": sessionId,
      "x-frame-id": "navy-strip",
      origin: ORIGIN,
    },
  });
  expect(up.status()).toBe(201);
  const consent = await kiosk.request.post("/api/photos/consent", {
    data: { sessionId, consent: true },
    headers: { origin: ORIGIN },
  });
  expect(consent.status()).toBe(200);
  await approve(staff.request, sessionId);
  const approvedAt = Date.now();
  const id = await photoIdForSession(sessionId);
  const photo = page.locator(`[data-testid="wall-photo"][data-photo-id="${id}"]`);
  await expect(photo).toBeVisible({ timeout: 15_000 });
  console.log(`D125 approved → on the wall: ${Date.now() - approvedAt} ms`);

  // 2) Hidden while on screen → off the wall within a poll (2 s) and a step.
  const hide = await staff.request.post(`/api/admin/photos/${id}/moderate`, {
    data: { action: "hide" },
    headers: { origin: ORIGIN },
  });
  expect(hide.status(), await hide.text()).toBe(200);
  const hiddenAt = Date.now();
  await expect(photo).toHaveCount(0, { timeout: 5_000 });
  console.log(`D125 hidden → off the wall: ${Date.now() - hiddenAt} ms`);

  // 3) Staff change the order and the pace in /admin → 설정; the open wall follows.
  await staff.goto("/admin/settings");
  const form = staff.getByTestId("wall-priority");
  await expect(form.getByTestId("wall-priority-todayRatio")).toHaveValue("70");
  await form.getByTestId("wall-priority-todayRatio").fill("150");
  await expect(form.getByTestId("wall-priority-todayRatio-error")).toContainText("0부터 100까지");
  await expect(form.getByTestId("wall-priority-save")).toBeDisabled();
  await form.getByTestId("wall-priority-todayRatio").fill("85");
  await form.getByTestId("wall-priority-showSeconds").fill("8");
  await form.getByTestId("wall-priority-save").click();
  await expect(form.getByTestId("wall-priority-message")).toContainText("저장했어요");
  await expect(wall).toHaveAttribute("data-wall-priority", "85/15/2/10/3", { timeout: 10_000 });
  await expect(wall).toHaveAttribute("data-wall-show-ms", "8000");
  // A turn lasts the new time: ENTER → EXIT in about 8 s, not 14. A turn only ends when another
  // photo is waiting for the place (D136), so more new photos are published than the wall holds:
  // the first of them up leaves for the ones still waiting as soon as its turn is over.
  const extra: string[] = [];
  const extraSessions: string[] = [];
  for (let n = 0; n < 12; n++) {
    const session = randomUUID();
    const sent = await kiosk.request.post("/api/photos", {
      data: await syntheticStrip(100 + n),
      headers: {
        "content-type": "image/jpeg",
        "x-session-id": session,
        "x-frame-id": "navy-strip",
        origin: ORIGIN,
      },
    });
    expect(sent.status()).toBe(201);
    const yes = await kiosk.request.post("/api/photos/consent", {
      data: { sessionId: session, consent: true },
      headers: { origin: ORIGIN },
    });
    expect(yes.status()).toBe(200);
    extraSessions.push(session);
  }
  for (const session of extraSessions) {
    await approve(staff.request, session);
    extra.push(await photoIdForSession(session));
  }
  const entered = new Map<string, number>();
  let stayed = 0;
  await expect
    .poll(
      async () => {
        const seen = await page
          .getByTestId("wall-photo")
          .evaluateAll((els) =>
            els.map((el) => [el.getAttribute("data-photo-id"), el.getAttribute("data-phase")]),
          );
        const now = Date.now();
        for (const [photoId, phase] of seen) {
          if (!photoId || !extra.includes(photoId)) continue;
          if (phase === "ENTER" && !entered.has(photoId)) entered.set(photoId, now);
          if (phase === "EXIT" && entered.has(photoId) && !stayed)
            stayed = now - entered.get(photoId)!;
        }
        return stayed;
      },
      { timeout: 60_000, intervals: [150] },
    )
    .toBeGreaterThan(0);
  console.log(`D125 a photo went up after the change and stayed ${stayed} ms`);
  // 1.5 s entering + 8 s on show; with the old 14 s it would be 15.5 s.
  expect(stayed).toBeGreaterThan(8_000);
  expect(stayed).toBeLessThan(13_000);
  // The change itself is seen (D151): the photo leaving fades right out, and one coming round
  // again falls onto the line from well above it. Read from the running page, frame by frame.
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-phase="EXIT"] > .wall-photo-exit')].some(
        (el) => Number(getComputedStyle(el).opacity) < 0.15,
      ),
    undefined,
    { timeout: 30_000 },
  );
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll<HTMLElement>('[data-phase="ENTER"] > .wall-photo-enter')].some(
        (el) =>
          new DOMMatrix(getComputedStyle(el).transform).m42 < -0.15 * el.offsetHeight &&
          Number(getComputedStyle(el).opacity) < 0.7,
      ),
    undefined,
    { timeout: 90_000 },
  );
  expect(await page.evaluate(() => (window as unknown as { __sameLoad?: number }).__sameLoad)).toBe(
    1,
  );
  // Leave the wall as the next spec files expect it: the extra photos come down.
  for (const photoId of extra) {
    const down = await staff.request.post(`/api/admin/photos/${photoId}/moderate`, {
      data: { action: "hide" },
      headers: { origin: ORIGIN },
    });
    expect(down.status(), await down.text()).toBe(200);
  }

  await form.getByTestId("wall-priority-reset").click();
  await expect(form.getByTestId("wall-priority-message")).toContainText("저장했어요");
  await expect(wall).toHaveAttribute("data-wall-priority", "70/15/2/10/3", { timeout: 10_000 });
  await expect(wall).toHaveAttribute("data-wall-show-ms", "14000");
  await page.close();
});
