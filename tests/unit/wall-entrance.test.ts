import { describe, expect, it } from "vitest";
import { getFrame } from "@/config/frames";
import { FRAME_CARDS, OFFERED_CARDS, V2_FRAMES } from "@/config/frames/v2";
import {
  DEFAULT_ENTRANCE,
  ENTRANCE_EFFECTS,
  ENTRANCE_INFO,
  ENTRANCE_TIMING,
} from "@/config/wall-entrance";
import { DEFAULT_WALL_THEME, WALL_THEMES } from "@/config/wall-themes";
import type { WallTimings } from "@/config/wall";
import {
  ENTRANCE_CARD_IDS,
  cutBands,
  defaultEntrance,
  effectForFrame,
  entranceDoneMs,
  entranceProblem,
  feedEffects,
  normalizeEntrance,
  playableEffect,
} from "@/lib/wall/entrance";
import { emptySchedule, stepSchedule } from "@/lib/wall/scheduler";
import { normalizeLook, storableLook } from "@/lib/wall/themes";

/** 「등장 효과」 (D133): which entrance a photo gets, and that it is only ever an entrance. */
describe("the staff setting", () => {
  it("every effect has words for staff, and the defaults name real templates and effects", () => {
    for (const effect of ENTRANCE_EFFECTS) {
      expect(ENTRANCE_INFO[effect].label).not.toBe("");
      expect(ENTRANCE_INFO[effect].hint).not.toBe("");
    }
    const cards = new Set(FRAME_CARDS.map((c) => c.id as string));
    expect(ENTRANCE_EFFECTS).toContain(DEFAULT_ENTRANCE.default);
    for (const [card, effect] of Object.entries(DEFAULT_ENTRANCE.cards)) {
      expect(cards.has(card)).toBe(true);
      expect(ENTRANCE_EFFECTS).toContain(effect);
    }
    // /admin lists exactly the templates a guest can choose today.
    expect(ENTRANCE_CARD_IDS).toEqual(OFFERED_CARDS.map((c) => c.id));
  });

  it("a look saved before D133 gets the default matching; a stored one is kept", () => {
    const look = normalizeLook({}, WALL_THEMES, DEFAULT_WALL_THEME);
    expect(look.entrance).toEqual(defaultEntrance());
    const stored = { default: "hang", cards: { film: "wipe" } };
    const read = normalizeLook({ entrance: stored }, WALL_THEMES, DEFAULT_WALL_THEME);
    expect(read.entrance).toEqual(stored);
    // Written back whole, as its own copy.
    const out = storableLook(read);
    expect(out.entrance).toEqual(stored);
    expect(out.entrance.cards).not.toBe(read.entrance.cards);
  });

  it("drops what it cannot read instead of guessing", () => {
    expect(normalizeEntrance(null)).toEqual(defaultEntrance());
    expect(normalizeEntrance("carry")).toEqual(defaultEntrance());
    expect(
      normalizeEntrance({
        default: "explode",
        cards: { film: "lasers", nope: "wipe", check2: "cuts" },
      }),
    ).toEqual({ default: DEFAULT_ENTRANCE.default, cards: { check2: "cuts" } });
  });

  it("the admin API is strict: every field, known templates, known effects, nothing else", () => {
    expect(entranceProblem({ default: "carry", cards: {} })).toBeNull();
    expect(
      entranceProblem({ default: "carry", cards: { film: "cuts", polaroid3: "hang" } }),
    ).toBeNull();
    expect(entranceProblem(null)).toMatch(/object/);
    expect(entranceProblem({ cards: {} })).toMatch(/default/);
    expect(entranceProblem({ default: "carry" })).toMatch(/cards/);
    expect(entranceProblem({ default: "lasers", cards: {} })).toMatch(/default/);
    expect(entranceProblem({ default: "carry", cards: { film: "lasers" } })).toMatch(/film/);
    expect(entranceProblem({ default: "carry", cards: { nope: "wipe" } })).toMatch(/template/);
    expect(entranceProblem({ default: "carry", cards: {}, speed: 2 })).toMatch(/speed/);
  });
});

