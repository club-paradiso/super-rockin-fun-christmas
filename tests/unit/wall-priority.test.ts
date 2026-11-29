import { describe, expect, it } from "vitest";
import { WALL_CONFIG } from "@/config/wall";
import {
  DEFAULT_PRIORITY,
  PRIORITY_FIELDS,
  pastWeight,
  pickNextPhoto,
  priorityOrder,
  priorityProblem,
  resolvePriority,
  seededRandom,
  seoulDay,
  todayShare,
  type Pick,
  type PriorityPhoto,
  type WallPriority,
} from "@/lib/wall/priority";
import { cloudFeedPhotos, rotationOrder } from "@/lib/wall/rotation";
import { emptySchedule, stepSchedule, type WallSchedule } from "@/lib/wall/scheduler";

/**
 * The wall's three-tier priority (D125, a user request 2026-11-29): new photos guaranteed their
 * first showings, then today's and earlier days' photos in the staff's ratio, with a no-repeat
 * window. Every random draw here is seeded, so every run is the same.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 2026-12-05 20:00 in Seoul (11:00 UTC): an evening of the event. */
const NOW = Date.UTC(2026, 11, 5, 11, 0, 0);
/** Seoul midnight between 12-05 and 12-06. */
const MIDNIGHT = Date.UTC(2026, 11, 5, 15, 0, 0);

const photo = (id: string, createdAt: number, publishedAt?: number): PriorityPhoto => ({
  id,
  createdAt,
  ...(publishedAt !== undefined ? { publishedAt } : {}),
});
/** n photos taken today (18:00–19:59 Seoul), oldest first. */
const todayPhotos = (n: number, prefix = "t") =>
  Array.from({ length: n }, (_, i) => photo(`${prefix}${i}`, NOW - 2 * HOUR + i * 1000));
/** n photos from earlier days: 1 to n days before NOW (same evening hour). */
const pastPhotos = (n: number, prefix = "p", daysEach = 1) =>
  Array.from({ length: n }, (_, i) => photo(`${prefix}${i}`, NOW - (1 + i * daysEach) * DAY));

/**
 * Picks one after another as the wall would: each pick goes up, then counts as shown and
 * enters the window. Starts with every photo already shown `startShown` times (so the "new"
 * tier is empty unless a test wants it), one pick every 4 s.
 */
function run(
  photos: PriorityPhoto[],
  settings: WallPriority,
  picks: number,
  opts: { seed?: number; startShown?: number; nowMs?: number; newWindowMs?: number } = {},
) {
  const random = seededRandom(opts.seed ?? 7).next;
  const shown = new Map(photos.map((p) => [p.id, opts.startShown ?? 99]));
  const lastShownAt = new Map<string, number>();
  const recent: string[] = [];
  const out: Pick[] = [];
  let t = opts.nowMs ?? NOW;
  for (let i = 0; i < picks; i++) {
    const pick = pickNextPhoto({
      photos,
      nowMs: t,
      settings,
      history: { recent, shown, lastShownAt },
      random,
      newWindowMs: opts.newWindowMs,
    });
    if (!pick) break;
    out.push(pick);
    recent.push(pick.id);
    shown.set(pick.id, (shown.get(pick.id) ?? 0) + 1);
    lastShownAt.set(pick.id, t);
    t += 4000;
  }
  return out;
}

const share = (picks: Pick[], tier: Pick["tier"]) =>
  picks.filter((p) => p.tier === tier).length / picks.length;

