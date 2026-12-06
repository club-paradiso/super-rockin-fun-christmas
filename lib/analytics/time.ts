import { ANALYTICS_CONFIG } from "@/config/analytics";

/**
 * Time for analytics. Stored instants are UTC ISO strings; everything staff read is Asia/Seoul.
 * Ranges are HALF-OPEN: [from, to). A KST day is [00:00 KST, next 00:00 KST). Because KST has
 * no daylight saving, a day is always 24 h and the offset is a constant (config/analytics.ts).
 */

const OFFSET_MS = ANALYTICS_CONFIG.utcOffsetMinutes * 60_000;
const DAY_MS = 86_400_000;

export interface Range {
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}

/** "YYYY-MM-DD" of the KST calendar day an instant falls on. */
export function kstDay(at: Date | string | number): string {
  return new Date(new Date(at).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** 0–23, the KST hour of an instant. */
export function kstHour(at: Date | string | number): number {
  return new Date(new Date(at).getTime() + OFFSET_MS).getUTCHours();
}

/** 0 = Sunday … 6 = Saturday, in KST. */
export function kstWeekday(at: Date | string | number): number {
  return new Date(new Date(at).getTime() + OFFSET_MS).getUTCDay();
}

/** The instant a KST calendar day begins. */
export function kstDayStart(day: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("bad day");
  return new Date(Date.parse(`${day}T00:00:00Z`) - OFFSET_MS);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Every KST day the range touches, in order. */
export function daysIn(range: Range): string[] {
  const out: string[] = [];
  if (range.to <= range.from) return out;
  let d = kstDay(range.from);
  const last = kstDay(range.to.getTime() - 1);
  while (d <= last) {
    out.push(d);
    d = addDays(d, 1);
  }
  return out;
}

export const PRESETS = ["today", "yesterday", "7d", "30d", "event", "custom"] as const;
export type Preset = (typeof PRESETS)[number];

export const PRESET_LABEL: Record<Preset, string> = {
  today: "오늘",
  yesterday: "어제",
  "7d": "최근 7일",
  "30d": "최근 30일",
  event: "전체 행사 기간",
  custom: "직접 지정",
};

export interface ResolvedRange extends Range {
  preset: Preset;
  /** The range ends after now: its last part has not happened yet (today so far). */
  partial: boolean;
  /** Human label, KST. */
  label: string;
}

/**
 * A preset (or custom KST days, both inclusive as calendar days) → a half-open range. Throws on
 * a malformed or too-long custom range; the caller turns that into a 400.
 */
export function resolveRange(
  preset: Preset,
  now: Date,
  custom?: { from?: string | null; to?: string | null },
): ResolvedRange {
  const today = kstDay(now);
  let fromDay: string;
  let toDayExclusive: string;
  switch (preset) {
    case "today":
      fromDay = today;
      toDayExclusive = addDays(today, 1);
      break;
    case "yesterday":
      fromDay = addDays(today, -1);
      toDayExclusive = today;
      break;
    case "7d":
      fromDay = addDays(today, -6);
      toDayExclusive = addDays(today, 1);
      break;
    case "30d":
      fromDay = addDays(today, -29);
      toDayExclusive = addDays(today, 1);
      break;
    case "event":
      fromDay = ANALYTICS_CONFIG.event.start;
      toDayExclusive = addDays(ANALYTICS_CONFIG.event.end, 1);
      break;
    case "custom": {
      const f = custom?.from ?? "";
      const t = custom?.to ?? "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f) || !/^\d{4}-\d{2}-\d{2}$/.test(t))
        throw new RangeError("custom range needs from and to as YYYY-MM-DD");
      if (Number.isNaN(Date.parse(f)) || Number.isNaN(Date.parse(t)) || t < f)
        throw new RangeError("custom range is not a valid span");
      fromDay = f;
      toDayExclusive = addDays(t, 1);
      break;
    }
  }
  const from = kstDayStart(fromDay);
  const to = kstDayStart(toDayExclusive);
  if ((to.getTime() - from.getTime()) / DAY_MS > ANALYTICS_CONFIG.maxRangeDays)
    throw new RangeError("range too long");
  const lastDay = addDays(toDayExclusive, -1);
  return {
    preset,
    from,
    to,
    partial: to.getTime() > now.getTime(),
    label: fromDay === lastDay ? fromDay : `${fromDay} ~ ${lastDay}`,
  };
}

/**
 * The comparison period: the same length right before. When the range is partial (today so
 * far), the comparison is cut to the same elapsed time, so "today until 19:40" is compared with
 * "yesterday until 19:40", never with all of yesterday.
 */
export function previousRange(range: ResolvedRange, now: Date): Range {
  const length = range.to.getTime() - range.from.getTime();
  const from = new Date(range.from.getTime() - length);
  const elapsed = range.partial ? Math.max(0, now.getTime() - range.from.getTime()) : length;
  return { from, to: new Date(from.getTime() + Math.min(elapsed, length)) };
}

export function inRange(at: string | Date, range: Range): boolean {
  const t = new Date(at).getTime();
  return t >= range.from.getTime() && t < range.to.getTime();
}

/** "MM.DD HH:mm" in KST, for tables. */
export function formatKst(at: string | Date | null): string {
  if (!at) return "—";
  const d = new Date(new Date(at).getTime() + OFFSET_MS).toISOString();
  return `${d.slice(5, 7)}.${d.slice(8, 10)} ${d.slice(11, 16)}`;
}
