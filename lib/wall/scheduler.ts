import { WALL_CONFIG, type WallTimings } from "@/config/wall";
import { DEFAULT_PRIORITY, pickNextPhoto, seededRandom, type WallPriority } from "./priority";
import type { WallPhotoPhase } from "./states";

/**
 * Pure scheduler for the media wall. Each slot (a lit window above the village) shows one photo
 * through ENTER → VISIBLE → EXIT; the photo then rests in COOLDOWN before it may return.
 *
 * Safety rule: a photo that is no longer in `eligible` (hidden, deleted, wall paused) leaves its
 * slot on the very next step — no exit animation, no waiting.
 *
 * Which photo goes up next is the hub's decision (`ordering: "fair"`, lib/wall/rotation.ts): the
 * wall takes the first usable photo in the order it was given. Show-now photos skip the cooldown
 * and, when no slot is about to free up, push the longest-visible photo into its exit.
 *
 * Debuts (photos just approved that this wall has never shown, lib/wall/rotation.ts) go next:
 * they too push out the longest-visible photo, but only one that has been fully visible for
 * `debutYieldAfterMs`, never a show-now photo and never another debut on its first turn. A debut
 * stays up for its whole turn.
 *
 * Tall strips (2026-11-28, a user request: "세로로 길쭉한 템플릿은 맥시멈 8개까지"): a strip is
 * narrower than the widest photo a slot is sized for, so two strips may hang side by side in one
 * slot (`partner`), as one hung pair that enters and leaves together, up to `maxPhotos` on the
 * wall. Which photos are strips is the caller's (`pairable`); without it nothing pairs.
 * When no rested strip is free, the partner may be one that has rested `partnerRestMs` (D126):
 * the wall hangs as many as it can, and nothing goes up alone inside its cooldown.
 *
 * Few photos (D136): the wall is composed from its middle, not from its left edge. The next photo
 * takes the empty place that keeps the wall balanced (`balancedPlace`); a strip doubles up only
 * when every other empty place can still get a photo of its own from those waiting; and a photo
 * whose turn is over stays up until another is waiting for its place (`takeTurns`).
 *
 * Priority (D125, lib/wall/priority.ts): with `fair` the hub has already put the photos in the
 * staff's priority. With `newest` (the cloud, which keeps no exposure log) the wall applies it
 * itself, from its own memory of what it showed (`memory`): new photos first, then today's and
 * earlier days' in the staff's ratio, none repeated within the window.
 */
export interface WallSlot {
  photoId: string | null;
  phase: Exclude<WallPhotoPhase, "COOLDOWN"> | null;
  /** When the current phase (or emptiness) started, ms. */
  since: number;
  /** This is the photo's first turn on this wall, taken as a debut: nothing pushes it out early. */
  debut?: boolean;
  /** A second strip hanging beside `photoId` in the same slot, in the same phase. */
  partner?: string;
  /**
   * 「등장 효과」 (D133): the entrance this photo was given when it went up, as a show-now request
   * or a debut hanging alone. Recorded here so a later feed cannot change an entrance under way.
   */
  fx?: string;
  /** Put up because staff asked for it now (it was in `showNow` when it was picked). */
  asked?: boolean;
}

/** Every photo a slot holds (none, one, or a pair of strips). */
export function slotPhotos(slot: WallSlot): string[] {
  if (!slot.photoId) return [];
  return slot.partner ? [slot.photoId, slot.partner] : [slot.photoId];
}

/** Every photo on the wall, slot by slot, left photo first. */
export function photosOnWall(state: Pick<WallSchedule, "slots">): string[] {
  return state.slots.flatMap(slotPhotos);
}

export interface WallSchedule {
  slots: WallSlot[];
  /** photoId → when it last finished EXIT, ms. Only eligible photos are kept. */
  lastShown: Record<string, number>;
  /** `newest` ordering only: what this wall remembers for the priority (D125). */
  memory?: WallMemory;
}

export interface WallMemory {
  /** photoId → times this wall put it up. Eligible photos only. */
  shown: Record<string, number>;
  /** Ids put up, oldest first (the last 100). */
  recent: string[];
  /**
   * photoId → when it became showable, as far as this wall knows: a photo already there when
   * the wall started (or came back from closed, paused or offline) counts from when it was
   * taken; one that arrived later counts from when it arrived.
   */
  seen: Record<string, number>;
  /** The random generator's state, so a step stays a pure function. */
  seed: number;
}