describe("settings (D125)", () => {
  it("the defaults are the user's: 70 %, 15 photos, 2 showings, 10 photos, 3 days", () => {
    expect(DEFAULT_PRIORITY).toEqual({
      todayRatio: 70,
      minTodayCount: 15,
      newPhotoShows: 2,
      noRepeatWindow: 10,
      halfLifeDays: 3,
    });
    expect(priorityProblem(DEFAULT_PRIORITY)).toBeNull();
  });

  it("the API is strict: every field, in range, on its step, nothing else", () => {
    expect(priorityProblem({ ...DEFAULT_PRIORITY, todayRatio: 0 })).toBeNull();
    expect(priorityProblem({ ...DEFAULT_PRIORITY, todayRatio: 100 })).toBeNull();
    expect(priorityProblem({ ...DEFAULT_PRIORITY, halfLifeDays: 0.5 })).toBeNull();
    for (const bad of [
      { ...DEFAULT_PRIORITY, todayRatio: 101 },
      { ...DEFAULT_PRIORITY, todayRatio: -1 },
      { ...DEFAULT_PRIORITY, todayRatio: Number.NaN },
      { ...DEFAULT_PRIORITY, minTodayCount: 1.5 },
      { ...DEFAULT_PRIORITY, halfLifeDays: 0.25 },
      { ...DEFAULT_PRIORITY, noRepeatWindow: "10" },
      { ...DEFAULT_PRIORITY, surprise: 1 },
      { todayRatio: 70 },
      [],
      null,
    ])
      expect(priorityProblem(bad)).not.toBeNull();
  });

  it("a setting that cannot be read: the last good value, else the default, and it is reported", () => {
    const last: WallPriority = {
      todayRatio: 90,
      minTodayCount: 5,
      newPhotoShows: 1,
      noRepeatWindow: 4,
      halfLifeDays: 7,
    };
    // Nothing at all (an older server, a look saved before D125): last good, else defaults.
    expect(resolvePriority(undefined, last)).toEqual({
      value: last,
      problems: [],
      source: "last-good",
    });
    expect(resolvePriority(undefined)).toEqual({
      value: DEFAULT_PRIORITY,
      problems: [],
      source: "default",
    });
    // One field broken: only that field falls back, and it is named.
    const broken = { ...DEFAULT_PRIORITY, todayRatio: "lots" };
    expect(resolvePriority(broken, last)).toEqual({
      value: { ...DEFAULT_PRIORITY, todayRatio: 90 },
      problems: ["todayRatio"],
      source: "last-good",
    });
    expect(resolvePriority(broken)).toEqual({
      value: DEFAULT_PRIORITY,
      problems: ["todayRatio"],
      source: "default",
    });
    // Not an object at all: every field falls back, every field is named.
    expect(resolvePriority("garbage", last)).toEqual({
      value: last,
      problems: PRIORITY_FIELDS,
      source: "last-good",
    });
    // A good value is used as it is.
    expect(resolvePriority(last, DEFAULT_PRIORITY)).toEqual({
      value: last,
      problems: [],
      source: "saved",
    });
  });
});

