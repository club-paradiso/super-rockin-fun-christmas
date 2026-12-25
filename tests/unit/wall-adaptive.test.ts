import { describe, expect, it } from "vitest";
import { getFrame } from "@/config/frames";
import { WALL_CONFIG } from "@/config/wall";
import { DEFAULT_WALL_THEME, getWallTheme, WALL_THEMES } from "@/config/wall-themes";
import { planWallFit } from "@/lib/wall/fit";
import {
  cutMetrics,
  pairPlaces,
  readableBoxes,
  spaceClips,
  READABILITY,
} from "@/lib/wall/readability";
import { emptySchedule, photosOnWall, stepSchedule, type WallSchedule } from "@/lib/wall/scheduler";

const strip = getFrame("film4-red"),
  wide = getFrame("polaroid1");
const eligible = Array.from({ length: 8 }, (_, i) => "demo" + i);
const initial = (): WallSchedule => ({
  slots: eligible.slice(0, 4).map((photoId) => ({ photoId, phase: "VISIBLE", since: 0 })),
  lastShown: {},
});
const input = { eligible, ready: new Set(eligible), timings: { ...WALL_CONFIG, visibleMs: 15000 } };
describe("staggered replacements", () => {
  it("four simultaneous deadlines and urgent ticks never empty the line", () => {
    let s = initial();
    const seen = new Set<string>();
    for (let now = 15000; now <= 30000; now += 500) {
      s = stepSchedule(s, { ...input, now, debut: new Set(eligible.slice(4)) });
      expect(s.slots.filter((x) => x.phase === "EXIT").length).toBeLessThanOrEqual(1);
      expect(new Set(photosOnWall(s)).size).toBe(4);
      photosOnWall(s).forEach((id) => seen.add(id));
    }
    expect(seen.size).toBe(8);
  });
  it("does not trade a permitted photo for a withdrawn or undecoded one", () => {
    const s = stepSchedule(initial(), { ...input, now: 15000 });
    const next = stepSchedule(s, { ...input, now: 17000, ready: new Set(eligible.slice(0, 4)) });
    expect(photosOnWall(next)).toEqual(eligible.slice(0, 4));
    const hidden = stepSchedule(s, { ...input, now: 15100, eligible: eligible.slice(1) });
    expect(photosOnWall(hidden)).not.toContain(eligible[0]);
  });
  it.each([0, 1, 2, 4, 5, 8, 20, 60, 320])("keeps unique decoded photos, feed %i", (n) => {
    const ids = Array.from({ length: n }, (_, i) => String(i));
    const ready = new Set(ids);
    for (const pairable of [new Set<string>(), ready, new Set(ids.filter((_, i) => i % 2))]) {
      let s = emptySchedule(4);
      for (let now = 0; now <= 180000; now += 1000) {
        s = stepSchedule(s, {
          now,
          eligible: ids,
          ready,
          pairable,
          timings: WALL_CONFIG,
          ordering: "newest",
          seed: 42,
        });
        const up = photosOnWall(s);
        expect(new Set(up).size).toBe(up.length);
        expect(up.length).toBeLessThanOrEqual(8);
        if (now >= 4000) expect(up.length).toBeGreaterThanOrEqual(Math.min(n, 4));
      }
    }
  });
});

