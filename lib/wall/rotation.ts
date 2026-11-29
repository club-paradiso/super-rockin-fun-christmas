import { WALL_CONFIG } from "@/config/wall";
import {
  DEFAULT_PRIORITY,
  pastWeight,
  priorityOrder,
  seedFrom,
  seededRandom,
  seoulDay,
  type WallPriority,
} from "./priority";

/**
 * Wall rotation (docs/ARCHITECTURE.md 1.7), as a pure function the hub runs on every feed poll.
 * The wall itself only picks the first usable photo in this order (lib/wall/scheduler.ts).
 *
 * Order:
 *   1. show-now requests, oldest request first;
 *   2. debuts (a user request, 2026-11-28: a guest who said yes should see the photo go up while
 *      still at the booth): photos never shown yet that were taken within
 *      `WALL_CONFIG.debutWindowMs`, in capture order. The wall also makes room for them
 *      (lib/wall/scheduler.ts) instead of waiting for a slot to come free;
 *   3. everything else in the staff's priority (D125, lib/wall/priority.ts): new photos until
 *      they have been shown `newPhotoShows` times, then today's photos and earlier days' photos
 *      in the staff's ratio, earlier ones weighted by age, none repeated within the last
 *      `noRepeatWindow` showings.
 *
 * The random draw is seeded from the exposure log (how many showings so far, and the day), so
 * the order stays the same from one poll to the next until something new has gone up.
 */
export interface RotationPhoto {
  id: string;
  createdAt: string;
}

export interface RotationExposure {
  shownCount: number;
  lastShownAt: string;
}

export interface RotationInput {
  /** Every photo the wall may show right now (APPROVED + consent + not deleted). */
  eligible: readonly RotationPhoto[];
  exposures: ReadonlyMap<string, RotationExposure>;
  /** Show-now requests, oldest first. Ids that are not eligible are ignored. */
  showNow: readonly string[];
  /** The clock for "today", the ages and the debut window. Default 0 (tests of the order). */
  nowMs?: number;
  /** Debut window (ms since capture). Absent or 0 = no debuts: step 2 is empty. */
  debutWindowMs?: number;
  /** Staff priority (D125). Absent = the defaults. */
  priority?: WallPriority;
  /** Seed for the draw. Absent = from the exposure log and the day (stable between polls). */
  seed?: number;
  /** At most this many ids from step 3 (the feed only sends the front). Absent = all. */
  limit?: number;
}

/**
 * Debuts (step 2): never shown yet and taken within the window, in capture order. Without an
 * exposure log (`exposures` null: the public audience and the cloud fallback) the wall's own
 * memory says what it has shown, so the window alone decides.
 */
export function debutIds(
  eligible: readonly RotationPhoto[],
  exposures: ReadonlyMap<string, RotationExposure> | null,
  nowMs: number,
  windowMs: number | undefined,
): string[] {
  if (!windowMs || windowMs <= 0) return [];
  return eligible
    .filter((p) => {
      if ((exposures?.get(p.id)?.shownCount ?? 0) > 0) return false;
      const at = Date.parse(p.createdAt);
      return Number.isFinite(at) && nowMs - at <= windowMs && at <= nowMs + 60_000;
    })
    .sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id))
    .map((p) => p.id);
}

