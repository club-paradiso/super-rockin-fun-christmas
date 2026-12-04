/**
 * 「오래된 사진 미디어월에서 내리기」 (D132, 2026-12-03, a user request: "일정 기간 지난 사진은
 * 미디어월에서 안보이게"). A staff setting inside the audited `wallLook`: a photo taken more
 * than `maxAgeDays` days ago is not on the media wall. 0 = off (the default: every eligible photo
 * may be shown, as before).
 *
 * Pure: no clock, no storage. The server applies it to the feed and to the image route
 * (`lib/wall/server.ts`), for both audiences, so a photo past the limit is never sent to a wall
 * and its image is refused. It only ever takes photos away from the wall: nothing here can make
 * a photo eligible, and the photo itself, its QR link and its moderation state are untouched.
 * Lower the number or turn it off and the photos come back at the next poll.
 *
 * Age is counted from the capture time (`createdAt`), not from approval: "찍은 지 N일".
 */

export const MAX_AGE_DAYS = { min: 0, max: 30, default: 0, step: 0.5 } as const;

export const DAY_MS = 86_400_000;

function onStep(v: number): boolean {
  const steps = v / MAX_AGE_DAYS.step;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
}

/** Strict check for the admin API: `{"days": number}`, in range, on its step, nothing else. */
export function maxAgeProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "wallMaxAge must be an object";
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r)) if (key !== "days") return `wallMaxAge.${key} is not a setting`;
  const d = r.days;
  if (
    typeof d !== "number" ||
    !Number.isFinite(d) ||
    d < MAX_AGE_DAYS.min ||
    d > MAX_AGE_DAYS.max ||
    !onStep(d)
  )
    return `wallMaxAge.days must be a number from ${MAX_AGE_DAYS.min} to ${MAX_AGE_DAYS.max} in steps of ${MAX_AGE_DAYS.step}`;
  return null;
}

/**
 * Anything stored → a usable number of days. Missing (a look saved before D132) is the default,
 * off. A stored value out of range is clamped, off its step is rounded to the step: never a
 * value the API would refuse.
 */
export function normalizeMaxAgeDays(raw: unknown): number {
  if (raw === null || raw === undefined || raw === "") return MAX_AGE_DAYS.default;
  const n = Number(raw);
  if (!Number.isFinite(n)) return MAX_AGE_DAYS.default;
  const clamped = Math.min(MAX_AGE_DAYS.max, Math.max(MAX_AGE_DAYS.min, n));
  return Math.round(clamped / MAX_AGE_DAYS.step) * MAX_AGE_DAYS.step;
}

/** The oldest capture time still on the wall, ms; null when the setting is off. */
export function maxAgeCutoffMs(maxAgeDays: number, nowMs: number): number | null {
  if (!(maxAgeDays > 0)) return null;
  return nowMs - maxAgeDays * DAY_MS;
}

/**
 * May a photo taken at `createdAt` be on the wall at `nowMs`? A capture time that cannot be
 * read is treated as too old while the setting is on: the rule only ever takes photos away.
 */
export function withinMaxAge(createdAt: string, maxAgeDays: number, nowMs: number): boolean {
  const cutoff = maxAgeCutoffMs(maxAgeDays, nowMs);
  if (cutoff === null) return true;
  const t = Date.parse(createdAt);
  return Number.isFinite(t) && t >= cutoff;
}

/** The photos still young enough for the wall, order kept. */
export function filterByMaxAge<T extends { createdAt: string }>(
  photos: readonly T[],
  maxAgeDays: number,
  nowMs: number,
): T[] {
  if (maxAgeCutoffMs(maxAgeDays, nowMs) === null) return [...photos];
  return photos.filter((p) => withinMaxAge(p.createdAt, maxAgeDays, nowMs));
}

/**
 * For /admin: how many wall photos are how old, in half-day steps (bucket i = taken between
 * i and i + 1 steps ago; the last bucket = everything older than `MAX_AGE_DAYS.max`). Only
 * counts reach the page, never ids or times, and the form can say "N장이 내려가요" for any value
 * before it is saved.
 */
export function ageBuckets(createdAts: readonly string[], nowMs: number): number[] {
  const stepMs = MAX_AGE_DAYS.step * DAY_MS;
  const last = Math.round(MAX_AGE_DAYS.max / MAX_AGE_DAYS.step);
  const buckets = new Array<number>(last + 1).fill(0);
  for (const c of createdAts) {
    const t = Date.parse(c);
    // Unreadable time: counted as oldest, as `withinMaxAge` treats it.
    const i = Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / stepMs)) : last;
    buckets[Math.min(i, last)]! += 1;
  }
  return buckets;
}

/** Photos `ageBuckets` puts at or past `maxAgeDays` (0 = off: none). Within one half day. */
export function countPastMaxAge(buckets: readonly number[], maxAgeDays: number): number {
  if (!(maxAgeDays > 0)) return 0;
  const from = Math.round(maxAgeDays / MAX_AGE_DAYS.step);
  return buckets.slice(from).reduce((a, b) => a + b, 0);
}