describe("the pick", () => {
  it("no photos: nothing", () => {
    expect(
      pickNextPhoto({
        photos: [],
        nowMs: NOW,
        settings: DEFAULT_PRIORITY,
        history: { recent: [], shown: new Map(), lastShownAt: new Map() },
        random: seededRandom(1).next,
      }),
    ).toBeNull();
    expect(run([], DEFAULT_PRIORITY, 10)).toEqual([]);
  });

  it("only earlier photos: every pick is an earlier photo", () => {
    const picks = run(pastPhotos(30), DEFAULT_PRIORITY, 500);
    expect(picks).toHaveLength(500);
    expect(share(picks, "past")).toBe(1);
  });

  it("only today's photos: every pick is today's, in turn (each shown once before any twice)", () => {
    const photos = todayPhotos(20);
    const picks = run(photos, DEFAULT_PRIORITY, 200);
    expect(share(picks, "today")).toBe(1);
    const counts = new Map<string, number>();
    for (const p of picks) counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
    expect([...counts.values()].every((n) => n === 10)).toBe(true);
  });

  it("1,000 picks: today's share settles near the setting (70 %, and 50 %, 90 %)", () => {
    const photos = [...todayPhotos(40), ...pastPhotos(120)];
    for (const ratio of [70, 50, 90]) {
      const picks = run(photos, { ...DEFAULT_PRIORITY, todayRatio: ratio }, 1000, { seed: ratio });
      const today = share(picks, "today");
      expect(Math.abs(today - ratio / 100)).toBeLessThan(0.04);
      expect(share(picks, "new")).toBe(0);
    }
    // The extremes are exact.
    expect(share(run(photos, { ...DEFAULT_PRIORITY, todayRatio: 100 }, 300), "today")).toBe(1);
    expect(share(run(photos, { ...DEFAULT_PRIORITY, todayRatio: 0 }, 300), "past")).toBe(1);
  });

  it("fewer of today's photos than the minimum: the shortfall goes to earlier photos", () => {
    // 6 of 15: today's share is 70 % × 6/15 = 28 %.
    expect(todayShare(DEFAULT_PRIORITY, 6)).toBeCloseTo(0.28);
    expect(todayShare(DEFAULT_PRIORITY, 15)).toBeCloseTo(0.7);
    expect(todayShare(DEFAULT_PRIORITY, 40)).toBeCloseTo(0.7);
    expect(todayShare({ ...DEFAULT_PRIORITY, minTodayCount: 0 }, 1)).toBeCloseTo(0.7);
    const picks = run([...todayPhotos(6), ...pastPhotos(80)], DEFAULT_PRIORITY, 1000, { seed: 3 });
    expect(Math.abs(share(picks, "today") - 0.28)).toBeLessThan(0.04);
  });

  it("a new photo goes in at once and is guaranteed its first N showings (N = 2, and 3)", () => {
    const photos = [...todayPhotos(30), ...pastPhotos(60)];
    for (const n of [2, 3]) {
      const settings = { ...DEFAULT_PRIORITY, newPhotoShows: n };
      const random = seededRandom(11).next;
      const shown = new Map(photos.map((p) => [p.id, 5]));
      const lastShownAt = new Map<string, number>();
      const recent: string[] = [];
      const all = [...photos];
      const sequence: Pick[] = [];
      for (let i = 0; i < 120; i++) {
        // The new photo is published after 20 picks.
        if (i === 20) all.push(photo("fresh", NOW + i * 4000));
        const pick = pickNextPhoto({
          photos: all,
          nowMs: NOW + i * 4000,
          settings,
          history: { recent, shown, lastShownAt },
          random,
        })!;
        sequence.push(pick);
        recent.push(pick.id);
        shown.set(pick.id, (shown.get(pick.id) ?? 0) + 1);
        lastShownAt.set(pick.id, NOW + i * 4000);
      }
      // The very next pick after it was published.
      expect(sequence[20]).toEqual({ id: "fresh", tier: "new", relaxed: false });
      const fresh = sequence.map((p, i) => ({ ...p, i })).filter((p) => p.id === "fresh");
      // Exactly N showings as "new", each as soon as the no-repeat window lets it.
      expect(fresh.filter((p) => p.tier === "new")).toHaveLength(n);
      for (let k = 1; k < n; k++) expect(fresh[k]!.i - fresh[k - 1]!.i).toBe(11);
      // After that it is one of today's photos like the rest.
      expect(fresh.slice(n).every((p) => p.tier === "today")).toBe(true);
    }
  });

  it("new photos: fewest showings first, then the one published first; 0 = no guarantee", () => {
    const photos = [photo("a", NOW - 50_000), photo("b", NOW - 40_000), photo("c", NOW - 30_000)];
    const order = priorityOrder(
      {
        photos,
        nowMs: NOW,
        settings: DEFAULT_PRIORITY,
        history: { recent: [], shown: new Map([["a", 1]]), lastShownAt: new Map([["a", NOW - 1]]) },
        random: seededRandom(1).next,
      },
      3,
    );
    expect(order.map((p) => [p.id, p.tier])).toEqual([
      ["b", "new"],
      ["c", "new"],
      ["a", "new"],
    ]);
    const none = run(photos, { ...DEFAULT_PRIORITY, newPhotoShows: 0 }, 3, { startShown: 0 });
    expect(none.every((p) => p.tier === "today")).toBe(true);
  });

  it("the wall's own memory: a photo counts as new only within the window after it arrived", () => {
    const old = photo("old", NOW - 3 * HOUR);
    const arrived = photo("late", NOW - 3 * HOUR, NOW - 60_000);
    const pick = (p: PriorityPhoto) =>
      pickNextPhoto({
        photos: [p, ...todayPhotos(5)],
        nowMs: NOW,
        settings: DEFAULT_PRIORITY,
        history: {
          recent: [],
          shown: new Map(todayPhotos(5).map((x) => [x.id, 9])),
          lastShownAt: new Map(),
        },
        random: seededRandom(1).next,
        newWindowMs: 30 * 60_000,
      });
    // Taken 3 hours ago and there all along: not new any more.
    expect(pick(old)?.tier).not.toBe("new");
    // Taken 3 hours ago but only just approved (arrived a minute ago): new.
    expect(pick(arrived)).toMatchObject({ id: "late", tier: "new" });
  });

  it("the no-repeat window: nothing comes back within the last K picks", () => {
    const photos = [...todayPhotos(25), ...pastPhotos(40)];
    for (const k of [10, 3, 0]) {
      const picks = run(photos, { ...DEFAULT_PRIORITY, noRepeatWindow: k }, 1000, { seed: k + 1 });
      expect(picks).toHaveLength(1000);
      expect(picks.some((p) => p.relaxed)).toBe(false);
      for (let i = 0; i < picks.length; i++)
        expect(picks.slice(Math.max(0, i - k), i).map((p) => p.id)).not.toContain(picks[i]!.id);
    }
  });

  it("fewer photos than the window: it shrinks to fit (N − 1) and the wall never stalls", () => {
    for (const n of [1, 2, 4]) {
      const photos = [...todayPhotos(Math.ceil(n / 2)), ...pastPhotos(Math.floor(n / 2))];
      const picks = run(photos, DEFAULT_PRIORITY, 200, { seed: n });
      expect(picks).toHaveLength(200);
      const k = n - 1;
      for (let i = 0; i < picks.length; i++)
        expect(picks.slice(Math.max(0, i - k), i).map((p) => p.id)).not.toContain(picks[i]!.id);
    }
    // When the free photos are all on screen or resting the window gives way one step at a time.
    const photos = todayPhotos(5);
    const pick = pickNextPhoto({
      photos,
      nowMs: NOW,
      settings: DEFAULT_PRIORITY,
      history: {
        // t0 was the last one up; the window (N − 1 = 4) holds it, and the others are busy.
        recent: ["t1", "t2", "t3", "t4", "t0"],
        shown: new Map(photos.map((p) => [p.id, 9])),
        lastShownAt: new Map(),
      },
      random: seededRandom(1).next,
      unavailable: new Set(["t1", "t2", "t3", "t4"]),
    });
    expect(pick).toEqual({ id: "t0", tier: "today", relaxed: true });
  });

  it("earlier photos: a newer one comes up more often (half-life 3 days ≈ 4× over 6 days)", () => {
    expect(pastWeight(NOW - 3 * DAY, NOW, 3)).toBeCloseTo(0.5);
    expect(pastWeight(NOW - 9 * DAY, NOW, 3)).toBeCloseTo(0.125);
    expect(pastWeight(NOW - 9 * DAY, NOW, 0)).toBe(1);
    expect(pastWeight(NOW - 999 * DAY, NOW, 3)).toBeGreaterThan(0);
    // Ten photos a day old, ten a week old. Window 0 so the weights alone decide.
    const photos = [
      ...pastPhotos(10, "d1", 0),
      ...pastPhotos(10, "d7", 0).map((p) => ({ ...p, createdAt: NOW - 7 * DAY })),
    ];
    const picks = run(photos, { ...DEFAULT_PRIORITY, noRepeatWindow: 0 }, 4000, { seed: 5 });
    const recent = picks.filter((p) => p.id.startsWith("d1")).length;
    const old = picks.filter((p) => p.id.startsWith("d7")).length;
    expect(recent / old).toBeGreaterThan(3.4);
    expect(recent / old).toBeLessThan(4.7);
    // Half-life off: the same.
    const flat = run(photos, { ...DEFAULT_PRIORITY, noRepeatWindow: 0, halfLifeDays: 0 }, 4000);
    const r =
      flat.filter((p) => p.id.startsWith("d1")).length /
      flat.filter((p) => p.id.startsWith("d7")).length;
    expect(r).toBeGreaterThan(0.85);
    expect(r).toBeLessThan(1.15);
  });

  it("Asia/Seoul midnight: yesterday's photos are earlier photos from the first second after it", () => {
    expect(seoulDay(MIDNIGHT - 1)).toBe(seoulDay(NOW));
    expect(seoulDay(MIDNIGHT)).toBe(seoulDay(NOW) + 1);
    // 08:59 UTC is 17:59 Seoul: the same Seoul day as NOW, though another UTC hour.
    expect(seoulDay(Date.UTC(2026, 11, 5, 0, 0, 0))).toBe(seoulDay(NOW));
    // 14:59 UTC on 12-05 is 23:59 Seoul on 12-05; 15:00 UTC is 00:00 on 12-06.
    const photos = todayPhotos(20);
    const before = run(photos, DEFAULT_PRIORITY, 50, { nowMs: MIDNIGHT - 50 * 4000 - 1 });
    expect(share(before, "today")).toBe(1);
    const after = run(photos, DEFAULT_PRIORITY, 50, { nowMs: MIDNIGHT });
    expect(share(after, "past")).toBe(1);
  });

  it("the same seed gives the same picks; another seed others", () => {
    const photos = [...todayPhotos(30), ...pastPhotos(50)];
    const a = run(photos, DEFAULT_PRIORITY, 200, { seed: 42 }).map((p) => p.id);
    const b = run(photos, DEFAULT_PRIORITY, 200, { seed: 42 }).map((p) => p.id);
    const c = run(photos, DEFAULT_PRIORITY, 200, { seed: 43 }).map((p) => p.id);
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    // Whatever order the photos arrive in.
    const d = run([...photos].reverse(), DEFAULT_PRIORITY, 200, { seed: 42 }).map((p) => p.id);
    expect(d).toEqual(a);
  });
});

