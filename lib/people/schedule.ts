import { PEOPLE_CONFIG } from "@/config/people";

/**
 * 「촬영 인원」 schedule (2026-12-21, a user decision): the count runs at fixed hours, Korean time
 * (`PEOPLE_CONFIG.schedule`), and when staff press 「지금 분석」. Pure: times in, times out.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Schedule = { hours: readonly number[]; utcOffsetHours: number };

/** Every slot of the local day that `ms` falls in, and of the days either side, ascending. */
function slotsAround(ms: number, s: Schedule): number[] {
  const offset = s.utcOffsetHours * HOUR;
  const localMidnight = Math.floor((ms + offset) / DAY) * DAY - offset;
  const out: number[] = [];
  for (const day of [-1, 0, 1])
    for (const h of [...s.hours].sort((a, b) => a - b))
      out.push(localMidnight + day * DAY + h * HOUR);
  return out;
}

/** The latest scheduled time at or before `ms` (epoch ms). */
export function lastSlot(ms: number, s: Schedule = PEOPLE_CONFIG.schedule): number {
  return slotsAround(ms, s)
    .filter((t) => t <= ms)
    .at(-1)!;
}

/** The first scheduled time after `ms` (epoch ms). */
export function nextSlot(ms: number, s: Schedule = PEOPLE_CONFIG.schedule): number {
  return slotsAround(ms, s).find((t) => t > ms)!;
}

/** "12:00 · 22:00": the schedule as staff read it. */
export function scheduleLabel(s: Schedule = PEOPLE_CONFIG.schedule): string {
  return [...s.hours]
    .sort((a, b) => a - b)
    .map((h) => `${String(h).padStart(2, "0")}:00`)
    .join(" · ");
}

/** "오늘 22:00" / "내일 12:00" in the schedule's own time. */
export function slotLabel(slot: number, nowMs: number, s: Schedule = PEOPLE_CONFIG.schedule) {
  const offset = s.utcOffsetHours * HOUR;
  const day = (ms: number) => Math.floor((ms + offset) / DAY);
  const d = day(slot) - day(nowMs);
  const local = new Date(slot + offset);
  const hm = `${String(local.getUTCHours()).padStart(2, "0")}:${String(local.getUTCMinutes()).padStart(2, "0")}`;
  return `${d === 0 ? "오늘" : d === 1 ? "내일" : d === -1 ? "어제" : `${d}일 뒤`} ${hm}`;
}
