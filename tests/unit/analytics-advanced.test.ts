import { describe, expect, it } from "vitest";
import { serverEvent, type AnalyticsEvent } from "@/lib/analytics/events";
import { computeReport } from "@/lib/analytics/report";
import { buildSessions } from "@/lib/analytics/metrics";
import {
  dayProfile,
  engagement,
  stepTimes,
  throughput,
  wallConversion,
} from "@/lib/analytics/advanced";
import { compareCounts, compareRates, rate } from "@/lib/analytics/stats";
import { changePhrase, headline, healthLines } from "@/lib/analytics/summary";
import type { EventType } from "@/lib/analytics/taxonomy";
import type { Facts, PhotoFact } from "@/lib/analytics/model";

// 2026-12-05 is a Saturday: open 18:00–21:00 KST = 09:00–12:00 UTC.
const NOW = "2026-12-05T13:00:00.000Z"; // 22:00 KST, the day's hours are over
const RANGE = { from: "2026-12-04T15:00:00.000Z", to: "2026-12-05T15:00:00.000Z" };
let n = 0;
const ev = (
  type: EventType,
  at: string,
  o: { session?: string; photoId?: string; meta?: Record<string, unknown>; booth?: boolean } = {},
): AnalyticsEvent => {
  const e = serverEvent({
    id: `e${++n}`,
    type,
    at: new Date(at),
    kioskId: "k1",
    session: o.session ?? null,
    photoId: o.photoId ?? null,
    meta: o.meta ?? {},
  });
  return o.booth ? { ...e, source: "booth", meta: (o.meta ?? {}) as AnalyticsEvent["meta"] } : e;
};
const photo = (id: string, createdAt: string, over: Partial<PhotoFact> = {}): PhotoFact => ({
  id,
  session: `s-${id}`,
  kioskId: "k1",
  frameId: "film4-cream",
  card: "film",
  source: "booth",
  createdAt,
  wallConsent: false,
  wallPublic: false,
  status: "NONE",
  ai: null,
  hasVideo: false,
  hashed: true,
  ...over,
});
const facts = (over: Partial<Facts> = {}): Facts => ({
  range: RANGE,
  generatedAt: NOW,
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
const at = (base: string, sec: number) => new Date(Date.parse(base) + sec * 1000).toISOString();

/** A booth session with known step times: pick 10 s, camera 5 s, shoot 45 s, select 20 s, finish 10 s. */
function session(s: string, start: string) {
  const o = (meta: Record<string, unknown> = {}) => ({ session: s, booth: true, meta });
  return [
    ev("session_started", at(start, 0), o({ lang: "ko" })),
    ev("frame_selected", at(start, 10), o({ card: "film", frame: "film4-cream" })),
    ev("capture_started", at(start, 15), o()),
    ev("capture_completed", at(start, 60), o({ shots: 4 })),
    ev("photo_selection_completed", at(start, 80), o({ look: "none", retouch: "off" })),
    ev("session_completed", at(start, 90), o()),
  ];
}

describe("throughput", () => {
  it("counts photos per operating hour on active days only and keeps outside-hours photos apart", () => {
    const photos = [
      ...Array.from({ length: 30 }, (_, i) =>
        photo(`p${i}`, at("2026-12-05T10:00:00.000Z", i * 60)),
      ),
      photo("late", "2026-12-05T13:30:00.000Z"), // 22:30 KST
    ];
    const f = facts({ photos });
    const t = throughput(f, buildSessions(f));
    expect(t.operatingMinutes).toBe(180);
    expect(t.boothInHours).toBe(30);
    expect(t.boothOutsideHours).toBe(1);
    expect(t.activeDays).toBe(1);
    expect(t.photosPerHour).toBeCloseTo(10, 5);
    expect(t.peakHour).toMatchObject({ day: "2026-12-05", hour: 19, photos: 30, kiosks: 1 });
  });

  it("gives no cycle, capacity or peak load below the cycle sample", () => {
    const events = Array.from({ length: 9 }, (_, i) =>
      session(`s${i}`, at("2026-12-05T10:00:00.000Z", i * 300)),
    ).flat();
    const f = facts({ events, photos: [photo("p", "2026-12-05T10:00:00.000Z")] });
    const t = throughput(f, buildSessions(f));
    expect(t.cycleMedianMs).toBeNull();
    expect(t.capacityPerKioskHour).toBeNull();
    expect(t.peakLoad).toBeNull();
  });

  it("estimates capacity from the median cycle once there are enough sessions", () => {
    const events = Array.from({ length: 10 }, (_, i) =>
      session(`s${i}`, at("2026-12-05T10:00:00.000Z", i * 300)),
    ).flat();
    const photos = Array.from({ length: 20 }, (_, i) =>
      photo(`p${i}`, at("2026-12-05T10:00:00.000Z", i * 120)),
    );
    const f = facts({ events, photos });
    const t = throughput(f, buildSessions(f));
    expect(t.cycleMedianMs).toBe(90_000);
    expect(t.capacityPerKioskHour).toBeCloseTo(40, 5);
    // 20 photos in the peak hour against 40 per kiosk-hour, one kiosk.
    expect(t.peakLoad).toBeCloseTo(0.5, 5);
  });

  it("has no rate at all with no photos (null, never 0)", () => {
    const f = facts();
    const t = throughput(f, buildSessions(f));
    expect(t.photosPerHour).toBeNull();
    expect(t.peakHour).toBeNull();
  });
});

describe("stepTimes", () => {
  it("splits a session into its steps and gives each a share of the whole", () => {
    const events = Array.from({ length: 3 }, (_, i) =>
      session(`s${i}`, at("2026-12-05T10:00:00.000Z", i * 300)),
    ).flat();
    const steps = stepTimes(buildSessions(facts({ events })));
    const med = Object.fromEntries(steps.map((s) => [s.id, s.dist.median]));
    expect(med).toEqual({
      pick: 10_000,
      camera: 5_000,
      shoot: 45_000,
      select: 20_000,
      finish: 10_000,
    });
    expect(steps.find((s) => s.id === "shoot")!.share).toBeCloseTo(0.5, 5);
  });

  it("drops a step longer than 30 minutes (an empty booth, not a slow guest)", () => {
    const s = "away";
    const start = "2026-12-05T10:00:00.000Z";
    const o = { session: s, booth: true };
    const events = [
      ev("session_started", start, { ...o, meta: { lang: "ko" } }),
      ev("frame_selected", at(start, 31 * 60), {
        ...o,
        meta: { card: "film", frame: "film4-cream" },
      }),
    ];
    const pick = stepTimes(buildSessions(facts({ events }))).find((x) => x.id === "pick")!;
    expect(pick.dist.n).toBe(0);
    expect(pick.share).toBeNull();
  });
});

describe("engagement", () => {
  it("measures opens, on-site opens, revisits and downloads for photos after server measurement began", () => {
    const t0 = "2026-12-05T10:00:00.000Z";
    const photos = [
      photo("old", "2026-12-05T09:00:00.000Z"), // before the first server event: not in the cohort
      photo("a", t0),
      photo("b", t0),
      photo("c", t0),
      photo("d", t0),
    ];
    const events = [
      ev("upload_refused", at(t0, -60), { meta: { reason: "session_closed" } }),
      ev("photo_page_opened", at(t0, 60), { photoId: "a" }), // on site
      ev("photo_page_opened", at(t0, 2 * 3600), { photoId: "a" }), // came back later
      ev("image_served", at(t0, 61), { photoId: "a", meta: { mode: "download" } }),
      ev("photo_page_opened", at(t0, 30 * 60), { photoId: "b" }), // later, once
      ev("photo_page_opened", at(t0, 60), { photoId: "old" }),
    ];
    const e = engagement(facts({ photos, events }));
    expect(e.cohort).toBe(4);
    expect(e.opened).toMatchObject({ numerator: 2, denominator: 4 });
    expect(e.openedOnSite).toMatchObject({ numerator: 1, denominator: 4 });
    expect(e.revisited).toMatchObject({ numerator: 1, denominator: 2 });
    expect(e.downloaded).toMatchObject({ numerator: 1, denominator: 2 });
    expect(e.timeToFirstOpen.median).toBe(((60 + 30 * 60) / 2) * 1000);
  });

  it("has no cohort and no rates without server measurement", () => {
    const e = engagement(facts({ photos: [photo("a", "2026-12-05T10:00:00.000Z")] }));
    expect(e.cohort).toBe(0);
    expect(e.opened.value).toBeNull();
    expect(e.measuredFrom).toBeNull();
  });
});

describe("dayProfile", () => {
  it("averages over days with photos, not over closed days", () => {
    const photos = [
      ...Array.from({ length: 6 }, (_, i) => photo(`a${i}`, "2026-12-04T10:00:00.000Z")), // Fri 19 h
      ...Array.from({ length: 2 }, (_, i) => photo(`b${i}`, "2026-12-05T11:00:00.000Z")), // Sat 20 h
    ];
    const p = dayProfile(facts({ photos }));
    expect(p.activeDays).toBe(2);
    expect(p.byHour[19]).toBe(3);
    expect(p.byHour[20]).toBe(1);
    expect(p.byWeekday[5]).toBe(6);
    expect(p.byWeekday[6]).toBe(2);
    expect(p.byWeekday[0]).toBeNull();
    expect(p.busiest).toEqual({ day: "2026-12-04", photos: 6 });
    expect(p.quietest).toEqual({ day: "2026-12-05", photos: 2 });
    expect(p.dailyVariation).toBeNull(); // fewer than 3 days
  });
});

describe("wallConversion", () => {
  it("relates each step to the one before and has no display rate without reporting screens", () => {
    const c = wallConversion({
      consented: 40,
      approved: 30,
      confirmedPhotos: null,
      approvedByAi: 12,
    });
    expect(c.approvalRate).toMatchObject({ numerator: 30, denominator: 40 });
    expect(c.displayRate).toBeNull();
    expect(c.aiShare).toMatchObject({ numerator: 12, denominator: 30 });
    const d = wallConversion({ consented: 40, approved: 30, confirmedPhotos: 27, approvedByAi: 0 });
    expect(d.displayRate).toMatchObject({ numerator: 27, denominator: 30 });
  });
});

describe("comparisons", () => {
  it("withholds a verdict on small samples", () => {
    const c = compareRates(rate(9, 10), rate(1, 10));
    expect(c.reason).toBe("small_sample");
    expect(c.significant).toBe(false);
  });

  it("finds a large rate difference significant and a small one not", () => {
    expect(compareRates(rate(90, 100), rate(50, 100)).significant).toBe(true);
    const close = compareRates(rate(52, 100), rate(50, 100));
    expect(close.reason).toBe("ok");
    expect(close.significant).toBe(false);
    expect(close.diff).toBeCloseTo(0.02, 5);
  });

  it("compares counts as rates over their exposure", () => {
    const up = compareCounts({ count: 200, exposure: 180 }, { count: 100, exposure: 180 });
    expect(up.diff).toBeCloseTo(1, 5);
    expect(up.significant).toBe(true);
    const same = compareCounts({ count: 100, exposure: 180 }, { count: 50, exposure: 90 });
    expect(same.diff).toBeCloseTo(0, 5);
    expect(same.significant).toBe(false);
    expect(compareCounts({ count: 5, exposure: 1 }, { count: 50, exposure: 1 }).reason).toBe(
      "small_sample",
    );
  });

  it("never calls a rise from nothing 'the same'", () => {
    const c = compareCounts({ count: 24, exposure: 180 }, { count: 0, exposure: 180 });
    expect(c.reason).toBe("no_data");
    expect(changePhrase(c, "count")).toBe("");
  });

  it("phrases a change in plain Korean and says nothing without data", () => {
    expect(changePhrase(null, "count")).toBe("");
    expect(
      changePhrase(
        compareCounts({ count: 200, exposure: 1 }, { count: 100, exposure: 1 }),
        "count",
      ),
    ).toContain("100% 많아요(우연으로 보기 어려운 차이)");
  });
});

describe("summary layer", () => {
  it("judges nothing on an empty period and writes no sentence with a missing number", () => {
    const r = computeReport(
      facts(),
      facts({ range: { from: "2026-12-03T15:00:00.000Z", to: RANGE.from } }),
    );
    const lines = healthLines(r);
    for (const id of ["flow", "review", "devices", "data"])
      expect(lines.find((l) => l.id === id)!.status).toBe("unknown");
    expect(lines.find((l) => l.id === "support")!.status).toBe("good");
    const text = headline(r)
      .map((s) => s.text)
      .join(" ");
    expect(text).not.toMatch(/NaN|undefined|null/);
    expect(headline(r).some((s) => s.id === "pace" || s.id === "cycle" || s.id === "opened")).toBe(
      false,
    );
  });

  it("puts an integrity problem first and marks delivery as needing a check", () => {
    const f = facts({
      photos: [photo("a", "2026-12-05T10:00:00.000Z")],
      events: [ev("integrity_error", "2026-12-05T10:01:00.000Z", { photoId: "a" })],
    });
    const r = computeReport(
      f,
      facts({ range: { from: "2026-12-03T15:00:00.000Z", to: RANGE.from } }),
    );
    expect(healthLines(r).find((l) => l.id === "delivery")!.status).toBe("bad");
    expect(headline(r)[0]!.id).toBe("critical");
  });

  it("writes the pace and the cycle once there is enough to say them", () => {
    const events = Array.from({ length: 12 }, (_, i) =>
      session(`s${i}`, at("2026-12-05T10:00:00.000Z", i * 300)),
    ).flat();
    const photos = Array.from({ length: 12 }, (_, i) =>
      photo(`p${i}`, at("2026-12-05T10:00:00.000Z", i * 300 + 90), { session: `s${i}` }),
    );
    const r = computeReport(
      facts({ events, photos }),
      facts({ range: { from: "2026-12-03T15:00:00.000Z", to: RANGE.from } }),
    );
    const ids = headline(r).map((s) => s.id);
    expect(ids).toContain("pace");
    expect(ids).toContain("cycle");
    expect(headline(r).find((s) => s.id === "cycle")!.text).toContain("1.5분");
  });
});