export function rotationOrder(input: RotationInput): string[] {
  const { eligible, exposures } = input;
  const nowMs = input.nowMs ?? 0;
  const allowed = new Set(eligible.map((p) => p.id));
  const first = input.showNow.filter((id, i, all) => allowed.has(id) && all.indexOf(id) === i);
  const urgent = new Set(first);
  const debut = debutIds(eligible, exposures, nowMs, input.debutWindowMs).filter(
    (id) => !urgent.has(id),
  );
  for (const id of debut) urgent.add(id);
  const settings = input.priority ?? DEFAULT_PRIORITY;

  // The exposure log is read where it lies (no copy per poll): the hub polls every 2 s.
  const shown = { get: (id: string) => exposures.get(id)?.shownCount };
  const lastShownAt = {
    get: (id: string) => {
      const e = exposures.get(id);
      if (!e) return undefined;
      const at = parseTime(e.lastShownAt);
      return Number.isFinite(at) ? at : undefined;
    },
  };
  // The last showings, oldest first: what the no-repeat window holds back. Only the newest
  // `noRepeatWindow` are kept as we go (ISO times compare as text), one pass, no sort.
  const k = settings.noRepeatWindow;
  let total = 0;
  // A min-heap of the newest `k` (oldest of them at the root): the log arrives roughly in
  // time order, so nearly every entry is newer than the root and a sorted insert would cost
  // a splice each time.
  const heapIso: string[] = [];
  const heapId: string[] = [];
  const less = (i: number, j: number) =>
    heapIso[i]! < heapIso[j]! || (heapIso[i] === heapIso[j] && heapId[i]! < heapId[j]!);
  const swap = (i: number, j: number) => {
    [heapIso[i], heapIso[j]] = [heapIso[j]!, heapIso[i]!];
    [heapId[i], heapId[j]] = [heapId[j]!, heapId[i]!];
  };
  const down = (i: number) => {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < heapIso.length && less(l, m)) m = l;
      if (r < heapIso.length && less(r, m)) m = r;
      if (m === i) return;
      swap(i, m);
      i = m;
    }
  };
  exposures.forEach((e, id) => {
    total += e.shownCount;
    if (!k || !allowed.has(id)) return;
    const iso = e.lastShownAt;
    if (heapIso.length < k) {
      heapIso.push(iso);
      heapId.push(id);
      for (let i = heapIso.length - 1; i > 0;) {
        const parent = (i - 1) >> 1;
        if (!less(i, parent)) break;
        swap(i, parent);
        i = parent;
      }
    } else if (iso > heapIso[0]! || (iso === heapIso[0] && id > heapId[0]!)) {
      heapIso[0] = iso;
      heapId[0] = id;
      down(0);
    }
  });
  const latest = heapIso
    .map((iso, i) => [heapId[i]!, iso] as const)
    .sort((x, y) => cmp(x[1], y[1]) || cmp(x[0], y[0]));
  const recent = latest.map(([id]) => id);
  // Show-now and debut photos are already placed; they still count as photos (today's count,
  // the size of the window).
  const photos = eligible.map((p) => ({ id: p.id, createdAt: parseTime(p.createdAt) }));
  const random = seededRandom(input.seed ?? seedFrom(total, seoulDay(nowMs))).next;
  const picks = priorityOrder(
    {
      photos,
      nowMs,
      settings,
      history: { recent, shown, lastShownAt },
      random,
      unavailable: urgent,
    },
    input.limit ?? photos.length,
  );
  return [...first, ...debut, ...picks.map((p) => p.id)];
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** ISO time → ms (NaN when unreadable). */
const parseTime = (iso: string) => Date.parse(iso);

/** How many ids the feed sends: enough to keep every slot busy between polls. */
export function feedSize(slots: number): number {
  return Math.max(4 * slots, 30);
}

type FeedPhoto = { id: string; frameId: string; createdAt: string };

/**
 * Where the server keeps no exposure log (the cloud, D52) the wall picks for itself
 * (lib/wall/scheduler.ts), so it needs today's photos and a fair sample of the earlier ones,
 * not just the newest few. Today's: the newest `cloudTodayLimit`. Earlier days': up to
 * `cloudPastLimit`, drawn with the same age weights as the picker (weighted sampling by
 * `ln(u) / weight`, u from the photo id and the day), so the sample stays the same all day,
 * changes at midnight, and an old photo still has its chance. Newest first, as before.
 */
export function cloudFeedPhotos<P extends FeedPhoto>(
  eligible: readonly P[],
  nowMs: number,
  priority: WallPriority,
): P[] {
  const day = seoulDay(nowMs);
  const today: P[] = [];
  const earlier: { photo: P; key: number }[] = [];
  for (const p of eligible) {
    const at = Date.parse(p.createdAt);
    if (seoulDay(at) === day) today.push(p);
    else {
      let h = seedFrom(day);
      for (const ch of p.id) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
      const u = (h + 0.5) / 4294967296;
      earlier.push({ photo: p, key: Math.log(u) / pastWeight(at, nowMs, priority.halfLifeDays) });
    }
  }
  const newestFirst = (a: FeedPhoto, b: FeedPhoto) =>
    a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0;
  const sample = earlier
    .sort((a, b) => b.key - a.key)
    .slice(0, WALL_CONFIG.cloudPastLimit)
    .map((e) => e.photo);
  return [
    ...today.sort(newestFirst).slice(0, WALL_CONFIG.cloudTodayLimit),
    ...sample.sort(newestFirst),
  ];
}
