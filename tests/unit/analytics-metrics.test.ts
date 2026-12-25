import { describe, expect, it } from "vitest";
import { serverEvent, type AnalyticsEvent } from "@/lib/analytics/events";
import { captureReport } from "@/lib/analytics/captures";
import { computeReport } from "@/lib/analytics/report";
import { buildSessions, funnel, operatingMinutes } from "@/lib/analytics/metrics";
import { parseQuery, runQuery } from "@/lib/analytics/explorer";
import { csvCell, explorerCsv, reportCsv, reportJson } from "@/lib/analytics/export";
import { insights } from "@/lib/analytics/insights";
import { transitionEvents, type BoothSnap } from "@/lib/analytics/booth-events";
import type { EventType } from "@/lib/analytics/taxonomy";
import type { Facts, PhotoFact } from "@/lib/analytics/model";

const NOW = "2026-12-06T12:30:00.000Z"; // 21:30 KST
const RANGE = { from: "2026-12-05T15:00:00.000Z", to: "2026-12-06T15:00:00.000Z" };
let n = 0;
const booth = (
  type: EventType,
  session: string,
  at: string,
  meta: AnalyticsEvent["meta"] = {},
): AnalyticsEvent => ({
  ...serverEvent({
    id: `e${++n}`,
    type,
    at: new Date(at),
    kioskId: "k1",
    session,
    meta: meta as Record<string, unknown>,
  }),
  source: "booth",
  meta,
});
const photo = (id: string, session: string, over: Partial<PhotoFact> = {}): PhotoFact => ({
  id,
  session,
  kioskId: "k1",
  frameId: "film4-cream",
  card: "film",
  source: "booth",
  createdAt: "2026-12-06T10:05:00.000Z",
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

function fullSession(s: string, startAt: string) {
  const t = Date.parse(startAt);
  const at = (sec: number) => new Date(t + sec * 1000).toISOString();
  return [
    booth("session_started", s, at(0), { lang: "ko" }),
    booth("frame_selected", s, at(10), { card: "film", frame: "film4-cream", isDefaultCard: true }),
    booth("capture_started", s, at(15)),
    booth("capture_completed", s, at(60), { shots: 4 }),
    booth("photo_selection_completed", s, at(80), {
      look: "none",
      retouch: "off",
      consentAsked: true,
    }),
    booth("session_completed", s, at(90)),
  ];
}

describe("sessions and funnel", () => {
  it("a lost middle event does not make a session skip a step; funnel is monotone", () => {
    const ev = fullSession("A", "2026-12-06T10:00:00Z").filter(
      (e) => e.type !== "capture_completed",
    );
    ev.push(booth("session_started", "B", "2026-12-06T10:10:00Z", { lang: "en" }));
    ev.push(booth("session_cancelled", "B", "2026-12-06T10:11:00Z", { phase: "pick" }));
    const f = facts({ events: ev, photos: [photo("p1", "A")] });
    const sessions = buildSessions(f);
    expect(sessions.find((s) => s.session === "A")!.captureCompleted).toBe(true);
    const steps = funnel(sessions, f);
    for (let i = 1; i < steps.length; i++)
      expect(steps[i]!.sessions).toBeLessThanOrEqual(steps[i - 1]!.sessions);
    expect(steps[0]!.sessions).toBe(2);
    expect(steps.find((s) => s.id === "stored")!.sessions).toBe(1);
  });
  it("active sessions are not counted as drop-offs; silent ones become inferred abandonment", () => {
    const f = facts({
      events: [
        booth("session_started", "live", "2026-12-06T12:25:00Z", { lang: "ko" }),
        booth("session_started", "gone", "2026-12-06T11:00:00Z", { lang: "ko" }),
      ],
    });
    const s = buildSessions(f);
    expect(s.find((x) => x.session === "live")!.outcome).toBe("active");
    expect(s.find((x) => x.session === "gone")!.outcome).toBe("inferred_abandoned");
    expect(funnel(s, f)[0]!.sessions).toBe(1);
  });
});

describe("report", () => {
  it("with no events, behaviour KPIs are 'not computable', not zero; photo KPIs still work", () => {
    const r = computeReport(
      facts({ photos: [photo("p1", "A"), photo("p2", "B", { source: "mobile", card: null })] }),
      null,
    );
    const k = new Map(r.overview.map((x) => [x.id, x]));
    expect(k.get("sessions_started")!.value).toBeNull();
    expect(k.get("photos_stored")!.value).toBe(2);
    expect(k.get("wall_consent_rate")!.value).toBeNull(); // nobody answered
    expect(k.get("wall_confirmed")!.value).toBeNull(); // no reporting wall
  });
  it("consent, approval and confirmed display are separate numbers", () => {
    const p = [
      photo("p1", "A", { wallConsent: true, status: "APPROVED" }),
      photo("p2", "B", { wallConsent: true, status: "PENDING" }),
    ];
    const moderation = [
      {
        photoId: "p1",
        at: "2026-12-06T10:06:00Z",
        action: "guest_consent_yes",
        toState: "PENDING",
        actorType: "kiosk",
      },
      {
        photoId: "p2",
        at: "2026-12-06T10:06:00Z",
        action: "guest_consent_yes",
        toState: "PENDING",
        actorType: "kiosk",
      },
      {
        photoId: "p1",
        at: "2026-12-06T10:07:00Z",
        action: "ai_approve",
        toState: "APPROVED",
        actorType: "ai",
      },
    ];
    const events = [
      serverEvent({
        id: "w1",
        type: "wall_display_confirmed",
        at: new Date("2026-12-06T10:08:00Z"),
        photoId: "p1",
      }),
    ];
    const r = computeReport(facts({ photos: p, moderation, events }), null);
    expect(r.wall.consented).toBe(2);
    expect(r.wall.approved).toBe(1);
    expect(r.wall.approvedByAi).toBe(1);
    expect(r.wall.pendingNow).toBe(1);
    expect(r.wall.confirmedPhotos).toBe(1);
    expect(r.wall.approvalToFirstShow.median).toBe(60_000);
  });
  it("integrity problems raise a critical anomaly at the first occurrence", () => {
    const events = [
      serverEvent({
        id: "i1",
        type: "integrity_error",
        at: new Date("2026-12-06T10:00:00Z"),
        photoId: "p1",
        meta: { kind: "guest_image_mismatch" },
      }),
    ];
    const r = computeReport(facts({ events }), null);
    expect(r.delivery.integrityErrors).toBe(1);
    expect(r.anomalies.some((a) => a.severity === "critical")).toBe(true);
    expect(insights(r)[0]!.severity).toBe("critical");
  });
  it("uptime counts operating minutes with a heartbeat only; Sunday is closed", () => {
    const sunday = operatingMinutes(
      { from: new Date(RANGE.from), to: new Date(RANGE.to) },
      Date.parse(NOW),
    );
    expect(sunday.size).toBe(0);
    const sat = { from: "2026-12-04T15:00:00.000Z", to: "2026-12-05T15:00:00.000Z" };
    expect(
      operatingMinutes({ from: new Date(sat.from), to: new Date(sat.to) }, Date.parse(NOW)).size,
    ).toBe(180);
    // 90 beats, one per minute from 18:00 KST (09:00 UTC) on Saturday.
    const events = Array.from({ length: 90 }, (_, i) =>
      serverEvent({
        id: `hb${i}`,
        type: "kiosk_heartbeat",
        at: new Date(Date.parse("2026-12-05T09:00:00Z") + i * 60_000),
        kioskId: "k1",
        meta: { queueDepth: i === 5 ? 3 : 0, camera: "ok" },
      }),
    );
    const r = computeReport(facts({ range: sat, events }), null);
    expect(r.system.uptime[0]!.uptime.numerator).toBe(90);
    expect(r.system.uptime[0]!.uptime.denominator).toBe(180);
    expect(r.system.uptime[0]!.maxQueueDepth).toBe(3);
  });
  it("comparison period values are attached", () => {
    const r = computeReport(facts({ photos: [photo("p1", "A")] }), facts({ photos: [] }));
    expect(r.overview.find((k) => k.id === "photos_stored")!.previous).toBe(0);
  });
});

describe("explorer", () => {
  it("refuses anything outside the allowlist", () => {
    expect(parseQuery({ dataset: "photos; drop table", dim: "day" })).toHaveProperty("error");
    expect(parseQuery({ dataset: "photos", dim: "objectPath" })).toHaveProperty("error");
    expect(parseQuery({ dataset: "photos", dim: "day", metric: "sum(id)" })).toHaveProperty(
      "error",
    );
    expect(parseQuery({ dataset: "photos", dim: "day", dim2: "day" })).toHaveProperty("error");
  });
  it("groups and flags small cells", () => {
    const q = parseQuery({ dataset: "photos", dim: "card", metric: "consent_rate" });
    if ("error" in q) throw new Error(q.error);
    const r = runQuery(
      facts({ photos: [photo("p1", "A", { wallConsent: true }), photo("p2", "B")] }),
      q,
    );
    expect(r.cells).toHaveLength(1);
    expect(r.cells[0]!.value).toBe(0.5);
    expect(r.cells[0]!.small).toBe(true);
  });
});

describe("export", () => {
  it("neutralises spreadsheet formulas and quotes", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("@x")).toBe("'@x");
    expect(csvCell(-3)).toBe("-3");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
  });
  it("suppresses small cells and keeps a BOM", () => {
    const csv = explorerCsv(["card"], "count", [{ keys: ["film"], n: 2, value: 2, small: true }]);
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv).toContain("<5");
    expect(csv).not.toMatch(/film,2,2/);
  });
  it("exports only file aggregates and refuses to extrapolate a truncated source", () => {
    const contentSha256 = "ab".repeat(32);
    const f = facts({
      captures: captureReport([
        { source: "booth", contentSha256 },
        { source: "mobile", contentSha256 },
      ]),
    });
    const report = computeReport(f, null);
    expect(report.captures!.all.files).toBe(1);
    expect(reportJson(report).captures!.all.files).toBe("<5");
    expect(reportCsv(report)).toContain("전체 · 중복 저장,<5");
    expect(reportCsv(report) + JSON.stringify(reportJson(report))).not.toContain(contentSha256);
    for (const photos of ["truncated", "failed"] as const) {
      const partial = computeReport({ ...f, sources: { ...f.sources, photos } }, null);
      expect(partial.captures).toBeNull();
      expect(reportCsv(partial)).toContain("사진 기록 누락 또는 조회 한도 초과");
    }
  });
  it("report exports carry no photo id, session key or kiosk uuid", () => {
    const f = facts({
      events: fullSession("SESSIONHASH", "2026-12-06T10:00:00Z"),
      photos: [photo("PHOTOID123", "SESSIONHASH")],
      kiosks: [
        {
          id: "KIOSK-UUID",
          label: "1번",
          revoked: false,
          heartbeatAt: NOW,
          queueDepth: 0,
          cameraState: "ok",
        },
      ],
    });
    const r = computeReport(f, null);
    const out = reportCsv(r) + JSON.stringify(reportJson(r));
    expect(out).not.toContain("PHOTOID123");
    expect(out).not.toContain("SESSIONHASH");
    expect(JSON.stringify(reportJson(r).system.kiosksNow)).not.toContain("KIOSK-UUID");
  });
});

