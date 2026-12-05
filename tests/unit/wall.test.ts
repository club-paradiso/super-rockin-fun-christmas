import { describe, expect, it } from "vitest";
import type { WallTimings } from "@/config/wall";
import {
  balancedPlace,
  emptySchedule,
  photoPhase,
  stepSchedule,
  type WallSchedule,
} from "@/lib/wall/scheduler";
import { WALL_PHOTO_NEXT, wallScreenState } from "@/lib/wall/states";

const T: WallTimings = { enterMs: 1000, visibleMs: 5000, exitMs: 1000, cooldownMs: 20_000 };

function run(
  state: WallSchedule,
  from: number,
  to: number,
  eligible: string[],
  ready = new Set(eligible),
) {
  let s = state;
  for (let now = from; now <= to; now += 1000)
    s = stepSchedule(s, { now, eligible, ready, timings: T });
  return s;
}
const onWall = (s: WallSchedule) => s.slots.map((x) => x.photoId).filter(Boolean);

describe("wall scheduler", () => {
  it("fills one slot per tick, newest first, from the middle, never the same photo twice at once", () => {
    let s = emptySchedule(3);
    s = stepSchedule(s, {
      now: 0,
      eligible: ["c", "b", "a"],
      ready: new Set(["a", "b", "c"]),
      timings: T,
    });
    // The first photo hangs in the middle place, not at the left edge (D136).
    expect(s.slots.map((x) => x.photoId)).toEqual([null, "c", null]);
    s = run(s, 1000, 2000, ["c", "b", "a"]);
    expect(s.slots.map((x) => x.photoId)).toEqual(["b", "c", "a"]);
    s = run(s, 3000, 4000, ["c", "b", "a"]);
    expect(new Set(onWall(s)).size).toBe(onWall(s).length);
  });

  it("runs ENTER → VISIBLE → EXIT → COOLDOWN in order", () => {
    const seen: (string | null)[] = [];
    let s = emptySchedule(1);
    // b is waiting for the place, so a's turn ends on time.
    for (let now = 0; now <= 9000; now += 1000) {
      s = stepSchedule(s, { now, eligible: ["a", "b"], ready: new Set(["a", "b"]), timings: T });
      const phase = photoPhase(s, "a", now, T);
      if (seen.at(-1) !== phase) seen.push(phase);
    }
    expect(seen).toEqual(["ENTER", "VISIBLE", "EXIT", "COOLDOWN"]);
    expect(WALL_PHOTO_NEXT.EXIT).toBe("COOLDOWN");
  });

  it("a photo in COOLDOWN does not return until the cooldown is over", () => {
    // One place, two photos: a's turn, then b's. While a rests, b stays up.
    let s = run(emptySchedule(1), 0, 8000, ["a", "b"]);
    expect(photoPhase(s, "a", 8000, T)).toBe("COOLDOWN");
    for (let now = 9000; now <= 26_000; now += 1000) {
      s = run(s, now, now, ["a", "b"]);
      expect(onWall(s)).toEqual(["b"]);
    }
    // a left at 7 s and has rested 20 s at 27 s: b gives up the place and a returns.
    s = run(s, 27_000, 30_000, ["a", "b"]);
    expect(onWall(s)).toEqual(["a"]);
  });

  it("prefers never-shown photos, then the one that has rested longest", () => {
    let s = run(emptySchedule(1), 0, 8000, ["a", "c"]);
    expect(photoPhase(s, "a", 8000, T)).toBe("COOLDOWN");
    // c is hidden, so the place is empty: b (never shown) goes up, not the resting a.
    s = run(s, 9000, 9000, ["b", "a"]);
    expect(onWall(s)).toEqual(["b"]);
  });

  describe("nobody is taken down for nobody (D136)", () => {
    it("a photo with nobody waiting for its place stays up", () => {
      let s = emptySchedule(3);
      for (let now = 0; now <= 120_000; now += 1000) {
        s = run(s, now, now, ["a", "b"]);
        if (now >= 2000) expect(new Set(onWall(s))).toEqual(new Set(["a", "b"]));
      }
      expect(s.slots.every((x) => !x.photoId || x.phase === "VISIBLE")).toBe(true);
    });

    it("one photo more than the wall holds: one place changes hands, the longest up first", () => {
      let s = emptySchedule(2);
      const left: string[] = [];
      let before: (string | null)[] = [];
      let fewest = 2;
      for (let now = 0; now <= 120_000; now += 1000) {
        s = run(s, now, now, ["a", "b", "c"]);
        const up = onWall(s);
        for (const id of before) if (id && !up.includes(id)) left.push(id);
        before = up;
        if (now >= 2000) fewest = Math.min(fewest, up.length);
      }
      // Never fewer than one photo (the old wall was empty most of the time with three).
      expect(fewest).toBeGreaterThanOrEqual(1);
      // They take turns in the order they went up: nobody keeps a place for good.
      expect(left.slice(0, 6)).toEqual(["a", "b", "c", "a", "b", "c"]);
    });

    it("a hidden photo still leaves at once, and a debut still gets a place", () => {
      let s = run(emptySchedule(2), 0, 30_000, ["a", "b"]);
      s = run(s, 31_000, 31_000, ["b"]);
      expect(onWall(s)).toEqual(["b"]);
      s = run(s, 32_000, 40_000, ["b", "a"]);
      for (let now = 41_000; now <= 60_000; now += 1000)
        s = stepSchedule(s, {
          now,
          eligible: ["n", "a", "b"],
          ready: new Set(["n", "a", "b"]),
          timings: T,
          debut: new Set(["n"]),
          debutYieldAfterMs: 0,
        });
      expect(onWall(s)).toContain("n");
    });

    it("staff ask for a photo that is already hanging: it leaves when its turn is over and comes back as asked", () => {
      // Two photos, two places: nobody is waiting, so nothing would ever leave by itself.
      let s = run(emptySchedule(2), 0, 30_000, ["a", "b"]);
      expect(s.slots.every((x) => x.phase === "VISIBLE" && !x.asked)).toBe(true);
      const ask = (now: number) =>
        stepSchedule(s, {
          now,
          eligible: ["a", "b"],
          ready: new Set(["a", "b"]),
          timings: T,
          showNow: new Set(["a"]),
        });
      let left = false;
      let back = false;
      for (let now = 31_000; now <= 40_000; now += 1000) {
        s = ask(now);
        const a = s.slots.find((x) => x.photoId === "a");
        if (a?.phase === "EXIT") left = true;
        if (left && a?.phase === "ENTER") back = !!a.asked;
        // The other photo is not disturbed.
        expect(s.slots.find((x) => x.photoId === "b")?.phase).toBe("VISIBLE");
      }
      expect(left).toBe(true);
      expect(back).toBe(true);
    });
  });

  it("a photo the server stops listing leaves on the very next step, in any phase", () => {
    for (const at of [0, 2000, 6500]) {
      let s = run(emptySchedule(2), 0, at, ["a", "b"]);
      expect(onWall(s)).toContain("a");
      s = stepSchedule(s, { now: at + 1, eligible: ["b"], ready: new Set(["b"]), timings: T });
      expect(onWall(s)).not.toContain("a");
      expect(photoPhase(s, "a", at + 1, T)).toBeNull();
    }
  });

  it("an empty feed (paused, holding, revoked, offline too long) clears the wall at once", () => {
    let s = run(emptySchedule(3), 0, 3000, ["a", "b", "c"]);
    s = stepSchedule(s, { now: 3500, eligible: [], ready: new Set(), timings: T });
    expect(onWall(s)).toEqual([]);
    expect(s.lastShown).toEqual({});
  });

  it("only shows photos whose image is loaded", () => {
    const s = run(emptySchedule(2), 0, 3000, ["a", "b"], new Set(["b"]));
    expect(onWall(s)).toEqual(["b"]);
  });
});