describe("which effect a photo gets", () => {
  const entrance = {
    default: "hang" as const,
    cards: { film: "cuts" as const, check2: "wipe" as const },
  };

  it("goes by the photo's template; a phone photo in a booth frame counts as that frame", () => {
    expect(effectForFrame(entrance, "film4-cream")).toBe("cuts");
    expect(effectForFrame(entrance, "film3-mono-logo")).toBe("cuts");
    expect(effectForFrame(entrance, "phone-film4-red")).toBe("cuts");
    expect(effectForFrame(entrance, "check2-blue")).toBe("wipe");
    // No card set, an older frame, a plain phone photo: the default.
    expect(effectForFrame(entrance, "polaroid1")).toBe("hang");
    expect(effectForFrame(entrance, "starlight-strip")).toBe("hang");
    expect(effectForFrame(entrance, "phone-photo")).toBe("hang");
  });

  it("the feed lists debuts and show-now photos only; a request's own effect wins", () => {
    const photos = [
      { id: "a", frameId: "film4-cream" },
      { id: "b", frameId: "check2-red" },
      { id: "c", frameId: "polaroid1" },
      { id: "d", frameId: "film4-red" },
    ];
    expect(
      feedEffects({
        entrance,
        photos,
        debut: ["a", "gone"],
        showNow: [
          { photoId: "b", effect: "carry" },
          { photoId: "c", effect: null },
          { photoId: "a", effect: "made-up" },
          { photoId: "not-listed", effect: "wipe" },
        ],
      }),
    ).toEqual({ a: "cuts", b: "carry", c: "hang" });
  });
});

describe("네 컷: the bands come from the frame's own slots", () => {
  it("every frame with rows gets one band per row, tiling the print top to bottom", () => {
    for (const frame of V2_FRAMES) {
      const bands = cutBands(frame);
      const rows = new Set(frame.slots.map((s) => s.y)).size;
      if (rows < 2) {
        expect(bands, frame.id).toBeNull();
        continue;
      }
      expect(bands, frame.id).toHaveLength(rows);
      expect(bands![0]!.from).toBe(0);
      expect(bands!.at(-1)!.to).toBe(1);
      bands!.forEach((b, i) => {
        expect(b.to).toBeGreaterThan(b.from);
        if (i) expect(b.from).toBe(bands![i - 1]!.to);
        // Each band holds its own photo whole.
        const slot = [...frame.slots].sort((x, y) => x.y - y.y)[i]!;
        expect(b.from * frame.outputHeight).toBeLessThanOrEqual(slot.y);
        expect(b.to * frame.outputHeight).toBeGreaterThanOrEqual(slot.y + slot.height);
      });
    }
  });

  it("side-by-side photos are one band", () => {
    const grid = {
      outputHeight: 1000,
      slots: [
        { x: 0, y: 100, width: 400, height: 300 },
        { x: 500, y: 100, width: 400, height: 300 },
        { x: 0, y: 500, width: 400, height: 300 },
        { x: 500, y: 520, width: 400, height: 300 },
      ],
    };
    expect(cutBands(grid)).toEqual([
      { from: 0, to: 0.45 },
      { from: 0.45, to: 1 },
    ]);
  });

  it("what the wall plays: 네 컷 on a one-photo frame becomes 막 열림; 걸림 and unknowns play nothing", () => {
    const strip = getFrame("film4-cream");
    const single = getFrame("polaroid1");
    expect(playableEffect("cuts", strip)).toMatchObject({ effect: "cuts" });
    expect(playableEffect("cuts", strip)!.bands).toHaveLength(4);
    expect(playableEffect("cuts", single)).toEqual({ effect: "wipe", bands: null });
    expect(playableEffect("carry", single)).toEqual({ effect: "carry", bands: null });
    // 혜성 낙하 and 핵폭탄 play on any frame, and only where staff chose them.
    expect(playableEffect("comet", single)).toEqual({ effect: "comet", bands: null });
    expect(playableEffect("nuke", strip)).toEqual({ effect: "nuke", bands: null });
    expect(Object.values(DEFAULT_ENTRANCE.cards)).not.toContain("nuke");
    expect(Object.values(DEFAULT_ENTRANCE.cards)).not.toContain("comet");
    expect(["comet", "nuke"]).not.toContain(DEFAULT_ENTRANCE.default);
    expect(playableEffect("hang", strip)).toBeNull();
    expect(playableEffect("lasers", strip)).toBeNull();
    expect(playableEffect(undefined, strip)).toBeNull();
  });

  it("the real photo takes over after the light has landed, and within a few seconds", () => {
    for (const effect of ["carry", "wipe", "cuts", "comet", "nuke"] as const) {
      const done = entranceDoneMs(effect, 4);
      const lands =
        effect === "comet"
          ? ENTRANCE_TIMING.comet.flyMs
          : effect === "nuke"
            ? ENTRANCE_TIMING.nuke.flyMs
            : ENTRANCE_TIMING.flyMs;
      expect(done).toBeGreaterThanOrEqual(lands);
      expect(done).toBeLessThan(4000);
    }
    expect(entranceDoneMs("cuts", 4)).toBeGreaterThan(entranceDoneMs("cuts", 2));
  });
});

