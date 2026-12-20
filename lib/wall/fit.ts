import { PHONE_CARD, wallLayout, type Rect, type SceneLayout, type SlotPlace } from "./layout";
import { WALL_LIGHT, WALL_LOGO, clipReach, type WallTheme, type WallThemeLook } from "./themes";

/**
 * Screen-adaptive fit for the media wall (D110). The scene is still never stretched (D65), but
 * instead of fitting the WHOLE picture into the screen (bands whenever the shapes differ), the wall
 * fits what matters, the hung photos, the wordmark and protected scenery, and lets the picture fill the rest of the
 * screen, cropping only scenery. Pure: the same screen always gets the same plan.
 *
 * For every cut of the theme (the theme and its D91 variants) and every run of neighbouring slots,
 * the planner works out how large the photos could hang on this screen and keeps the plan that puts
 * the most photo area on screen. Landscape screens reserve at least four places (where the
 * theme has them); portrait screens can still hang fewer, larger photos. What the picture cannot
 * cover (only when the photos need more room than a cover crop leaves) is filled by the renderer
 * with a soft, blurred copy of the same picture.
 */
export const WALL_FIT = {
  /** Fewest photos a screen hangs (when the theme has that many slots). */
  minSlots: 2,
  /** Landscape venue screens prioritize guests over eliminating bands (2026-12-20). */
  landscapeMinSlots: 4,
  /** Extra places may not cut an already usable four-place photo height by more than 15%. */
  landscapeExtraMinHeight: 0.85,
  /** Room kept between the photos and the screen edge, as a share of the screen's short side. */
  margin: 0.03,
  /** Conservative scene allowance, before the tighter per-photo motion check in readability.ts. */
  swingDeg: 5,
  /**
   * The plan on screen keeps winning unless another is this much better, so a window being resized
   * does not flip between two near-equal plans (each flip restarts the photo rotation).
   */
  stickiness: 1.08,
  /**
   * The paper tag's padding around the logo for a `label` theme, as a share of the logo's height
   * (its width per unit of height is the form's, `WALL_LOGO`). Tall enough that the two punched
   * string holes at the top sit clear of the letters (D118).
   */
  logo: { labelPad: { x: 0.6, y: 0.55 } },
  /**
   * Bands cost: score × coverage^bandWeight (coverage = share of the screen the picture covers).
   */
  bandWeight: 4,
  /**
   * Cropping the designer's picture costs: score × shown^cropWeight (shown = share of the picture
   * on screen). This is what makes a cut drawn for this shape (D91) win at that shape.
   */
  cropWeight: 1.2,
  /**
   * How much each extra photo counts against size: score = photos^slotWeight · scale². 1 would be
   * plain photo area (fewer, larger photos win too easily); more keeps more guests on the wall.
   */
  slotWeight: 1.5,
  /**
   * When covering the screen needs at most this much more than the margin allows, the margin
   * gives way (the photos still fit inside the screen): a hairline band is worse than a tighter edge.
   */
  snap: 1.06,
  /**
   * As many photos as the picture has places for (2026-11-28, a user request: "가급적 많은 사진을
   * 한번에"): of the plans the score finds best for each number of photos, the one with the most
   * photos wins as long as each of its photos is at least this share of the size the overall best
   * plan would hang them at. A portrait screen, where every photo would shrink to under half,
   * keeps its few large ones. The landscape minimum comes first, even if it needs smaller photos
   * or bands; extra places beyond the minimum still use these limits.
   */
  morePhotosMinScale: 0.7,
  /**
   * …and as long as the picture still covers at least this share of the screen (or as much as
   * the best plan does, when that is less): more photos never turn the wall into mostly bands.
   */
  morePhotosMinCoverage: 0.5,
  /**
   * …and never at the price of a band the screen does not need (2026-12-05, a user request: no
   * blurred band above and below the picture on the LED): when some plan fills the whole screen
   * with at least this many photos (or as many as were asked for, if that is more) at a size
   * within `morePhotosMinScale`, the wall takes the fullest of those plans, and a plan with more
   * photos and bands does not beat it.
   */
  fullBleedMinSlots: 4,
  /**
   * A window whose shape leaves a band at the photos' full size (a browser a little off the LED
   * board's shape, a 3.2:1 or 2.2:1 screen) hangs the same places with photos up to this much
   * smaller (down to 80% for unusually wide screens after the 2026-12-20 enlargement), if that
   * lets the picture cover the screen (2026-12-13, a user request: every theme
   * as full as 베들레헴). Only then: where the full size already covers, nothing changes.
   */
  shrinkMin: 0.8,
  /** Step between the photo sizes tried for that, as a share of the full size. */
  shrinkStep: 0.01,
} as const;

