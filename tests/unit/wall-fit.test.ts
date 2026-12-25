import { describe, expect, it } from "vitest";
import { DEFAULT_WALL_THEME, WALL_THEMES, getWallTheme } from "@/config/wall-themes";
import {
  WALL_FIT,
  fitChoices,
  planWallFit,
  retainsPhotoSize,
  type WallFitPlan,
  slotEnvelope,
  themeCuts,
  wordmarkBox,
} from "@/lib/wall/fit";

/**
 * D110: the wall fits the photos and the wordmark into the screen, never stretches, never zooms
 * past covering the screen, and leaves a band only where the photos need more room than a cover
 * crop leaves. Checked for every theme on the screens a venue might plug in.
 */
const SCREENS = [
  [3840, 1080], // the Figma LED shape (32:9)
  [3096, 1290], // the 성안교회 board (2.4:1, D91)
  [1548, 645], // same board shape, half size
  [1920, 1080], // a 16:9 TV / projector
  [3840, 2160], // 4K TV
  [2560, 1440],
  [1366, 768],
  [2560, 1080], // ultrawide 21:9
  [4000, 1000],
  [1024, 768], // 4:3 projector
  [1080, 1920], // a portrait signage screen
  [820, 1180], // iPad portrait
] as const;

const EPS = 0.5;