describe("hub order (rotationOrder with the priority)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const eligible = [
    ...todayPhotos(12).map((p) => ({ id: p.id, createdAt: iso(p.createdAt) })),
    ...pastPhotos(30).map((p) => ({ id: p.id, createdAt: iso(p.createdAt) })),
  ];
  const exposures = new Map(
    eligible.map((p, i) => [p.id, { shownCount: 4, lastShownAt: iso(NOW - 600_000 + i * 1000) }]),
  );

  it("show-now first, then the picks; no id twice; the feed's front only", () => {
    const order = rotationOrder({
      eligible,
      exposures,
      showNow: ["p3"],
      nowMs: NOW,
      limit: 20,
    });
    expect(order[0]).toBe("p3");
    expect(order).toHaveLength(21);
    expect(new Set(order).size).toBe(order.length);
  });

  it("the order stays the same between polls until something new has gone up", () => {
    const one = rotationOrder({ eligible, exposures, showNow: [], nowMs: NOW, limit: 20 });
    const two = rotationOrder({ eligible, exposures, showNow: [], nowMs: NOW + 2000, limit: 20 });
    expect(two).toEqual(one);
    const more = new Map(exposures);
    more.set(one[0]!, { shownCount: 5, lastShownAt: iso(NOW + 1000) });
    const three = rotationOrder({
      eligible,
      exposures: more,
      showNow: [],
      nowMs: NOW + 4000,
      limit: 20,
    });
    // The one that just went up is held back by the window: not within the next ten picks.
    expect(three.slice(0, 10)).not.toContain(one[0]!);
    expect(three).not.toEqual(one);
  });

  it("the last K shown (from the exposure log) are held back", () => {
    const order = rotationOrder({ eligible, exposures, showNow: [], nowMs: NOW, limit: 20 });
    const lastTen = [...eligible].slice(-10).map((p) => p.id);
    for (const id of lastTen) expect(order).not.toContain(id);
  });

  it("over many polls today's share settles near the setting (12 of 15 today: 70 % × 12/15)", () => {
    const ex = new Map(exposures);
    let today = 0;
    const polls = 1000;
    for (let i = 0; i < polls; i++) {
      const t = NOW + i * 4000;
      const [first] = rotationOrder({ eligible, exposures: ex, showNow: [], nowMs: t, limit: 5 });
      if (first!.startsWith("t")) today++;
      const old = ex.get(first!)!;
      ex.set(first!, { shownCount: old.shownCount + 1, lastShownAt: iso(t) });
    }
    expect(Math.abs(today / polls - 0.56)).toBeLessThan(0.04);
  });
});

