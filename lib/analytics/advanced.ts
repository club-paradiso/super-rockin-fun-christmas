import { ANALYTICS_CONFIG } from "@/config/analytics";
import type { Facts } from "./model";
import { operatingMinutes, type SessionView } from "./metrics";
import { distribution, median, rate, type Distribution, type Rate } from "./stats";
import { kstDay, kstHour, kstWeekday, type Range } from "./time";

/**
 * PROJECT INSIGHT, second layer: the questions an organiser actually asks ("얼마나 바빴나",
 * "어디서 시간이 가나", "손님이 사진을 받아 갔나"), computed from the same Facts. Pure. Every
 * number here has a dictionary entry (lib/analytics/dictionary.ts); an estimate says so in its
 * name and its note, and nothing is filled in where the data is missing (null, never 0).
 */

const MAX_STEP_MS = 30 * 60_000;

// ── Throughput and capacity ───────────────────────────────────────────────────────────────

export interface Throughput {
  /** Operating minutes that have passed in the range (organiser's hours). */
  operatingMinutes: number;
  /** Operating days in the range with at least one booth photo. */
  activeDays: number;
  /** Booth photos taken inside / outside the opening hours. */
  boothInHours: number;
  boothOutsideHours: number;
  /** Booth photos per operating hour, over the operating hours of the active days only. */
  photosPerHour: number | null;
  /** The busiest clock hour (KST) by booth photos. */
  peakHour: { day: string; hour: number; photos: number; kiosks: number } | null;
  /** Median start → QR of completed sessions (event era). */
  cycleMedianMs: number | null;
  /** ESTIMATE: sessions one booth can finish per hour back to back = 60 min ÷ median cycle. */
  capacityPerKioskHour: number | null;
  /** ESTIMATE: peak hour's photos ÷ (capacity × kiosks that took photos that hour). */
  peakLoad: number | null;
  perKiosk: { kioskId: string; inHours: number; photosPerHour: number | null }[];
}

export function throughput(facts: Facts, sessions: SessionView[]): Throughput {
  const nowMs = Date.parse(facts.generatedAt);
  const range: Range = { from: new Date(facts.range.from), to: new Date(facts.range.to) };
  const op = operatingMinutes(range, nowMs);
  const booth = facts.photos.filter((p) => p.source === "booth");
  const inHours = booth.filter((p) => op.has(Math.floor(Date.parse(p.createdAt) / 60_000)));
  const activeDays = new Set(inHours.map((p) => kstDay(p.createdAt)));
  let activeMinutes = 0;
  for (const m of op) if (activeDays.has(kstDay(m * 60_000))) activeMinutes++;
  const perHour = (n: number) => (activeMinutes ? n / (activeMinutes / 60) : null);

  const hours = new Map<string, { photos: number; kiosks: Set<string> }>();
  for (const p of booth) {
    const key = `${kstDay(p.createdAt)} ${kstHour(p.createdAt)}`;
    const h = hours.get(key) ?? { photos: 0, kiosks: new Set<string>() };
    h.photos++;
    h.kiosks.add(p.kioskId ?? "none");
    hours.set(key, h);
  }
  const peak = [...hours.entries()].sort(
    (a, b) => b[1].photos - a[1].photos || a[0].localeCompare(b[0]),
  )[0];
  const cycles = sessions
    .filter((s) => s.completedAt && s.startedAt)
    .map((s) => Date.parse(s.completedAt!) - Date.parse(s.startedAt!))
    .filter((ms) => ms > 0 && ms <= 2 * 3_600_000);
  const cycle = cycles.length >= ANALYTICS_CONFIG.minCycleSample ? median(cycles) : null;
  const capacity = cycle ? 3_600_000 / cycle : null;
  const kiosks = new Map<string, number>();
  for (const p of inHours)
    kiosks.set(p.kioskId ?? "none", (kiosks.get(p.kioskId ?? "none") ?? 0) + 1);
  return {
    operatingMinutes: op.size,
    activeDays: activeDays.size,
    boothInHours: inHours.length,
    boothOutsideHours: booth.length - inHours.length,
    photosPerHour: perHour(inHours.length),
    peakHour: peak
      ? {
          day: peak[0].split(" ")[0]!,
          hour: Number(peak[0].split(" ")[1]),
          photos: peak[1].photos,
          kiosks: peak[1].kiosks.size,
        }
      : null,
    cycleMedianMs: cycle,
    capacityPerKioskHour: capacity,
    peakLoad: capacity && peak ? peak[1].photos / (capacity * peak[1].kiosks.size) : null,
    perKiosk: [...kiosks.entries()]
      .map(([kioskId, n]) => ({ kioskId, inHours: n, photosPerHour: perHour(n) }))
      .sort((a, b) => b.inHours - a.inHours),
  };
}

