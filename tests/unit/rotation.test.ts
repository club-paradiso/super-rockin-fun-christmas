import { describe, expect, it } from "vitest";
import { WALL_CONFIG, type WallTimings } from "@/config/wall";
import { debutIds, feedSize, rotationOrder, type RotationExposure } from "@/lib/wall/rotation";
import { DEFAULT_PRIORITY } from "@/lib/wall/priority";
import { emptySchedule, stepSchedule, type WallSchedule } from "@/lib/wall/scheduler";

/**
 * Fair rotation (docs/ARCHITECTURE.md 1.7): the ordering function, the scheduler's show-now
 * behaviour, and long simulations that check the numeric criteria F1–F6 with the real config.
 */

const iso = (ms: number) => new Date(Date.UTC(2026, 11, 1) + ms).toISOString();
const exp = (shownCount: number, lastAtMs: number): RotationExposure => ({
  shownCount,
  lastShownAt: iso(lastAtMs),
});

describe("rotationOrder", () => {
  const photos = [
    { id: "old", createdAt: iso(0) },
    { id: "mid", createdAt: iso(1000) },
    { id: "new", createdAt: iso(2000) },
    { id: "x", createdAt: iso(3000) },
  ];

  it("never-shown photos first, in capture order", () => {
    expect(rotationOrder({ eligible: photos, exposures: new Map(), showNow: [] })).toEqual([
      "old",
      "mid",
      "new",
      "x",
    ]);
  });

  it("then (D125) new photos until shown twice, then the day's photos, shown longest ago first", () => {
    const now = Date.parse(iso(60_000));
    const exposures = new Map([
      ["old", exp(3, 10)],
      ["mid", exp(2, 50)],
      ["new", exp(1, 20)],
    ]);
    // x never shown, new shown once (both new); mid and old in turn, the one shown longest ago
    // first. No window here (noRepeatWindow 0) so the order is the whole picture.
    const priority = { ...DEFAULT_PRIORITY, noRepeatWindow: 0 };
    expect(
      rotationOrder({ eligible: photos, exposures, showNow: [], nowMs: now, priority }),
    ).toEqual(["x", "new", "old", "mid"]);
  });

  it("show-now requests go first, oldest request first; unknown ids are ignored", () => {
    const exposures = new Map([["mid", exp(9, 0)]]);
    expect(
      rotationOrder({ eligible: photos, exposures, showNow: ["mid", "ghost", "new", "mid"] }),
    ).toEqual(["mid", "new", "old", "x"]);
  });

  it("debuts (never shown, taken within the window) go before older never-shown photos", () => {
    const window = 10_000;
    const exposures = new Map([["x", exp(1, 0)]]);
    // At 11 s: "old" (0 s) has waited longer than the window; "mid" and "new" are debuts.
    expect(
      rotationOrder({
        eligible: [...photos].reverse(),
        exposures,
        showNow: ["new"],
        nowMs: Date.parse(iso(11_000)),
        debutWindowMs: window,
      }),
    ).toEqual(["new", "mid", "old", "x"]);
    expect(debutIds(photos, exposures, Date.parse(iso(11_000)), window)).toEqual(["mid", "new"]);
    // Without an exposure log, the window alone decides.
    expect(debutIds(photos, null, Date.parse(iso(11_000)), window)).toEqual(["mid", "new", "x"]);
    // Off: the order is the one before debuts existed.
    expect(debutIds(photos, null, Date.parse(iso(11_000)), 0)).toEqual([]);
    expect(rotationOrder({ eligible: photos, exposures, showNow: [] })).toEqual([
      "old",
      "mid",
      "new",
      "x",
    ]);
  });

  it("feed size keeps every slot busy between polls", () => {
    expect(feedSize(5)).toBe(30);
    expect(feedSize(12)).toBe(48);
  });
});

const T: WallTimings = { enterMs: 1000, visibleMs: 5000, exitMs: 1000, cooldownMs: 20_000 };
const onWall = (s: WallSchedule) => s.slots.map((x) => x.photoId);

