import { INQUIRY_CONFIG } from "@/config/inquiry";

/** Calendar day, weekday and minutes after midnight of an instant in `timeZone`. */
export function zonedParts(at: Date, timeZone: string = INQUIRY_CONFIG.timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return {
    day: `${get("year")}-${get("month")}-${get("day")}`,
    weekday,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Whether staff are at the booth right now: an event day that is not a closed weekday, inside
 * the staffed hours. Outside it the page says "답변이 늦을 수 있어요"; nothing is switched off.
 */
export function staffedNow(at: Date, config: typeof INQUIRY_CONFIG = INQUIRY_CONFIG): boolean {
  const { day, weekday, minutes } = zonedParts(at, config.timeZone);
  if (day < config.event.start || day > config.event.end) return false;
  if (config.staffed.closedWeekdays.includes(weekday)) return false;
  return minutes >= toMinutes(config.staffed.start) && minutes < toMinutes(config.staffed.end);
}

/** The instant the event's last day ends in the event's time zone (Asia/Seoul is UTC+9, no DST). */
export function eventEnd(config: typeof INQUIRY_CONFIG = INQUIRY_CONFIG): Date {
  return new Date(`${config.event.end}T24:00:00+09:00`);
}

/**
 * Conversations last touched before this instant may be deleted now. The promise on the page is
 * "행사 종료 후 30일 내 삭제": nothing is deleted before the event has been over for
 * `retentionDaysAfterEvent` days, and from then on a conversation goes that many days after its
 * last message (a late question still gets its answer).
 */
export function purgeBefore(
  now: Date,
  config: typeof INQUIRY_CONFIG = INQUIRY_CONFIG,
): Date | null {
  const keepMs = config.retentionDaysAfterEvent * 86_400_000;
  if (now.getTime() < eventEnd(config).getTime() + keepMs) return null;
  return new Date(now.getTime() - keepMs);
}

/** Start and end (ISO) of one hour block of a Seoul calendar day, for photo candidates. */
export function slotWindow(day: string, hour: number | null): { since: string; before: string } {
  const from =
    hour === null ? `${day}T00:00:00+09:00` : `${day}T${String(hour).padStart(2, "0")}:00:00+09:00`;
  const start = new Date(from);
  const end = new Date(start.getTime() + (hour === null ? 24 : 1) * 3_600_000);
  return { since: start.toISOString(), before: end.toISOString() };
}

export const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
