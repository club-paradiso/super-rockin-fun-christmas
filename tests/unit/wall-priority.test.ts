import { describe, expect, it } from "vitest";
import { WALL_CONFIG } from "@/config/wall";
import {
  dayKey,
  nextWallPhoto,
  planWall,
  recencyWeight,
  seededRandom,
  todayShare,
  type PlanInput,
  type PriorityPhoto,
  type ShowRecord,
} from "@/lib/wall/priority";
import {
  DEFAULT_WALL_ROTATION,
  normalizeWallRotation,
  wallRotationProblem,
  type WallRotation,
} from "@/lib/wall/rotation-settings";
import { emptySchedule, photosOnWall, stepSchedule, type WallSchedule } from "@/lib/wall/scheduler";

/**
 * The media wall's three tiers (lib/wall/priority.ts, a user decision 2026-11-29): new photos
 * first for their guaranteed turns, today's photos about 70 %, earlier days the rest weighted to
 * the recent ones, no repeat within the last turns, and nothing but the given photos ever.
 * Every random draw is seeded.
 */

const TZ = "Asia/Seoul";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// 2026-12-05 19:30 in Seoul (10:30 UTC), an evening of the event.
const NOW = Date.UTC(2026, 11, 5, 10, 30);
const iso = (ms: number) => new Date(ms).toISOString();