describe("planWallFit (D110)", () => {
  for (const theme of WALL_THEMES) {
    for (const [width, height] of SCREENS) {
      it(`${theme.id} on ${width}x${height}: photos and wordmark on screen, never stretched`, () => {
        const plan = planWallFit(theme, { width, height })!;
        expect(plan).not.toBeNull();
        const { scene } = plan.theme;
        const cover = Math.max(width / scene.width, height / scene.height);
        expect(plan.scale).toBeLessThanOrEqual(cover + 1e-9);

        // Everything that matters is on screen (photos at full swing, shadow, wordmark).
        const s = plan.scale;
        const left = plan.offset.x + s * plan.safe.x;
        const top = plan.offset.y + s * plan.safe.y;
        expect(left).toBeGreaterThanOrEqual(-EPS);
        expect(top).toBeGreaterThanOrEqual(-EPS);
        expect(left + s * plan.safe.width).toBeLessThanOrEqual(width + EPS);
        expect(top + s * plan.safe.height).toBeLessThanOrEqual(height + EPS);
        for (const p of plan.layout.slots) {
          const env = slotEnvelope(p, plan.theme);
          expect(env.x).toBeGreaterThanOrEqual(plan.safe.x - EPS);
          expect(env.x + env.width).toBeLessThanOrEqual(plan.safe.x + plan.safe.width + EPS);
        }
        // The logo: at the top centre of the screen, wholly on screen and inside the picture.
        const mark = plan.mark;
        expect(!!mark).toBe(!!plan.theme.wordmark);
        if (mark) {
          expect(mark.width).toBeCloseTo(wordmarkBox(plan.theme)!.width, 6);
          const mx = plan.offset.x + s * mark.x;
          const my = plan.offset.y + s * mark.y;
          expect(mx).toBeGreaterThanOrEqual(-EPS);
          expect(mx + s * mark.width).toBeLessThanOrEqual(width + EPS);
          expect(my).toBeGreaterThanOrEqual(-EPS);
          expect(my + s * mark.height).toBeLessThanOrEqual(height + EPS);
          expect(mark.x).toBeGreaterThanOrEqual(-EPS);
          expect(mark.x + mark.width).toBeLessThanOrEqual(scene.width + EPS);
          // At the theme's own place in the picture (D116), whatever the screen.
          expect(mark).toEqual(wordmarkBox(plan.theme));
          // Clear of every photo, its clip and its swing.
          for (const p of plan.layout.slots) {
            const e = slotEnvelope(p, plan.theme);
            const apart =
              e.y >= mark.y + mark.height ||
              mark.y >= e.y + e.height ||
              e.x >= mark.x + mark.width ||
              mark.x >= e.x + e.width;
            expect(apart).toBe(true);
          }
        }

        // The picture covers every edge it can: a band exists only on an axis where the drawn
        // picture is smaller than the screen, and then the picture is centred on that axis.
        const drawnW = scene.width * s;
        const drawnH = scene.height * s;
        if (drawnW >= width - EPS) expect(plan.bands.left + plan.bands.right).toBeLessThan(EPS);
        else expect(plan.bands.left).toBeCloseTo(plan.bands.right, 6);
        if (drawnH >= height - EPS) expect(plan.bands.top + plan.bands.bottom).toBeLessThan(EPS);
        else expect(plan.bands.top).toBeCloseTo(plan.bands.bottom, 6);

        // Enough photos to be a wall, neighbours only, all real slots of the chosen cut.
        const n = plan.theme.scene.slots.length;
        expect(plan.slotIndexes.length).toBeGreaterThanOrEqual(Math.min(WALL_FIT.minSlots, n));
        for (const [i, idx] of plan.slotIndexes.entries()) {
          expect(idx).toBeLessThan(n);
          if (i) expect(idx).toBe(plan.slotIndexes[i - 1]! + 1);
        }
        expect(plan.layout.slots).toHaveLength(plan.slotIndexes.length);
      });
    }

    // A cut drawn for a shape is never beaten by something worse at that shape: at least as many
    // photos; with the same number, no band and at least as large. More photos (2026-11-28,
    // "가급적 많은 사진을 한번에": the 32:9 picture's five on the board instead of its cut's four)
    // only within the limits of `morePhotosMinScale` and `morePhotosMinCoverage`.
    it(`${theme.id}: on a screen the shape of any of its cuts, at least as good as that cut`, () => {
      for (const { theme: look } of themeCuts(theme)) {
        const plan = planWallFit(theme, { width: look.scene.width, height: look.scene.height })!;
        const own = look.scene.slots.length;
        expect(plan.slotIndexes.length).toBeGreaterThanOrEqual(own);
        if (plan.slotIndexes.length === own) {
          expect(plan.coverage).toBeCloseTo(1, 9);
          expect(plan.scale).toBeGreaterThanOrEqual(1 - 1e-9);
        } else {
          expect(plan.coverage).toBeGreaterThanOrEqual(WALL_FIT.morePhotosMinCoverage);
          expect(plan.scale).toBeGreaterThanOrEqual(WALL_FIT.morePhotosMinScale - 1e-9);
        }
      }
    });

    it(`${theme.id}: on the LED's own 3840 × 1080, its own picture, whole, with every slot`, () => {
      const plan = planWallFit(theme, { width: 3840, height: 1080 })!;
      // Its own picture: the theme itself, or a look of the same picture with the logo nearer the
      // middle (the two paper-tag themes).
      expect(plan.theme.background).toBe(theme.background);
      // (Its board look may hang larger strips, D144: the same picture, the same places.)
      expect({ ...plan.theme.scene, strip: theme.scene.strip }).toEqual(theme.scene);
      expect(plan.theme.scene.strip.height).toBeGreaterThanOrEqual(theme.scene.strip.height);
      expect(plan.scale).toBeCloseTo(1, 9);
      expect(plan.offset).toEqual({ x: 0, y: 0 });
      expect(plan.slotIndexes).toEqual(theme.scene.slots.map((_, i) => i));
    });
  }

  /** The cross on each board picture, top of the post to its foot (board px, measured 2026-12-12). */
  const BOARD_CROSS: Record<string, [number, number]> = {
    "peace-wall": [180, 1040],
    "snowy-chapel": [190, 1100],
    "star-of-peace": [330, 1100],
    bethlehem: [240, 1110],
  };

  it("keeps every cross visible at all tested screen sizes, including photos=4 and lite", () => {
    for (const id of ["peace-wall", "snowy-chapel", "star-of-peace", "bethlehem"]) {
      const theme = getWallTheme(id);
      for (const [width, height] of SCREENS) {
        for (const options of [{}, { minSlots: 4 }, { lite: true, minSlots: 4 }]) {
          const plan = planWallFit(theme, { width, height }, options)!;
          // Every region is kept, except the chapel on the snowy chapel's board cut, which the
          // photos may cover there (D143, a user decision). The cross (the first) always is.
          const chapelCovered = id === "snowy-chapel" && plan.theme.scene.width === 3096;
          expect(plan.theme.protectedScenery?.length).toBe(
            theme.protectedScenery!.length - (chapelCovered ? 1 : 0),
          );
          // The cross column: the whole height of the theme's own picture; on the board, the
          // cross from its top to its foot (2026-12-12, `crossSpan`), never shorter than the
          // cross as measured in the board picture.
          const cross = plan.theme.protectedScenery![0]!;
          if (plan.theme.scene.width === 3096) {
            const [top, foot] = BOARD_CROSS[id]!;
            expect(cross.y).toBeLessThanOrEqual(top);
            expect(cross.y + cross.height).toBeGreaterThanOrEqual(foot);
          } else expect(cross.height).toBe(plan.theme.scene.height);
          for (const region of plan.theme.protectedScenery ?? []) {
            const x = plan.offset.x + region.x * plan.scale;
            const y = plan.offset.y + region.y * plan.scale;
            expect(x).toBeGreaterThanOrEqual(-EPS);
            expect(y).toBeGreaterThanOrEqual(-EPS);
            expect(x + region.width * plan.scale).toBeLessThanOrEqual(width + EPS);
            expect(y + region.height * plan.scale).toBeLessThanOrEqual(height + EPS);
          }
        }
      }
    }
  });

  // 2026-12-20: a landscape venue display must not drop guests just to eliminate bands.
  it("landscape screens reserve at least four places, even with bands", () => {
    for (const theme of WALL_THEMES) {
      for (const screen of [
        { width: 1920, height: 1080 },
        { width: 3840, height: 2160 },
        { width: 1920, height: 1200 },
        { width: 1024, height: 768 },
        { width: 1920, height: 800 },
      ]) {
        for (const options of [{}, { lite: true }, { minSlots: 2 }, { prefer: "-1:1,2" }]) {
          const plan = planWallFit(theme, screen, options)!;
          const label = `${theme.id} ${screen.width}x${screen.height}`;
          expect(plan.slotIndexes.length, label).toBeGreaterThanOrEqual(WALL_FIT.landscapeMinSlots);
          expect(plan.coverage, label).toBeGreaterThan(0);
          const { safe, scale, offset } = plan;
          expect(offset.x + safe.x * scale, label).toBeGreaterThanOrEqual(-EPS);
          expect(offset.y + safe.y * scale, label).toBeGreaterThanOrEqual(-EPS);
          expect(offset.x + (safe.x + safe.width) * scale, label).toBeLessThanOrEqual(
            screen.width + EPS,
          );
          expect(offset.y + (safe.y + safe.height) * scale, label).toBeLessThanOrEqual(
            screen.height + EPS,
          );
        }
      }
    }
  });

  it("caps the landscape minimum at the number of available theme places", () => {
    const theme = getWallTheme(DEFAULT_WALL_THEME);
    const small = {
      ...theme,
      variants: [],
      scene: { ...theme.scene, slots: theme.scene.slots.slice(0, 3) },
      liteSlots: [0, 2],
    };
    const screen = { width: 1920, height: 1080 };
    expect(planWallFit(small, screen)!.slotIndexes).toHaveLength(3);
    expect(planWallFit(small, screen, { lite: true })!.slotIndexes).toEqual([0, 2]);
    expect(planWallFit(small, screen, { minSlots: 99 })!.slotIndexes).toHaveLength(3);
  });

  // 2026-11-28 ("가급적 많은 사진을 한번에"): the most photos, within the two limits,
  // after reserving the required places.
  it("hangs the most photos whose size and cover stay within the limits", () => {
    for (const theme of WALL_THEMES) {
      for (const [width, height] of SCREENS) {
        const screen = { width, height };
        const plan = planWallFit(theme, screen)!;
        const { best, free, bySize, bleed } = fitChoices(theme, screen)!;
        // A whole screen of picture with four photos or more comes first (2026-12-05).
        const filled = [...bleed].filter(
          ([n, p]) =>
            n >= WALL_FIT.fullBleedMinSlots &&
            p.scale >= WALL_FIT.morePhotosMinScale * free.scale - 1e-9,
        );
        if (filled.length) {
          expect(plan.coverage, `${theme.id} ${width}x${height}`).toBeCloseTo(1, 3);
          expect(plan.slotIndexes.length).toBe(Math.max(...filled.map(([n]) => n)));
          continue;
        }
        // Smaller photos instead of a band (2026-12-13), checked in its own describe below.
        if (plan.shrink < 1) continue;
        // Then fewer photos that cover the screen, when permitted (portrait or a small theme).
        const fewer = [...bleed].filter(
          ([n, p]) =>
            n < WALL_FIT.fullBleedMinSlots &&
            p.scale >= WALL_FIT.morePhotosMinScale * free.scale - 1e-9,
        );
        if (fewer.length) {
          expect(plan.coverage, `${theme.id} ${width}x${height}`).toBeCloseTo(1, 3);
          expect(plan.slotIndexes.length).toBe(Math.max(...fewer.map(([n]) => n)));
          continue;
        }
        const within = (p: WallFitPlan) =>
          p.scale >= WALL_FIT.morePhotosMinScale * free.scale - 1e-9 &&
          p.coverage >= Math.min(WALL_FIT.morePhotosMinCoverage, free.coverage) - 1e-9 &&
          retainsPhotoSize(p, bySize, { width, height });
        // A required minimum can put every candidate outside the soft size/coverage limits.
        if (![...bySize.values()].some(within)) {
          expect(plan.key).toBe(
            (retainsPhotoSize(best, bySize, { width, height }) ? best : bySize.get(4)!).key,
          );
          continue;
        }
        expect(within(plan), `${theme.id} ${width}x${height}`).toBe(true);
        if (retainsPhotoSize(free, bySize, { width, height }))
          expect(plan.slotIndexes.length).toBeGreaterThanOrEqual(free.slotIndexes.length);
        // No larger count was within the limits.
        for (const [n, p] of bySize)
          if (n > plan.slotIndexes.length)
            expect(within(p), `${theme.id} ${width}x${height}: ${n} photos`).toBe(false);
      }
    }
  });

  // 2026-12-05 (a user request): on the church LED no theme leaves a band, none hangs fewer
  // photos than its own 32:9 picture, and none hangs them smaller than the banded fit did.
  describe("the 2.4:1 LED board is one picture, edge to edge", () => {
    /** Scale of the fit before 2026-12-05 on 3096 × 1290 (bands above and below where < cover). */
    const BEFORE: Record<string, number> = {
      "peace-wall": 0.887,
      "snowy-chapel": 0.877,
      "star-of-peace": 0.878,
      bethlehem: 1,
      "sunset-window": 1.194,
      "pastel-coast": 1.194,
      "festive-lights": 1.073,
      "winter-sea": 1.14,
      // Added 2026-12-12 with its own board cut: the board picture itself.
      "waterfall-sanctuary": 1,
    };
    it("the logo is in the middle of the board, or beside its star (a user request)", () => {
      /** Where the logo's middle may be, as a share of the screen's width. */
      const PLACE: Record<string, [number, number]> = {
        // Beside the star of peace, which is itself left of the middle.
        "star-of-peace": [0.5, 0.52],
        // Under the star of Bethlehem, like its light: it stays with the star.
        bethlehem: [0.58, 0.6],
      };
      for (const theme of WALL_THEMES) {
        for (const options of [{}, { minSlots: 4 }]) {
          const plan = planWallFit(theme, { width: 3096, height: 1290 }, options)!;
          const mark = plan.mark!;
          const at = (plan.offset.x + (mark.x + mark.width / 2) * plan.scale) / 3096;
          const [low, high] = PLACE[theme.id] ?? [0.495, 0.505];
          expect(at, theme.id).toBeGreaterThanOrEqual(low);
          expect(at, theme.id).toBeLessThanOrEqual(high);
        }
      }
    });

    it("the snowy chapel's photos hang in the middle of the board (D143, a user decision)", () => {
      for (const options of [{}, { minSlots: 4 }]) {
        const plan = planWallFit(
          getWallTheme("snowy-chapel"),
          { width: 3096, height: 1290 },
          options,
        )!;
        // Four places since D145 (larger strips; a pair in each keeps the wall's eight).
        expect(plan.slotIndexes).toHaveLength(4);
        const xs = plan.layout.slots.map((p) => plan.offset.x + p.x * plan.scale);
        expect(Math.abs((xs[0]! + xs.at(-1)!) / 2 - 1548)).toBeLessThanOrEqual(25);
      }
    });

    const FOUR_ON_BOARD = ["peace-wall", "snowy-chapel"];
    const BOARDS = [
      [3096, 1290],
      [1548, 645],
      [1920, 800],
      [2880, 1200],
    ] as const;
    for (const theme of WALL_THEMES) {
      for (const [width, height] of BOARDS) {
        for (const options of [{}, { minSlots: 4 }, { lite: true, minSlots: 4 }]) {
          it(`${theme.id} on ${width}x${height} ${JSON.stringify(options)}`, () => {
            const plan = planWallFit(theme, { width, height }, options)!;
            expect(plan.coverage).toBeCloseTo(1, 3);
            expect(plan.bands).toEqual({ left: 0, right: 0, top: 0, bottom: 0 });
            // The board cut's own places: four on 평화의 벽 and 눈 덮인 예배당 since D145 (larger
            // strips, one fewer place), never fewer than four.
            const own = options.lite
              ? theme.liteSlots.length
              : Math.min(theme.scene.slots.length, FOUR_ON_BOARD.includes(theme.id) ? 4 : Infinity);
            expect(plan.slotIndexes.length).toBe(own);
            expect(plan.slotIndexes.length).toBeGreaterThanOrEqual(4);
            // Photos at least as large as before (the scale is per 3096 px of screen width).
            expect(plan.scale * (3096 / width)).toBeGreaterThanOrEqual(BEFORE[theme.id]! - 0.001);
            // The logo is whole, on screen.
            const mark = plan.mark!;
            expect(plan.offset.x + mark.x * plan.scale).toBeGreaterThanOrEqual(0);
            expect(plan.offset.x + (mark.x + mark.width) * plan.scale).toBeLessThanOrEqual(width);
          });
        }
      }
    }

    it("a shape a little off 2.4:1 still fills the screen or leaves a hairline, never a wide band", () => {
      for (const theme of WALL_THEMES) {
        for (const aspect of [2.3, 2.35, 2.45, 2.5]) {
          const plan = planWallFit(
            theme,
            { width: Math.round(1290 * aspect), height: 1290 },
            { minSlots: 4 },
          )!;
          expect(plan.coverage, `${theme.id} ${aspect}`).toBeGreaterThan(0.93);
        }
      }
    });

    it("a 16:9 TV may need bands to retain four places", () => {
      for (const theme of WALL_THEMES) {
        const tv = fitChoices(theme, { width: 1920, height: 1080 })!;
        // No full-size cut fills a 16:9 screen with four photos.
        expect(
          [...tv.bleed.keys()].filter((n) => n >= WALL_FIT.fullBleedMinSlots),
          theme.id,
        ).toEqual([]);
      }
    });

    it("a window a little wider than the board (browser bars, a taskbar) is still edge to edge", () => {
      // 2026-12-12: the venue LED showed bands; a browser window that is not fullscreen is
      // shorter than the board. From 2.4:1 to 2.8:1 every theme fills the screen with four photos
      // or more, the logo and every cross on screen.
      for (const theme of WALL_THEMES) {
        for (const aspect of [2.4, 2.45, 2.5, 2.58, 2.65, 2.75, 2.8]) {
          for (const width of [3096, 1920]) {
            const screen = { width, height: Math.round(width / aspect) };
            for (const options of [{}, { minSlots: 4 }]) {
              const plan = planWallFit(theme, screen, options)!;
              const label = `${theme.id} ${screen.width}x${screen.height}`;
              expect(plan.coverage, label).toBeCloseTo(1, 3);
              expect(plan.slotIndexes.length, label).toBeGreaterThanOrEqual(4);
              const mark = plan.mark!;
              expect(plan.offset.x + mark.x * plan.scale, label).toBeGreaterThanOrEqual(-EPS);
              expect(plan.offset.y + mark.y * plan.scale, label).toBeGreaterThanOrEqual(-EPS);
              for (const r of plan.theme.protectedScenery ?? []) {
                expect(plan.offset.y + r.y * plan.scale, label).toBeGreaterThanOrEqual(-EPS);
                expect(plan.offset.y + (r.y + r.height) * plan.scale, label).toBeLessThanOrEqual(
                  screen.height + EPS,
                );
                expect(plan.offset.x + (r.x + r.width) * plan.scale, label).toBeLessThanOrEqual(
                  screen.width + EPS,
                );
              }
            }
          }
        }
      }
    });
  });

  describe("smaller photos instead of a band (2026-12-13: every theme as full as 베들레헴)", () => {
    const shape = (aspect: number) => ({ width: Math.round(1200 * aspect), height: 1200 });
    const ASPECTS = Array.from({ length: 23 }, (_, i) => Math.round((1.8 + i * 0.1) * 10) / 10);

    it("never touches a plan that already covers the screen at full size", () => {
      for (const theme of WALL_THEMES) {
        for (const [width, height] of SCREENS) {
          const screen = { width, height };
          const plan = planWallFit(theme, screen)!;
          const full = fitChoices(theme, screen)!;
          if (plan.shrink === 1) continue;
          // Shrunk only where no full-size plan of enough photos covers.
          const fullCover = [...full.bleed.entries()].some(
            ([n, p]) =>
              n >= WALL_FIT.fullBleedMinSlots &&
              p.scale >= WALL_FIT.morePhotosMinScale * full.free.scale,
          );
          expect(fullCover, `${theme.id} ${width}x${height}`).toBe(false);
        }
        // The LED board and the 32:9 canvas keep their full-size photos.
        for (const screen of [
          { width: 3096, height: 1290 },
          { width: 3840, height: 1080 },
        ])
          expect(planWallFit(theme, screen)!.shrink, theme.id).toBe(1);
      }
    });

    it("shrinks only to cover the screen, by little, with four photos or more, all on screen", () => {
      for (const theme of WALL_THEMES) {
        for (const aspect of ASPECTS) {
          for (const options of [{}, { lite: true }]) {
            const screen = shape(aspect);
            const plan = planWallFit(theme, screen, options)!;
            const label = `${theme.id} ${aspect}:1 ${options.lite ? "lite" : ""}`;
            if (plan.shrink === 1) continue;
            expect(plan.shrink, label).toBeGreaterThanOrEqual(WALL_FIT.shrinkMin - 1e-9);
            expect(plan.coverage, label).toBeCloseTo(1, 3);
            expect(plan.slotIndexes.length, label).toBeGreaterThanOrEqual(
              WALL_FIT.fullBleedMinSlots,
            );
            // Every photo at full swing, the logo and every protected region stay on screen.
            const boxes = [
              ...plan.layout.slots.map((p) => slotEnvelope(p, plan.theme, options.lite)),
              ...(plan.mark ? [plan.mark] : []),
              ...(plan.theme.protectedScenery ?? []),
            ];
            for (const r of boxes) {
              expect(plan.offset.x + r.x * plan.scale, label).toBeGreaterThanOrEqual(-EPS);
              expect(plan.offset.y + r.y * plan.scale, label).toBeGreaterThanOrEqual(-EPS);
              expect(plan.offset.x + (r.x + r.width) * plan.scale, label).toBeLessThanOrEqual(
                screen.width + EPS,
              );
              expect(plan.offset.y + (r.y + r.height) * plan.scale, label).toBeLessThanOrEqual(
                screen.height + EPS,
              );
            }
            // The smaller photos are the cut's own, made smaller: same places, same line.
            const cut = themeCuts(theme).find((c) => c.cut === plan.cut)!.theme;
            expect(plan.theme.scene.slots).toEqual(cut.scene.slots);
            expect(plan.theme.scene.strip.width).toBeCloseTo(
              cut.scene.strip.width * plan.shrink,
              0,
            );
          }
        }
      }
    });

    it("closes the bands it can: every theme fills 2.4:1 to 3.0:1, most far more", () => {
      // Measured 2026-12-13 (photos at full size, before): bands at these shapes.
      const closed: [string, number][] = [
        ["peace-wall", 3.0],
        ["peace-wall", 3.2],
        ["snowy-chapel", 2.0],
        // Not 베들레헴 since D154: its larger photos keep a band on screens narrower than 2.4:1.
        ["sunset-window", 2.3],
        ["pastel-coast", 2.3],
        ["winter-sea", 2.3],
        ["festive-lights", 2.1],
      ];
      for (const [id, aspect] of closed) {
        const plan = planWallFit(getWallTheme(id), shape(aspect))!;
        expect(plan.coverage, `${id} ${aspect}`).toBeCloseTo(1, 3);
        // Larger full-size cuts can now cover some of these shapes without shrinking.
      }
      for (const theme of WALL_THEMES)
        for (const aspect of [2.4, 2.6, 2.8, 3.0])
          expect(planWallFit(theme, shape(aspect))!.coverage, `${theme.id} ${aspect}`).toBeCloseTo(
            1,
            3,
          );
    });
  });

  it("makes the actual on-screen strip larger on TV, the church LED and 32:9", () => {
    // Measured on the four-place fix before the enlargement (pixels, rounded).
    const before: Record<string, number[]> = {
      "peace-wall": [327, 675, 600],
      "snowy-chapel": [450, 636, 600],
      "star-of-peace": [353, 570, 510],
      bethlehem: [374, 522, 450],
      "sunset-window": [402, 674, 540],
      "pastel-coast": [402, 702, 540],
      "festive-lights": [419, 616, 516],
      "winter-sea": [483, 781, 654],
      "waterfall-sanctuary": [393, 540, 600],
    };
    const screens = [
      { width: 1920, height: 1080 },
      { width: 3096, height: 1290 },
      { width: 3840, height: 1080 },
    ];
    for (const theme of WALL_THEMES) {
      for (const [i, screen] of screens.entries()) {
        const plan = planWallFit(theme, screen)!;
        expect(plan.slotIndexes.length, theme.id).toBeGreaterThanOrEqual(4);
        expect(plan.theme.scene.strip.height * plan.scale, theme.id).toBeGreaterThan(
          before[theme.id]![i]!,
        );
      }
    }
  });

  it("keeps four large photos automatically but respects an explicit five-place request", () => {
    const theme = getWallTheme("peace-wall");
    const screen = { width: 1920, height: 1080 };
    expect(planWallFit(theme, screen)!.slotIndexes).toHaveLength(4);
    expect(planWallFit(theme, screen, { minSlots: 5 })!.slotIndexes).toHaveLength(5);
  });

  it("a portrait screen keeps its few large photos rather than a screen of bands", () => {
    for (const theme of WALL_THEMES) {
      const plan = planWallFit(theme, { width: 1080, height: 1920 })!;
      const { free } = fitChoices(theme, { width: 1080, height: 1920 })!;
      expect(plan.coverage).toBeGreaterThanOrEqual(free.coverage * 0.6);
      expect(plan.slotIndexes.length).toBeLessThanOrEqual(3);
    }
  });

  it("is the same plan at any pixel count for the same shape (only the scale differs)", () => {
    const theme = getWallTheme(DEFAULT_WALL_THEME);
    const a = planWallFit(theme, { width: 3096, height: 1290 })!;
    const b = planWallFit(theme, { width: 1548, height: 645 })!;
    expect(b.key).toBe(a.key);
    expect(b.scale).toBeCloseTo(a.scale / 2, 9);
  });

  it("low-spec mode only uses the theme's low-spec slots", () => {
    for (const theme of WALL_THEMES) {
      for (const [width, height] of SCREENS) {
        const plan = planWallFit(theme, { width, height }, { lite: true })!;
        for (const i of plan.slotIndexes) expect(plan.theme.liteSlots).toContain(i);
      }
    }
  });

  it("keeps the plan on screen through a near-tie, but not against a clearly better one", () => {
    const theme = getWallTheme(DEFAULT_WALL_THEME);
    const best = planWallFit(theme, { width: 3840, height: 1080 })!;
    expect(planWallFit(theme, { width: 3840, height: 1080 }, { prefer: best.key })!.key).toBe(
      best.key,
    );
    // Two photos instead of five is far worse at the LED's own shape: no amount of stickiness keeps it.
    expect(planWallFit(theme, { width: 3840, height: 1080 }, { prefer: "-1:1,2" })!.key).toBe(
      best.key,
    );
    // On a slightly different window the plan a resize started from survives if it is close.
    const near = planWallFit(theme, { width: 3700, height: 1080 }, { prefer: best.key })!;
    expect(near.key).toBe(best.key);
  });

  // /wall?photos=N: a person asks one screen for more photos at once.
  for (const theme of WALL_THEMES) {
    it(`${theme.id}: asked for more photos on 16:9, hangs every place it has, all on screen`, () => {
      const screen = { width: 1920, height: 1080 };
      const auto = planWallFit(theme, screen)!;
      const most = Math.max(...themeCuts(theme).map((c) => c.theme.scene.slots.length));
      const plan = planWallFit(theme, screen, { minSlots: 99 })!;
      expect(plan.slotIndexes.length).toBe(most);
      expect(plan.slotIndexes.length).toBeGreaterThanOrEqual(auto.slotIndexes.length);
      // Asking for no more than the fit already hangs changes nothing.
      expect(planWallFit(theme, screen, { minSlots: auto.slotIndexes.length })!.key).toBe(auto.key);
      expect(planWallFit(theme, screen, { minSlots: 0 })!.key).toBe(auto.key);
      // Same rules as any plan: never past covering, photos and logo wholly on screen.
      const { scene } = plan.theme;
      const s = plan.scale;
      expect(s).toBeLessThanOrEqual(
        Math.max(screen.width / scene.width, screen.height / scene.height) + 1e-9,
      );
      const left = plan.offset.x + s * plan.safe.x;
      const top = plan.offset.y + s * plan.safe.y;
      expect(left).toBeGreaterThanOrEqual(-EPS);
      expect(top).toBeGreaterThanOrEqual(-EPS);
      expect(left + s * plan.safe.width).toBeLessThanOrEqual(screen.width + EPS);
      expect(top + s * plan.safe.height).toBeLessThanOrEqual(screen.height + EPS);
      // The photos never hang larger for it: the screen shows the picture at this size or smaller.
      expect(plan.scale).toBeLessThanOrEqual(auto.scale + 1e-9);
    });
  }

  it("returns null for a screen with no size", () => {
    const theme = getWallTheme(DEFAULT_WALL_THEME);
    expect(planWallFit(theme, { width: 0, height: 1080 })).toBeNull();
    expect(planWallFit(theme, { width: 1920, height: Number.NaN })).toBeNull();
  });
});