describe("pace (D92)", () => {
  it("the time a photo stays up follows the timing it is given", () => {
    const stay = (visibleMs: number) => {
      let s: WallSchedule = emptySchedule(1);
      let from = -1;
      for (let now = 0; now <= 200_000; now += 1000) {
        // b is waiting for the place: a's turn ends when its time is up.
        s = stepSchedule(s, {
          now,
          eligible: ["a", "b"],
          ready: new Set(["a", "b"]),
          timings: { enterMs: 1000, visibleMs, exitMs: 1000, cooldownMs: 0 },
        });
        if (s.slots[0]!.phase === "VISIBLE" && from < 0) from = now;
        if (s.slots[0]!.phase === "EXIT" && from >= 0) return now - from;
      }
      return -1;
    };
    expect(stay(8000)).toBe(8000);
    expect(stay(60_000)).toBe(60_000);
  });
});

describe("scheduler with fair ordering", () => {
  it("takes the first usable photo in the server's order", () => {
    const s = stepSchedule(emptySchedule(2), {
      now: 0,
      eligible: ["b", "a"],
      ready: new Set(["a", "b"]),
      timings: T,
      ordering: "fair",
    });
    expect(onWall(s)).toEqual(["b", null]);
  });

  it("show-now: pushes the longest-visible photo out, then takes its place", () => {
    let s = emptySchedule(2);
    const base = { ready: new Set(["a", "b", "c"]), timings: T, ordering: "fair" as const };
    for (let now = 0; now <= 3000; now += 1000)
      s = stepSchedule(s, { ...base, now, eligible: ["a", "b", "c"] });
    expect(onWall(s)).toEqual(["a", "b"]);
    s = stepSchedule(s, {
      ...base,
      now: 4000,
      eligible: ["c", "a", "b"],
      showNow: new Set(["c"]),
    });
    expect(s.slots[0]!.phase).toBe("EXIT"); // a was visible longest
    expect(s.slots[1]!.phase).toBe("VISIBLE");
    for (let now = 5000; now <= 6000; now += 1000)
      s = stepSchedule(s, { ...base, now, eligible: ["c", "a", "b"], showNow: new Set(["c"]) });
    expect(onWall(s)).toEqual(["c", "b"]);
  });

  it("debut: pushes out the longest-visible photo once it has been up long enough", () => {
    let s = emptySchedule(2);
    const base = {
      ready: new Set(["a", "b", "c"]),
      timings: { ...T, visibleMs: 20_000 },
      ordering: "fair" as const,
      debutYieldAfterMs: 3000,
    };
    for (let now = 0; now <= 2000; now += 1000)
      s = stepSchedule(s, { ...base, now, eligible: ["a", "b"] });
    expect(onWall(s)).toEqual(["a", "b"]); // a visible since 1 s, b since 2 s
    const step = (now: number) =>
      (s = stepSchedule(s, { ...base, now, eligible: ["c", "a", "b"], debut: new Set(["c"]) }));
    step(3000);
    expect(s.slots.map((x) => x.phase)).toEqual(["VISIBLE", "VISIBLE"]); // a up only 2 s
    step(4000);
    expect(s.slots[0]!.phase).toBe("EXIT"); // a: 3 s, the longest
    expect(s.slots[1]!.phase).toBe("VISIBLE");
    step(5000);
    expect(onWall(s)).toEqual(["c", "b"]);
    expect(s.slots[0]!.debut).toBe(true);
    // A debut on its first turn is never pushed out by another debut, and stays its whole turn.
    s = stepSchedule(s, {
      ...base,
      now: 9000,
      eligible: ["d", "c", "b"],
      ready: new Set(["b", "c", "d"]),
      debut: new Set(["c", "d"]),
    });
    expect(s.slots[0]).toMatchObject({ photoId: "c", phase: "VISIBLE" });
    expect(s.slots[1]!.phase).toBe("EXIT"); // b goes for d
  });

  it("debut: a photo this wall has already shown is not a debut again", () => {
    let s = emptySchedule(1);
    const base = { ready: new Set(["a", "b"]), timings: T, ordering: "fair" as const };
    for (let now = 0; now <= 8000; now += 1000)
      s = stepSchedule(s, { ...base, now, eligible: ["a", "b"], debut: new Set(["a"]) });
    expect(s.lastShown.a).toBeDefined(); // a had its turn, b is up now
    expect(onWall(s)).toEqual(["b"]);
    for (let now = 9000; now <= 13_000; now += 1000)
      s = stepSchedule(s, {
        ...base,
        now,
        eligible: ["a", "b"],
        debut: new Set(["a"]),
        debutYieldAfterMs: 0,
      });
    expect(onWall(s)).toEqual(["b"]); // a is not pushed back in
  });

  it("show-now still gets in when every photo on the wall is a debut", () => {
    let s = emptySchedule(1);
    const base = { ready: new Set(["a", "z"]), timings: T, ordering: "fair" as const };
    for (let now = 0; now <= 2000; now += 1000)
      s = stepSchedule(s, { ...base, now, eligible: ["a"], debut: new Set(["a"]) });
    expect(s.slots[0]).toMatchObject({ photoId: "a", phase: "VISIBLE", debut: true });
    for (let now = 3000; now <= 5000; now += 1000)
      s = stepSchedule(s, {
        ...base,
        now,
        eligible: ["z", "a"],
        debut: new Set(["a"]),
        showNow: new Set(["z"]),
      });
    expect(onWall(s)).toEqual(["z"]);
  });

  it("show-now ignores the cooldown and never pushes out another show-now photo", () => {
    let s = emptySchedule(1);
    const base = { ready: new Set(["a", "b"]), timings: T, ordering: "fair" as const };
    // c takes a's place, then is hidden: the place is empty and a is resting.
    const first = { ...base, ready: new Set(["a", "b", "c"]) };
    for (let now = 0; now <= 6000; now += 1000)
      s = stepSchedule(s, { ...first, now, eligible: ["a", "c"] });
    s = stepSchedule(s, { ...base, now: 7000, eligible: ["a"] });
    expect(onWall(s)).toEqual([null]); // a is resting
    s = stepSchedule(s, { ...base, now: 8000, eligible: ["a"], showNow: new Set(["a"]) });
    expect(onWall(s)).toEqual(["a"]);
    for (let now = 9000; now <= 11_000; now += 1000)
      s = stepSchedule(s, {
        ...base,
        now,
        eligible: ["a", "b"],
        showNow: new Set(["a", "b"]),
      });
    expect(onWall(s)).toEqual(["a"]); // b waits; a is not cut short
  });
});