// ── Where the time goes ───────────────────────────────────────────────────────────────────

export const STEP_SEGMENTS = [
  { id: "pick", label: "틀 고르기", from: "startedAt", to: "frame" },
  { id: "camera", label: "카메라 준비", from: "frame", to: "captureStarted" },
  { id: "shoot", label: "촬영(4컷)", from: "captureStarted", to: "captureCompleted" },
  { id: "select", label: "사진 고르기", from: "captureCompleted", to: "selected" },
  { id: "finish", label: "미디어월 질문 · QR", from: "selected", to: "completedAt" },
] as const;

export interface StepTime {
  id: string;
  label: string;
  dist: Distribution;
  /** This step's median ÷ the sum of all steps' medians (null with no data). */
  share: number | null;
}

export function stepTimes(sessions: SessionView[]): StepTime[] {
  const at = (s: SessionView, k: string): string | null =>
    k === "startedAt"
      ? s.startedAt
      : k === "completedAt"
        ? s.completedAt
        : s.times[k as keyof SessionView["times"]];
  const rows = STEP_SEGMENTS.map((seg) => {
    const values: number[] = [];
    for (const s of sessions) {
      const a = at(s, seg.from);
      const b = at(s, seg.to);
      if (!a || !b) continue;
      const ms = Date.parse(b) - Date.parse(a);
      if (ms >= 0 && ms <= MAX_STEP_MS) values.push(ms);
    }
    return { id: seg.id, label: seg.label, dist: distribution(values) };
  });
  const total = rows.reduce((a, r) => a + (r.dist.median ?? 0), 0);
  return rows.map((r) => ({
    ...r,
    share: total > 0 && r.dist.median !== null ? r.dist.median / total : null,
  }));
}

// ── Did guests take their photo? ──────────────────────────────────────────────────────────

export interface Engagement {
  /** Booth photos created after server-side measurement began (the cohort). */
  cohort: number;
  opened: Rate;
  /** First page open within 10 minutes of the photo: scanned at the booth. */
  openedOnSite: Rate;
  /** Of opened photos, the share opened again an hour or more after the photo was taken. */
  revisited: Rate;
  /** Photo taken → first page open. */
  timeToFirstOpen: Distribution;
  /** Page opens per opened photo. */
  opensPerPhoto: Distribution;
  /** Of opened photos, the share whose file went out through the download link. */
  downloaded: Rate;
  measuredFrom: string | null;
}

