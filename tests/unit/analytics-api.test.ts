// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { JPEG, uuid } from "../helpers/images";

/** PROJECT INSIGHT through the real route handlers on a hub: access, server events, privacy. */
const ORIGIN = "http://192.168.0.10:3000";
let dir: string;
let staff = "";
let token = "";
let photoId = "";
const sessionId = uuid();

const req = (url: string, cookie?: string, method = "GET", body?: unknown) =>
  new Request(`${ORIGIN}${url}`, {
    method,
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0]!;
const noParams = { params: Promise.resolve({}) };

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ftl-analytics-api-"));
  Object.assign(process.env, {
    FTL_ROLE: "hub",
    FTL_DATA_DIR: path.join(dir, "data"),
    PHOTO_STORE: "local",
    KIOSK_SESSION_SECRET: "s".repeat(48),
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { resetAnalyticsForTests } = await import("@/lib/analytics/server");
  const { MemoryAnalyticsStore } = await import("@/lib/analytics/store");
  resetAnalyticsForTests(new MemoryAnalyticsStore());
  const { addPinStaffMember } = await import("@/lib/ops/staff-admin");
  const id = (await addPinStaffMember("책임자", "482913", null)).userId;
  const { POST } = await import("@/app/api/admin/auth/pin/route");
  staff = cookieOf(
    await POST(req("/api/admin/auth/pin", undefined, "POST", { userId: id, pin: "482913" })),
  );
  const { getPhotoService } = await import("@/lib/storage/server");
  const put = await getPhotoService().put({
    sessionId,
    kioskId: null,
    frameId: "film4-cream",
    mime: "image/jpeg",
    data: JPEG,
  });
  token = put.token;
  photoId = put.photo.id;
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("analytics routes", () => {
  it("refuse anyone without a staff session", async () => {
    const routes = {
      report: (await import("@/app/api/admin/analytics/report/route")).GET,
      export: (await import("@/app/api/admin/analytics/export/route")).GET,
      explorer: (await import("@/app/api/admin/analytics/explorer/route")).GET,
    };
    for (const [mod, GET] of Object.entries(routes))
      expect((await GET(req(`/api/admin/analytics/${mod}?range=today`), noParams)).status).toBe(
        401,
      );
  });

  it("guest page and image record events by photo id, never the token", async () => {
    const { findGuestPhoto, readGuestImage } = await import("@/lib/storage/guest");
    expect(await findGuestPhoto(token, "page")).not.toBeNull();
    expect(await readGuestImage(token, "download")).not.toBeNull();
    await findGuestPhoto("not-a-real-token-at-all-0000", "page");
    await settle();
    const { getAnalyticsStore } = await import("@/lib/analytics/server");
    const rows = await getAnalyticsStore().list(
      "2000-01-01T00:00:00Z",
      "2100-01-01T00:00:00Z",
      100,
    );
    const types = rows.map((r) => r.type).sort();
    // An unknown (guessed) token is not counted: only expired or deleted links are.
    expect(types).toEqual(["image_served", "photo_page_opened"]);
    expect(rows.find((r) => r.type === "photo_page_opened")!.photoId).toBe(photoId);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain("not-a-real-token");
    expect(dump).not.toContain(sessionId);
  });

  it("staff get the report; the photo and server events are counted", async () => {
    const { GET } = await import("@/app/api/admin/analytics/report/route");
    const res = await GET(req("/api/admin/analytics/report?range=today", staff), noParams);
    expect(res.status).toBe(200);
    const body = await res.json();
    const k = Object.fromEntries(
      body.overview.map((x: { id: string; value: unknown }) => [x.id, x.value]),
    );
    expect(k.photos_stored).toBe(1);
    expect(body.captures.all).toEqual({ records: "<5", files: "<5", copies: 0, unverified: 0 });
    expect(JSON.stringify(body)).not.toContain("contentSha256");
    expect(k.sessions_started).toBeNull();
    expect(body.delivery.pageOpenPhotos).toBe(1);
    expect(body.delivery.downloadServedPhotos).toBe(1);
    expect(JSON.stringify(body)).not.toContain(token);
  });

  it("a bad custom range is a 400; CSV export is an attachment with a BOM", async () => {
    const { GET } = await import("@/app/api/admin/analytics/export/route");
    expect(
      (
        await GET(
          req("/api/admin/analytics/export?range=custom&from=2026-12-09&to=2026-12-01", staff),
          noParams,
        )
      ).status,
    ).toBe(400);
    const res = await GET(
      req("/api/admin/analytics/export?range=today&format=csv", staff),
      noParams,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment/);
    // text() strips a BOM; read the bytes.
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it("the explorer refuses a dimension outside the allowlist", async () => {
    const { GET } = await import("@/app/api/admin/analytics/explorer/route");
    const res = await GET(
      req("/api/admin/analytics/explorer?range=today&dataset=photos&dim=object_path", staff),
      noParams,
    );
    expect(res.status).toBe(400);
  });

  it("raw-event retention deletes only events older than the window", async () => {
    const { getAnalyticsStore, purgeAnalyticsEvents } = await import("@/lib/analytics/server");
    const { serverEvent } = await import("@/lib/analytics/events");
    const now = new Date("2027-04-01T00:00:00Z");
    await getAnalyticsStore().insert([
      serverEvent({ id: "old", type: "photo_page_opened", at: new Date("2026-12-20T00:00:00Z") }),
      serverEvent({ id: "new", type: "photo_page_opened", at: new Date("2027-03-20T00:00:00Z") }),
    ]);
    expect(await purgeAnalyticsEvents(now)).toBeGreaterThanOrEqual(1);
    const ids = (
      await getAnalyticsStore().list("2000-01-01T00:00:00Z", "2100-01-01T00:00:00Z", 100)
    ).map((e) => e.id);
    expect(ids).toContain("new");
    expect(ids).not.toContain("old");
  });
});

describe("on-demand unique people", () => {
  const url = "/api/admin/analytics/unique";
  const page = { all: true, afterId: "" };
  it("requires staff, a valid scope and enabled counting", async () => {
    const { POST } = await import("@/app/api/admin/analytics/unique/route");
    const call = async (body: unknown, cookie = staff) =>
      (await POST(req(url, cookie, "POST", body), noParams)).status;
    expect(await call(page, "")).toBe(401);
    expect(await call({ ...page, afterId: "bad" })).toBe(400);
    expect(
      await call({
        ...page,
        all: false,
        from: "2025-01-01T00:00:00.000Z",
        to: "2026-01-01T00:00:00.000Z",
      }),
    ).toBe(400);
    for (const key of ["PEOPLE_COUNT", "ANALYTICS"]) {
      vi.stubEnv(key, "off");
      try {
        expect(await call(page)).toBe(403);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  });
  it("filters both scans and reads by source, uses scan-local file keys and keeps paging", async () => {
    const { POST } = await import("@/app/api/admin/analytics/unique/route");
    const { getBackend } = await import("@/lib/storage/server");
    const { kstDay } = await import("@/lib/analytics/time");
    const original = (await getBackend().photos.getById(photoId))!;
    const call = (body: unknown) => POST(req(url, staff, "POST", body), noParams);
    expect((await call({ ...page, source: "other" })).status).toBe(400);
    const res = await call({ ...page, source: "booth" });
    const { entries, snapshot } = await res.json();
    expect(entries).toEqual([
      { id: photoId, day: kstDay(original.createdAt), key: expect.any(String) },
    ]);
    const key = entries[0].key;
    expect(key).not.toEqual(original.contentSha256);
    for (const value of [
      original.sessionId,
      original.objectPath,
      original.tokenHash,
      original.contentSha256!,
      token,
    ])
      expect(JSON.stringify(entries)).not.toContain(value);
    const again = await (await call({ ...page, source: "booth", snapshot })).json();
    expect(again.entries[0].key).toBe(key);
    const later = await (await call({ ...page, source: "booth", snapshot: snapshot - 1 })).json();
    expect(later.entries[0]?.key).not.toBe(key);
    expect(await (await call({ ...page, source: "mobile", snapshot })).json()).toEqual({
      snapshot,
      entries: [],
      next: photoId,
    });
    expect((await call({ all: true, id: photoId, source: "mobile", snapshot })).status).toBe(404);
    const read = await call({ all: true, id: photoId, source: "booth", snapshot });
    expect(read.headers.get("x-census-file")).toBe(key);
    expect(read.headers.get("cache-control")).toContain("no-store");
  });

  it("can match a legacy file on read and never requests bytes for a deleted photo", async () => {
    const { POST } = await import("@/app/api/admin/analytics/unique/route");
    const { getBackend } = await import("@/lib/storage/server");
    const backend = getBackend();
    const original = (await backend.photos.getById(photoId))!;
    const call = (body: unknown) => POST(req(url, staff, "POST", body), noParams);
    const { snapshot, entries } = await (await call({ ...page, source: "all" })).json();
    const get = vi.spyOn(backend.photos, "getById");
    const read = vi.spyOn(backend.objects, "get");
    try {
      get.mockResolvedValueOnce({ ...original, contentSha256: null });
      const legacy = await call({ all: true, id: photoId, snapshot, source: "all" });
      expect(legacy.headers.get("x-census-file")).toBe(entries[0].key);
      get.mockResolvedValueOnce({ ...original, moderationStatus: "DELETED" });
      expect((await call({ all: true, id: photoId, snapshot, source: "all" })).status).toBe(404);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      get.mockRestore();
      read.mockRestore();
    }
  });

  it("lists only ids and coverage with a stable cutoff and rechecks the range on reads", async () => {
    const { POST } = await import("@/app/api/admin/analytics/unique/route");
    const call = (body: unknown) => POST(req(url, staff, "POST", body), noParams);
    const res = await call(page);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const data = await res.json();
    expect(data).toEqual({
      ids: [photoId],
      unavailable: 0,
      next: photoId,
      snapshot: expect.any(Number),
    });
    const end = await call({ ...page, afterId: data.next, snapshot: data.snapshot });
    expect(await end.json()).toEqual({
      ids: [],
      unavailable: 0,
      next: null,
      snapshot: data.snapshot,
    });
    const earlier = {
      from: "2000-01-01T00:00:00.000Z",
      to: "2000-01-02T00:00:00.000Z",
    };
    expect((await (await call({ ...earlier, afterId: "" })).json()).ids).toEqual([]);
    expect((await call({ ...earlier, id: photoId })).status).toBe(404);
    expect((await call({ ...page, id: photoId, snapshot: 0 })).status).toBe(404);
  });
});

it("attributes backfilled counts to capture day but timestamps progress at write time", async () => {
  const { getBackend } = await import("@/lib/storage/server");
  const { getPeopleCount } = await import("@/lib/people/server");
  const { getAnalyticsStore } = await import("@/lib/analytics/server");
  const { isLate } = await import("@/lib/analytics/events");
  const { MOBILE_FRAME_ID } = await import("@/config/mobile");
  const { readFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const backend = getBackend();
  const photo = await backend.photos.getById(photoId);
  const data = await readFile("public/retouch/samples/glasses-man.jpg");
  const image = vi.spyOn(backend.objects, "get").mockResolvedValue(data);
  const start = Date.now();
  const createdAt = new Date(start - 22 * 86400000).toISOString();
  try {
    const counted = await getPeopleCount().countOne({
      ...photo!,
      createdAt,
      frameId: MOBILE_FRAME_ID,
      contentSha256: createHash("sha256").update(data).digest("hex"),
    });
    expect(counted?.people).toBe(1);
    const rows = await getAnalyticsStore().list(createdAt, new Date(start).toISOString(), 100);
    const result = rows.find((e) => e.type === "photo_people_counted" && e.photoId === photoId)!;
    expect(result.occurredAt).toBe(createdAt);
    expect(Date.parse(result.receivedAt)).toBeGreaterThanOrEqual(start);
    expect(isLate(result)).toBe(false);
  } finally {
    image.mockRestore();
  }
}, 30000);