describe("content-aware sizing", () => {
  it("keeps tilted clips below the title band at the ends of an ultrawide rope", () => {
    for (const [width, height] of [
      [3840, 1080],
      [4000, 1000],
    ] as const) {
      const base = planWallFit(getWallTheme(DEFAULT_WALL_THEME), { width, height })!;
      const plan = spaceClips(base, strip, wide);
      const { layout, theme, mark } = plan;
      const clip = theme.hang;
      if (!mark || clip.kind !== "clip") throw new Error("expected the title and clips");
      for (const [i, slot] of layout.slots.entries()) {
        const tilt = clip.tilts?.length ? clip.tilts[i % clip.tilts.length]! : 0;
        const swing = ((Math.abs(slot.tilt) + READABILITY.swing) * Math.PI) / 180;
        const angle = swing + (Math.abs(tilt) * Math.PI) / 180;
        const pair = readableBoxes(plan, i, [strip, strip]);
        const reach = Math.max(clip.centerX, clip.width - clip.centerX);
        const offset = slot.x - pair[0]!.x - pair[0]!.width / 2;
        const lift = (pair[0]!.height + theme.scene.strip.drop) * READABILITY.lift;
        const top = slot.y - clip.lineY - reach * Math.sin(angle) - offset * Math.sin(swing) - lift;
        expect(top).toBeGreaterThan(mark.y + mark.height);
      }
    }
  });
  it("photos come first on the LED: every place hangs two large strips, scenery or not (D154)", () => {
    for (const theme of WALL_THEMES) {
      const plan = spaceClips(planWallFit(theme, { width: 3096, height: 1290 })!, strip, wide);
      expect(pairPlaces(plan, strip), theme.id).toEqual([true, true, true, true]);
      if (theme.id !== "bethlehem" && theme.id !== "star-of-peace") continue;
      for (let i = 0; i < 4; i++) {
        // Bethlehem's were 553, 578, 713 and 558 alone, about the same in a pair.
        expect(readableBoxes(plan, i, [strip])[0]!.height, theme.id).toBeGreaterThan(820);
        expect(readableBoxes(plan, i, [strip, strip])[0]!.height, theme.id).toBeGreaterThan(790);
      }
    }
  });
  it("a place that takes no pair hangs one strip; the others still pair", () => {
    const ids = Array.from({ length: 12 }, (_, i) => String(i));
    let s = emptySchedule(4);
    for (let now = 0; now <= 6000; now += 1000)
      s = stepSchedule(s, {
        now,
        eligible: ids,
        ready: new Set(ids),
        pairable: new Set(ids),
        pairPlaces: [false, false, false, true],
        timings: WALL_CONFIG,
      });
    expect(s.slots.map((x) => !!x.partner)).toEqual([false, false, false, true]);
    expect(photosOnWall(s)).toHaveLength(5);
  });
  it("measures the windows inside a frame and its unprinted fraction", () => {
    const m = cutMetrics(strip, { x: 0, y: 0, width: 200, height: 600 }, 1);
    expect(m.cuts).toHaveLength(4);
    expect(m.area).toBeCloseTo(m.mean * 4);
    expect(m.decoration).toBeGreaterThan(0);
    expect(m.shortest).toBeGreaterThan(90);
    expect(m.shortest).toBeLessThan(150);
  });
  for (const theme of WALL_THEMES)
    it(theme.id + " keeps all formats on the rope, clear of neighbours and scenery", () => {
      for (const [width, height] of [
        [1920, 1080],
        [2520, 1080],
        [2560, 1080],
        [3096, 1290],
        [3840, 1080],
        [3840, 2160],
        [4320, 1080],
        [1080, 1920],
      ] as const) {
        const p = spaceClips(planWallFit(theme, { width, height })!, strip, wide);
        const note = theme.id + " " + width + "x" + height;
        const blocked = [...(p.theme.protectedScenery ?? []), ...(p.mark ? [p.mark] : [])];
        for (const frames of [[], [wide], [strip], [strip, strip], [getFrame("shalom-grid")]]) {
          let right = -Infinity;
          for (const [i, slot] of p.layout.slots.entries()) {
            const boxes = readableBoxes(p, i, frames);
            const angle = ((Math.abs(slot.tilt) + READABILITY.swing) * Math.PI) / 180;
            const h = boxes[0]!.height + p.theme.scene.strip.drop;
            const half = slot.x - boxes[0]!.x;
            const span = half + h * Math.sin(angle);
            const bottom = slot.y + h * (1 + READABILITY.settle) + half * Math.sin(angle);
            expect(slot.x - span, note).toBeGreaterThan(right);
            right = slot.x + span;
            expect(slot.x - span, note).toBeGreaterThanOrEqual(p.visible.x);
            expect(right, note).toBeLessThanOrEqual(p.visible.x + p.visible.width);
            expect(bottom, note).toBeLessThanOrEqual(p.visible.y + p.visible.height);
            for (const b of blocked)
              expect(
                right <= b.x ||
                  slot.x - span >= b.x + b.width ||
                  bottom <= b.y ||
                  slot.y >= b.y + b.height,
                note,
              ).toBe(true);
          }
        }
      }
    });
});
