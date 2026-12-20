/**
 * A wall scene as numbers: where the line runs in the background picture and the places a strip
 * hangs (one per theme, config/wall-themes.ts). Pure, so tests can check every slot of every
 * theme against its picture.
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WallSceneConfig {
  width: number;
  height: number;
  line: { midX: number; y0: number; curve: number };
  /**
   * The box of a 1:3 strip. `pairGap` (px of this picture, D141) is the space between two strips
   * sharing a place where the picture has room for more than the default
   * (`STRIP_PAIR_GAP` of a strip's width); a pair is still never wider than the place.
   */
  strip: { width: number; height: number; drop: number; pairGap?: number };
  slots: readonly { x: number; tilt: number }[];
}

export interface SlotPlace {
  /** Clip position on the line (top centre of the strip). */
  x: number;
  y: number;
  /** Tilt in degrees, around the clip. */
  tilt: number;
  /** Box the photo is fitted into (object-contain), hanging below the clip. */
  box: Rect;
}

export interface SceneLayout {
  width: number;
  height: number;
  slots: SlotPlace[];
}

/** Height of the line at x (the Figma curve: highest in the middle, dipping to the sides). */
export function lineYAt(line: WallSceneConfig["line"], x: number): number {
  return line.y0 - line.curve * (x - line.midX) ** 2;
}

/** Every slot, or only `only` (low-spec mode), in left-to-right order. */
export function wallLayout(scene: WallSceneConfig, only?: readonly number[]): SceneLayout {
  const { strip } = scene;
  const slots = scene.slots
    .filter((_, i) => !only || only.includes(i))
    .map(({ x, tilt }) => {
      const y = lineYAt(scene.line, x);
      return {
        x,
        y,
        tilt,
        box: {
          x: x - strip.width / 2,
          y: y + strip.drop,
          width: strip.width,
          height: strip.height,
        },
      };
    });
  return { width: scene.width, height: scene.height, slots };
}

/** "3840x1080" → {width, height}; null for anything else (sizes 320–16384 px). */
export function parseCanvas(raw: string | null | undefined) {
  const m = /^\s*(\d{3,5})\s*[xX×]\s*(\d{3,5})\s*$/.exec(raw ?? "");
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  const ok = (n: number) => n >= 320 && n <= 16384;
  return ok(width) && ok(height) ? { width, height } : null;
}

/**
 * A guest's own phone photo (D66) hangs as a card, not a strip: a 1:3 strip box would shrink a
 * landscape phone photo to a stamp. The card is centred on the same clip, wider than a strip and
 * no taller, so it never reaches a neighbour (slots are ≥ 510 px apart in the Figma scene) and
 * stays inside the scene. The photo is fitted inside (never cropped: the guest chose the crop).
 */
export const PHONE_CARD = { width: 340, photoHeight: 380, margin: 16, caption: 46 } as const;

/**
 * A booth photo whose frame is not a 1:3 strip (the STUDIO SHALOM 2×2, 4:5, D77) hangs at the
 * phone card's width, centred on the same clip, never taller than a strip. Inside a strip box it
 * would shrink to a stamp. Null for strips: they keep the strip box.
 */
export function framedPhotoBox(
  place: SlotPlace,
  frame: { width: number; height: number },
  /** The theme's widest box for such a photo (config/wall-themes.ts `wideMax`). */
  wideMax: number = PHONE_CARD.width,
): Rect | null {
  const aspect = frame.width / frame.height;
  if (Math.abs(aspect - place.box.width / place.box.height) < 0.05) return null;
  const width = Math.min(wideMax, place.box.height * aspect);
  return { x: place.x - width / 2, y: place.box.y, width, height: width / aspect };
}

/**
 * The drawn twine of a theme whose picture has no line: an SVG path along the same curve the
 * slots use (a parabola is exactly one quadratic Bézier: the control point is where the end
 * tangents meet).
 */
export function ropePath(line: WallSceneConfig["line"], x1: number, x2: number): string {
  const slope = (x: number) => -2 * line.curve * (x - line.midX);
  const y1 = lineYAt(line, x1);
  const y2 = lineYAt(line, x2);
  const cx = (x1 + x2) / 2;
  const cy = y1 + slope(x1) * (cx - x1);
  const n = (v: number) => Math.round(v * 10) / 10;
  return `M${n(x1)} ${n(y1)} Q${n(cx)} ${n(cy)} ${n(x2)} ${n(y2)}`;
}

/**
 * The rope photographs (D119, GPT Image, `public/wall/rope/`): a straight jute rope cut to a
 * seamless run of eight twists, and its two ends knotted round a brass nail. Sizes are the files'
 * own px; the rope's body is `body` px thick in all three (`top` = where the body starts in the
 * tile). `anchor` is the nail in an end (the line's end point sits under its knot, on the rope's
 * centre); `join` is where that end's rope has faded out into the tiled rope.
 */
