import { describe, expect, it } from "vitest";
import { serverEvent, type AnalyticsEvent } from "@/lib/analytics/events";
import { people } from "@/lib/analytics/metrics";
import { computeReport } from "@/lib/analytics/report";
import type { Facts, PhotoFact } from "@/lib/analytics/model";
import { cleanMeta } from "@/lib/analytics/taxonomy";

const RANGE = { from: "2026-12-04T15:00:00.000Z", to: "2026-12-06T15:00:00.000Z" };
const photo = (id: string, at: string, over: Partial<PhotoFact> = {}): PhotoFact => ({
  id,
  session: "s",
  kioskId: "k1",
  frameId: "film4-cream",
  card: "film",
  source: "booth",
  createdAt: at,
  wallConsent: false,
  wallPublic: false,
  status: "NONE",
  ai: null,
  hasVideo: false,
  hashed: true,
  ...over,
});
const counted = (photoId: string, at: string, n: number): AnalyticsEvent =>
  serverEvent({
    id: `people:${photoId}`,
    type: "photo_people_counted",
    at: new Date(at),
    photoId,
    meta: { people: n, shots: 4, looked: 4, model: "yunet-2023mar" },
  });
const facts = (over: Partial<Facts>): Facts => ({
  range: RANGE,
  generatedAt: "2026-12-06T12:00:00.000Z",
  analyticsEnabled: true,
  storeName: "memory",
  photos: [],
  moderation: [],
  events: [],
  threads: [],
  kiosks: [],
  exposures: null,
  store: null,
  sources: { photos: "ok", audit: "ok", events: "ok", threads: "ok", kiosks: "ok" },
  ...over,
});

const D1 = "2026-12-05T10:00:00.000Z"; // 19:00 KST 12-05
const D2 = "2026-12-06T10:00:00.000Z"; // 19:00 KST 12-06

describe("analytics-people: people (D150)", () => {
  it("sums the counted photos, splits booth and phone, and reports what is not counted", () => {
    const f = facts({
      photos: [
        photo("a", D1),
        photo("b", D1),
        photo("c", D2, { source: "mobile", kioskId: null, card: null }),
        photo("d", D2),
      ],
      events: [counted("a", D1, 3), counted("b", D1, 0), counted("c", D2, 2)],
    });
    const p = people(f);
    expect(p.total).toBe(5);
    expect(p.booth).toBe(3);
    expect(p.mobile).toBe(2);
    expect(p.countedPhotos).toBe(3);
    expect(p.coverage.numerator).toBe(3);
    expect(p.coverage.denominator).toBe(4);
    expect(p.perPhoto).toBeCloseTo(5 / 3);
    expect(p.zeroPhotos).toBe(1);
    expect(p.histogram.find((h) => h.people === 3)!.photos).toBe(1);
    expect(p.histogram.find((h) => h.people === 0)!.photos).toBe(1);
    expect(p.days).toEqual([
      { day: "2026-12-05", photos: 2, countedPhotos: 2, people: 3 },
      { day: "2026-12-06", photos: 2, countedPhotos: 1, people: 2 },
    ]);
  });

  it("no count yet is unknown, never 0; unreadable events are unknown", () => {
    const none = people(facts({ photos: [photo("a", D1)] }));
    expect(none.total).toBeNull();
    expect(none.perPhoto).toBeNull();
    expect(none.days[0]!.people).toBeNull();
    const failed = people(
      facts({
        photos: [photo("a", D1)],
        events: [counted("a", D1, 2)],
        sources: { photos: "ok", audit: "ok", events: "failed", threads: "ok", kiosks: "ok" },
      }),
    );
    expect(failed.known).toBe(false);
    expect(failed.total).toBeNull();
  });

  it("a photo deleted before it was counted is out of the share and reported; a counted one stays", () => {
    const p = people(
      facts({
        photos: [
          photo("a", "2026-12-05T01:00:00.000Z"),
          photo("gone", "2026-12-05T02:00:00.000Z", { status: "DELETED" }),
          photo("kept", "2026-12-05T03:00:00.000Z", { status: "DELETED" }),
        ],
        events: [
          counted("a", "2026-12-05T01:00:00.000Z", 2),
          counted("kept", "2026-12-05T03:00:00.000Z", 3),
        ],
      }),
    );
    expect(p.lostPhotos).toBe(1);
    expect(p.photos).toBe(2);
    expect(p.coverage.numerator).toBe(2);
    expect(p.coverage.denominator).toBe(2);
    expect(p.total).toBe(5);
    expect(p.days.find((d) => d.day === "2026-12-05")?.photos).toBe(2);
  });

  it("keeps expired photos out of the queue and does not report incomplete sources as complete", () => {
    const f = facts({
      photos: [
        photo("gone", D1, { unavailableForCount: true }),
        photo("counted", D1, { unavailableForCount: true }),
      ],
      events: [counted("counted", D1, 3)],
    });
    expect(people(f)).toMatchObject({ photos: 1, pending: 0, lostPhotos: 1, total: 3 });
    for (const source of ["events", "photos"] as const) {
      expect(people({ ...f, sources: { ...f.sources, [source]: "truncated" } })).toMatchObject({
        known: false,
        total: null,
      });
    }
  });

  it("says what is still waiting, since when, and when the last count was stored", () => {
    const p = people(
      facts({
        photos: [
          photo("a", "2026-12-05T01:00:00.000Z"),
          photo("b", "2026-12-05T02:00:00.000Z"),
          photo("c", "2026-12-05T03:00:00.000Z"),
          photo("old", "2026-09-01T03:00:00.000Z"),
        ],
        events: [counted("a", "2026-12-05T01:00:00.000Z", 1)],
      }),
    );
    expect(p.pending).toBe(2);
    expect(p.oldestPendingAt).toBe("2026-12-05T02:00:00.000Z");
    expect(p.tooOld).toBe(1);
    expect(p.lastCountedAt).not.toBeNull();
  });

  it("the last bucket takes six and more", () => {
    const p = people(
      facts({
        photos: [photo("a", D1), photo("b", D1)],
        events: [counted("a", D1, 6), counted("b", D1, 9)],
      }),
    );
    expect(p.histogram.at(-1)).toEqual({ people: 6, orMore: true, photos: 2 });
  });

  it("is on the overview as 촬영 인원(추정), with how much was counted", () => {
    const r = computeReport(
      facts({ photos: [photo("a", D2), photo("b", D2)], events: [counted("a", D2, 4)] }),
      null,
    );
    const k = r.overview.find((x) => x.id === "people_total")!;
    expect(k.value).toBe(4);
    expect(k.note).toContain("1/2");
    expect(r.people.total).toBe(4);
  });

  it("the event keeps only its closed metadata: a number, never a box or a face", () => {
    expect(
      cleanMeta("photo_people_counted", {
        people: 3,
        shots: 4,
        looked: 4,
        model: "yunet-2023mar",
        boxes: [[1, 2, 3, 4]],
        faces: "x",
      }),
    ).toEqual({ people: 3, shots: 4, looked: 4, model: "yunet-2023mar" });
    expect(cleanMeta("photo_people_counted", { people: 2.5, shots: 0 })).toEqual({});
  });
});
