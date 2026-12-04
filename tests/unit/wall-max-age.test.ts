// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DAY_MS,
  MAX_AGE_DAYS,
  ageBuckets,
  countPastMaxAge,
  filterByMaxAge,
  maxAgeCutoffMs,
  maxAgeProblem,
  normalizeMaxAgeDays,
  withinMaxAge,
} from "@/lib/wall/max-age";
import { normalizeLook } from "@/lib/wall/themes";
import { DEFAULT_WALL_THEME, WALL_THEMES } from "@/config/wall-themes";
import type { WallFeed } from "@/lib/wall/states";
import { JPEG, uuid } from "../helpers/images";

/** 「오래된 사진 내리기」 (D132): photos taken more than N days ago are off the media wall. */

const NOW = Date.parse("2026-12-10T12:00:00+09:00");
const ago = (days: number) => new Date(NOW - days * DAY_MS).toISOString();

describe("max-age rule (pure)", () => {
  it("off by default; 0 keeps every photo", () => {
    expect(MAX_AGE_DAYS.default).toBe(0);
    expect(maxAgeCutoffMs(0, NOW)).toBeNull();
    const photos = [{ createdAt: ago(100) }, { createdAt: "망가진 시간" }];
    expect(filterByMaxAge(photos, 0, NOW)).toEqual(photos);
  });

  it("keeps photos taken within the limit, drops older ones, keeps the order", () => {
    const photos = [
      { id: "a", createdAt: ago(0.1) },
      { id: "b", createdAt: ago(3.2) },
      { id: "c", createdAt: ago(2.9) },
      { id: "d", createdAt: ago(3) },
    ];
    expect(filterByMaxAge(photos, 3, NOW).map((p) => p.id)).toEqual(["a", "c", "d"]);
    expect(filterByMaxAge(photos, 0.5, NOW).map((p) => p.id)).toEqual(["a"]);
  });

  it("an unreadable capture time is too old while the rule is on (it only ever takes away)", () => {
    expect(withinMaxAge("not a date", 3, NOW)).toBe(false);
    expect(withinMaxAge("not a date", 0, NOW)).toBe(true);
  });

  it("the API is strict", () => {
    for (const ok of [{ days: 0 }, { days: 0.5 }, { days: 3 }, { days: 30 }])
      expect(maxAgeProblem(ok)).toBeNull();
    for (const bad of [
      { days: -1 },
      { days: 31 },
      { days: 0.3 },
      { days: "3" },
      { days: Number.NaN },
      { days: 3, extra: 1 },
      {},
      null,
      [3],
      3,
    ])
      expect(maxAgeProblem(bad)).not.toBeNull();
  });

  it("anything stored reads as a usable value; a look from before D132 is off", () => {
    expect(normalizeMaxAgeDays(undefined)).toBe(0);
    expect(normalizeMaxAgeDays("x")).toBe(0);
    expect(normalizeMaxAgeDays(99)).toBe(30);
    expect(normalizeMaxAgeDays(-2)).toBe(0);
    expect(normalizeMaxAgeDays(1.3)).toBe(1.5);
    expect(normalizeLook({}, WALL_THEMES, DEFAULT_WALL_THEME).maxAgeDays).toBe(0);
    expect(normalizeLook({ maxAgeDays: 2 }, WALL_THEMES, DEFAULT_WALL_THEME).maxAgeDays).toBe(2);
  });

  it("admin counts: buckets of half a day, the count for any limit", () => {
    const b = ageBuckets([ago(0.1), ago(1.2), ago(3.4), ago(40), "망가짐"], NOW);
    expect(b).toHaveLength(61);
    expect(b.reduce((x, y) => x + y, 0)).toBe(5);
    expect(countPastMaxAge(b, 0)).toBe(0);
    expect(countPastMaxAge(b, 1)).toBe(4);
    expect(countPastMaxAge(b, 3)).toBe(3);
    expect(countPastMaxAge(b, 30)).toBe(2);
  });
});

// ── through the real hub routes ─────────────────────────────────────────────────────────────

const ORIGIN = "http://192.168.0.10:3000";
const ENROLL = "enroll-secret-for-tests-only";
let dir: string;
let kiosk = "";
let staff = "";
let staffId = "";
let oldId = "";
let newId = "";

