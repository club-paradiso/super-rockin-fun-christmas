/**
 * 「등장 효과」 (D133): which entrance a photo gets on the media wall. Pure: no clock, no storage.
 *
 * - The staff setting (`wallLook.entrance`): one or more effects per template (a frame card of
 *   `config/frames/v2.ts`) and for everything else (older frames, phone photos). With two or
 *   more, each arrival draws one of them.
 * - A 「지금 띄우기」 request may carry its own effect; without one the template's is used.
 * - Only a photo's debut or a show-now entrance plays an effect; the server lists those in the
 *   feed's `effects`, and the wall records it on the slot when the photo goes up
 *   (`lib/wall/scheduler.ts`), so a later feed cannot change an entrance already under way.
 *
 * An effect only changes how a photo arrives. It never decides whether a photo may be on the
 * wall, and nothing here reads or changes a photo's state.
 */
import { FRAME_CARDS, OFFERED_CARDS, cardOfFrame } from "@/config/frames/v2";
import {
  DEFAULT_ENTRANCE,
  ENTRANCE_EFFECTS,
  ENTRANCE_TIMING,
  type EntranceEffect,
} from "@/config/wall-entrance";
import type { FrameDefinition } from "@/lib/compositor/types";

export type { EntranceEffect };

export interface WallEntrance {
  /**
   * Frames no card below covers: retired and earlier frames, plain phone photos. One effect, or
   * several: with two or more, each arrival draws one of them (`pickEffect`).
   */
  default: EntranceEffect[];
  /** Frame card id → its effects, never empty. A card that is not listed uses `default`. */
  cards: Record<string, EntranceEffect[]>;
}

export function isEntranceEffect(v: unknown): v is EntranceEffect {
  return typeof v === "string" && (ENTRANCE_EFFECTS as readonly string[]).includes(v);
}

const CARD_IDS: ReadonlySet<string> = new Set(FRAME_CARDS.map((c) => c.id));

/** The cards staff match in /admin: the ones a guest can choose today, in the booth's order. */
export const ENTRANCE_CARD_IDS: readonly string[] = OFFERED_CARDS.map((c) => c.id);

export function defaultEntrance(): WallEntrance {
  return {
    default: [DEFAULT_ENTRANCE.default],
    cards: Object.fromEntries(Object.entries(DEFAULT_ENTRANCE.cards).map(([id, e]) => [id, [e]])),
  };
}

/**
 * One effect (how it was stored before the random choice) or a list → the effects that can be
 * read, each once, in the catalogue's order. Null when none can.
 */
function effectList(raw: unknown): EntranceEffect[] | null {
  const given = Array.isArray(raw) ? raw : [raw];
  const list = ENTRANCE_EFFECTS.filter((e) => given.includes(e));
  return list.length ? list : null;
}

/**
 * Anything stored → a usable setting. Missing (a look saved before D133) is the default
 * matching. An unknown effect or card is dropped, never guessed: a card left with no effect
 * uses `default`.
 */
export function normalizeEntrance(raw: unknown): WallEntrance {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultEntrance();
  const r = raw as Record<string, unknown>;
  const cards: Record<string, EntranceEffect[]> = {};
  const given = r.cards && typeof r.cards === "object" && !Array.isArray(r.cards) ? r.cards : {};
  for (const [id, effects] of Object.entries(given as Record<string, unknown>)) {
    const list = CARD_IDS.has(id) ? effectList(effects) : null;
    if (list) cards[id] = list;
  }
  return { default: effectList(r.default) ?? [DEFAULT_ENTRANCE.default], cards };
}

/** Strict: one effect, or a list of different effects with at least one in it. */
function effectsProblem(raw: unknown, name: string): string | null {
  const wanted = `one of ${ENTRANCE_EFFECTS.join(", ")}, or a list of different ones`;
  if (isEntranceEffect(raw)) return null;
  if (!Array.isArray(raw) || !raw.length) return `${name} must be ${wanted}`;
  if (!raw.every(isEntranceEffect) || new Set(raw).size !== raw.length)
    return `${name} must be ${wanted}`;
  return null;
}

/**
 * Strict check for the admin API: `{"default": effects, "cards": {cardId: effects}}`, where
 * `effects` is one effect or a list of different effects, and nothing else.
 */
export function entranceProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return "wallEntrance must be an object";
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r))
    if (key !== "default" && key !== "cards") return `wallEntrance.${key} is not a setting`;
  const problem = effectsProblem(r.default, "wallEntrance.default");
  if (problem) return problem;
  if (!r.cards || typeof r.cards !== "object" || Array.isArray(r.cards))
    return "wallEntrance.cards must be an object";
  for (const [id, effects] of Object.entries(r.cards as Record<string, unknown>)) {
    if (!CARD_IDS.has(id)) return `wallEntrance.cards.${id} is not a template`;
    const bad = effectsProblem(effects, `wallEntrance.cards.${id}`);
    if (bad) return bad;
  }
  return null;
}