export interface FitScreen {
  width: number;
  height: number;
}

export interface WallFitPlan {
  /** Stable id of the plan: cut + slots. */
  key: string;
  /** The theme as cut for this screen (the theme itself or one of its variants). */
  theme: WallTheme;
  /** -1 = the theme's own picture, else the index in `variants`. */
  cut: number;
  /** Slot indexes of `theme.scene.slots` that hang photos, left to right. */
  slotIndexes: number[];
  layout: SceneLayout;
  /** Screen px per scene px. */
  scale: number;
  /** Where the scene's top-left corner lands on screen. */
  offset: { x: number; y: number };
  /** What must stay visible (photos at full swing, wordmark, protected scenery), in scene px. */
  safe: Rect;
  /**
   * The logo's box in scene px (label padding included), at the theme's own place in its picture
   * (D116), fitted on screen like the photos. Null for a theme without one.
   */
  mark: Rect | null;
  /** The part of the scene that is on screen, in scene px. */
  visible: Rect;
  /** Screen px the picture leaves uncovered on each side (the renderer fills them). */
  bands: { left: number; right: number; top: number; bottom: number };
  /** Share of the screen the picture covers (1 = no band). */
  coverage: number;
  /**
   * The photos' size as a share of the cut's own (`WALL_FIT.shrinkMin` … 1): below 1 only where
   * that lets the picture cover a screen it would otherwise leave a band on. `theme` already
   * carries the smaller strip and `wideMax`.
   */
  shrink: number;
}

/** Coverage above this is a whole screen of picture (rounding aside). */
const FULL_BLEED = 0.9995;

const union = (rects: Rect[]): Rect => {
  const x1 = Math.min(...rects.map((r) => r.x));
  const y1 = Math.min(...rects.map((r) => r.y));
  const x2 = Math.max(...rects.map((r) => r.x + r.width));
  const y2 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
};

/**
 * Everything one slot can ever cover: the widest photo it may hold (strip, 2×2 / landscape frame,
 * phone card), the clip above the line, the tilt and the settling swing about the clip, and the
 * shadow, which falls down and to the right (WALL_LIGHT).
 */
export function slotEnvelope(place: SlotPlace, theme: WallTheme, lite = false): Rect {
  const { strip } = theme.scene;
  // An enlarged phone card is bounded by the widest frame and strip height; the original card
  // still sets the minimum envelope on small cuts.
  const width = Math.max(theme.wideMax, PHONE_CARD.width, strip.width);
  const phoneHeight = PHONE_CARD.margin + PHONE_CARD.photoHeight + PHONE_CARD.caption;
  const below = strip.drop + Math.max(strip.height, phoneHeight);
  const swing = ((Math.abs(place.tilt) + (lite ? 0 : WALL_FIT.swingDeg)) * Math.PI) / 180;
  // A box hanging from its top centre, turned by `swing`: its bottom corners reach this far out.
  const reach = (width / 2) * Math.cos(swing) + below * Math.sin(swing);
  const { x: sx, y: sy, blur } = WALL_LIGHT.photo;
  const top = place.y - Math.max(clipReach(theme.hang), 24);
  return {
    x: place.x - reach,
    y: top,
    width: 2 * reach + sx + blur,
    height: place.y + below + sy + blur - top,
  };
}