describe("the wall's own pick (cloud, `newest` ordering)", () => {
  const T = { enterMs: 1000, visibleMs: 4000, exitMs: 1000, cooldownMs: 10_000 };
  const step = (
    s: WallSchedule,
    now: number,
    eligible: string[],
    created: Map<string, number>,
    priority = DEFAULT_PRIORITY,
  ) =>
    stepSchedule(s, {
      now,
      eligible,
      ready: new Set(eligible),
      timings: T,
      ordering: "newest",
      createdAt: created,
      priority,
      seed: 9,
    });
  const onWall = (s: WallSchedule) => s.slots.flatMap((x) => (x.photoId ? [x.photoId] : []));

  it("a photo hidden while on the wall leaves on the next step, and the next photo takes its place", () => {
    const photos = [...todayPhotos(6), ...pastPhotos(6)];
    const created = new Map(photos.map((p) => [p.id, p.createdAt]));
    let ids = photos.map((p) => p.id);
    let s = emptySchedule(3);
    for (let now = NOW; now < NOW + 4000; now += 1000) s = step(s, now, ids, created);
    const victim = onWall(s)[0]!;
    expect(victim).toBeTruthy();
    ids = ids.filter((id) => id !== victim);
    s = step(s, NOW + 4000, ids, created);
    expect(onWall(s)).not.toContain(victim);
    // Its slot was filled in the same step.
    expect(onWall(s)).toHaveLength(3);
    // And for the rest of the run it never comes back, whatever the settings.
    for (const priority of [
      DEFAULT_PRIORITY,
      { ...DEFAULT_PRIORITY, noRepeatWindow: 0, newPhotoShows: 10, todayRatio: 100 },
    ]) {
      let t = s;
      for (let now = NOW + 5000; now < NOW + 300_000; now += 1000) {
        t = step(t, now, ids, created, priority);
        expect(onWall(t)).not.toContain(victim);
      }
    }
  });

  it("a photo hidden while waiting its turn (a new one, first in line) is never put up", () => {
    const photos = todayPhotos(4);
    const created = new Map(photos.map((p) => [p.id, p.createdAt]));
    const ids = photos.map((p) => p.id);
    let s = emptySchedule(2);
    for (let now = NOW; now < NOW + 20_000; now += 1000) s = step(s, now, ids, created);
    // A new photo arrives (it would go next) and is hidden before the next slot frees.
    created.set("fresh", NOW + 20_000);
    s = step(s, NOW + 20_000, [...ids, "fresh"], created);
    for (let now = NOW + 21_000; now < NOW + 200_000; now += 1000) {
      s = step(s, now, ids, created);
      expect(onWall(s)).not.toContain("fresh");
    }
  });

  it("photos there when the wall starts are not new; one that arrives later is, and goes up next", () => {
    const photos = todayPhotos(8).map((p) => ({ ...p, createdAt: NOW - 5 * HOUR }));
    const created = new Map(photos.map((p) => [p.id, p.createdAt]));
    const ids = photos.map((p) => p.id);
    let s = emptySchedule(2);
    s = step(s, NOW, ids, created);
    expect(s.memory!.seen.t0).toBe(NOW - 5 * HOUR);
    for (let now = NOW + 1000; now < NOW + 30_000; now += 1000) s = step(s, now, ids, created);
    // Approved now, though taken hours ago (a person approved a backlog).
    created.set("late", NOW - 4 * HOUR);
    const firstUp: string[] = [];
    for (let now = NOW + 30_000; now < NOW + 60_000; now += 1000) {
      const before = onWall(s);
      s = step(s, now, [...ids, "late"], created);
      for (const id of onWall(s)) if (!before.includes(id)) firstUp.push(id);
    }
    expect(s.memory!.seen.late).toBe(NOW + 30_000);
    expect(firstUp[0]).toBe("late");
  });
});