/** The card a stored photo's frame belongs to; a phone photo in a booth frame counts as that frame. */
export function entranceCardId(frameId: string): string | null {
  const id = frameId.startsWith("phone-") ? frameId.slice("phone-".length) : frameId;
  return cardOfFrame(id)?.id ?? null;
}

/** The effects the staff setting allows for a photo in this frame (one or more). */
export function effectsForFrame(entrance: WallEntrance, frameId: string): EntranceEffect[] {
  const card = entranceCardId(frameId);
  const list = card ? entrance.cards[card] : undefined;
  return list?.length ? list : entrance.default;
}

/**
 * One of `effects`, drawn by `key`: the same key always gives the same one (every poll of the
 * feed agrees about a photo's arrival), different keys spread evenly over the list. FNV-1a.
 */
export function pickEffect(effects: readonly EntranceEffect[], key: string): EntranceEffect {
  if (effects.length <= 1) return effects[0] ?? DEFAULT_ENTRANCE.default;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // The low bits of FNV are weak for short lists: fold the high bits in.
  h ^= h >>> 15;
  return effects[(h >>> 0) % effects.length]!;
}

/** The staff setting's effect for one arrival of a photo in this frame (`key` names the arrival). */
export function effectForFrame(entrance: WallEntrance, frameId: string, key = ""): EntranceEffect {
  return pickEffect(effectsForFrame(entrance, frameId), key);
}

/**
 * The feed's `effects`: one entry per photo that may arrive with an effect now (show-now
 * requests and debuts). A request's own effect wins over the template's; anything unreadable
 * falls back to the template's. Where the template has several effects, a debut draws by the
 * photo and a request by the photo and the time staff asked, so calling a photo up again may
 * bring another one.
 */
export function feedEffects(input: {
  entrance: WallEntrance;
  photos: readonly { id: string; frameId: string }[];
  showNow: readonly { photoId: string; effect?: string | null; askedAt?: string }[];
  debut: readonly string[];
}): Record<string, EntranceEffect> {
  const frames = new Map(input.photos.map((p) => [p.id, p.frameId]));
  const out: Record<string, EntranceEffect> = {};
  for (const id of input.debut) {
    const frame = frames.get(id);
    if (frame !== undefined) out[id] = effectForFrame(input.entrance, frame, id);
  }
  for (const r of input.showNow) {
    const frame = frames.get(r.photoId);
    if (frame === undefined) continue;
    out[r.photoId] = isEntranceEffect(r.effect)
      ? r.effect
      : effectForFrame(input.entrance, frame, `${r.photoId}:${r.askedAt ?? ""}`);
  }
  return out;
}

/** A horizontal band of a framed photo, as fractions of its height (0 = top). */
export interface CutBand {
  from: number;
  to: number;
}

/**
 * 네 컷: the bands a strip is revealed in, one per row of photos, from the frame's own slot
 * data. Each band runs from halfway above its photo to halfway below it, so the bands tile the
 * whole print. Null when the frame has fewer than two rows (one photo): nothing to count.
 */
export function cutBands(frame: Pick<FrameDefinition, "outputHeight" | "slots">): CutBand[] | null {
  const rows: { top: number; bottom: number }[] = [];
  for (const s of [...frame.slots].sort((a, b) => a.y - b.y)) {
    const last = rows[rows.length - 1];
    // Slots that share a row (side by side) are one band.
    if (last && s.y < last.bottom) last.bottom = Math.max(last.bottom, s.y + s.height);
    else rows.push({ top: s.y, bottom: s.y + s.height });
  }
  if (rows.length < 2 || !(frame.outputHeight > 0)) return null;
  const edges = [0];
  for (let i = 1; i < rows.length; i++)
    edges.push((rows[i - 1]!.bottom + rows[i]!.top) / 2 / frame.outputHeight);
  edges.push(1);
  return rows.map((_, i) => ({ from: edges[i]!, to: edges[i + 1]! }));
}

/** What the wall can really play for this frame: 네 컷 on a frame without rows becomes 막 열림. */
export function playableEffect(
  effect: string | null | undefined,
  frame: Pick<FrameDefinition, "outputHeight" | "slots">,
): { effect: Exclude<EntranceEffect, "hang">; bands: CutBand[] | null } | null {
  if (!isEntranceEffect(effect) || effect === "hang") return null;
  if (effect !== "cuts") return { effect, bands: null };
  const bands = cutBands(frame);
  return bands ? { effect: "cuts", bands } : { effect: "wipe", bands: null };
}

/** When the effect's own picture is finished and the real photo takes over, ms from the start. */
export function entranceDoneMs(effect: Exclude<EntranceEffect, "hang">, bands = 4): number {
  const t = ENTRANCE_TIMING;
  if (effect === "carry") return t.flyMs;
  if (effect === "comet") return t.comet.flyMs;
  if (effect === "nuke") return t.nuke.flyMs + 60;
  if (effect === "wipe") return t.flyMs + t.wipe.delayMs + t.wipe.openMs + t.wipe.settleMs;
  return t.flyMs + t.cuts.delayMs + (bands - 1) * t.cuts.gapMs + t.cuts.settleMs;
}