// ── simulation ─────────────────────────────────────────────────────────────────────────────

/** Small seeded PRNG so every run is the same. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimEvent {
  at: number;
  kind: "approve" | "hide" | "showNow";
  id: string;
}

interface SimResult {
  /** photo id → appearance start times (ms). */
  appearances: Map<string, number[]>;
  /**
   * photo id → the longest it was off the wall while eligible (ms): before its first turn,
   * between two turns, and from its last turn to the end of the run.
   */
  absences: Map<string, number>;
  /** id → [eligible from, eligible until (null = still)]. */
  eligibleSpan: Map<string, [number, number | null]>;
  /** hide time → time the photo was last on a slot. */
  hiddenGoneAfter: number[];
  showNowDelays: number[];
  /** Hides of a photo that was on screen at that moment. */
  hidesOnWall: number;
  firstShowDelays: { delay: number; waitingAhead: number }[];
  maxFeed: number;
}

/**
 * Mirrors components/wall/wall-app.tsx against lib/wall/server.ts: every poll the wall gets the
 * hub's order (top `feedSize` + what is on screen) and then reports what went up since the last
 * report. Images are treated as instantly ready; one scheduler step per second.
 */
function simulate(opts: {
  initial: number;
  slots: number;
  durationMs: number;
  events?: SimEvent[];
  /** false: the wall before debuts (2026-11-28), for comparison. */
  debuts?: boolean;
}): SimResult {
  const { pollMs, tickMs } = WALL_CONFIG;
  const timings: WallTimings = WALL_CONFIG;
  const events = [...(opts.events ?? [])].sort((a, b) => a.at - b.at);
  const created = new Map<string, number>();
  const eligible = new Set<string>();
  const exposures = new Map<string, RotationExposure>();
  const showNowQueue: { id: string; at: number }[] = [];
  const result: SimResult = {
    appearances: new Map(),
    absences: new Map(),
    eligibleSpan: new Map(),
    hiddenGoneAfter: [],
    showNowDelays: [],
    hidesOnWall: 0,
    firstShowDelays: [],
    maxFeed: 0,
  };
  let changes = 0;
  let photos: { id: string; createdAt: string }[] = [];
  let photosFor = "";
  const approve = (id: string, at: number) => {
    changes++;
    const waitingAhead = [...eligible].filter((p) => !exposures.has(p)).length;
    created.set(id, at);
    eligible.add(id);
    offSince.set(id, at);
    result.eligibleSpan.set(id, [at, null]);
    pending.set(id, { at, waitingAhead });
  };
  /** Eligible photos that are off the wall, and since when. */
  const offSince = new Map<string, number>();
  const absent = (id: string, until: number) => {
    const from = offSince.get(id);
    if (from === undefined) return;
    result.absences.set(id, Math.max(result.absences.get(id) ?? 0, until - from));
    offSince.delete(id);
  };
  const pending = new Map<string, { at: number; waitingAhead: number }>();
  for (let i = 0; i < opts.initial; i++) {
    const id = `p${i}`;
    created.set(id, -opts.initial + i);
    eligible.add(id);
    offSince.set(id, 0);
    result.eligibleSpan.set(id, [0, null]);
  }

  let schedule = emptySchedule(opts.slots);
  let feed: { ids: string[]; showNow: Set<string>; debut: Set<string> } = {
    ids: [],
    showNow: new Set(),
    debut: new Set(),
  };
  let unreported: string[] = [];
  let prevOnWall: string[] = [];
  const hides: { id: string; at: number }[] = [];
  const waitingShowNow = new Map<string, number>();

  for (let now = 0; now <= opts.durationMs; now += tickMs) {
    while (events.length && events[0]!.at <= now) {
      const e = events.shift()!;
      if (e.kind === "approve") approve(e.id, now);
      // "@onwall": hide whatever is on screen first, so F6 is exercised every time.
      const hideId = e.id === "@onwall" ? prevOnWall[0] : e.id;
      if (e.kind === "hide" && hideId && eligible.delete(hideId)) {
        offSince.delete(hideId);
        changes++;
        result.eligibleSpan.get(hideId)![1] = now;
        hides.push({ id: hideId, at: now });
      }
      if (e.kind === "showNow" && eligible.has(e.id) && !waitingShowNow.has(e.id)) {
        showNowQueue.push({ id: e.id, at: now });
        waitingShowNow.set(e.id, now);
      }
    }
    if (now % pollMs === 0) {
      // GET /api/wall/feed?on=… (lib/wall/server.ts)
      // The eligible list as the server would send it, rebuilt only when it changed (building
      // 5,000 ISO strings every simulated poll was a third of this file's run time).
      if (photosFor !== eligible.size + ":" + changes) {
        photos = [...eligible].map((id) => ({ id, createdAt: iso(created.get(id)!) }));
        photosFor = eligible.size + ":" + changes;
      }
      const showNow = showNowQueue.map((r) => r.id).filter((id) => eligible.has(id));
      const debutWindowMs = opts.debuts === false ? 0 : WALL_CONFIG.debutWindowMs;
      const order = rotationOrder({
        eligible: photos,
        exposures,
        showNow,
        nowMs: Date.parse(iso(now)),
        debutWindowMs,
        limit: feedSize(opts.slots),
      });
      const ids = order.slice(0, feedSize(opts.slots));
      for (const id of prevOnWall) if (eligible.has(id) && !ids.includes(id)) ids.push(id);
      const inIds = new Set(ids);
      const inFeed = photos.filter((p) => inIds.has(p.id));
      const debut = debutIds(inFeed, exposures, Date.parse(iso(now)), debutWindowMs);
      feed = { ids, showNow: new Set(showNow), debut: new Set(debut) };
      result.maxFeed = Math.max(result.maxFeed, ids.length);
      // POST /api/wall/shown (MemoryWallRepository.report)
      for (const id of unreported) {
        const old = exposures.get(id);
        exposures.set(id, { shownCount: (old?.shownCount ?? 0) + 1, lastShownAt: iso(now) });
      }
      const done = new Set([...unreported, ...prevOnWall]);
      for (let i = showNowQueue.length - 1; i >= 0; i--)
        if (done.has(showNowQueue[i]!.id)) showNowQueue.splice(i, 1);
      unreported = [];
    }
    // The wall only learns about a hide from its next poll, so it steps on its last feed.
    schedule = stepSchedule(schedule, {
      now,
      eligible: feed.ids,
      ready: new Set(feed.ids),
      timings,
      ordering: "fair",
      showNow: feed.showNow,
      debut: feed.debut,
    });
    const ids = schedule.slots.map((s) => s.photoId).filter((id): id is string => !!id);
    for (const id of ids) absent(id, now);
    for (const id of prevOnWall)
      if (!ids.includes(id) && eligible.has(id) && !offSince.has(id)) offSince.set(id, now);
    for (const slot of schedule.slots) {
      const id = slot.photoId;
      if (!id || slot.phase !== "ENTER" || prevOnWall.includes(id)) continue;
      unreported.push(id);
      const list = result.appearances.get(id) ?? [];
      list.push(now);
      result.appearances.set(id, list);
      const p = pending.get(id);
      if (p) {
        result.firstShowDelays.push({ delay: now - p.at, waitingAhead: p.waitingAhead });
        pending.delete(id);
      }
    }
    // A show-now request is met as soon as the photo is on screen (already there counts).
    for (const id of ids) {
      const sn = waitingShowNow.get(id);
      if (sn === undefined) continue;
      result.showNowDelays.push(now - sn);
      waitingShowNow.delete(id);
    }
    for (const h of hides) if (ids.includes(h.id)) result.hiddenGoneAfter.push(now - h.at);
    result.hidesOnWall = hides.length;
    prevOnWall = ids;
  }
  for (const id of [...offSince.keys()]) absent(id, opts.durationMs);
  return result;
}