describe("cloud feed: today's photos and a sample of the earlier ones", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const feedPhoto = (p: PriorityPhoto) => ({ id: p.id, frameId: "f", createdAt: iso(p.createdAt) });

  it("every one of today's photos, and at most cloudPastLimit earlier ones, newest first", () => {
    const eligible = [...todayPhotos(40), ...pastPhotos(400, "p", 0.05)].map(feedPhoto);
    const out = cloudFeedPhotos(eligible, NOW, DEFAULT_PRIORITY);
    expect(out.filter((p) => p.id.startsWith("t"))).toHaveLength(40);
    expect(out.filter((p) => p.id.startsWith("p"))).toHaveLength(WALL_CONFIG.cloudPastLimit);
    const today = out.filter((p) => p.id.startsWith("t"));
    expect(today.map((p) => p.createdAt)).toEqual(
      [...today.map((p) => p.createdAt)].sort().reverse(),
    );
  });

  it("the sample stays the same all day (no photo vanishes mid-show), and changes at midnight", () => {
    const eligible = [...todayPhotos(10), ...pastPhotos(400, "p", 0.05)].map(feedPhoto);
    const ids = (now: number) =>
      cloudFeedPhotos(eligible, now, DEFAULT_PRIORITY)
        .filter((p) => p.id.startsWith("p"))
        .map((p) => p.id)
        .sort();
    expect(ids(NOW + HOUR)).toEqual(ids(NOW));
    expect(ids(NOW + 3 * HOUR)).toEqual(ids(NOW));
    expect(ids(MIDNIGHT + 19 * HOUR)).not.toEqual(ids(NOW));
  });

  it("the sample leans to newer earlier photos, and still holds old ones", () => {
    const eligible = pastPhotos(600, "p", 0.05).map(feedPhoto);
    const out = cloudFeedPhotos(eligible, NOW, DEFAULT_PRIORITY);
    const ages = out.map((p) => (NOW - Date.parse(p.createdAt)) / DAY);
    const young = ages.filter((a) => a < 10).length;
    const older = ages.filter((a) => a >= 10).length;
    expect(young).toBeGreaterThan(older);
    // A photo two weeks old (4–5 half-lives) can still be in the day's sample.
    expect(older).toBeGreaterThan(0);
    expect(Math.max(...ages)).toBeGreaterThan(14);
  });

  it("fewer earlier photos than the limit: all of them", () => {
    const eligible = [...todayPhotos(3), ...pastPhotos(12)].map(feedPhoto);
    expect(cloudFeedPhotos(eligible, NOW, DEFAULT_PRIORITY)).toHaveLength(15);
  });
});