/**
 * The logo's box (scene px), label padding included, centred on `centerX` (default: the theme's
 * own `x`).
 */
export function wordmarkBox(theme: WallTheme, centerX?: number): Rect | null {
  const mark = theme.wordmark;
  if (!mark) return null;
  const { labelPad } = WALL_FIT.logo;
  const { aspect } = WALL_LOGO[mark.form];
  const pad = mark.tone === "label" ? labelPad : { x: 0, y: 0 };
  const width = mark.size * (aspect + 2 * pad.x);
  const height = mark.size * (1 + 2 * pad.y);
  return { x: (centerX ?? mark.x) - width / 2, y: mark.y - mark.size * pad.y, width, height };
}

/** The theme and each of its cuts (D91), as full themes. */
export function themeCuts(theme: WallTheme): { cut: number; theme: WallTheme }[] {
  return [
    { cut: -1, theme },
    ...(theme.variants ?? []).map((v: WallThemeLook, i) => ({
      cut: i,
      theme: { ...theme, ...v },
    })),
  ];
}

/** Runs of `size` neighbouring slots out of `allowed` (indexes, left to right). */
function runs(allowed: readonly number[], size: number): number[][] {
  const out: number[][] = [];
  for (let i = 0; i + size <= allowed.length; i++) out.push(allowed.slice(i, i + size));
  return out;
}

/** The plan for one cut and one set of slots on this screen. */
function planFor(
  theme: WallTheme,
  cut: number,
  slotIndexes: number[],
  screen: FitScreen,
  lite: boolean,
): WallFitPlan {
  const { width: W, height: H } = screen;
  const scene = theme.scene;
  const layout = wallLayout(scene, slotIndexes);
  const photos = union(layout.slots.map((p) => slotEnvelope(p, theme, lite)));
  // The logo has its own place in each picture (D116), so it is fitted like the photos.
  const planned = wordmarkBox(theme);
  const safe = union([photos, ...(planned ? [planned] : []), ...(theme.protectedScenery ?? [])]);

  const m = WALL_FIT.margin * Math.min(W, H);
  const fit = Math.min((W - 2 * m) / safe.width, (H - 2 * m) / safe.height);
  const contain = Math.min(W / scene.width, H / scene.height);
  const cover = Math.max(W / scene.width, H / scene.height);
  // Never zoomed past covering the screen: beyond that the photos would only grow by cropping the
  // designer's scenery (and blowing up the picture's pixels).
  const tight = Math.min(W / safe.width, H / safe.height);
  const snaps = cover <= fit * WALL_FIT.snap && cover <= tight;
  const scale = snaps ? cover : Math.min(Math.max(fit, contain), cover);

  // Centre what matters; then slide so the picture covers every edge it can reach.
  const place = (screenLen: number, sceneLen: number, safeStart: number, safeLen: number) => {
    const drawn = sceneLen * scale;
    if (drawn <= screenLen) return (screenLen - drawn) / 2;
    const centred = screenLen / 2 - scale * (safeStart + safeLen / 2);
    return Math.min(0, Math.max(screenLen - drawn, centred));
  };
  const x = place(W, scene.width, safe.x, safe.width);
  const y = place(H, scene.height, safe.y, safe.height);

  const drawnW = scene.width * scale;
  const drawnH = scene.height * scale;
  const bands = {
    left: Math.max(0, x),
    right: Math.max(0, W - (x + drawnW)),
    top: Math.max(0, y),
    bottom: Math.max(0, H - (y + drawnH)),
  };
  const coverage = (Math.min(W, drawnW) * Math.min(H, drawnH)) / (W * H);
  const shrink = theme.scene.strip.width / (themeStrip.get(theme) ?? theme.scene.strip.width);
  const vx = Math.max(0, -x / scale);
  const vy = Math.max(0, -y / scale);
  const mark: Rect | null = planned;
  return {
    key: `${cut}:${slotIndexes.join(",")}`,
    theme,
    cut,
    slotIndexes,
    layout,
    scale,
    offset: { x, y },
    safe,
    mark,
    visible: {
      x: vx,
      y: vy,
      width: Math.min(scene.width - vx, W / scale),
      height: Math.min(scene.height - vy, H / scale),
    },
    bands,
    coverage,
    shrink: Math.min(1, shrink),
  };
}