function photos(prefix: string, n: number, fromMs: number, stepMs = 60_000): PriorityPhoto[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${String(i).padStart(3, "0")}`,
    createdAt: iso(fromMs + i * stepMs),
  }));
}
const today = (n: number) => photos("t", n, NOW - 2 * HOUR);
const earlier = (n: number, daysAgo = 2) => photos("p", n, NOW - daysAgo * DAY);

function input(over: Partial<PlanInput> & Pick<PlanInput, "photos">): PlanInput {
  return {
    nowMs: NOW,
    settings: DEFAULT_WALL_ROTATION,
    history: [],
    newWindowMs: 0,
    timeZone: TZ,
    random: seededRandom("test"),
    count: 1,
    ...over,
  };
}

/** Run the planner one turn at a time, as the wall does, and return the turns taken. */
function simulate(
  list: PriorityPhoto[],
  turns: number,
  opts: { settings?: WallRotation; seed?: string; stepMs?: number; start?: number } = {},
) {
  const history: ShowRecord[] = [];
  const random = seededRandom(opts.seed ?? "sim");
  let t = opts.start ?? NOW;
  const reasons: string[] = [];
  for (let i = 0; i < turns; i++) {
    const pick = nextWallPhoto({
      photos: list,
      nowMs: t,
      settings: opts.settings ?? DEFAULT_WALL_ROTATION,
      history,
      newWindowMs: 0,
      timeZone: TZ,
      random,
    });
    if (!pick) break;
    history.push({ id: pick.id, at: t });
    reasons.push(pick.reason);
    t += opts.stepMs ?? 1000;
  }
  return { history, reasons };
}

describe("wall priority: the edges", () => {
  it("no photos: nothing to show", () => {
    expect(planWall(input({ photos: [], count: 5 }))).toEqual([]);
    expect(nextWallPhoto(input({ photos: [] }))).toBeNull();
  });

  it("only earlier photos: all turns go to them", () => {
    const { reasons } = simulate(earlier(20), 100);
    expect(reasons.every((r) => r === "past")).toBe(true);
  });

  it("only today's photos: all turns go to them, each equally often", () => {
    const { history, reasons } = simulate(today(20), 200);
    expect(reasons.every((r) => r === "today")).toBe(true);
    const counts = new Map<string, number>();
    for (const h of history) counts.set(h.id, (counts.get(h.id) ?? 0) + 1);
    expect(counts.size).toBe(20);
    expect(Math.max(...counts.values()) - Math.min(...counts.values())).toBeLessThanOrEqual(1);
  });

  it("fewer photos today than the minimum: the missing share goes to earlier photos", () => {
    expect(todayShare(5, 50, DEFAULT_WALL_ROTATION)).toBeCloseTo(0.7 * (5 / 15));
    expect(todayShare(15, 50, DEFAULT_WALL_ROTATION)).toBeCloseTo(0.7);
    expect(todayShare(40, 50, DEFAULT_WALL_ROTATION)).toBeCloseTo(0.7);
    expect(todayShare(0, 50, DEFAULT_WALL_ROTATION)).toBe(0);
    expect(todayShare(3, 0, DEFAULT_WALL_ROTATION)).toBe(1);
    const list = [...today(5), ...earlier(60)];
    const { history } = simulate(list, 1000);
    const share = history.filter((h) => h.id.startsWith("t")).length / history.length;
    expect(share).toBeGreaterThan(0.7 * (5 / 15) - 0.03);
    expect(share).toBeLessThan(0.7 * (5 / 15) + 0.03);
  });
});

describe("wall priority: the ratio", () => {
  it("over 1,000 turns today / earlier converges on the setting (70 / 30)", () => {
    const list = [...today(40), ...earlier(200)];
    for (const seed of ["a", "b", "c"]) {
      const { history } = simulate(list, 1000, { seed });
      const share = history.filter((h) => h.id.startsWith("t")).length / history.length;
      expect(Math.abs(share - 0.7)).toBeLessThan(0.02);
    }
  });

  it("follows another setting (40 %) just as closely", () => {
    const list = [...today(40), ...earlier(200)];
    const settings = { ...DEFAULT_WALL_ROTATION, todayRatio: 40 };
    const { history } = simulate(list, 1000, { settings });
    const share = history.filter((h) => h.id.startsWith("t")).length / history.length;
    expect(Math.abs(share - 0.4)).toBeLessThan(0.02);
  });

  it("earlier photos: a more recent day comes up more often (half-life)", () => {
    const list = [...photos("a", 30, NOW - 1 * DAY), ...photos("b", 30, NOW - 4 * DAY)];
    const { history } = simulate(list, 2000, {
      settings: { ...DEFAULT_WALL_ROTATION, noRepeatWindow: 0 },
    });
    const a = history.filter((h) => h.id.startsWith("a")).length;
    const b = history.filter((h) => h.id.startsWith("b")).length;
    // Three days apart, half-life three days: about twice as often.
    expect(a / b).toBeGreaterThan(1.7);
    expect(a / b).toBeLessThan(2.3);
    expect(recencyWeight(NOW - 3 * DAY, NOW, 3)).toBeCloseTo(0.5);
  });
});

describe("wall priority: no repeats", () => {
  it("a photo does not come back within the last K turns", () => {
    const list = [...today(30), ...earlier(30)];
    const { history } = simulate(list, 500);
    for (let i = 0; i < history.length; i++) {
      const window = history.slice(Math.max(0, i - 10), i).map((h) => h.id);
      expect(window).not.toContain(history[i]!.id);
    }
  });

  it("fewer photos than K: the window shrinks and the wall keeps turning", () => {
    const list = [...today(2), ...earlier(2)];
    const { history } = simulate(list, 40);
    expect(history).toHaveLength(40);
    // Window = photos − 1 = 3: never the same photo within three turns.
    for (let i = 0; i < history.length; i++) {
      const window = history.slice(Math.max(0, i - 3), i).map((h) => h.id);
      expect(window).not.toContain(history[i]!.id);
    }
  });

  it("one photo: it is shown again", () => {
    const { history } = simulate(today(1), 5);
    expect(history.map((h) => h.id)).toEqual(Array(5).fill("t000"));
  });

  it("everything excluded or blocked: the one that waited longest (relaxed)", () => {
    const list = today(3);
    const history = [
      { id: "t000", at: NOW - 3000 },
      { id: "t001", at: NOW - 2000 },
      { id: "t002", at: NOW - 1000 },
    ];
    // K = 10 shrinks to 2: t001 and t002 are blocked, t000 is free.
    expect(nextWallPhoto(input({ photos: list, history }))!.id).toBe("t000");
    const pick = nextWallPhoto(input({ photos: list, history, exclude: new Set(["t000"]) }));
    expect(pick).toEqual({ id: "t001", reason: "relaxed" });
  });
});

describe("wall priority: new photos", () => {
  const list = [...today(20), ...earlier(40)];
  const posted = { id: "fresh", createdAt: iso(NOW - 10_000) };

  it("a newly posted photo goes up next and keeps the front for its guaranteed turns", () => {
    const history: ShowRecord[] = [];
    const seenAt = new Map([["fresh", NOW - 5_000]]);
    const all = [...list, posted];
    const random = seededRandom("new");
    const got: string[] = [];
    let t = NOW;
    for (let i = 0; i < 30; i++) {
      const pick = nextWallPhoto({
        photos: all,
        nowMs: t,
        settings: DEFAULT_WALL_ROTATION,
        history,
        seenAt,
        newWindowMs: WALL_CONFIG.debutWindowMs,
        timeZone: TZ,
        random,
      })!;
      got.push(pick.id);
      history.push({ id: pick.id, at: t });
      t += 1000;
    }
    expect(got[0]).toBe("fresh");
    // Second guaranteed turn: as soon as the repeat window (10) allows.
    expect(got[11]).toBe("fresh");
    expect(got.filter((id) => id === "fresh")).toHaveLength(2);
  });

  it("N = 3 gives three front turns; N = 0 none", () => {
    const seenAt = new Map([["fresh", NOW]]);
    for (const n of [0, 3]) {
      const settings = { ...DEFAULT_WALL_ROTATION, newPhotoGuaranteedShows: n };
      const plan = planWall(
        input({
          photos: [...list, posted],
          settings,
          seenAt,
          newWindowMs: WALL_CONFIG.debutWindowMs,
          count: 1,
        }),
      );
      expect(plan[0]!.reason === "new").toBe(n > 0);
    }
  });

  it("a photo older than the new window is not new", () => {
    const seenAt = new Map([["fresh", NOW - WALL_CONFIG.debutWindowMs - 1]]);
    const plan = planWall(
      input({
        photos: [...list, posted],
        seenAt,
        newWindowMs: WALL_CONFIG.debutWindowMs,
        count: 3,
      }),
    );
    expect(plan.every((p) => p.reason !== "new")).toBe(true);
  });
});

describe("wall priority: fail closed", () => {
  it("never picks anything outside the given photos (pending, hidden, deleted)", () => {
    const list = [...today(10), ...earlier(10)];
    // A turn record for a photo that is no longer allowed (hidden after it went up).
    const history: ShowRecord[] = [{ id: "hidden", at: NOW - 1000 }];
    const plan = planWall(input({ photos: list, history, count: 50 }));
    const allowed = new Set(list.map((p) => p.id));
    expect(plan.every((p) => allowed.has(p.id))).toBe(true);
    expect(plan).toHaveLength(20);
  });
});

describe("wall priority: midnight in Seoul", () => {
  it("today switches at 00:00 Asia/Seoul, not UTC", () => {
    // 23:59 and 00:00 Seoul on the night of 5 → 6 December.
    const before = Date.UTC(2026, 11, 5, 14, 59);
    const after = Date.UTC(2026, 11, 5, 15, 0);
    expect(dayKey(before, TZ)).toBe("2026-12-05");
    expect(dayKey(after, TZ)).toBe("2026-12-06");
    const list = photos("t", 10, Date.UTC(2026, 11, 5, 10, 0));
    const atNight = planWall(input({ photos: list, nowMs: before, count: 3 }));
    expect(atNight.every((p) => p.reason === "today")).toBe(true);
    const nextDay = planWall(input({ photos: list, nowMs: after, count: 3 }));
    expect(nextDay.every((p) => p.reason === "past")).toBe(true);
  });
});

describe("wall priority: reproducible", () => {
  it("same seed, same plan; another seed may differ", () => {
    const list = [...today(10), ...earlier(80)];
    const a = planWall(input({ photos: list, count: 20, random: seededRandom("x") }));
    const b = planWall(input({ photos: list, count: 20, random: seededRandom("x") }));
    expect(a).toEqual(b);
  });
});

describe("wall rotation settings", () => {
  it("strict on the way in", () => {
    expect(wallRotationProblem(DEFAULT_WALL_ROTATION)).toBeNull();
    expect(wallRotationProblem({ ...DEFAULT_WALL_ROTATION, todayRatio: 101 })).toMatch(
      /todayRatio/,
    );
    expect(wallRotationProblem({ ...DEFAULT_WALL_ROTATION, todayRatio: -1 })).toMatch(/todayRatio/);
    expect(wallRotationProblem({ ...DEFAULT_WALL_ROTATION, noRepeatWindow: 2.5 })).toMatch(
      /noRepeatWindow/,
    );
    expect(wallRotationProblem({ ...DEFAULT_WALL_ROTATION, extra: 1 })).toMatch(/unknown/);
    expect(wallRotationProblem({ todayRatio: 70 })).not.toBeNull();
    expect(wallRotationProblem(null)).not.toBeNull();
  });

  it("lenient on the way out, and says when a stored value was damaged", () => {
    expect(normalizeWallRotation(null)).toEqual({ value: DEFAULT_WALL_ROTATION, problem: null });
    expect(normalizeWallRotation({ todayRatio: 50 })).toEqual({
      value: { ...DEFAULT_WALL_ROTATION, todayRatio: 50 },
      problem: null,
    });
    expect(normalizeWallRotation({ todayRatio: "lots" })).toEqual({
      value: DEFAULT_WALL_ROTATION,
      problem: "stored_value_invalid",
    });
    expect(normalizeWallRotation("x").problem).toBe("stored_value_invalid");
  });
});

describe("wall priority in the scheduler", () => {
  const timings = { ...WALL_CONFIG, enterMs: 0, visibleMs: 5000, exitMs: 0, cooldownMs: 0 };
  const list = [...today(20), ...earlier(40)];
  const ctx = {
    photos: list,
    settings: DEFAULT_WALL_ROTATION,
    newWindowMs: WALL_CONFIG.debutWindowMs,
    timeZone: TZ,
  };
  const ids = list.map((p) => p.id);
  const step = (s: WallSchedule, now: number, eligible = ids) =>
    stepSchedule(s, {
      now,
      eligible,
      ready: new Set(eligible),
      timings,
      ordering: "priority",
      priority: { ...ctx, photos: ctx.photos.filter((p) => eligible.includes(p.id)) },
    });

  it("records every turn and keeps the ratio on the wall itself", () => {
    let s = emptySchedule(4, NOW);
    for (let t = NOW; t < NOW + 3 * HOUR; t += 1000) s = step(s, t);
    const turns = s.history!.filter((h) => h.at > NOW + 60_000);
    const share = turns.filter((h) => h.id.startsWith("t")).length / turns.length;
    expect(Math.abs(share - 0.7)).toBeLessThan(0.05);
  });

  it("a photo hidden while it waits is never put up; one hidden on the wall leaves at once", () => {
    let s = emptySchedule(4, NOW);
    for (let t = NOW; t < NOW + 4000; t += 1000) s = step(s, t);
    expect(photosOnWall(s)).toHaveLength(4);
    const up = photosOnWall(s)[0]!;
    // Hide one photo on the wall at the same moment as…
    // …and every earlier photo that is still waiting (not on the wall).
    const onWall = new Set(photosOnWall(s));
    const left = ids.filter((id) => id !== up && (onWall.has(id) || !id.startsWith("p")));
    s = step(s, NOW + 4000, left);
    expect(photosOnWall(s)).not.toContain(up);
    // The freed slot is filled again on that same step, from what is still allowed.
    expect(photosOnWall(s)).toHaveLength(4);
    for (let t = NOW + 5000; t < NOW + 120_000; t += 1000) {
      s = step(s, t, left);
      for (const id of photosOnWall(s)) expect(left).toContain(id);
    }
  });

  it("a just-posted photo (seen now) goes up at the next free slot", () => {
    let s = emptySchedule(2, NOW);
    for (let t = NOW; t < NOW + 20_000; t += 1000) s = step(s, t);
    const fresh = { id: "fresh", createdAt: iso(NOW + 20_000) };
    const withFresh = [...ids, "fresh"];
    const seenAt = new Map([["fresh", NOW + 20_000]]);
    let firstUp: number | null = null;
    for (let t = NOW + 20_000; t < NOW + 60_000; t += 1000) {
      s = stepSchedule(s, {
        now: t,
        eligible: withFresh,
        ready: new Set(withFresh),
        timings,
        ordering: "priority",
        priority: { ...ctx, photos: [...list, fresh], seenAt },
      });
      if (firstUp === null && photosOnWall(s).includes("fresh")) firstUp = t;
    }
    // Within one turn (visibleMs) of being posted.
    expect(firstUp).not.toBeNull();
    expect(firstUp! - (NOW + 20_000)).toBeLessThanOrEqual(timings.visibleMs);
    expect(s.history!.filter((h) => h.id === "fresh")).toHaveLength(2);
  });
});