export function engagement(facts: Facts): Engagement {
  const serverFrom = facts.events
    .filter((e) => e.source === "server")
    .reduce<string | null>((a, e) => (!a || e.occurredAt < a ? e.occurredAt : a), null);
  const cohort = serverFrom
    ? facts.photos.filter((p) => p.source === "booth" && p.createdAt >= serverFrom)
    : [];
  const created = new Map(cohort.map((p) => [p.id, Date.parse(p.createdAt)]));
  const opens = new Map<string, number[]>();
  const downloads = new Set<string>();
  for (const e of facts.events) {
    if (!e.photoId || !created.has(e.photoId)) continue;
    if (e.type === "photo_page_opened") {
      const list = opens.get(e.photoId) ?? [];
      list.push(Date.parse(e.occurredAt));
      opens.set(e.photoId, list);
    } else if (e.type === "image_served" && e.meta.mode === "download") downloads.add(e.photoId);
  }
  const first: number[] = [];
  let onSite = 0;
  let revisited = 0;
  const counts: number[] = [];
  for (const [id, list] of opens) {
    const t0 = created.get(id)!;
    const sorted = list.sort((a, b) => a - b);
    const delay = sorted[0]! - t0;
    if (delay >= 0) first.push(delay);
    if (delay >= 0 && delay <= 10 * 60_000) onSite++;
    if (sorted.some((t) => t - t0 >= 3_600_000)) revisited++;
    counts.push(sorted.length);
  }
  const openedN = opens.size;
  return {
    cohort: cohort.length,
    opened: rate(openedN, cohort.length),
    openedOnSite: rate(onSite, cohort.length),
    revisited: rate(revisited, openedN),
    timeToFirstOpen: distribution(first),
    opensPerPhoto: distribution(counts),
    downloaded: rate([...opens.keys()].filter((id) => downloads.has(id)).length, openedN),
    measuredFrom: serverFrom,
  };
}

// ── A usual day ───────────────────────────────────────────────────────────────────────────

export interface DayProfile {
  /** Days with at least one photo (the average is over these, not over closed days). */
  activeDays: number;
  /** Average photos in each KST hour on an active day. */
  byHour: number[];
  /** Average photos per active day, by weekday (0 = Sunday); null for a weekday with no active day. */
  byWeekday: (number | null)[];
  weekdayDays: number[];
  /** Photos on the busiest and quietest active day. */
  busiest: { day: string; photos: number } | null;
  quietest: { day: string; photos: number } | null;
  /** Coefficient of variation of daily photos (stddev ÷ mean): how uneven the days were. */
  dailyVariation: number | null;
}

export function dayProfile(facts: Facts): DayProfile {
  const perDay = new Map<string, number>();
  const byHour = Array(24).fill(0) as number[];
  for (const p of facts.photos) {
    perDay.set(kstDay(p.createdAt), (perDay.get(kstDay(p.createdAt)) ?? 0) + 1);
    byHour[kstHour(p.createdAt)]!++;
  }
  const days = [...perDay.entries()];
  const n = days.length;
  const wdTotal = Array(7).fill(0) as number[];
  const wdDays = Array(7).fill(0) as number[];
  for (const [day, photos] of days) {
    const wd = kstWeekday(`${day}T12:00:00+09:00`);
    wdTotal[wd]! += photos;
    wdDays[wd]!++;
  }
  const sorted = [...days].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const d = distribution(days.map(([, v]) => v));
  return {
    activeDays: n,
    byHour: byHour.map((v) => (n ? v / n : 0)),
    byWeekday: wdTotal.map((t, i) => (wdDays[i] ? t / wdDays[i]! : null)),
    weekdayDays: wdDays,
    busiest: sorted[0] ? { day: sorted[0][0], photos: sorted[0][1] } : null,
    quietest: sorted.length > 1 ? { day: sorted.at(-1)![0], photos: sorted.at(-1)![1] } : null,
    dailyVariation: n >= 3 && d.mean && d.stddev !== null ? d.stddev / d.mean : null,
  };
}

// ── Media wall conversion ─────────────────────────────────────────────────────────────────

export function wallConversion(w: {
  consented: number;
  approved: number;
  confirmedPhotos: number | null;
  approvedByAi: number;
}) {
  return {
    /** Approved at least once ÷ consented (a photo must have consent to be approved). */
    approvalRate: rate(Math.min(w.approved, w.consented), w.consented),
    /** Confirmed on an enrolled display ÷ approved; null when no display reports. */
    displayRate:
      w.confirmedPhotos === null ? null : rate(Math.min(w.confirmedPhotos, w.approved), w.approved),
    /** Share of approvals the AI made. */
    aiShare: rate(Math.min(w.approvedByAi, w.approved), w.approved),
  };
}

export type Advanced = {
  throughput: Throughput;
  steps: StepTime[];
  engagement: Engagement;
  profile: DayProfile;
  wallConversion: ReturnType<typeof wallConversion>;
};