/** A shrunk cut → the strip width of the cut it was made from (for `WallFitPlan.shrink`). */
const themeStrip = new WeakMap<WallTheme, number>();

/**
 * The cut with its photos at `factor` of their size: the strip (pair gap included) and the widest
 * photo, nothing else. The places, the line, the logo and the picture stay where they are.
 */
export function shrinkPhotos(theme: WallTheme, factor: number): WallTheme {
  const { strip } = theme.scene;
  const r = (v: number) => Math.round(v * factor * 10) / 10;
  const out: WallTheme = {
    ...theme,
    wideMax: r(theme.wideMax),
    scene: {
      ...theme.scene,
      strip: {
        ...strip,
        width: r(strip.width),
        height: r(strip.height),
        ...(strip.pairGap !== undefined && { pairGap: r(strip.pairGap) }),
      },
    },
  };
  themeStrip.set(out, themeStrip.get(theme) ?? strip.width);
  return out;
}

/** How good a plan is: photos and their size, against bands and against cropping the picture. */
function score(plan: WallFitPlan): number {
  const k = plan.slotIndexes.length;
  const { scene } = plan.theme;
  const shown = (plan.visible.width * plan.visible.height) / (scene.width * scene.height);
  return (
    k ** WALL_FIT.slotWeight *
    (plan.scale * plan.shrink) ** 2 *
    plan.coverage ** WALL_FIT.bandWeight *
    shown ** WALL_FIT.cropWeight
  );
}

/**
 * The best plan for this theme on this screen. `prefer` is the key of the plan on screen now: it
 * wins near-ties (`WALL_FIT.stickiness`). Ties then go to more photos, then to the logo nearer the
 * middle of the screen (2026-12-05, a user request), then to the theme's own cut,
 * then to the run closest to the middle of the picture. Null for a screen with no size.
 */
export interface WallFitOptions {
  lite?: boolean;
  prefer?: string | null;
  /**
   * Hang at least this many photos (`/wall?photos=N`, a person's choice for one screen): the
   * planner then picks among the plans with that many or more, so more of the picture shows and
   * the photos hang smaller, with bands where they need the room. Never more than the cut has.
   * The landscape minimum also applies.
   */
  minSlots?: number;
}

export function planWallFit(
  theme: WallTheme,
  screen: FitScreen,
  options: WallFitOptions = {},
): WallFitPlan | null {
  const chosen = chooseFit(theme, screen, options);
  if (!chosen || chosen.plan.coverage > FULL_BLEED) return chosen?.plan ?? null;
  // A band at full size: the same places with smaller photos, when that covers the screen.
  const smaller = fullerPlan(theme, screen, options, chosen.free);
  if (smaller) return smaller;
  // Still a band: fewer photos may cover a portrait screen. Landscape screens keep at least
  // four available places, even if the picture needs bands; fitChoices excludes smaller runs.
  return chosen.fewer ?? chosen.plan;
}

/**
 * The plan for a window that would show a band at the photos' full size: of the cuts with their
 * photos made smaller (down to `WALL_FIT.shrinkMin`), the ones that cover the whole screen, chosen
 * the way `planWallFit` chooses (the most photos, at least `fullBleedMinSlots`, each at least
 * `morePhotosMinScale` of the full-size best plan's size; then the score, which prefers the least
 * shrink). Null when none does.
 */
