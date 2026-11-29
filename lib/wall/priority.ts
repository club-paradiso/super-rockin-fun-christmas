import type { WallRotation } from "./rotation-settings";

/**
 * Which photo goes up next on the media wall: three tiers, as a pure function (a user decision,
 * 2026-11-29). No clock, no storage, no randomness of its own: the caller passes the time, the
 * wall's own record of what it put up, the staff settings and a seeded random source, so every
 * answer can be replayed in a test.
 *
 *   1. New: a photo that became postable within `newWindowMs` and has been up fewer than
 *      `newPhotoGuaranteedShows` times goes first (fewest shows, then the one posted first).
 *   2. Today (the event's own calendar day, `timeZone`, switching at midnight): about
 *      `todayRatio` % of the turns, least shown first. With fewer than `minTodayCount` photos
 *      today the share shrinks in proportion, and the rest goes to earlier photos.
 *   3. Earlier days: the remaining turns, drawn at random with a weight that halves every
 *      `recencyHalfLifeDays`, so recent days come up more often.
 *
 * A photo shown among the last `noRepeatWindow` turns does not come back; with too few photos
 * for that, the window shrinks to what the photos allow, and if nothing is left the photo that
 * has waited longest goes up (the wall is never left empty for a rule).
 *
 * Fail closed: only `photos` can ever be picked. The caller passes exactly the photos the server
 * says may be on the wall now (approved, consented, not hidden or deleted); there is no setting
 * that widens it.
 */
export interface PriorityPhoto {
  id: string;
  /** When it was taken (ISO). Decides its day and its age. */
  createdAt: string;
}

/** One turn on the wall: this photo went up at this time. */
export interface ShowRecord {
  id: string;
  at: number;
}

export interface PlanInput {
  /** The only photos that may be picked. */
  photos: readonly PriorityPhoto[];
  nowMs: number;
  settings: WallRotation;
  /** What went up, oldest first. */
  history: readonly ShowRecord[];
  /**
   * When each photo became postable as far as the caller knows (ms). A photo missing here counts
   * from its `createdAt`.
   */
  seenAt?: ReadonlyMap<string, number>;
  /** How long a just-posted photo counts as new. 0 = nothing is new. */
  newWindowMs: number;
  /** The event's time zone: "today" is its calendar day. */
  timeZone: string;
  /** A random number in [0, 1). Seed it (`seededRandom`) to make the answer reproducible. */
  random: () => number;
  /** How many picks to plan ahead (distinct photos, in order). */
  count: number;
  /** Not to be picked now (already on the wall). */
  exclude?: ReadonlySet<string>;
}

export type PickReason = "new" | "today" | "past" | "relaxed";

export interface PlannedPick {
  id: string;
  reason: PickReason;
}

/** How many past turns decide the today / earlier balance. */
export const RATIO_WINDOW = 60;

const MS_PER_DAY = 86_400_000;

const dayFormatters = new Map<string, Intl.DateTimeFormat>();
/** The wall plans every second over the same photos: their days are remembered (bounded). */
const dayCache = new Map<string, string>();
/** "YYYY-MM-DD" of `ms` in `timeZone`. */
export function dayKey(ms: number, timeZone: string): string {
  const cacheKey = `${timeZone}|${ms}`;
  const hit = dayCache.get(cacheKey);
  if (hit) return hit;
  if (dayCache.size > 20_000) dayCache.clear();
  const day = formatDay(ms, timeZone);
  dayCache.set(cacheKey, day);
  return day;
}

function formatDay(ms: number, timeZone: string): string {
  let f = dayFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dayFormatters.set(timeZone, f);
  }
  return f.format(ms);
}

/** Weight of an earlier photo: 1 when just taken, halved every `halfLifeDays`. Never 0. */
export function recencyWeight(createdAtMs: number, nowMs: number, halfLifeDays: number): number {
  if (!(halfLifeDays > 0) || !Number.isFinite(createdAtMs)) return 1;
  const halves = Math.min(60, Math.max(0, nowMs - createdAtMs) / (halfLifeDays * MS_PER_DAY));
  return 2 ** -halves;
}

/**
 * The share of turns that should go to today's photos right now (0–1): the staff ratio, scaled
 * down while today has fewer than `minTodayCount` photos; all of it with no earlier photos, none
 * with no photos today.
 */
export function todayShare(todayCount: number, pastCount: number, s: WallRotation): number {
  if (todayCount <= 0) return 0;
  if (pastCount <= 0) return 1;
  const fill = s.minTodayCount > 0 ? Math.min(1, todayCount / s.minTodayCount) : 1;
  return (s.todayRatio / 100) * fill;
}