export function emptySchedule(slotCount: number, now = 0): WallSchedule {
  return {
    slots: Array.from({ length: slotCount }, () => ({ photoId: null, phase: null, since: now })),
    lastShown: {},
  };
}

export interface StepInput {
  now: number;
  /** Ids the server allows right now, in the order the server gave them. */
  eligible: readonly string[];
  /** Ids whose image is loaded and can be shown without a blank frame. */
  ready: ReadonlySet<string>;
  timings: WallTimings;
  /** `fair` (hub): follow `eligible` order. `newest` (cloud fallback): never-shown, then rested. */
  ordering?: "fair" | "newest";
  /** Staff asked for these now. */
  showNow?: ReadonlySet<string>;
  /** Just approved, never shown (the feed's `debut`). Only those this wall has not shown count. */
  debut?: ReadonlySet<string>;
  /** A debut only pushes out a photo fully visible this long. Default `WALL_CONFIG`'s. */
  debutYieldAfterMs?: number;
  /** Photos that may share a slot with another of them (tall strips). Absent = none pair. */
  pairable?: ReadonlySet<string>;
  /** Which places may hang a pair, one per slot (`pairPlaces`, D154). Absent = every place. */
  pairPlaces?: readonly boolean[];
  /**
   * Pairs are taken only while the wall stays within this many photos (a pair counts as two).
   * Every slot still gets its own photo. Default `WALL_CONFIG.maxPhotos`.
   */
  maxPhotos?: number;
  /**
   * When no rested strip is free, a strip off the wall at least this long may still be a partner
   * (the one off longest). Default `WALL_CONFIG.partnerRestMs`.
   */
  partnerRestMs?: number;
  /**
   * Where each place hangs across the screen, left to right, one number per slot (any unit).
   * The next photo goes to the empty place that keeps the wall balanced (`balancedPlace`).
   * Absent, or not one per slot = evenly spaced.
   */
  places?: readonly number[];
  /** `newest` ordering only: the staff priority (D125). Absent = the defaults. */
  priority?: WallPriority;
  /** `newest` ordering only: when each photo was taken, ms. Photos without one are not today. */
  createdAt?: ReadonlyMap<string, number>;
  /** `newest` ordering only: the first seed of the random draw. Default 1. */
  seed?: number;
  /**
   * 「등장 효과」 (D133): photo id → entrance, for photos that go up as a show-now request or a
   * debut. Absent = every photo hangs the ordinary way (low-spec mode, reduced motion).
   */
  effects?: ReadonlyMap<string, string>;
}

