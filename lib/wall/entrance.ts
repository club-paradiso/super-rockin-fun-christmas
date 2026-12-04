/**
 * 「등장 효과」 (D133): which entrance a photo gets on the media wall. Pure: no clock, no storage.
 *
 * - The staff setting (`wallLook.entrance`): one effect per template (a frame card of
 *   `config/frames/v2.ts`) and a default for everything else (older frames, phone photos).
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
  /** Frames no card below covers: retired and earlier frames, plain phone photos. */
  default: EntranceEffect;
  /** Frame card id → effect. A card that is not listed uses `default`. */
  cards: Record<string, EntranceEffect>;
}

export function isEntranceEffect(v: unknown): v is EntranceEffect {
  return typeof v === "string" && (ENTRANCE_EFFECTS as readonly string[]).includes(v);
}

const CARD_IDS: ReadonlySet<string> = new Set(FRAME_CARDS.map((c) => c.id));

/** The cards staff match in /admin: the ones a guest can choose today, in the booth's order. */
export const ENTRANCE_CARD_IDS: readonly string[] = OFFERED_CARDS.map((c) => c.id);

export function defaultEntrance(): WallEntrance {
  return { default: DEFAULT_ENTRANCE.default, cards: { ...DEFAULT_ENTRANCE.cards } };
}

/**
 * Anything stored → a usable setting. Missing (a look saved before D133) is the default
 * matching. An unknown effect or card is dropped, never guessed: that card then uses `default`.
 */
export function normalizeEntrance(raw: unknown): WallEntrance {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultEntrance();
  const r = raw as Record<string, unknown>;
  const cards: Record<string, EntranceEffect> = {};
  const given = r.cards && typeof r.cards === "object" && !Array.isArray(r.cards) ? r.cards : {};
  for (const [id, effect] of Object.entries(given as Record<string, unknown>))
    if (CARD_IDS.has(id) && isEntranceEffect(effect)) cards[id] = effect;
  return { default: isEntranceEffect(r.default) ? r.default : DEFAULT_ENTRANCE.default, cards };
}

/** Strict check for the admin API: `{"default": effect, "cards": {cardId: effect}}`, nothing else. */
export function entranceProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return "wallEntrance must be an object";
  const r = raw as Record<string, unknown>;
  for (const key of Object.keys(r))
    if (key !== "default" && key !== "cards") return `wallEntrance.${key} is not a setting`;
  if (!isEntranceEffect(r.default))
    return `wallEntrance.default must be one of ${ENTRANCE_EFFECTS.join(", ")}`;
  if (!r.cards || typeof r.cards !== "object" || Array.isArray(r.cards))
    return "wallEntrance.cards must be an object";
  for (const [id, effect] of Object.entries(r.cards as Record<string, unknown>)) {
    if (!CARD_IDS.has(id)) return `wallEntrance.cards.${id} is not a template`;
    if (!isEntranceEffect(effect))
      return `wallEntrance.cards.${id} must be one of ${ENTRANCE_EFFECTS.join(", ")}`;
  }
  return null;
}

/** The card a stored photo's frame belongs to; a phone photo in a booth frame counts as that frame. */
export function entranceCardId(frameId: string): string | null {
  const id = frameId.startsWith("phone-") ? frameId.slice("phone-".length) : frameId;
  return cardOfFrame(id)?.id ?? null;
}

/** The staff setting's effect for a photo in this frame. */
export function effectForFrame(entrance: WallEntrance, frameId: string): EntranceEffect {
  const card = entranceCardId(frameId);
  return (card && entrance.cards[card]) || entrance.default;
}

/**
 * The feed's `effects`: one entry per photo that may arrive with an effect now (show-now
 * requests and debuts). A request's own effect wins over the template's; anything unreadable
 * falls back to the template's.
 */
export function feedEffects(input: {
  entrance: WallEntrance;
  photos: readonly { id: string; frameId: string }[];
  showNow: readonly { photoId: string; effect?: string | null }[];
  debut: readonly string[];
}): Record<string, EntranceEffect> {
  const frames = new Map(input.photos.map((p) => [p.id, p.frameId]));
  const out: Record<string, EntranceEffect> = {};
  for (const id of input.debut) {
    const frame = frames.get(id);
    if (frame !== undefined) out[id] = effectForFrame(input.entrance, frame);
  }
  for (const r of input.showNow) {
    const frame = frames.get(r.photoId);
    if (frame === undefined) continue;
    out[r.photoId] = isEntranceEffect(r.effect) ? r.effect : effectForFrame(input.entrance, frame);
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