describe("the wall records the effect when the photo goes up", () => {
  const T: WallTimings = { enterMs: 1000, visibleMs: 5000, exitMs: 1000, cooldownMs: 20_000 };
  const effects = new Map([
    ["new", "cuts"],
    ["asked", "wipe"],
    ["old", "carry"],
  ]);
  const base = { timings: T, effects };

  it("a debut and a show-now photo get theirs; a photo coming round again does not", () => {
    let s = stepSchedule(emptySchedule(3), {
      ...base,
      now: 0,
      eligible: ["old", "new", "asked"],
      ready: new Set(["old", "new", "asked"]),
      showNow: new Set(["asked"]),
      debut: new Set(["new"]),
    });
    expect(s.slots[0]).toMatchObject({ photoId: "asked", fx: "wipe", asked: true });
    s = stepSchedule(s, {
      ...base,
      now: 1000,
      eligible: ["old", "new", "asked"],
      ready: new Set(["old", "new", "asked"]),
      debut: new Set(["new"]),
    });
    // The effect stays on the slot through the phase change, whatever a later feed says.
    expect(s.slots[0]).toMatchObject({ photoId: "asked", phase: "VISIBLE", fx: "wipe" });
    expect(s.slots[1]).toMatchObject({ photoId: "new", fx: "cuts" });
    expect(s.slots[1]!.asked).toBeUndefined();
    s = stepSchedule(s, {
      ...base,
      now: 2000,
      eligible: ["old", "new", "asked"],
      ready: new Set(["old", "new", "asked"]),
      debut: new Set(["new"]),
    });
    expect(s.slots[2]!.photoId).toBe("old");
    expect(s.slots[2]!.fx).toBeUndefined();
  });

  it("no effects given (low-spec, reduced motion): nothing is recorded", () => {
    const s = stepSchedule(emptySchedule(1), {
      now: 0,
      timings: T,
      eligible: ["new"],
      ready: new Set(["new"]),
      debut: new Set(["new"]),
    });
    expect(s.slots[0]).toMatchObject({ photoId: "new", debut: true });
    expect(s.slots[0]!.fx).toBeUndefined();
  });

  it("a pair of strips hangs the ordinary way", () => {
    const s = stepSchedule(emptySchedule(1), {
      ...base,
      now: 0,
      eligible: ["new", "old"],
      ready: new Set(["new", "old"]),
      debut: new Set(["new"]),
      pairable: new Set(["new", "old"]),
    });
    expect(s.slots[0]!.partner).toBeDefined();
    expect(s.slots[0]!.fx).toBeUndefined();
  });

  it("a photo staff asked for arrives alone: it takes no partner and is nobody's partner", () => {
    const strips = new Set(["asked", "old", "new"]);
    const input = {
      ...base,
      eligible: ["old", "new", "asked"],
      ready: strips,
      pairable: strips,
      showNow: new Set(["asked"]),
    };
    let s = stepSchedule(emptySchedule(2), { ...input, now: 0 });
    expect(s.slots[0]).toMatchObject({ photoId: "asked", fx: "wipe", asked: true });
    expect(s.slots[0]!.partner).toBeUndefined();
    // Two asked for at once: each gets a place of its own.
    s = stepSchedule(emptySchedule(2), { ...input, now: 0, showNow: new Set(["asked", "old"]) });
    expect(s.slots[0]!.partner).toBeUndefined();
    s = stepSchedule(s, { ...input, now: 1000, showNow: new Set(["asked", "old"]) });
    expect(s.slots.map((x) => [x.photoId, x.partner, x.asked])).toEqual([
      ["old", undefined, true],
      ["asked", undefined, true],
    ]);
  });
});