describe("the wall fills from its middle (D136)", () => {
  /** The places taken, in the order `balancedPlace` gives them out on an empty wall. */
  const order = (n: number, places?: number[]) => {
    const taken = Array.from({ length: n }, () => false);
    const out: number[] = [];
    for (let k = 0; k < n; k++) {
      const i = balancedPlace(taken, places);
      taken[i] = true;
      out.push(i);
    }
    return out;
  };

  it("one photo hangs in the middle, two side by side, three about the middle", () => {
    expect(order(5)).toEqual([2, 1, 3, 0, 4]);
    expect(order(4)).toEqual([1, 2, 0, 3]);
    expect(order(3)).toEqual([1, 0, 2]);
    expect(order(1)).toEqual([0]);
    expect(balancedPlace([true, true])).toBe(-1);
    expect(balancedPlace([])).toBe(-1);
  });

  it("follows where the places really hang, not their numbers", () => {
    // Bethlehem on the LED board: places at 324, 989, 1667 and 2208 px, the middle at 1266.
    expect(order(4, [324, 989, 1667, 2208])).toEqual([1, 2, 0, 3]);
    // A run whose places crowd to the left: the middle of the run is nearer the fourth place.
    expect(order(5, [0, 10, 20, 30, 100])[0]).toBe(3);
    // A list that is not one number per place is ignored.
    expect(order(3, [0, 100])).toEqual([1, 0, 2]);
  });

  it("every wall up to nine places: the photos stay within half a place of the middle", () => {
    for (let n = 1; n <= 9; n++) {
      const taken = Array.from({ length: n }, () => false);
      let sum = 0;
      for (let k = 1; k <= n; k++) {
        const i = balancedPlace(taken);
        expect(taken[i]).toBe(false);
        taken[i] = true;
        sum += i;
        expect(Math.abs(sum / k - (n - 1) / 2)).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("a place that empties is filled again: no photo moves to make the wall even", () => {
    // Places 1 and 3 hang; the middle one has just left. The next photo takes the middle.
    expect(balancedPlace([true, true, false, true, true])).toBe(2);
    expect(balancedPlace([false, true, false, true, false])).toBe(2);
  });
});

describe("wall screen state", () => {
  const base = { booted: true, online: true, maintenance: false, approvedCount: 0 };
  it("BOOT, MAINTENANCE, OFFLINE, EMPTY, ACTIVE", () => {
    expect(wallScreenState({ ...base, booted: false })).toBe("BOOT");
    expect(wallScreenState({ ...base, maintenance: true, online: false })).toBe("MAINTENANCE");
    expect(wallScreenState({ ...base, online: false })).toBe("OFFLINE");
    expect(wallScreenState(base)).toBe("EMPTY");
    expect(wallScreenState({ ...base, approvedCount: 2 })).toBe("ACTIVE");
  });
});