/** Per-slot cycle with 1 s scheduler steps: 1.5 s enter → 2 s, 14 s → 14 s, 1.5 s → 2 s. */
const CYCLE_MS = 18_000;
const P = WALL_CONFIG.pollMs;

/**
 * F3: longest wait between two showings of a photo that stays eligible, counted from the start
 * of one turn to the start of the next when a turn is one cycle long. Since D136 a photo with
 * nobody waiting for its place stays up longer than a cycle, so the steady walls measure what
 * the criterion is about: the longest a photo is OFF the wall, plus one cycle (the same number
 * wherever every turn is one cycle).
 */
const f3Bound = (n: number, slots: number) =>
  Math.max(Math.ceil(n / slots) * CYCLE_MS, CYCLE_MS + WALL_CONFIG.cooldownMs) + CYCLE_MS + P;

/** `FTL_SIM_REPORT=1 npx vitest run tests/unit/rotation.test.ts` prints the measured values. */
function report(label: string, values: Record<string, number | string>) {
  if (process.env.FTL_SIM_REPORT) console.log(`[sim] ${label}`, JSON.stringify(values));
}

function gaps(times: number[], from: number, to: number) {
  const points = [from, ...times, to];
  return points.slice(1).map((t, i) => t - points[i]!);
}

// Long virtual runs: allow time on a busy CI runner.
describe("fairness simulation (real WALL_CONFIG timings)", { timeout: 180_000 }, () => {
  it("timings used by the criteria match config/wall.ts", () => {
    expect([WALL_CONFIG.enterMs, WALL_CONFIG.visibleMs, WALL_CONFIG.exitMs]).toEqual([
      1500, 14_000, 1500,
    ]);
    // 2 s since 2026-11-28 (체감속도); the criteria were set at 5 s and still hold.
    expect([WALL_CONFIG.pollMs, WALL_CONFIG.tickMs, WALL_CONFIG.cooldownMs]).toEqual([
      2000, 1000, 60_000,
    ]);
  });

  it.each([
    { n: 500, slots: 6, hours: 12 },
    { n: 50, slots: 5, hours: 12 },
    { n: 7, slots: 6, hours: 2 },
    // The clothesline's real photo counts (D61): 16:9 → 3, 32:9 → 8, 4:1 → 9.
    { n: 300, slots: 3, hours: 5 },
    { n: 1260, slots: 8, hours: 5 },
    { n: 1260, slots: 9, hours: 5 },
  ])(
    "steady wall, N=$n S=$slots, $hours h: F3 no starvation, F4 even, F5 cooldown",
    ({ n, slots, hours }) => {
      const end = hours * 3600_000;
      const r = simulate({ initial: n, slots, durationMs: end });
      const bound = f3Bound(n, slots);
      let maxGap = 0;
      let maxOff = 0;
      let minRepeat = Infinity;
      const counts: number[] = [];
      for (let i = 0; i < n; i++) {
        const times = r.appearances.get(`p${i}`) ?? [];
        counts.push(times.length);
        // Window edges: first appearance after start, and the open gap at the end.
        maxGap = Math.max(maxGap, ...gaps(times, 0, end));
        maxOff = Math.max(maxOff, r.absences.get(`p${i}`) ?? 0);
        for (let k = 1; k < times.length; k++)
          minRepeat = Math.min(minRepeat, times[k]! - times[k - 1]!);
      }
      report(`steady N=${n} S=${slots} ${hours}h`, {
        maxGapS: maxGap / 1000,
        maxOffS: maxOff / 1000,
        boundS: bound / 1000,
        minCount: Math.min(...counts),
        maxCount: Math.max(...counts),
        minRepeatS: minRepeat / 1000,
      });
      expect(Math.min(...counts)).toBeGreaterThan(0);
      expect(maxOff + CYCLE_MS).toBeLessThanOrEqual(bound); // F3
      // With plenty of photos every turn is one cycle, and the old count holds as it did.
      if (n >= 2 * slots) expect(maxGap).toBeLessThanOrEqual(bound);
      expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1); // F4
      expect(minRepeat).toBeGreaterThanOrEqual(WALL_CONFIG.cooldownMs); // F5
      expect(r.maxFeed).toBeLessThanOrEqual(feedSize(slots) + slots);
    },
  );

  it("N=5000 S=6, 9 h: every photo shown, no starvation, even counts", () => {
    const n = 5000;
    const slots = 6;
    const end = 9 * 3600_000;
    const r = simulate({ initial: n, slots, durationMs: end });
    const bound = f3Bound(n, slots);
    let maxGap = 0;
    const counts: number[] = [];
    for (let i = 0; i < n; i++) {
      const times = r.appearances.get(`p${i}`) ?? [];
      counts.push(times.length);
      maxGap = Math.max(maxGap, ...gaps(times, 0, end));
    }
    report("steady N=5000 S=6 9h", {
      maxGapS: maxGap / 1000,
      boundS: bound / 1000,
      minCount: Math.min(...counts),
      maxCount: Math.max(...counts),
    });
    expect(Math.min(...counts)).toBeGreaterThan(0);
    expect(maxGap).toBeLessThanOrEqual(bound);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  }, 120_000);

  it("busy evening, 6 h: F1 show-now, F2 first showing, F6 hidden photos leave", () => {
    const rand = rng(2026);
    const slots = 6;
    const end = 6 * 3600_000;
    const events: SimEvent[] = [];
    let id = 0;
    // A new approval every 20–100 s (≈ 70 per hour, above the plan's 20 groups/h per booth).
    for (let t = 30_000; t < end; t += 20_000 + Math.floor(rand() * 80_000))
      events.push({ at: t, kind: "approve", id: `n${id++}` });
    const approved = events.map((e) => e.id);
    // Staff "지금 띄우기" about every 7 minutes, hides about every 15 minutes.
    // 421 s apart, so requests land at every offset between two polls.
    for (let t = 120_000; t < end; t += 421_000)
      events.push({ at: t, kind: "showNow", id: approved[Math.floor((rand() * t) / 100_000)]! });
    for (let t = 300_000; t < end; t += 900_000)
      events.push({ at: t, kind: "hide", id: approved[Math.floor((rand() * t) / 100_000)]! });
    // 601 s apart, so the hides land at every offset between two polls.
    for (let t = 450_000; t < end; t += 601_000)
      events.push({ at: t, kind: "hide", id: "@onwall" });

    const r = simulate({ initial: 40, slots, durationMs: end, events });

    const firsts = r.firstShowDelays.map((d) => d.delay).sort((a, b) => a - b);
    report("busy evening 6h", {
      approvals: r.firstShowDelays.length,
      showNow: r.showNowDelays.length,
      showNowMaxS: Math.max(...r.showNowDelays) / 1000,
      firstShowP50S: firsts[Math.floor(firsts.length * 0.5)]! / 1000,
      firstShowP95S: firsts[Math.floor(firsts.length * 0.95)]! / 1000,
      firstShowMaxS: firsts.at(-1)! / 1000,
      hiddenGoneMaxS: (Math.max(0, ...r.hiddenGoneAfter) + 1000) / 1000,
      hidesOnWall: r.hidesOnWall,
    });
    // F1: show-now on screen within 10 s.
    expect(r.showNowDelays.length).toBeGreaterThan(30);
    expect(Math.max(...r.showNowDelays)).toBeLessThanOrEqual(10_000);
    // F2: first showing within ceil((waiting + 1) / S) × cycle + poll + 2 s; ≤ 30 s when ≤ S wait.
    expect(r.firstShowDelays.length).toBeGreaterThan(300);
    for (const { delay, waitingAhead } of r.firstShowDelays) {
      expect(delay).toBeLessThanOrEqual(
        Math.ceil((waitingAhead + 1) / slots) * CYCLE_MS + P + 2000,
      );
      if (waitingAhead <= slots) expect(delay).toBeLessThanOrEqual(30_000);
    }
    // Debut (2026-11-28): with no other new photo waiting ahead, a new photo is up within one
    // poll + its slot's photo finishing its entrance + `debutYieldAfterMs` + one exit + 1 s.
    const alone = r.firstShowDelays.filter((d) => d.waitingAhead === 0).map((d) => d.delay);
    const debutBound = P + 2000 + WALL_CONFIG.debutYieldAfterMs + 2000 + 1000;
    expect(alone.length).toBeGreaterThan(100);
    expect(Math.max(...alone)).toBeLessThanOrEqual(debutBound);
    // The same evening on the wall before debuts, for the record: slower, never faster.
    const before = simulate({ initial: 40, slots, durationMs: end, events, debuts: false });
    const old = before.firstShowDelays.map((d) => d.delay).sort((a, b) => a - b);
    const oldAlone = before.firstShowDelays.filter((d) => d.waitingAhead === 0);
    report("busy evening 6h, debuts", {
      aloneMaxS: Math.max(...alone) / 1000,
      boundS: debutBound / 1000,
      beforeAloneMaxS: Math.max(...oldAlone.map((d) => d.delay)) / 1000,
      beforeP50S: old[Math.floor(old.length * 0.5)]! / 1000,
      beforeP95S: old[Math.floor(old.length * 0.95)]! / 1000,
    });
    expect(firsts[Math.floor(firsts.length * 0.95)]!).toBeLessThanOrEqual(
      old[Math.floor(old.length * 0.95)]!,
    );
    // Plan target: 95% of first showings within 90 s.
    const sorted = r.firstShowDelays.map((d) => d.delay).sort((a, b) => a - b);
    expect(sorted[Math.floor(sorted.length * 0.95)]!).toBeLessThanOrEqual(90_000);
    // F6: a hidden photo is off the wall within one poll (it is gone on the step after the
    // last tick it was seen, hence + 1 s).
    expect(r.hidesOnWall).toBeGreaterThan(30);
    expect(Math.max(0, ...r.hiddenGoneAfter) + 1000).toBeLessThanOrEqual(P + 1000);
  });

  it("edge cases: no photos, one photo", () => {
    expect(simulate({ initial: 0, slots: 6, durationMs: 600_000 }).appearances.size).toBe(0);
    const one = simulate({ initial: 1, slots: 6, durationMs: 600_000 });
    const times = one.appearances.get("p0")!;
    for (let k = 1; k < times.length; k++)
      expect(times[k]! - times[k - 1]!).toBeGreaterThanOrEqual(WALL_CONFIG.cooldownMs);
    // One photo and nobody waiting for its place: it goes up once and stays (D136).
    expect(times).toHaveLength(1);
    expect(one.absences.get("p0")).toBeLessThanOrEqual(P);
  });
});