const post = (url: string, body: unknown, cookie?: string) =>
  new Request(`${ORIGIN}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;

async function approvedPhoto(): Promise<string> {
  const { getPhotoService } = await import("@/lib/storage/server");
  const service = getPhotoService();
  const { token } = await service.put({
    sessionId: uuid(),
    kioskId: null,
    frameId: "starlight-strip",
    mime: "image/jpeg",
    data: JPEG,
  });
  const resolved = await service.resolve(token);
  if (!resolved.ok) throw new Error("store failed");
  await service.setWallConsent(token, true, null, { submissionsPaused: false, publicScope: true });
  const result = await service.moderate(resolved.row.id, "approve", staffId, null);
  if (!result.ok) throw new Error(result.reason);
  return resolved.row.id;
}

async function feed(on: string[] = [], cookie = kiosk): Promise<WallFeed> {
  const { GET } = await import("@/app/api/wall/feed/route");
  const res = await GET(
    new Request(`${ORIGIN}/api/wall/feed${on.length ? `?on=${on.join(",")}` : ""}`, {
      headers: cookie ? { cookie } : {},
    }),
  );
  expect(res.status).toBe(200);
  return (await res.json()) as WallFeed;
}

async function image(id: string, cookie = kiosk) {
  const { GET } = await import("@/app/api/wall/photos/[id]/image/route");
  return GET(
    new Request(`${ORIGIN}/api/wall/photos/${id}/image`, { headers: cookie ? { cookie } : {} }),
    { params: Promise.resolve({ id }) },
  );
}

async function settings(body: unknown) {
  const { POST } = await import("@/app/api/admin/settings/route");
  return POST(post("/api/admin/settings", body, staff), { params: Promise.resolve({}) });
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ftl-maxage-"));
  Object.assign(process.env, {
    FTL_ROLE: "hub",
    FTL_DATA_DIR: dir,
    PHOTO_STORE: "local",
    KIOSK_SESSION_SECRET: "s".repeat(48),
    KIOSK_ENROLL_SECRET: ENROLL,
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const { POST: enroll } = await import("@/app/api/kiosk/enroll/route");
  kiosk = cookieOf(await enroll(post("/api/kiosk/enroll", { secret: ENROLL, label: "벽" })));
  const { addPinStaffMember } = await import("@/lib/ops/staff-admin");
  staffId = (await addPinStaffMember("검수자", "482913", null)).userId;
  const { POST: pin } = await import("@/app/api/admin/auth/pin/route");
  staff = cookieOf(await pin(post("/api/admin/auth/pin", { userId: staffId, pin: "482913" })));
  expect((await settings({ wallPublic: true })).status).toBe(200);

  // One photo taken five days ago, one now.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() - 5 * DAY_MS);
  oldId = await approvedPhoto();
  vi.useRealTimers();
  newId = await approvedPhoto();
}, 60_000);
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("max-age on the hub's wall routes", () => {
  it("off by default: both photos are on both walls", async () => {
    const ids = (await feed()).photos.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining([oldId, newId]));
    const pub = (await feed([], "")).photos.map((p) => p.id);
    expect(pub).toEqual(expect.arrayContaining([oldId, newId]));
    expect((await image(oldId)).status).toBe(200);
  });

  it("on: the old photo leaves the feed, the image route and the screen, for both audiences", async () => {
    expect((await settings({ wallMaxAge: { days: 3 } })).status).toBe(200);
    const venue = await feed([oldId]); // still on screen: not echoed back
    expect(venue.photos.map((p) => p.id)).toEqual([newId]);
    expect((await feed([], "")).photos.map((p) => p.id)).toEqual([newId]);
    expect((await image(oldId)).status).toBe(404);
    expect((await image(oldId, "")).status).toBe(404);
    expect((await image(newId)).status).toBe(200);
  });

  it("「지금 띄우기」 on a photo past the limit is refused in words, not queued in silence", async () => {
    const { POST } = await import("@/app/api/admin/photos/[id]/show-now/route");
    const showNow = (id: string) =>
      POST(post(`/api/admin/photos/${id}/show-now`, {}, staff), {
        params: Promise.resolve({ id }),
      });
    const refused = await showNow(oldId);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("too_old_for_wall");
    expect((await feed()).showNow).toEqual([]);
    expect((await showNow(newId)).status).toBe(200);
    expect((await feed()).showNow).toEqual([newId]);
    expect((await showNow(uuid())).status).toBe(404);
  });

  it("nothing is changed on the photo: lift the limit and it comes back", async () => {
    const { getBackend } = await import("@/lib/storage/server");
    expect(await getBackend().photos.getById(oldId)).toMatchObject({
      moderationStatus: "APPROVED",
      wallConsent: true,
    });
    expect((await settings({ wallMaxAge: { days: 6 } })).status).toBe(200);
    expect((await feed()).photos.map((p) => p.id)).toEqual(expect.arrayContaining([oldId]));
    expect((await settings({ wallMaxAge: { days: 0 } })).status).toBe(200);
    expect((await image(oldId)).status).toBe(200);
  });

  it("strict, audited, and other wall forms keep it", async () => {
    for (const bad of [{ days: 31 }, { days: 0.2 }, { days: "3" }, {}, null])
      expect((await settings({ wallMaxAge: bad })).status).toBe(400);
    expect((await settings({ wallMaxAge: { days: 2.5 } })).status).toBe(200);
    const { getBackend } = await import("@/lib/storage/server");
    const [last] = await getBackend().audit.list({ subjectType: "settings", limit: 1 });
    expect(JSON.parse(last!.toState!).wall_look).toMatchObject({ maxAgeDays: 2.5 });
    expect((await settings({ wallPace: { showSeconds: 20 } })).status).toBe(200);
    expect(
      (
        await settings({
          wallLook: { theme: DEFAULT_WALL_THEME, rotate: false, rotateMinutes: 15, rotation: [] },
        })
      ).status,
    ).toBe(200);
    expect((await getBackend().settings.get()).wallLook).toMatchObject({
      maxAgeDays: 2.5,
      showSeconds: 20,
    });
  });
});
