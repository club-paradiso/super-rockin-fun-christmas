import { defaultEntrance } from "@/lib/wall/entrance";
// @vitest-environment node
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ALL_FRAMES as FRAMES, getFrame } from "@/config/frames";
import {
  DEFAULT_WALL_THEME,
  WALL_THEMES,
  defaultWallLook,
  getWallTheme,
} from "@/config/wall-themes";
import {
  framedPhotoBox,
  lineYAt,
  phoneCardBox,
  ropePath,
  ropePieces,
  stripPairBoxes,
  WALL_ROPE,
  wallLayout,
  type Rect,
} from "@/lib/wall/layout";
import { readFileSync } from "node:fs";
import { slotEnvelope, themeCuts, wordmarkBox } from "@/lib/wall/fit";
import { DEFAULT_PRIORITY } from "@/lib/wall/priority";
import {
  ROTATE_MINUTES,
  WALL_LOGO,
  activeThemeId,
  clipReach,
  fitTheme,
  normalizeLook,
  storableLook,
  type WallTheme,
} from "@/lib/wall/themes";

const file = (publicPath: string) => path.join(process.cwd(), "public", publicPath);
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Every theme is data (D85), so every theme gets the same checks: the picture is the wall canvas,
 * photos of every format hang inside it without touching a neighbour, and the wordmark is never
 * behind a photo. A theme's cut for another screen shape (D91) is checked the same way.
 */
const LOOKS: (readonly [string, WallTheme, boolean])[] = WALL_THEMES.flatMap((t) => [
  [t.id, t, false] as const,
  ...(t.variants ?? []).map(
    (v) => [`${t.id} @ ${v.scene.width}×${v.scene.height}`, { ...t, ...v }, true] as const,
  ),
]);

