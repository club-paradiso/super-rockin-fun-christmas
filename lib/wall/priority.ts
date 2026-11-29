/**
 * Which photo the media wall shows next (D125, 2026-11-29, a user request): three tiers, staff
 * settings, a seeded random draw. Pure: no clock, no storage, no React. The hub runs it to build
 * the feed order (lib/wall/rotation.ts); the wall runs it itself where the server keeps no
 * exposure log (the cloud, `ordering: "newest"`, lib/wall/scheduler.ts).
 *
 *   1. New: a published photo shown fewer than `newPhotoShows` times goes next, fewest showings
 *      first, then the one published first.
 *   2. Today (Asia/Seoul calendar day of the photo): `todayRatio` % of the other picks. While
 *      fewer than `minTodayCount` photos are from today, today's share shrinks in proportion
 *      and the photos from earlier days fill the rest. Within today: never shown first, then the
 *      one shown longest ago (round robin, so every photo of the day gets its turns).
 *   3. Earlier days: the rest, a weighted draw in which a photo `halfLifeDays` older comes up
 *      half as often (0 = all equal). Never zero: an old photo still comes up.
 *
 * Across all tiers a photo among the last `noRepeatWindow` picks is not picked again. With fewer
 * photos than that the window shrinks to fit (all photos − 1), and if that still leaves nothing
 * it shrinks one step at a time until something can go up.
 *
 * What this function never decides: whether a photo may be shown. A hidden or deleted photo is
 * simply not in `photos` (the server never sends it, the scheduler drops it from the screen on
 * the next step), and no setting here can change that.
 */

/** Staff settings (stored inside the audited `wallLook`, changed in /admin → 설정). */
export interface WallPriority {
  /** Share of today's photos among the picks that are not new, in whole percent (0–100). */
  todayRatio: number;
  /** Below this many photos from today, today's share shrinks and earlier photos fill in. */
  minTodayCount: number;
  /** A newly published photo is shown at least this many times before the shares apply. */
  newPhotoShows: number;
  /** A photo among the last this many picks is not picked again. */
  noRepeatWindow: number;
  /** Earlier days' photos: one this many days older comes up half as often. 0 = all equal. */
  halfLifeDays: number;
}

export type WallPriorityField = keyof WallPriority;

/** Range and default of every setting. The defaults are the user's (D125). */
export const PRIORITY_LIMITS: Record<
  WallPriorityField,
  { min: number; max: number; default: number; step: number }
> = {
  todayRatio: { min: 0, max: 100, default: 70, step: 1 },
  minTodayCount: { min: 0, max: 500, default: 15, step: 1 },
  newPhotoShows: { min: 0, max: 10, default: 2, step: 1 },
  noRepeatWindow: { min: 0, max: 100, default: 10, step: 1 },
  halfLifeDays: { min: 0, max: 30, default: 3, step: 0.5 },
};

export const PRIORITY_FIELDS = Object.keys(PRIORITY_LIMITS) as WallPriorityField[];

export const DEFAULT_PRIORITY: WallPriority = Object.fromEntries(
  PRIORITY_FIELDS.map((f) => [f, PRIORITY_LIMITS[f].default]),
) as unknown as WallPriority;

function fieldOk(field: WallPriorityField, v: unknown): v is number {
  const r = PRIORITY_LIMITS[field];
  if (typeof v !== "number" || !Number.isFinite(v) || v < r.min || v > r.max) return false;
  const steps = v / r.step;
  return Math.abs(steps - Math.round(steps)) < 1e-9;
}

/** Strict check for the admin API: every field present, a number in range, on its step. */
export function priorityProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return "wallPriority must be an object";
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r))
    if (!(PRIORITY_FIELDS as string[]).includes(key)) return `wallPriority.${key} is not a setting`;
  for (const f of PRIORITY_FIELDS) {
    const l = PRIORITY_LIMITS[f];
    if (!fieldOk(f, r[f]))
      return `wallPriority.${f} must be a number from ${l.min} to ${l.max} in steps of ${l.step}`;
  }
  return null;
}

export interface ResolvedPriority {
  value: WallPriority;
  /**
   * Fields that were stored but could not be read. Each fell back to `lastGood` when there is
   * one, else to its default. Empty when everything stored was usable (or nothing was stored:
   * a look saved before D125 simply uses the defaults, which is not a fault).
   */
  problems: WallPriorityField[];
  /** Where the value came from: what was stored, the last good value, or the defaults. */
  source: "saved" | "last-good" | "default";
}

/**
 * Anything stored (or sent to the wall) → settings the picker can use, field by field. A field
 * that cannot be read takes the last value that worked, else the default, and is reported:
 * never silently.
 */