export function stepSchedule(state: WallSchedule, input: StepInput): WallSchedule {
  const { now, eligible, timings } = input;
  const allowed = new Set(eligible);
  const lastShown: Record<string, number> = {};
  for (const [id, at] of Object.entries(state.lastShown)) if (allowed.has(id)) lastShown[id] = at;
  const memory = input.ordering === "newest" ? remember(state.memory, input, allowed) : undefined;

  // An exit is provisional. Its replacement may have been withdrawn while the
  // clip was coming off. Re-check before removing the still-authorised original.
  const hasReplacement = () =>
    waitingPhotos({ ...input, slots: state.slots, lastShown }).length > 0;
  const empty = (): WallSlot => ({ photoId: null, phase: null, since: now });
  const slots = state.slots.map((given): WallSlot => {
    if (!given.photoId) return given;
    let slot = given;
    // A photo that may no longer be shown leaves at once; its pair partner stays where it hangs.
    if (slot.partner && !allowed.has(slot.partner)) slot = withoutPartner(slot);
    if (!allowed.has(given.photoId)) {
      if (!slot.partner) return empty();
      slot = { ...withoutPartner(slot), photoId: slot.partner };
    }
    const age = now - slot.since;
    if (slot.phase === "ENTER" && age >= timings.enterMs)
      return { ...slot, phase: "VISIBLE", since: now };
    if (slot.phase === "EXIT" && age >= timings.exitMs) {
      // A single-place rotation must finish its cooldown once EXIT begins.
      if (
        state.slots.length > 1 &&
        !slotPhotos(slot).some((id) => input.showNow?.has(id)) &&
        !hasReplacement()
      )
        return { ...slot, phase: "VISIBLE", since: now };
      for (const id of slotPhotos(slot)) lastShown[id] = now;
      return empty();
    }
    return slot;
  });

  // The renderer admits one replacement per step. Share that budget between
  // regular turns and urgent arrivals, including extra ticks after tab resume.
  if (!slots.some((slot) => slot.phase === "EXIT")) {
    takeTurns(slots, input, lastShown);
    if (!slots.some((slot) => slot.phase === "EXIT")) makeRoom(slots, input, lastShown);
  }

  const free = balancedPlace(
    slots.map((s) => !!s.photoId),
    input.places,
  );
  const max = input.maxPhotos ?? WALL_CONFIG.maxPhotos;
  const hanging = photosOnWall({ slots }).length;
  if (free >= 0) {
    const next = pickNext({ ...input, slots, lastShown, memory });
    // A strip takes the next strip in line beside it, while the wall has room for one more and
    // every other empty slot can still get a photo of its own.
    const otherEmpty = slots.filter((s, i) => !s.photoId && i !== free).length;
    const pairs = input.pairable;
    let partner: string | null = null;
    // An entrance effect is for one photo arriving alone (D133). A photo staff asked for takes
    // no partner and is nobody's partner; a debut whose template has an effect takes none
    // either. Both wait for a place of their own.
    const asked = input.showNow;
    const arriving =
      next && (asked?.has(next) || isDebut(next, input, lastShown))
        ? input.effects?.get(next)
        : undefined;
    const alone = !!next && (!!asked?.has(next) || (!!arriving && arriving !== "hang"));
    // Empty places come first: a strip doubles up only when the photos that could go up now,
    // besides it and its partner, are enough for every other empty place.
    const spare = otherEmpty
      ? waitingPhotos({ ...input, slots, lastShown }).filter((id) => id !== next).length - 1
      : 0;
    if (
      next &&
      pairs?.has(next) &&
      input.pairPlaces?.[free] !== false &&
      !alone &&
      hanging + 2 + otherEmpty <= max &&
      spare >= otherEmpty
    ) {
      const withNext = [...slots, { photoId: next, phase: "ENTER" as const, since: now }];
      // Nobody's partner: a photo staff asked for, or a debut whose arrival has an effect.
      const withEffect = (id: string) => {
        const fx = isDebut(id, input, lastShown) ? input.effects?.get(id) : undefined;
        return !!fx && fx !== "hang";
      };
      const only = new Set([...pairs].filter((id) => !asked?.has(id) && !withEffect(id)));
      partner =
        pickNext({ ...input, slots: withNext, lastShown, memory, only }) ??
        // As many as the wall can hang (D126): no rested strip is free, so the strip that has
        // been off the wall longest pairs up, if it has been off `partnerRestMs`.
        longestRested({ ...input, slots: withNext, lastShown, only });
    }
    if (next) {
      const debut = [next, partner].some(
        (id) => !!id && !input.showNow?.has(id) && isDebut(id, input, lastShown),
      );
      const fx = partner ? undefined : arriving;
      slots[free] = {
        photoId: next,
        phase: "ENTER",
        since: now,
        ...(debut ? { debut: true } : {}),
        ...(partner ? { partner } : {}),
        ...(fx ? { fx } : {}),
        ...(input.showNow?.has(next) ? { asked: true } : {}),
      };
    }
    if (memory)
      for (const id of [next, partner]) {
        if (!id) continue;
        memory.shown[id] = (memory.shown[id] ?? 0) + 1;
        memory.recent.push(id);
      }
  }
  if (memory) memory.recent.splice(0, Math.max(0, memory.recent.length - 100));
  return memory ? { slots, lastShown, memory } : { slots, lastShown };
}

/** The wall's memory carried to this step: only eligible photos, new arrivals noted. */
function remember(
  before: WallMemory | undefined,
  input: StepInput,
  allowed: ReadonlySet<string>,
): WallMemory {
  const shown: Record<string, number> = {};
  for (const [id, n] of Object.entries(before?.shown ?? {})) if (allowed.has(id)) shown[id] = n;
  const seen: Record<string, number> = {};
  for (const [id, at] of Object.entries(before?.seen ?? {})) if (allowed.has(id)) seen[id] = at;
  // Nothing remembered (first feed, or back after closed, paused or offline): what is there now
  // counts from when it was taken, so the whole wall does not look "new" at 18:00.
  const starting = !Object.keys(seen).length;
  for (const id of input.eligible)
    if (seen[id] === undefined)
      seen[id] = starting ? (input.createdAt?.get(id) ?? input.now) : input.now;
  return {
    shown,
    recent: (before?.recent ?? []).filter((id) => allowed.has(id)),
    seen,
    seed: before?.seed ?? input.seed ?? 1,
  };
}

function withoutPartner(slot: WallSlot): WallSlot {
  const { partner: _gone, ...rest } = slot;
  void _gone;
  return rest;
}