describe.each(LOOKS)("wall theme %s", (_id, theme, isCut) => {
  const layout = wallLayout(theme.scene);
  const frames = FRAMES.map((f) => ({ id: f.id, width: f.outputWidth, height: f.outputHeight }));
  /** The box a photo of each kind takes in a slot: strip, every booth frame, phone card. */
  const boxesIn = (i: number): Rect[] => {
    const place = layout.slots[i]!;
    return [
      place.box,
      phoneCardBox(place),
      ...frames.map((f) => framedPhotoBox(place, f, theme.wideMax) ?? place.box),
    ];
  };

  it("has a 3840 × 1080 picture (3096 × 1290 for a board cut), a preview and its clip, all bundled", async () => {
    // A cut is either a new picture for the board (3096 × 1290) or the theme's own picture with
    // its tag at another place (the 32:9 pictures on a board, 2026-12-05).
    const recut = isCut && theme.background.includes(".board.");
    expect([theme.scene.width, theme.scene.height]).toEqual(recut ? [3096, 1290] : [3840, 1080]);
    const bg = await sharp(file(theme.background)).metadata();
    expect([bg.width, bg.height]).toEqual([theme.scene.width, theme.scene.height]);
    // The 2× picture for screens that enlarge the scene: the same picture at twice the pixels.
    if (theme.status === "current") {
      expect(theme.background2x, "2× picture").toBeTruthy();
      const hd = await sharp(file(theme.background2x!)).metadata();
      expect([hd.width, hd.height]).toEqual([2 * theme.scene.width, 2 * theme.scene.height]);
    }
    const preview = await sharp(file(theme.preview)).metadata();
    expect([preview.width, preview.height]).toEqual([640, 180]);
    if (theme.hang.kind === "clip") {
      for (const src of [theme.hang.image, ...(theme.hang.images ?? [])]) {
        expect(existsSync(file(src)), src).toBe(true);
        // Every picture of one clip has the clip's own shape, so a swap never moves a photo.
        if (src.endsWith(".png")) {
          const m = await sharp(file(src)).metadata();
          expect(m.hasAlpha, src).toBe(true);
          expect(m.width! / m.height!).toBeCloseTo(theme.hang.width / theme.hang.height, 2);
        }
      }
    }
    expect(theme.fallbackColor).toMatch(/^#[0-9A-Fa-f]{6}$/);
    expect(theme.name.length).toBeGreaterThan(3);
  });

  it("hangs every slot on the line, strips 1:3, inside the picture", () => {
    expect(layout.slots.length).toBeGreaterThanOrEqual(4);
    for (const s of layout.slots) {
      expect(s.y).toBeCloseTo(lineYAt(theme.scene.line, s.x), 6);
      expect(s.box.width / s.box.height).toBeCloseTo(1 / 3, 2);
      expect(Math.abs(s.tilt)).toBeLessThanOrEqual(1.2);
    }
    expect(layout.slots.map((s) => s.x)).toEqual(
      [...layout.slots.map((s) => s.x)].sort((a, b) => a - b),
    );
  });

  it("keeps a photo of every format inside the picture, at its own proportions", () => {
    layout.slots.forEach((place, i) => {
      for (const b of boxesIn(i)) {
        expect(b.x).toBeGreaterThan(0);
        expect(b.x + b.width).toBeLessThan(layout.width);
        expect(b.y).toBeGreaterThan(0);
        // 40 px clear of the bottom edge: the ledge / sill / floor of the picture.
        expect(b.y + b.height).toBeLessThan(layout.height - 40);
        expect(b.x + b.width / 2).toBeCloseTo(place.x, 6);
      }
      for (const f of frames) {
        const b = framedPhotoBox(place, f, theme.wideMax);
        if (!b) continue;
        expect(b.width / b.height).toBeCloseTo(f.width / f.height, 3);
        expect(b.width).toBeLessThanOrEqual(theme.wideMax);
        expect(b.height).toBeLessThanOrEqual(place.box.height + 0.001);
      }
    });
  });

  it("never lets neighbours touch, whatever formats hang side by side", () => {
    for (let i = 1; i < layout.slots.length; i++) {
      const widestLeft = Math.max(...boxesIn(i - 1).map((b) => b.x + b.width));
      const widestRight = Math.min(...boxesIn(i).map((b) => b.x));
      // At least 30 px of the picture between two photos (tilt needs a little room too).
      expect(widestRight - widestLeft).toBeGreaterThanOrEqual(30);
    }
  });

  it("a landscape frame hangs wide, not as a stamp inside a strip box", () => {
    const card = getFrame("shalom-card");
    expect(card.outputWidth).toBeGreaterThan(card.outputHeight);
    const b = framedPhotoBox(
      layout.slots[0]!,
      { width: card.outputWidth, height: card.outputHeight },
      theme.wideMax,
    )!;
    expect(b.width).toBeGreaterThan(layout.slots[0]!.box.width * 1.5);
  });

  it("keeps the logo at its own place, clear of every photo and clip, inside the picture", () => {
    if (!theme.wordmark) return;
    // The logo belongs to the picture (D116): it stays where the theme puts it, on every screen.
    const box = wordmarkBox(theme)!;
    const band = { x: box.x - 4, y: box.y - 4, width: box.width + 8, height: box.height + 8 };
    const bands: Rect[] = [band];
    expect(band.x).toBeGreaterThanOrEqual(0);
    expect(band.x + band.width).toBeLessThanOrEqual(layout.width);
    expect(band.y).toBeGreaterThanOrEqual(0);
    expect(band.y + band.height).toBeLessThanOrEqual(layout.height);
    // Readable across a room on a 1080-line wall: the main capitals (PEACEMAKERS, or the whole
    // one-line form) at least 38 scene px tall (a tag's paper adds contrast, so it may be 36), D117.
    const letters = theme.wordmark.size * WALL_LOGO[theme.wordmark.form].letters;
    expect(letters).toBeGreaterThanOrEqual(theme.wordmark.tone === "label" ? 36 : 38);
    // Pegs painted in the picture hang all along the line, not only at the slots.
    if (theme.hang.kind === "in-picture") {
      for (const b of bands)
        for (let x = b.x; x <= b.x + b.width; x += 10)
          expect(lineYAt(theme.scene.line, x) - clipReach(theme.hang)).toBeGreaterThan(
            b.y + b.height,
          );
    }
    layout.slots.forEach((place, i) => {
      for (const band of bands) {
        expect(overlaps(band, slotEnvelope(place, theme))).toBe(false);
        for (const b of boxesIn(i)) {
          // The photo box plus what holds it (the clip reaches above the line, plus a margin).
          const reach = clipReach(theme.hang) + 4;
          const withClip = { ...b, y: place.y - reach, height: b.height + (b.y - place.y) + reach };
          expect(overlaps(band, withClip)).toBe(false);
        }
      }
    });
  });

  it("keeps protected scenery inside the picture and clear of photos at full swing", () => {
    for (const region of theme.protectedScenery ?? []) {
      expect(region.x).toBeGreaterThanOrEqual(0);
      expect(region.y).toBeGreaterThanOrEqual(0);
      expect(region.width).toBeGreaterThan(0);
      expect(region.height).toBeGreaterThan(0);
      expect(region.x + region.width).toBeLessThanOrEqual(layout.width);
      expect(region.y + region.height).toBeLessThanOrEqual(layout.height);
      for (const place of layout.slots)
        expect(overlaps(region, slotEnvelope(place, theme))).toBe(false);
      const mark = wordmarkBox(theme);
      if (mark) expect(overlaps(region, mark)).toBe(false);
    }
  });

  it("low-spec slots exist, and a drawn rope spans every slot", () => {
    expect(theme.liteSlots.length).toBeGreaterThanOrEqual(3);
    for (const i of theme.liteSlots) expect(layout.slots[i]).toBeDefined();
    if (theme.rope) {
      expect(theme.rope.x1).toBeLessThan(layout.slots[0]!.x);
      expect(theme.rope.x2).toBeGreaterThan(layout.slots.at(-1)!.x);
      expect(ropePath(theme.scene.line, theme.rope.x1, theme.rope.x2)).toMatch(
        /^M[\d.]+ [\d.]+ Q[\d.]+ [\d.]+ [\d.]+ [\d.]+$/,
      );
    }
    // A picture with its own pegs draws no clip and hangs the photo right under the peg.
    if (theme.hang.kind === "in-picture") expect(theme.scene.strip.drop).toBe(0);
    if (theme.hang.kind === "clip") {
      const { hang } = theme;
      // The clip grips the photo: its bottom reaches below the strip top, and it stays in the picture.
      expect(hang.height - hang.lineY).toBeGreaterThan(theme.scene.strip.drop);
      for (const place of layout.slots) expect(place.y - hang.lineY).toBeGreaterThan(0);
    }
  });
});

describe("the rope photographs (D119)", () => {
  it("are on disk at the sizes the layout uses", async () => {
    const { default: sharp } = await import("sharp");
    for (const pic of [WALL_ROPE.tile, WALL_ROPE.left, WALL_ROPE.right]) {
      const meta = await sharp(file(pic.src)).metadata();
      expect([meta.width, meta.height, meta.hasAlpha], pic.src).toEqual([pic.w, pic.h, true]);
    }
  });

  it.each(WALL_THEMES.filter((t) => t.rope).map((t) => [t.id, t] as const))(
    "%s: knots on the line at both nails, tiles end to end between them",
    (_id, theme) => {
      const { x1, x2, width } = theme.rope!;
      const line = theme.scene.line;
      const { tiles, left, right } = ropePieces(line, x1, x2, width);
      expect([left.x, left.y]).toEqual([x1, lineYAt(line, x1)]);
      expect([right.x, right.y]).toEqual([x2, lineYAt(line, x2)]);
      const k = width / WALL_ROPE.body;
      expect(tiles.length).toBeGreaterThan(5);
      // The first tile starts under the left knot's faded rope, the last ends under the right's.
      expect(tiles[0]!.x).toBeLessThan(x1 + (WALL_ROPE.left.joinX - WALL_ROPE.left.anchorX) * k);
      const last = tiles.at(-1)!;
      const lastEnd = last.x + last.w * Math.cos((last.angle * Math.PI) / 180);
      expect(lastEnd).toBeGreaterThan(x2 - (WALL_ROPE.right.anchorX - WALL_ROPE.right.joinX) * k);
      expect(lastEnd).toBeLessThan(x2);
      for (let i = 1; i < tiles.length; i++) {
        const a = tiles[i - 1]!;
        const b = tiles[i]!;
        // Each tile is a whole twist run and starts where the one before it ends: no gap, no
        // overlap, so the twist runs on unbroken; every tile's rope sits on the curve.
        expect(a.w).toBeCloseTo(WALL_ROPE.tile.w * k, 6);
        expect(b.x - a.x).toBeCloseTo(a.w * Math.cos((a.angle * Math.PI) / 180), 6);
        expect(b.y).toBeCloseTo(lineYAt(line, b.x), 6);
        expect(Math.abs(b.angle - a.angle)).toBeLessThan(0.5);
      }
    },
  );
});

describe("the wall logo (D117)", () => {
  it("is 평화의 벽 · THE WALL OF PEACEMAKERS in two forms, outlined, at the aspect the planner uses", () => {
    for (const form of Object.keys(WALL_LOGO) as (keyof typeof WALL_LOGO)[]) {
      const { src, aspect, letters } = WALL_LOGO[form];
      const svg = readFileSync(file(src), "utf8");
      const [, , w, h] = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/
        .exec(svg)!
        .slice(1)
        .map(Number);
      expect(w! / h!, form).toBeCloseTo(aspect, 2);
      // Outlined paths only: the wall never depends on a web font for its logo.
      expect(svg).not.toMatch(/<text/);
      expect(letters).toBeGreaterThan(0);
      expect(letters).toBeLessThanOrEqual(1);
    }
  });

  it("changes with the background: some pictures use the basic form, others the one-line form", () => {
    const forms = new Set(WALL_THEMES.map((t) => t.wordmark?.form));
    expect(forms).toEqual(new Set(["stack", "line"]));
  });
});

describe("a theme cut for the screen's shape (D91)", () => {
  const board = (id: string) => getWallTheme(id).variants?.[0];
  const S = ["peace-wall", "snowy-chapel", "star-of-peace", "bethlehem"];
  /** 32:9 pictures whose logo is elsewhere on a board, in its middle (same picture). */
  const TAG = ["sunset-window", "pastel-coast", "festive-lights", "winter-sea"];
  /** Board cuts with a strip of their own, larger than the theme's (D138). */
  const LARGER_ON_BOARD = ["star-of-peace", "bethlehem", "peace-wall", "snowy-chapel"];
  /** Board cuts that hang one place fewer than the theme's picture, for larger strips (D145). */
  const FOUR_ON_BOARD = ["peace-wall", "snowy-chapel"];
  const boardPlaces = (id: string) =>
    FOUR_ON_BOARD.includes(id) ? 4 : getWallTheme(id).scene.slots.length;
  /** A 16:9 photograph: a board cut of its own height, from the same photograph (D147). */
  const PHOTO = ["waterfall-sanctuary"];

  it("the four 3:1 themes have a board cut; the four 32:9 themes a board look of the same picture", () => {
    for (const t of WALL_THEMES) {
      expect(t.variants?.length ?? 0, t.id).toBe(
        S.includes(t.id) || TAG.includes(t.id) || PHOTO.includes(t.id) ? 1 : 0,
      );
      if (!TAG.includes(t.id)) continue;
      const look = t.variants![0]!;
      expect(look.background).toBe(t.background);
      expect(look.background2x).toBe(t.background2x);
      // The same picture and places; the strip may be larger on a board (D144, a user request),
      // never smaller, and a pair never wider than the widest photo allows.
      expect(look.scene).toEqual({ ...t.scene, slots: look.scene.slots, strip: look.scene.strip });
      expect(look.scene.strip.height, t.id).toBeGreaterThan(t.scene.strip.height);
      expect(look.scene.strip.width * 3).toBeCloseTo(look.scene.strip.height, 6);
      expect(look.wideMax, t.id).toBeGreaterThanOrEqual(t.wideMax);
      expect(look.scene.slots).toEqual(t.scene.slots);
      expect(look.wordmark).toEqual({ ...t.wordmark!, x: look.wordmark!.x });
      expect(look.wordmark!.x).not.toBe(t.wordmark!.x);
    }
  });

  it("a board cut hangs four places or more (as many as the theme, or four where D145 enlarged the strips), and keeps its cross", () => {
    for (const id of S) {
      const t = getWallTheme(id);
      const cut = board(id)!;
      expect(cut.scene.slots, id).toHaveLength(boardPlaces(id));
      expect(cut.scene.slots.length, id).toBeGreaterThanOrEqual(4);
      // The snowy chapel's board lets the photos cover the chapel (D143, a user decision: they
      // hang in the middle of the board); never the cross.
      expect(cut.protectedScenery?.length, id).toBe(
        t.protectedScenery!.length - (id === "snowy-chapel" ? 1 : 0),
      );
      // The cross column reaches the board's right edge and is at least 480 px wide: all of it.
      const cross = cut.protectedScenery![0]!;
      expect(cross.x + cross.width, id).toBeCloseTo(3096, 0);
      expect(cross.width, id).toBeGreaterThan(480);
      // From the top of the post to its foot (`crossSpan`, 2026-12-12): sky above and floor
      // below may leave a wider screen; the cross never does.
      // Measured in each board picture: top of the post, its foot.
      const [top, foot] = (
        {
          "peace-wall": [180, 1040],
          "snowy-chapel": [190, 1100],
          "star-of-peace": [330, 1100],
          bethlehem: [240, 1110],
        } as Record<string, [number, number]>
      )[id]!;
      expect(cross.y, id).toBeLessThanOrEqual(top - 20);
      expect(cross.y + cross.height, id).toBeGreaterThanOrEqual(foot + 20);
    }
  });

  it("a 3096 × 1290 board gets the board cut; the 32:9 themes keep their picture", () => {
    for (const t of WALL_THEMES) {
      const fit = fitTheme(t, 3096 / 1290);
      expect(fit.id).toBe(t.id);
      const recut = S.includes(t.id) || PHOTO.includes(t.id);
      expect(fit.scene.width, t.id).toBe(recut ? 3096 : t.scene.width);
      if (recut) expect(fit.background).toBe(`/wall/themes/${t.id}.board.jpg`);
      else expect(fit.background).toBe(t.background);
    }
  });

  it("a 32:9 wall keeps the original; an unknown shape keeps it too; 16:9 is closer to 2.4:1", () => {
    for (const t of WALL_THEMES) {
      expect(fitTheme(t, 3840 / 1080)).toBe(t);
      expect(fitTheme(t, null)).toBe(t);
      expect(fitTheme(t, 0)).toBe(t);
    }
    expect(fitTheme(getWallTheme("peace-wall"), 16 / 9).scene.width).toBe(3096);
    // Halfway in ratio (geometric mean of 2.4 and 3.56) is where the choice flips.
    const flip = Math.sqrt(2.4 * (3840 / 1080));
    expect(fitTheme(getWallTheme("peace-wall"), flip * 0.99).scene.width).toBe(3096);
    expect(fitTheme(getWallTheme("peace-wall"), flip * 1.01).scene.width).toBe(3840);
  });

  it("moves the line with the picture: the same point of the original, in either cut", () => {
    for (const id of S) {
      const base = getWallTheme(id);
      const cut = board(id)!;
      const k = 1290 / 682 / (3840 / 2048);
      const left = k * base.scene.line.midX - cut.scene.line.midX;
      const top = cut.scene.line.y0 / k - base.scene.line.y0;
      for (const x of [800, 1500, 2200, 2900]) {
        expect(lineYAt(cut.scene.line, k * x - left)).toBeCloseTo(
          k * (lineYAt(base.scene.line, x) + top),
          6,
        );
      }
      // Photos keep their size, or hang larger where the board cut has its own strip (D138:
      // never smaller); the logo keeps its size and the same point of the picture.
      if (LARGER_ON_BOARD.includes(id)) {
        expect(cut.scene.strip.height, id).toBeGreaterThan(base.scene.strip.height);
        expect(cut.scene.strip.drop, id).toBe(base.scene.strip.drop);
      } else expect(cut.scene.strip).toEqual(base.scene.strip);
      expect(cut.wordmark!.size).toBe(base.wordmark!.size);
      // …except where the board cut names its own place: the middle of the board (2026-12-05, a
      // user request), on the plaster (peace wall) and in the clear sky between the garlands
      // (snowy chapel, whose own point is behind the garland on the board).
      if (id === "peace-wall") {
        expect(cut.wordmark!.x).toBe(1548);
        expect(cut.wordmark!.y).toBeCloseTo(k * (base.wordmark!.y + top), -0.5);
        continue;
      }
      if (id === "snowy-chapel") {
        expect([cut.wordmark!.x, cut.wordmark!.y]).toEqual([1548, 160]);
        continue;
      }
      expect(cut.wordmark!.x).toBeCloseTo(k * base.wordmark!.x - left, -0.5);
      expect(cut.wordmark!.y).toBeCloseTo(k * (base.wordmark!.y + top), -0.5);
    }
  });

  it("no board cut hangs its strips small: at least 40 % of the board's height, four places (D138)", () => {
    // 2026-12-05, a user request: the photos on 성탄의 별 and 베들레헴 were the small ones on the
    // LED (a strip sized for 1080 lines in a 1290-line picture: 39.5 % and 34.9 % of its height),
    // and the answer was not to hang fewer.
    for (const id of S) {
      const base = getWallTheme(id);
      const cut = board(id)!;
      expect(cut.scene.slots.length, id).toBe(boardPlaces(id));
      expect(cut.scene.strip.height / cut.scene.height, id).toBeGreaterThanOrEqual(0.4);
      // Larger on the board for every format, not only for strips.
      const frame = { width: 1200, height: 1459 };
      const was = framedPhotoBox(wallLayout(base.scene).slots[0]!, frame, base.wideMax)!;
      const now = framedPhotoBox(wallLayout(cut.scene).slots[0]!, frame, cut.wideMax)!;
      if (LARGER_ON_BOARD.includes(id)) expect(now.width, id).toBeGreaterThan(was.width);
    }
    expect(LARGER_ON_BOARD.map((id) => board(id)!.scene.strip)).toEqual([
      { width: 190, height: 570, drop: 16, pairGap: 40 },
      { width: 174, height: 522, drop: 16 },
      { width: 225, height: 675, drop: 20 },
      { width: 212, height: 636, drop: 20 },
    ]);
    // D140: 성탄의 별 pays for the room between its places with the widest photo, not the strip.
    expect(board("star-of-peace")!.wideMax).toBe(420);
  });

  it("no photo of any format hangs over what the picture is about under the line (D138)", () => {
    const frames = FRAMES.map((f) => ({ width: f.outputWidth, height: f.outputHeight }));
    let checked = 0;
    for (const [name, theme] of LOOKS) {
      if (!theme.keepClear?.length) continue;
      const layout = wallLayout(theme.scene);
      for (const region of theme.keepClear) {
        expect(region.x, name).toBeGreaterThanOrEqual(0);
        expect(region.x + region.width, name).toBeLessThanOrEqual(layout.width);
        expect(region.y + region.height, name).toBeLessThanOrEqual(layout.height);
        // 8 px of the picture between any photo and the village, the manger or the sun.
        const kept = {
          x: region.x - 8,
          y: region.y - 8,
          width: region.width + 16,
          height: region.height + 16,
        };
        for (const place of layout.slots) {
          const boxes = [
            place.box,
            phoneCardBox(place),
            ...frames.map((f) => framedPhotoBox(place, f, theme.wideMax) ?? place.box),
            // Two strips sharing the place (D124).
            ...stripPairBoxes(place, theme.scene.strip, theme.wideMax),
          ];
          for (const b of boxes) expect(overlaps(kept, b), `${name} @ ${place.x}`).toBe(false);
          checked += boxes.length;
        }
      }
    }
    // Bethlehem's village and manger and the setting sun of 성탄의 별, on the board.
    expect(board("bethlehem")!.keepClear).toHaveLength(5);
    expect(board("star-of-peace")!.keepClear).toHaveLength(1);
    expect(checked).toBeGreaterThan(100);
  });

  it("the sanctuary photograph: one board cut from the same photograph, cross whole, photos larger", () => {
    const t = getWallTheme("waterfall-sanctuary");
    const cut = board(t.id)!;
    // Same photograph at the board's width: the board scale is 3096 / 3840, nothing cut at the sides.
    const k = 3096 / 3840;
    expect(cut.scene.line.midX).toBeCloseTo(k * t.scene.line.midX, 6);
    expect(cut.scene.slots).toHaveLength(t.scene.slots.length);
    expect(cut.scene.strip.height / cut.scene.height).toBeGreaterThanOrEqual(0.4);
    // The cross is in the middle: whole on the board, two photos on each side of it.
    const cross = cut.protectedScenery![0]!;
    expect(cross.x + cross.width / 2).toBeCloseTo(1548, -1);
    expect(cross.y).toBeGreaterThan(0);
    expect(cross.y + cross.height).toBeLessThan(1290);
    expect(cut.scene.slots.filter((s) => s.x < cross.x)).toHaveLength(2);
    expect(cut.scene.slots.filter((s) => s.x > cross.x + cross.width)).toHaveLength(2);
    // The picture script cuts where the config says (`top`, `boardTop`).
    const script = readFileSync(path.join(process.cwd(), "scripts/wall-backgrounds.mjs"), "utf8");
    const m = /id: "waterfall-sanctuary", top: (\d+), boardTop: (\d+)/.exec(script)!;
    expect(m).not.toBeNull();
    const [top, boardTop] = [Number(m[1]), Number(m[2])];
    expect(cut.scene.line.y0).toBeCloseTo(k * (t.scene.line.y0 + top - boardTop / k), 6);
  });

  // D148, D149: a moving part of a picture is part of the picture: inside it on every cut, the loop's
  // own shape (never stretched), its files present, silent, and only where the script cut it.
  it("a picture's loop lies inside it, in its own shape, on every cut", async () => {
    const withLoop = WALL_THEMES.filter((t) => t.loop);
    expect(withLoop.map((t) => t.id)).toEqual(["sunset-window", "waterfall-sanctuary"]);
    const script = readFileSync(path.join(process.cwd(), "scripts/wall-loops.mjs"), "utf8");
    for (const t of withLoop) {
      const m = new RegExp(
        `id: "${t.id}",[\\s\\S]*?crop: \\{ x: (\\d+), y: (\\d+), width: (\\d+), height: (\\d+) \\}`,
      ).exec(script);
      expect(m, t.id).not.toBeNull();
      const [, cx, cy, cw, ch] = m!.map(Number);
      // A loop made from the picture itself (kind "ripple", D149) is cut from the canvas at the
      // box's own place and size, so it lines up with the still picture to the pixel.
      const ripple = new RegExp(`id: "${t.id}",\\s*kind: "ripple"`).test(script);
      if (ripple) {
        const l = t.loop!;
        expect([l.x, l.y, l.width, l.height]).toEqual([cx, cy, cw, ch]);
      }
      const mask = await sharp(path.join(process.cwd(), "public", t.loop!.mask)).metadata();
      expect([mask.width, mask.height, mask.hasAlpha]).toEqual([cw, ch, true]);
      for (const s of t.loop!.sources) {
        expect(existsSync(path.join(process.cwd(), "public", s.src)), s.src).toBe(true);
        expect(["video/mp4", "video/webm"]).toContain(s.type);
      }
      // MP4 first: Safari plays no WebM with H.264's reach.
      expect(t.loop!.sources[0]!.type).toBe("video/mp4");
      for (const { theme } of themeCuts(t)) {
        const l = theme.loop!;
        expect(l.width / l.height).toBeCloseTo(cw! / ch!, 2);
        expect(l.x).toBeGreaterThanOrEqual(0);
        expect(l.y).toBeGreaterThanOrEqual(0);
        expect(l.x + l.width).toBeLessThanOrEqual(theme.scene.width);
        expect(l.y + l.height).toBeLessThanOrEqual(theme.scene.height);
        // The sanctuary's cross is inside the loop's box: the mask's hole keeps the still cross.
        if (t.id === "waterfall-sanctuary") {
          const cross = theme.protectedScenery![0]!;
          expect(cross.x).toBeGreaterThan(l.x);
          expect(cross.x + cross.width).toBeLessThan(l.x + l.width);
        }
      }
    }
  });

  it("the picture script cuts at the same places as the config (top, left)", () => {
    const script = readFileSync(path.join(process.cwd(), "scripts/wall-backgrounds.mjs"), "utf8");
    for (const id of S) {
      const m = new RegExp(`id: "${id}", top: (\\d+), board: (\\d+)`).exec(script);
      expect(m, id).not.toBeNull();
      const base = getWallTheme(id);
      const cut = board(id)!;
      const k = 1290 / 682 / (3840 / 2048);
      expect(k * base.scene.line.midX - cut.scene.line.midX).toBeCloseTo(Number(m![2]), 6);
      expect(cut.scene.line.y0 / k - base.scene.line.y0).toBeCloseTo(Number(m![1]), 6);
    }
  });
});

describe("wall theme registry", () => {
  it("has unique ids, and the default is a current STUDIO SHALOM scene, never the old one", () => {
    const ids = WALL_THEMES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(getWallTheme(DEFAULT_WALL_THEME).status).toBe("current");
    // The old FOLLOW THE LIGHTS night scene was removed (D116): every theme is a current one.
    expect(WALL_THEMES.filter((t) => t.status === "legacy")).toEqual([]);
    expect(getWallTheme("night-window").id).toBe(DEFAULT_WALL_THEME);
    expect(WALL_THEMES.filter((t) => t.status === "current")).toHaveLength(9);
    // An id nobody knows (a removed theme, a typo in stored settings) falls back to the default.
    expect(getWallTheme("gone").id).toBe(DEFAULT_WALL_THEME);
    expect(getWallTheme(null).id).toBe(DEFAULT_WALL_THEME);
    expect(defaultWallLook()).toEqual({
      theme: DEFAULT_WALL_THEME,
      rotate: false,
      rotateMinutes: ROTATE_MINUTES.default,
      rotation: [],
      showSeconds: 14,
      priority: DEFAULT_PRIORITY,
      maxAgeDays: 0,
      entrance: defaultEntrance(),
    });
  });

  it("the rope path is the line itself: it passes through the line at both ends and the middle", () => {
    const line = { midX: 2000, y0: 300, curve: 2e-5 };
    const m = /^M(\S+) (\S+) Q(\S+) (\S+) (\S+) (\S+)$/.exec(ropePath(line, 1000, 3000))!;
    const [x1, y1, cx, cy, x2, y2] = m.slice(1).map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    expect(y1).toBeCloseTo(lineYAt(line, x1), 1);
    expect(y2).toBeCloseTo(lineYAt(line, x2), 1);
    // Point of a quadratic Bézier at t = 0.5.
    const midY = 0.25 * y1 + 0.5 * cy + 0.25 * y2;
    expect(0.25 * x1 + 0.5 * cx + 0.25 * x2).toBeCloseTo(2000, 6);
    expect(midY).toBeCloseTo(lineYAt(line, 2000), 1);
  });
});

describe("wall look (staff setting)", () => {
  const norm = (raw: unknown) => normalizeLook(raw, WALL_THEMES, DEFAULT_WALL_THEME);

  it("anything unreadable becomes the default look", () => {
    for (const raw of [undefined, null, {}, "peace-wall", 7, { theme: "no-such-theme" }])
      expect(norm(raw)).toEqual(defaultWallLook());
  });

  it("keeps known themes, drops unknown and repeated ones, clamps the minutes", () => {
    expect(
      norm({
        theme: "bethlehem",
        rotate: true,
        rotateMinutes: 1,
        rotation: ["bethlehem", "nope", "winter-sea", "bethlehem", 3],
      }),
    ).toEqual({
      theme: "bethlehem",
      rotate: true,
      rotateMinutes: ROTATE_MINUTES.min,
      rotation: ["bethlehem", "winter-sea"],
      showSeconds: 14,
      priority: DEFAULT_PRIORITY,
      maxAgeDays: 0,
      entrance: defaultEntrance(),
    });
  });

  it("pace (D92): keeps whole values in range, clamps the rest, defaults what is missing", () => {
    expect(norm({ showSeconds: 30 })).toMatchObject({ showSeconds: 30 });
    expect(norm({ showSeconds: 1 })).toMatchObject({ showSeconds: 5 });
    expect(norm({ showSeconds: 9999 })).toMatchObject({ showSeconds: 120 });
    expect(norm({ theme: "bethlehem", showSeconds: "long" })).toMatchObject({ showSeconds: 14 });
  });

  it("priority (D125): stored values kept; missing = defaults, quietly; unreadable = reported", () => {
    const good = {
      todayRatio: 85,
      minTodayCount: 20,
      newPhotoShows: 3,
      noRepeatWindow: 12,
      halfLifeDays: 1.5,
    };
    expect(norm({ priority: good })).toMatchObject({ priority: good });
    expect(norm({ priority: good }).priorityProblems).toBeUndefined();
    // A look stored before D125 has no priority at all: the defaults, and no fault.
    const old = norm({ theme: "bethlehem", halfLifeMinutes: 60 });
    expect(old.priority).toEqual(DEFAULT_PRIORITY);
    expect(old.priorityProblems).toBeUndefined();
    expect(old).not.toHaveProperty("halfLifeMinutes");
    // Rubbish in a field: that field falls back to its default and is listed.
    const bad = norm({ priority: { ...good, todayRatio: 140, halfLifeDays: "3" } });
    expect(bad.priority).toEqual({ ...good, todayRatio: 70, halfLifeDays: 3 });
    expect(bad.priorityProblems).toEqual(["todayRatio", "halfLifeDays"]);
    // Read again (the admin page normalises the stored look once more): the problems stay.
    expect(norm(bad).priorityProblems).toEqual(["todayRatio", "halfLifeDays"]);
    // And they are never written back.
    expect(storableLook(bad)).not.toHaveProperty("priorityProblems");
    expect(norm({ priority: "fast" }).priorityProblems).toHaveLength(5);
    expect(norm({ theme: "bethlehem", rotateMinutes: 9999 }).rotateMinutes).toBe(
      ROTATE_MINUTES.max,
    );
    expect(norm({ theme: "bethlehem", rotateMinutes: "soon" }).rotateMinutes).toBe(
      ROTATE_MINUTES.default,
    );
  });

  it("a rotation of fewer than two themes is not a rotation", () => {
    expect(norm({ theme: "bethlehem", rotate: true, rotation: ["winter-sea"] }).rotate).toBe(false);
    expect(
      norm({ theme: "bethlehem", rotate: "yes", rotation: ["winter-sea", "bethlehem"] }).rotate,
    ).toBe(false);
  });

  it("without rotation the wall shows the chosen theme at any time", () => {
    const look = norm({ theme: "snowy-chapel" });
    for (const t of [0, 1_800_000_000_000, 1_800_000_900_000])
      expect(activeThemeId(look, t)).toBe("snowy-chapel");
  });

  it("rotation depends on the clock alone, so every display agrees and a reload changes nothing", () => {
    const look = norm({
      theme: "peace-wall",
      rotate: true,
      rotateMinutes: 10,
      rotation: ["peace-wall", "bethlehem", "winter-sea"],
    });
    const block = 10 * 60_000;
    const start = 3_000 * block; // a block boundary
    expect(activeThemeId(look, start)).toBe(activeThemeId(look, start + block - 1));
    const seen = [0, 1, 2, 3].map((i) => activeThemeId(look, start + i * block));
    expect(new Set(seen.slice(0, 3)).size).toBe(3);
    expect(seen[3]).toBe(seen[0]);
    expect(seen.every((id) => look.rotation.includes(id))).toBe(true);
  });
});