export function resolvePriority(raw: unknown, lastGood?: WallPriority | null): ResolvedPriority {
  if (raw === undefined || raw === null)
    return lastGood
      ? { value: { ...lastGood }, problems: [], source: "last-good" }
      : { value: { ...DEFAULT_PRIORITY }, problems: [], source: "default" };
  const r = (typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const value = {} as WallPriority;
  const problems: WallPriorityField[] = [];
  for (const f of PRIORITY_FIELDS) {
    if (fieldOk(f, r[f])) value[f] = r[f];
    else {
      problems.push(f);
      value[f] = lastGood?.[f] ?? PRIORITY_LIMITS[f].default;
    }
  }
  const source = !problems.length ? "saved" : lastGood ? "last-good" : "default";
  return { value, problems, source };
}

// ── time ────────────────────────────────────────────────────────────────────────────────────

const SEOUL_OFFSET_MS = 9 * 3_600_000;
export const DAY_MS = 86_400_000;

/**
 * The Asia/Seoul calendar day of an instant, as a day number. Korea has had no daylight saving
 * since 1988, so the day always turns at 00:00 +09:00: a photo is "today" until midnight and
 * "earlier" from the first second after it.
 */
export function seoulDay(ms: number): number {
  return Math.floor((ms + SEOUL_OFFSET_MS) / DAY_MS);
}

// ── random ──────────────────────────────────────────────────────────────────────────────────

/** A small seeded generator (mulberry32). `state()` lets a caller keep it in pure state. */
export function seededRandom(seed: number): { next: () => number; state: () => number } {
  let a = seed >>> 0;
  return {
    next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    state: () => a,
  };
}

/** A seed from numbers (FNV-1a over their decimal text). Same numbers, same seed. */
export function seedFrom(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const ch of parts.join("|")) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

// ── the pick ────────────────────────────────────────────────────────────────────────────────

export interface PriorityPhoto {
  id: string;
  /** Capture time, ms. Decides "today" and the earlier photos' weight. */
  createdAt: number;
  /** When it became showable, ms, if known (the wall's own memory). Defaults to `createdAt`. */
  publishedAt?: number;
}

/** Read-only lookup by photo id (a `Map` is one; the hub passes a view of its exposure log). */
export interface Lookup {
  get(id: string): number | undefined;
}

export interface PriorityHistory {
  /** Ids picked so far, oldest first (only the last `noRepeatWindow` matter). */
  recent: readonly string[];
  /** Showings so far. */
  shown: Lookup;
  /** When each was last shown, ms. */
  lastShownAt: Lookup;
}

export type PriorityTier = "new" | "today" | "past";

export interface PickInput {
  /** Every photo the wall may show right now. */
  photos: readonly PriorityPhoto[];
  nowMs: number;
  settings: WallPriority;
  history: PriorityHistory;
  /** Returns [0, 1). Seeded in tests and on the hub, so a run can be replayed. */
  random: () => number;
  /** Photos that cannot go up this moment (on screen, resting, image not loaded). */
  unavailable?: ReadonlySet<string>;
  /**
   * A photo counts as new only within this long of being published. Absent = no limit (the
   * hub, whose exposure log survives restarts). The wall's own memory starts again with every
   * page load, so there it is bounded.
   */
  newWindowMs?: number;
}

export interface Pick {
  id: string;
  tier: PriorityTier;
  /** The no-repeat window had to shrink to leave something to pick. */
  relaxed: boolean;
}

/** Today's share of the picks that are not new, after the `minTodayCount` shortfall rule. */
export function todayShare(settings: WallPriority, todayCount: number): number {
  const ratio = settings.todayRatio / 100;
  if (settings.minTodayCount <= 0 || todayCount >= settings.minTodayCount) return ratio;
  return (ratio * todayCount) / settings.minTodayCount;
}

/** An earlier photo's weight: 1, halved every `halfLifeDays` of age. Never 0. */
export function pastWeight(createdAt: number, nowMs: number, halfLifeDays: number): number {
  if (!halfLifeDays || halfLifeDays <= 0 || !Number.isFinite(createdAt)) return 1;
  const halves = Math.min(60, Math.max(0, nowMs - createdAt) / (halfLifeDays * DAY_MS));
  return 2 ** -halves;
}

export function pickNextPhoto(input: PickInput): Pick | null {
  return priorityOrder(input, 1)[0] ?? null;
}

/**
 * The next `length` picks, as if each went up in turn at `nowMs`: the feed order the hub sends
 * (the wall takes the first one it can use), or with `length` 1 the wall's own next photo. No id
 * appears twice. Each tier is sorted once, so a long order over thousands of photos stays cheap.
 */
export function priorityOrder(input: PickInput, length: number): Pick[] {
  const { photos, nowMs, settings, history, random } = input;
  const unavailable = input.unavailable ?? new Set<string>();
  if (!photos.length || length <= 0) return [];
  const today = seoulDay(nowMs);
  const isToday = (p: PriorityPhoto) => seoulDay(p.createdAt) === today;
  const shown = (id: string) => history.shown.get(id) ?? 0;
  const published = (p: PriorityPhoto) => p.publishedAt ?? p.createdAt;

  // Each photo's sort keys are read once (the hub's lookups parse times), then compared.
  interface Keyed {
    p: PriorityPhoto;
    shown: number;
    /** New: when published. Today: when last shown (−∞ = never). */
    at: number;
  }
  const fresh: Keyed[] = [];
  const todays: Keyed[] = [];
  const earlier: PriorityPhoto[] = [];
  let todayCount = 0;
  for (const p of photos) {
    const t = isToday(p);
    if (t) todayCount++;
    if (unavailable.has(p.id)) continue;
    const n = shown(p.id);
    if (
      n < settings.newPhotoShows &&
      (input.newWindowMs === undefined || nowMs - published(p) <= input.newWindowMs)
    )
      fresh.push({ p, shown: n, at: published(p) });
    else if (t) todays.push({ p, shown: n, at: history.lastShownAt.get(p.id) ?? -Infinity });
    else earlier.push(p);
  }
  // Only the front of each list can ever be picked: at most `length` picks are taken and at
  // most the window is held back, so the first free photo is always among the first
  // `length + window + 1`. Keep just those (one comparison for most photos), not a full sort.
  const keep = Math.min(photos.length, length + settings.noRepeatWindow + 1);
  // New: fewest showings, then published first. Today: never shown, then shown longest ago.
  const byKeys = (a: Keyed, b: Keyed, first: "shown" | "at") =>
    (first === "shown" ? a.shown - b.shown || a.at - b.at : a.at - b.at || a.shown - b.shown) ||
    a.p.createdAt - b.p.createdAt ||
    cmp(a.p.id, b.p.id);
  const freshFront = smallest(fresh, keep, (a, b) => byKeys(a, b, "shown")).map((k) => k.p);
  const todaysFront = smallest(todays, keep, (a, b) => byKeys(a, b, "at")).map((k) => k.p);
  // Earlier: a weighted draw over a stable order (the same seed gives the same photo however
  // the list arrived). Cumulative weights for a binary search.
  earlier.sort((a, b) => a.createdAt - b.createdAt || cmp(a.id, b.id));
  const cumulative: number[] = [];
  let total = 0;
  for (const p of earlier) {
    total += pastWeight(p.createdAt, nowMs, settings.halfLifeDays);
    cumulative.push(total);
  }

  // The window can never cover every photo: with N photos at most N − 1 are held back.
  const full = Math.min(settings.noRepeatWindow, Math.max(0, photos.length - 1));
  const recent = [...history.recent];
  const taken = new Set<string>();
  const share = todayShare(settings, todayCount);
  const picks: Pick[] = [];

  const firstFree = (list: PriorityPhoto[], held: ReadonlySet<string>) =>
    list.find((p) => !taken.has(p.id) && !held.has(p.id));
  const drawEarlier = (held: ReadonlySet<string>) => {
    if (!earlier.length) return undefined;
    // Rejection first (cheap while few are held back), then the exact draw over what is free.
    for (let tries = 0; tries < 24; tries++) {
      const p = earlier[searchCumulative(cumulative, random() * total)]!;
      if (!taken.has(p.id) && !held.has(p.id)) return p;
    }
    const free = earlier.filter((p) => !taken.has(p.id) && !held.has(p.id));
    if (!free.length) return undefined;
    const weights = free.map((p) => pastWeight(p.createdAt, nowMs, settings.halfLifeDays));
    let r = random() * weights.reduce((s, w) => s + w, 0);
    for (let i = 0; i < free.length; i++) {
      r -= weights[i]!;
      if (r < 0) return free[i]!;
    }
    return free[free.length - 1]!;
  };

  while (picks.length < length) {
    // One draw per pick, before the window is applied: a shrinking window changes which photo
    // comes up, never the share.
    const draw = random();
    let pick: Pick | null = null;
    for (let k = full; k >= 0 && !pick; k--) {
      const held = new Set(k > 0 ? recent.slice(-k) : []);
      const relaxed = k < full;
      const n = firstFree(freshFront, held);
      if (n) {
        pick = { id: n.id, tier: "new", relaxed };
        break;
      }
      const t = firstFree(todaysFront, held);
      const wantToday = draw < share;
      if (t && (wantToday || !earlier.length)) {
        pick = { id: t.id, tier: "today", relaxed };
        break;
      }
      const e = drawEarlier(held);
      if (e) pick = { id: e.id, tier: "past", relaxed };
      else if (t) pick = { id: t.id, tier: "today", relaxed };
    }
    if (!pick) break;
    picks.push(pick);
    taken.add(pick.id);
    recent.push(pick.id);
  }
  return picks;
}

/**
 * The `m` smallest items by `compare`, in order. Same result as `sort().slice(0, m)` (the
 * comparator is a total order), at one comparison per item that does not make the cut.
 */
function smallest<T>(items: readonly T[], m: number, compare: (a: T, b: T) => number): T[] {
  if (m >= items.length) return [...items].sort(compare);
  const out: T[] = [];
  for (const item of items) {
    if (out.length === m && compare(item, out[m - 1]!) >= 0) continue;
    let lo = 0;
    let hi = out.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare(out[mid]!, item) <= 0) lo = mid + 1;
      else hi = mid;
    }
    out.splice(lo, 0, item);
    if (out.length > m) out.pop();
  }
  return out;
}

/** First index whose cumulative weight is above `x`. */
function searchCumulative(cumulative: number[], x: number) {
  let lo = 0;
  let hi = cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid]! > x) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