/** The next `count` photos in order. Empty when there is nothing to show. */
export function planWall(input: PlanInput): PlannedPick[] {
  const { photos, nowMs, settings, timeZone, random } = input;
  const exclude = input.exclude ?? new Set<string>();
  const today = dayKey(nowMs, timeZone);
  const byId = new Map<string, { created: number; isToday: boolean }>();
  for (const p of photos) {
    if (byId.has(p.id)) continue;
    const created = Date.parse(p.createdAt);
    byId.set(p.id, {
      created,
      isToday: Number.isFinite(created) && dayKey(created, timeZone) === today,
    });
  }
  const ids = [...byId.keys()];
  if (!ids.length) return [];

  // The record, extended as we plan: each planned pick is a turn too.
  const history: ShowRecord[] = [...input.history];
  const shows = new Map<string, number>();
  const lastAt = new Map<string, number>();
  for (const h of history) {
    shows.set(h.id, (shows.get(h.id) ?? 0) + 1);
    lastAt.set(h.id, Math.max(lastAt.get(h.id) ?? -Infinity, h.at));
  }
  // Today's balance: the last turns taken today, by the photo's tier now. A photo no longer on
  // the list does not count either way.
  let todayTurns = 0;
  let allTurns = 0;
  const todayRecent = history.filter((h) => byId.has(h.id) && dayKey(h.at, timeZone) === today);
  for (const h of todayRecent.slice(-RATIO_WINDOW)) {
    allTurns++;
    if (byId.get(h.id)!.isToday) todayTurns++;
  }

  const todayCount = ids.filter((id) => byId.get(id)!.isToday).length;
  const share = todayShare(todayCount, ids.length - todayCount, settings);
  // Fewer photos than the window: the window shrinks so the wall still turns over.
  const windowSize = Math.max(0, Math.min(settings.noRepeatWindow, ids.length - 1));
  const recentIds = () => {
    const out = new Set<string>();
    for (let i = history.length - 1; i >= 0 && out.size < windowSize; i--) out.add(history[i]!.id);
    return out;
  };
  const isNew = (id: string) => {
    if (input.newWindowMs <= 0 || settings.newPhotoGuaranteedShows <= 0) return false;
    if ((shows.get(id) ?? 0) >= settings.newPhotoGuaranteedShows) return false;
    const seen = input.seenAt?.get(id) ?? byId.get(id)!.created;
    return Number.isFinite(seen) && nowMs - seen <= input.newWindowMs && seen <= nowMs + 60_000;
  };

  const out: PlannedPick[] = [];
  const planned = new Set<string>();
  const want = Math.max(0, Math.floor(input.count));
  while (out.length < want) {
    const blocked = recentIds();
    const open = ids.filter((id) => !exclude.has(id) && !planned.has(id));
    if (!open.length) break;
    const free = open.filter((id) => !blocked.has(id));
    let pick: PlannedPick | null = null;

    const fresh = free.filter(isNew);
    if (fresh.length) {
      fresh.sort(
        (a, b) =>
          (shows.get(a) ?? 0) - (shows.get(b) ?? 0) ||
          (input.seenAt?.get(a) ?? byId.get(a)!.created) -
            (input.seenAt?.get(b) ?? byId.get(b)!.created) ||
          (a < b ? -1 : 1),
      );
      pick = { id: fresh[0]!, reason: "new" };
    }
    if (!pick) {
      const todayFree = free.filter((id) => byId.get(id)!.isToday);
      const pastFree = free.filter((id) => !byId.get(id)!.isToday);
      // Go to today when that brings the balance closer to the share.
      const wantToday = (todayTurns + 0.5) / (allTurns + 1) < share;
      const order: ("today" | "past")[] = wantToday ? ["today", "past"] : ["past", "today"];
      for (const tier of order) {
        if (tier === "today" && todayFree.length) {
          pick = { id: leastShown(todayFree, shows, lastAt, random), reason: "today" };
          break;
        }
        if (tier === "past" && pastFree.length) {
          pick = { id: weightedPast(pastFree, byId, nowMs, settings, random), reason: "past" };
          break;
        }
      }
    }
    // Everything left is inside the repeat window: the one that has waited longest.
    if (!pick) pick = { id: leastShown(open, new Map(), lastAt, random), reason: "relaxed" };

    out.push(pick);
    planned.add(pick.id);
    history.push({ id: pick.id, at: nowMs });
    shows.set(pick.id, (shows.get(pick.id) ?? 0) + 1);
    lastAt.set(pick.id, nowMs);
    allTurns++;
    if (byId.get(pick.id)!.isToday) todayTurns++;
  }
  return out;
}

/** The single next photo, or null when there is nothing to show. */
export function nextWallPhoto(input: Omit<PlanInput, "count">): PlannedPick | null {
  return planWall({ ...input, count: 1 })[0] ?? null;
}

/** Fewest shows first, then the one that went up longest ago (never = first), then at random. */
function leastShown(
  ids: string[],
  shows: ReadonlyMap<string, number>,
  lastAt: ReadonlyMap<string, number>,
  random: () => number,
): string {
  let best: string[] = [];
  let bestKey: [number, number] | null = null;
  for (const id of ids) {
    const key: [number, number] = [shows.get(id) ?? 0, lastAt.get(id) ?? -Infinity];
    const cmp = bestKey ? key[0] - bestKey[0] || key[1] - bestKey[1] : -1;
    if (cmp < 0) {
      best = [id];
      bestKey = key;
    } else if (cmp === 0) best.push(id);
  }
  best.sort();
  return best[Math.min(best.length - 1, Math.floor(random() * best.length))]!;
}

function weightedPast(
  ids: string[],
  byId: ReadonlyMap<string, { created: number }>,
  nowMs: number,
  s: WallRotation,
  random: () => number,
): string {
  const sorted = [...ids].sort();
  const weights = sorted.map((id) =>
    recencyWeight(byId.get(id)!.created, nowMs, s.recencyHalfLifeDays),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  let r = random() * total;
  for (let i = 0; i < sorted.length; i++) {
    r -= weights[i]!;
    if (r < 0) return sorted[i]!;
  }
  return sorted[sorted.length - 1]!;
}

/** A small, fast, reproducible random source (mulberry32) seeded from a string. */
export function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