describe("booth transitions", () => {
  const base: BoothSnap = {
    phase: "attract",
    sessionId: "",
    cardId: "film",
    frameId: "film4-cream",
    lookId: null,
    retouch: "off",
    lang: "ko",
    consentAsked: null,
    deliveryStatus: "idle",
    deliveryReason: null,
    cameraError: null,
    shotsTaken: 0,
  };
  it("a full journey yields each step once, and a finished session is not 'cancelled'", () => {
    const seen = new Set<EventType>();
    const path: Partial<BoothSnap>[] = [
      { phase: "pick", sessionId: "s1" },
      { phase: "options" },
      { phase: "camera" },
      { phase: "countdown" },
      { phase: "rest", shotsTaken: 1 },
      { phase: "countdown" },
      { phase: "select", shotsTaken: 4 },
      { phase: "consent", consentAsked: true, deliveryStatus: "uploading" },
      { phase: "delivery", deliveryStatus: "ready" },
      { phase: "attract", sessionId: "", deliveryStatus: "idle" },
    ];
    let prev = base;
    const types: string[] = [];
    for (const step of path) {
      const next = { ...prev, ...step };
      types.push(...transitionEvents(prev, next, seen, "user", "film").map((e) => e.type));
      prev = next;
    }
    expect(types).toEqual([
      "session_started",
      "frame_selected",
      "capture_started",
      "capture_completed",
      "photo_selection_completed",
      "session_completed",
    ]);
  });
  it("an idle reset mid-way is abandonment with its phase; a tap is a cancel", () => {
    const seen = new Set<EventType>();
    const pick = { ...base, phase: "pick", sessionId: "s2" };
    transitionEvents(base, pick, seen, "user", "film");
    const idle = transitionEvents(pick, { ...base }, seen, "idle", "film");
    expect(idle).toEqual([{ type: "session_abandoned", session: "s2", meta: { phase: "pick" } }]);
    transitionEvents(base, pick, seen, "user", "film");
    expect(transitionEvents(pick, { ...base }, seen, "user", "film")[0]!.type).toBe(
      "session_cancelled",
    );
  });
});