function fullerPlan(
  theme: WallTheme,
  screen: FitScreen,
  options: WallFitOptions,
  free: WallFitPlan,
): WallFitPlan | null {
  let found: { plan: WallFitPlan; value: number } | null = null;
  const steps = Math.round((1 - WALL_FIT.shrinkMin) / WALL_FIT.shrinkStep);
  for (let i = 1; i <= steps; i++) {
    const factor = 1 - i * WALL_FIT.shrinkStep;
    const pick = fitChoices(theme, screen, options, factor)?.bleed;
    if (!pick) continue;
    for (const size of [...pick.keys()].sort((a, b) => b - a)) {
      if (size < WALL_FIT.fullBleedMinSlots) break;
      const plan = pick.get(size)!;
      if (!retainsPhotoSize(plan, pick, screen)) continue;
      if (plan.scale * plan.shrink < WALL_FIT.morePhotosMinScale * free.scale) continue;
      const value = size * 1e6 + score(plan);
      if (!found || value > found.value) found = { plan, value };
      break;
    }
  }
  return found?.plan ?? null;
}

/**
 * The current venue favors a large four-place layout over a fifth photo when the fifth
 * forces significantly smaller photos. Explicit higher minimums
 * are unaffected: they have no four-place candidate. Full-bleed choices are considered first.
 */
export function retainsPhotoSize(
  plan: WallFitPlan,
  bySize: ReadonlyMap<number, WallFitPlan>,
  screen: FitScreen,
): boolean {
  const four = bySize.get(WALL_FIT.landscapeMinSlots);
  if (!four || screen.width <= screen.height || plan.slotIndexes.length <= four.slotIndexes.length)
    return true;
  const height = (p: WallFitPlan) => p.theme.scene.strip.height * p.scale;
  return height(plan) >= WALL_FIT.landscapeExtraMinHeight * height(four);
}

/** `planWallFit` at the photos' full size, with the size the photos are measured against. */
function chooseFit(
  theme: WallTheme,
  screen: FitScreen,
  options: WallFitOptions,
): { plan: WallFitPlan; free: WallFitPlan; fewer: WallFitPlan | null } | null {
  const found = fitChoices(theme, screen, options);
  if (!found) return null;
  const { best, free, bySize, bleed } = found;
  const leewayOf = (plan: WallFitPlan) =>
    options.prefer && plan.key === options.prefer ? WALL_FIT.stickiness : 1;
  const fewer =
    [...bleed.keys()]
      .filter((size) => size < WALL_FIT.fullBleedMinSlots)
      .sort((a, b) => b - a)
      .map((size) => bleed.get(size)!)
      .find((plan) => plan.scale * leewayOf(plan) >= WALL_FIT.morePhotosMinScale * free.scale) ??
    null;
  // A whole screen of picture first: the most photos that leave no band.
  for (const size of [...bleed.keys()].sort((a, b) => b - a)) {
    if (size < WALL_FIT.fullBleedMinSlots) break;
    const plan = bleed.get(size)!;
    if (!retainsPhotoSize(plan, bleed, screen)) continue;
    if (plan.scale * leewayOf(plan) >= WALL_FIT.morePhotosMinScale * free.scale)
      return { plan, free, fewer };
  }
  // The most photos whose size stays within reach of the best plan's (the plan on screen gets
  // the same leeway as in the score, so a resize does not flip between two counts).
  const covers = Math.min(WALL_FIT.morePhotosMinCoverage, free.coverage);
  for (const size of [...bySize.keys()].sort((a, b) => b - a)) {
    const plan = bySize.get(size)!;
    const leeway = leewayOf(plan);
    if (
      plan.scale * leeway >= WALL_FIT.morePhotosMinScale * free.scale &&
      plan.coverage >= covers &&
      retainsPhotoSize(plan, bySize, screen)
    )
      return { plan, free, fewer };
  }
  const fallback = retainsPhotoSize(best, bySize, screen)
    ? best
    : bySize.get(WALL_FIT.landscapeMinSlots)!;
  return { plan: fallback, free, fewer };
}

/**
 * What the planner chooses from: the best-scored plan of all (`free`, whatever was asked for: the
 * size photos are measured against), the best-scored plan that hangs what was asked (`best`), and
 * the best-scored plan for each number of photos that was asked (`bySize`), and of those, for each
 * number, the best that leaves no band (`bleed`). Exported for tests.
 */
