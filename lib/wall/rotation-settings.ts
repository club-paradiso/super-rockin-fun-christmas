/**
 * The media wall's priority rules as staff set them (/admin → 설정 → 「미디어월 송출 순서」), stored
 * in `settings.wallRotation` and sent to the wall with every feed. Pure: shared by the server (on
 * the way in and out of the database), the admin form and the wall itself.
 *
 * Every field has a range. Strict on the way in (`wallRotationProblem`: a typo is refused, never
 * silently a default); lenient on the way out (`normalizeWallRotation`: a damaged stored value
 * reads as the defaults, field by field, and says so in `problem` so staff see it).
 */
export interface WallRotation {
  /** Share of the wall for today's photos, percent (0–100). The rest goes to earlier days. */
  todayRatio: number;
  /** Below this many photos today, the missing share goes to earlier photos. */
  minTodayCount: number;
  /** A newly posted photo is put first until it has been up this many times. */
  newPhotoGuaranteedShows: number;
  /** A photo does not come back until this many others have gone up (relaxed when there are few). */
  noRepeatWindow: number;
  /** Earlier photos: a photo this many days older comes up half as often. */
  recencyHalfLifeDays: number;
  /** Review alerts (lib/notify): a photo still waiting for a person is announced again after this. */
  renotifyMinutes: number;
}

export const DEFAULT_WALL_ROTATION: WallRotation = {
  todayRatio: 70,
  minTodayCount: 15,
  newPhotoGuaranteedShows: 2,
  noRepeatWindow: 10,
  recencyHalfLifeDays: 3,
  renotifyMinutes: 5,
};

/** Allowed values. `step` 1 = whole numbers only. */
export const WALL_ROTATION_RANGES: Record<
  keyof WallRotation,
  { min: number; max: number; step: number }
> = {
  todayRatio: { min: 0, max: 100, step: 1 },
  minTodayCount: { min: 0, max: 500, step: 1 },
  newPhotoGuaranteedShows: { min: 0, max: 10, step: 1 },
  noRepeatWindow: { min: 0, max: 100, step: 1 },
  recencyHalfLifeDays: { min: 0.5, max: 30, step: 0.5 },
  renotifyMinutes: { min: 1, max: 120, step: 1 },
};

export const WALL_ROTATION_KEYS = Object.keys(DEFAULT_WALL_ROTATION) as (keyof WallRotation)[];

function fieldOk(key: keyof WallRotation, v: unknown): v is number {
  const r = WALL_ROTATION_RANGES[key];
  if (typeof v !== "number" || !Number.isFinite(v) || v < r.min || v > r.max) return false;
  const steps = (v - r.min) / r.step;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
}

/** Null when `raw` is a complete, valid setting; otherwise what is wrong (an API error message). */
export function wallRotationProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return "wallRotation must be an object";
  const value = raw as Record<string, unknown>;
  for (const key of Object.keys(value))
    if (!(WALL_ROTATION_KEYS as string[]).includes(key)) return `wallRotation.${key} is unknown`;
  for (const key of WALL_ROTATION_KEYS) {
    const r = WALL_ROTATION_RANGES[key];
    if (!fieldOk(key, value[key]))
      return `wallRotation.${key} must be a number from ${r.min} to ${r.max} in steps of ${r.step}`;
  }
  return null;
}

/**
 * The setting as stored, read leniently. Absent (a database from before the migration) = the
 * defaults, no problem. Present but damaged = each bad field at its default, with a problem code
 * staff are shown (never silently).
 */
export function normalizeWallRotation(raw: unknown): {
  value: WallRotation;
  problem: string | null;
} {
  if (raw === null || raw === undefined)
    return { value: { ...DEFAULT_WALL_ROTATION }, problem: null };
  if (typeof raw !== "object" || Array.isArray(raw))
    return { value: { ...DEFAULT_WALL_ROTATION }, problem: "stored_value_invalid" };
  const given = raw as Record<string, unknown>;
  const value = { ...DEFAULT_WALL_ROTATION };
  let bad = false;
  for (const key of WALL_ROTATION_KEYS) {
    if (!(key in given)) continue;
    if (fieldOk(key, given[key])) value[key] = given[key] as number;
    else bad = true;
  }
  return { value, problem: bad ? "stored_value_invalid" : null };
}