/** A debut this wall has not shown yet (it may be on screen right now, taking that turn). */
function isDebut(id: string, input: StepInput, lastShown: Record<string, number>) {
  return !!input.debut?.has(id) && lastShown[id] === undefined;
}

/**
 * The empty place the next photo should take, or -1 when none is empty: the one that leaves the
 * photos on the wall best balanced about the middle of the run of places, then the one nearest
 * that middle, then the left one. So one photo hangs in the middle, two side by side there, and
 * the wall grows outwards from it instead of from the left edge. A function of what is hanging
 * now and nothing else: the same wall always gives the same answer, and no photo ever moves.
 */
export function balancedPlace(occupied: readonly boolean[], places?: readonly number[]): number {
  const n = occupied.length;
  const at = (i: number) => (places?.length === n ? places[i]! : i);
  const middle = n ? (at(0) + at(n - 1)) / 2 : 0;
  const span = Math.abs(at(n - 1) - at(0)) || 1;
  let sum = 0;
  let count = 0;
  occupied.forEach((taken, i) => {
    if (!taken) return;
    sum += at(i);
    count += 1;
  });
  // Whole thousandths of the run, so two places that balance equally well compare as equal.
  const grain = (v: number) => Math.round((v / span) * 1000);
  let best = -1;
  let bestOff = Infinity;
  let bestFar = Infinity;
  occupied.forEach((taken, i) => {
    if (taken) return;
    const off = grain(Math.abs((sum + at(i)) / (count + 1) - middle));
    const far = grain(Math.abs(at(i) - middle));
    if (off < bestOff || (off === bestOff && far < bestFar)) {
      best = i;
      bestOff = off;
      bestFar = far;
    }
  });
  return best;
}

/** The photos that could go up this step: loaded, not on the wall, and not resting. */
function waitingPhotos(
  input: StepInput & { slots: WallSlot[]; lastShown: Record<string, number> },
): string[] {
  const { now, eligible, ready, timings, slots, lastShown, showNow } = input;
  const onWall = new Set(slots.flatMap(slotPhotos));
  return eligible.filter((id) => {
    if (!ready.has(id) || onWall.has(id)) return false;
    if (showNow?.has(id) || isDebut(id, input, lastShown)) return true;
    return lastShown[id] === undefined || now - lastShown[id]! >= timings.cooldownMs;
  });
}

/**
 * A photo whose turn is over leaves only when another is waiting for its place: nobody is taken
 * down for nobody. With fewer photos than the wall holds they simply stay; with more, the ones
 * up longest leave first, one at a time. A simultaneous deadline is a queue,
 * not a reason to empty the entire wall.
 */
function takeTurns(slots: WallSlot[], input: StepInput, lastShown: Record<string, number>) {
  const { now, timings } = input;
  const due = slots
    .map((slot, i) => ({ slot, i }))
    .filter(({ slot }) => slot.phase === "VISIBLE" && now - slot.since >= timings.visibleMs)
    .sort((a, b) => a.slot.since - b.slot.since || a.i - b.i);
  if (!due.length) return;
  // Staff asked for a photo that is already hanging: it is waiting for its own place. It leaves
  // when its turn is over and comes straight back as the photo they asked for (D133). A request
  // that was served is gone from `showNow` long before the turn ends, so one still here is new.
  const askedAgain = (slot: WallSlot) => slotPhotos(slot).some((id) => input.showNow?.has(id));
  const waiting = waitingPhotos({ ...input, slots, lastShown });
  const strips = waiting.filter((id) => input.pairable?.has(id)).length;
  const needed = waiting.length - strips + Math.ceil(strips / 2);
  const free = slots.filter((s) => !s.photoId).length;
  const turn = due.find(({ slot }) => askedAgain(slot)) ?? (needed > free ? due[0] : undefined);
  if (turn) slots[turn.i] = { ...turn.slot, phase: "EXIT", since: now };
}

/**
 * When show-now photos or debuts are waiting and no slot is empty or already leaving, send the
 * photo that has been fully visible the longest into its exit (one per step). Show-now photos are
 * never pushed out, and nothing is cut short before it has finished entering. A show-now photo
 * pushes out anything else, a debut on its first turn last of all; a debut only pushes out a
 * photo that is neither, once it has been visible `debutYieldAfterMs`.
 */