export const WALL_ROPE = {
  tile: { src: "/wall/rope/rope-tile.png", w: 395, h: 54, top: 3.2 },
  body: 48,
  left: {
    src: "/wall/rope/rope-end-left.png",
    w: 176,
    h: 240,
    anchorX: 57.2,
    anchorY: 91.1,
    joinX: 118.1,
  },
  right: {
    src: "/wall/rope/rope-end-right.png",
    w: 188,
    h: 259,
    anchorX: 130,
    anchorY: 100.1,
    joinX: 57.8,
  },
} as const;

/**
 * One picture placed along the line: turned `angle` degrees about the point (`x`, `y`) on the
 * line, and drawn `w × h` px with its top-left corner at (`dx`, `dy`) from that point.
 */
export interface RopePiece {
  x: number;
  y: number;
  angle: number;
  dx: number;
  dy: number;
  w: number;
  h: number;
}

/**
 * The rope of a theme whose picture has no line, laid along the curve the slots use from `x1` to
 * `x2` and `width` px thick: a knotted end at each point (the nail's knot on the line) and,
 * between them, one tile after another, each turned to the curve's slope where it starts (the sag
 * is gentle, so the twist runs on unbroken). The last tile is cut short (`w` < the tile's width)
 * a little past the right end's join, under that end's faded rope.
 */
export function ropePieces(
  line: WallSceneConfig["line"],
  x1: number,
  x2: number,
  width: number,
): { tiles: RopePiece[]; left: RopePiece; right: RopePiece } {
  const k = width / WALL_ROPE.body;
  const slope = (x: number) => -2 * line.curve * (x - line.midX);
  const deg = (a: number) => (a * 180) / Math.PI;
  const { tile, left: L, right: R } = WALL_ROPE;
  const end = (x: number, e: typeof L | typeof R): RopePiece => ({
    x,
    y: lineYAt(line, x),
    angle: deg(Math.atan(slope(x))),
    dx: -e.anchorX * k,
    dy: -e.anchorY * k,
    w: e.w * k,
    h: e.h * k,
  });
  const overlap = width / 2;
  const start = x1 + (L.joinX - L.anchorX) * k - overlap;
  const stop = x2 - (R.anchorX - R.joinX) * k + overlap;
  const tw = tile.w * k;
  const th = tile.h * k;
  const centre = (tile.top + WALL_ROPE.body / 2) * k;
  const tiles: RopePiece[] = [];
  for (let x = start; x < stop - 0.5;) {
    const a = Math.atan(slope(x));
    const w = Math.min(tw, (stop - x) / Math.cos(a));
    tiles.push({ x, y: lineYAt(line, x), angle: deg(a), dx: 0, dy: -centre, w, h: th });
    x += tw * Math.cos(a);
  }
  return { tiles, left: end(x1, L), right: end(x2, R) };
}

/**
 * Grow the phone card in the same available box as framed photos, preserving its proportions.
 * Keep the original size when the cut cannot spare more room, and cap the increase at 18%.
 */
export function phoneCardBox(place: SlotPlace, wideMax: number = PHONE_CARD.width): Rect {
  const height = PHONE_CARD.margin + PHONE_CARD.photoHeight + PHONE_CARD.caption;
  const scale = Math.max(1, Math.min(1.18, wideMax / PHONE_CARD.width, place.box.height / height));
  const width = PHONE_CARD.width * scale;
  return { x: place.x - width / 2, y: place.box.y, width, height: height * scale };
}

/**
 * Two tall strips sharing one slot (2026-11-28, "세로로 길쭉한 템플릿은 맥시멈 8개까지"): side by
 * side, centred on the slot's clip, together never wider than the widest photo the slot is sized
 * for (`slotEnvelope`: the theme's `wideMax`, the phone card or the strip) and never taller than a
 * strip, so a pair reaches no further than any single photo in that slot. They hang and swing as
 * one, about the slot's clip. A strip is made narrower only when the pair would not fit at full
 * size.
 */
export function stripPairBoxes(
  place: SlotPlace,
  strip: WallSceneConfig["strip"],
  wideMax: number = PHONE_CARD.width,
): [Rect, Rect] {
  const room = Math.max(wideMax, PHONE_CARD.width, strip.width);
  const gap = strip.pairGap ?? Math.round(strip.width * STRIP_PAIR_GAP);
  const width = Math.min(strip.width, (room - gap) / 2);
  const height = (width * strip.height) / strip.width;
  const left = place.x - width - gap / 2;
  const y = place.box.y;
  return [
    { x: left, y, width, height },
    { x: left + width + gap, y, width, height },
  ];
}

/** Space between the two strips of a pair, as a share of a strip's width, unless the strip names its own (`pairGap`). */
export const STRIP_PAIR_GAP = 0.1;

/** A frame of the strip's own shape (1:3): such photos may hang two to a slot. */
export function isStripShape(
  frame: { width: number; height: number },
  strip: WallSceneConfig["strip"],
): boolean {
  return Math.abs(frame.width / frame.height - strip.width / strip.height) < 0.05;
}