export function fitChoices(
  theme: WallTheme,
  screen: FitScreen,
  { lite = false, prefer = null, minSlots = 0 }: WallFitOptions = {},
  /** The photos' size as a share of each cut's own (`shrinkPhotos`); 1 = full size. */
  factor = 1,
): {
  best: WallFitPlan;
  free: WallFitPlan;
  bySize: Map<number, WallFitPlan>;
  bleed: Map<number, WallFitPlan>;
} | null {
  const W = screen.width;
  const H = screen.height;
  if (!(W > 0) || !(H > 0)) return null;
  const s: FitScreen = { width: W, height: H };

  const slotsOf = (look: WallTheme) =>
    lite
      ? look.liteSlots.filter((i) => i < look.scene.slots.length).length
      : look.scene.slots.length;
  const asked = Math.max(W > H ? WALL_FIT.landscapeMinSlots : 0, Math.floor(minSlots) || 0);
  const most = Math.max(...themeCuts(theme).map((c) => slotsOf(c.theme)));

  let best: { plan: WallFitPlan; value: number; tie: number[] } | null = null;
  /** The best plan of all, whatever was asked for: the size the photos are measured against. */
  let free: { plan: WallFitPlan; value: number; tie: number[] } | null = null;
  /** The best plan for each number of photos. */
  const bySize = new Map<number, { plan: WallFitPlan; value: number; tie: number[] }>();
  /** The best plan for each number of photos among those that cover the whole screen. */
  const bleed = new Map<number, { plan: WallFitPlan; value: number; tie: number[] }>();
  for (const { cut, theme: full } of themeCuts(theme)) {
    const look = factor < 1 ? shrinkPhotos(full, factor) : full;
    const all = look.scene.slots.map((_, i) => i);
    const allowed = lite ? look.liteSlots.filter((i) => i < all.length) : all;
    if (!allowed.length) continue;
    // A cut with fewer slots than were asked for is out, unless no cut has that many.
    const cutAsked = allowed.length >= Math.min(asked, most);
    const fewest = Math.min(Math.max(WALL_FIT.minSlots, asked), allowed.length);
    for (let size = allowed.length; size >= Math.min(WALL_FIT.minSlots, allowed.length); size--) {
      const isAsked = cutAsked && size >= fewest;
      for (const run of runs(allowed, size)) {
        const plan = planFor(look, cut, run, s, lite);
        let value = score(plan);
        if (prefer && plan.key === prefer) value *= WALL_FIT.stickiness;
        const mid = (plan.safe.x + plan.safe.width / 2) / look.scene.width;
        // Higher is better, compared in order after `value`.
        // How far the logo is from the middle of the screen, in thousandths of its width.
        const off = plan.mark
          ? Math.round(
              Math.abs(
                (plan.offset.x + (plan.mark.x + plan.mark.width / 2) * plan.scale) / W - 0.5,
              ) * 1000,
            )
          : 0;
        const tie = [size, -off, cut === -1 ? 1 : 0, -Math.abs(mid - 0.5)];
        const beats = (other: { value: number; tie: number[] } | null | undefined) =>
          !other ||
          value > other.value * (1 + 1e-9) ||
          (Math.abs(value - other.value) <= other.value * 1e-9 && compare(tie, other.tie) > 0);
        if (beats(free)) free = { plan, value, tie };
        if (!isAsked) continue;
        if (beats(best)) best = { plan, value, tie };
        if (beats(bySize.get(size))) bySize.set(size, { plan, value, tie });
        if (plan.coverage > FULL_BLEED && beats(bleed.get(size)))
          bleed.set(size, { plan, value, tie });
      }
    }
  }
  if (!best || !free) return null;
  return {
    best: best.plan,
    free: free.plan,
    bySize: new Map([...bySize].map(([n, c]) => [n, c.plan])),
    bleed: new Map([...bleed].map(([n, c]) => [n, c.plan])),
  };
}

const compare = (a: number[], b: number[]) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
};