function makeRoom(slots: WallSlot[], input: StepInput, lastShown: Record<string, number>) {
  const { now, ready, showNow = new Set() } = input;
  if (!showNow.size && !input.debut?.size) return;
  const onWall = new Set(slots.flatMap(slotPhotos));
  const waiting = input.eligible.filter((id) => ready.has(id) && !onWall.has(id));
  const urgent = waiting.filter((id) => showNow.has(id)).length;
  const debuts = waiting.filter((id) => !showNow.has(id) && isDebut(id, input, lastShown)).length;
  const freeing = slots.filter((s) => !s.photoId || s.phase === "EXIT").length;
  if (urgent + debuts <= freeing) return;
  const yieldAfter = input.debutYieldAfterMs ?? WALL_CONFIG.debutYieldAfterMs;
  const longest = (ok: (s: WallSlot) => boolean) => {
    let victim = -1;
    slots.forEach((s, i) => {
      if (s.phase !== "VISIBLE" || slotPhotos(s).some((id) => showNow.has(id)) || !ok(s)) return;
      if (victim < 0 || s.since < slots[victim]!.since) victim = i;
    });
    return victim;
  };
  let victim = longest((s) => !s.debut && now - s.since >= yieldAfter);
  if (victim < 0 && urgent > freeing) {
    victim = longest((s) => !s.debut);
    if (victim < 0) victim = longest(() => true);
  }
  if (victim >= 0) slots[victim] = { ...slots[victim]!, phase: "EXIT", since: now };
}

function pickNext(
  input: StepInput & {
    slots: WallSlot[];
    lastShown: Record<string, number>;
    memory: WallMemory | undefined;
    /** Only these may be picked (a strip's partner). */
    only?: ReadonlySet<string>;
  },
) {
  const { now, eligible, ready, timings, slots, lastShown, memory, showNow = new Set() } = input;
  const onWall = new Set(slots.flatMap(slotPhotos));
  const candidates = eligible.filter(
    (id) => ready.has(id) && !onWall.has(id) && (!input.only || input.only.has(id)),
  );
  const resting = (id: string) =>
    lastShown[id] !== undefined && now - lastShown[id]! < timings.cooldownMs;

  const urgent = candidates.find((id) => showNow.has(id));
  if (urgent) return urgent;
  const debut = candidates.find((id) => isDebut(id, input, lastShown));
  if (debut) return debut;
  if (input.ordering === "fair" || !memory) return candidates.find((id) => !resting(id)) ?? null;

  // The cloud (D125): the wall applies the staff priority itself, from its own memory.
  const usable = new Set(candidates.filter((id) => !resting(id)));
  if (!usable.size) return null;
  const random = seededRandom(memory.seed);
  const pick = pickNextPhoto({
    photos: eligible.map((id) => ({
      id,
      createdAt: input.createdAt?.get(id) ?? Number.NaN,
      publishedAt: memory.seen[id],
    })),
    nowMs: now,
    settings: input.priority ?? DEFAULT_PRIORITY,
    history: {
      recent: memory.recent,
      shown: new Map(Object.entries(memory.shown)),
      lastShownAt: new Map(Object.entries(lastShown)),
    },
    random: random.next,
    unavailable: new Set(eligible.filter((id) => !usable.has(id))),
    newWindowMs: WALL_CONFIG.debutWindowMs,
  });
  memory.seed = random.state();
  return pick?.id ?? null;
}

/** A strip still resting but off the wall `partnerRestMs`, the one off longest (D126). */
function longestRested(
  input: StepInput & {
    slots: WallSlot[];
    lastShown: Record<string, number>;
    only: ReadonlySet<string>;
  },
) {
  const { now, eligible, ready, slots, lastShown, only } = input;
  const rest = input.partnerRestMs ?? WALL_CONFIG.partnerRestMs;
  const onWall = new Set(slots.flatMap(slotPhotos));
  let best: string | null = null;
  for (const id of eligible) {
    const at = lastShown[id];
    if (!only.has(id) || !ready.has(id) || onWall.has(id) || at === undefined) continue;
    if (now - at < rest) continue;
    if (best === null || at < lastShown[best]!) best = id;
  }
  return best;
}

/** Where a photo is in its lifecycle right now; null when it is neither on the wall nor resting. */
export function photoPhase(
  state: WallSchedule,
  photoId: string,
  now: number,
  timings: WallTimings,
): WallPhotoPhase | null {
  const slot = state.slots.find((s) => slotPhotos(s).includes(photoId));
  if (slot?.phase) return slot.phase;
  const at = state.lastShown[photoId];
  return at !== undefined && now - at < timings.cooldownMs ? "COOLDOWN" : null;
}
