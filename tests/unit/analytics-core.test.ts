import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseBoothBatch,
  serverEvent,
  MAX_BATCH,
  MAX_FUTURE_MS,
  type AnalyticsEvent,
} from "@/lib/analytics/events";
import { distribution, percentile, rate, intervalsOverlap } from "@/lib/analytics/stats";
import { FileAnalyticsStore, MemoryAnalyticsStore } from "@/lib/analytics/store";
import { kstDay, kstHour, previousRange, resolveRange } from "@/lib/analytics/time";
import { BoothAnalyticsQueue, QUEUE_KEY } from "@/lib/analytics/booth-queue";
import { cleanMeta, EVENT_SPECS, EVENT_TYPES } from "@/lib/analytics/taxonomy";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const hash = (s: string) => `h:${s}`;

describe("stats", () => {
  it("percentile is R-7 linear interpolation", () => {
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(percentile([10], 0.95)).toBe(10);
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBeCloseTo(9.1);
  });
  it("a zero denominator is not a rate", () => {
    const r = rate(0, 0);
    expect(r.value).toBeNull();
    expect(r.low).toBeNull();
  });
  it("Wilson interval brackets the estimate and stays in [0,1]", () => {
    const r = rate(1, 10);
    expect(r.value).toBe(0.1);
    expect(r.low!).toBeGreaterThanOrEqual(0);
    expect(r.low!).toBeLessThan(0.1);
    expect(r.high!).toBeGreaterThan(0.1);
    expect(rate(10, 10).high).toBeLessThanOrEqual(1);
  });
  it("overlapping intervals are flagged", () => {
    expect(intervalsOverlap(rate(5, 10), rate(6, 10))).toBe(true);
    expect(intervalsOverlap(rate(5, 1000), rate(900, 1000))).toBe(false);
    expect(intervalsOverlap(rate(0, 0), rate(1, 2))).toBeNull();
  });
  it("distribution of nothing is all null with n 0", () => {
    const d = distribution([]);
    expect(d.n).toBe(0);
    expect(d.median).toBeNull();
  });
});

describe("time (KST, half-open)", () => {
  it("KST day boundary is 15:00 UTC", () => {
    expect(kstDay("2026-12-05T14:59:59.999Z")).toBe("2026-12-05");
    expect(kstDay("2026-12-05T15:00:00.000Z")).toBe("2026-12-06");
    expect(kstHour("2026-12-05T10:30:00Z")).toBe(19);
  });
  it("today is [00:00 KST, next 00:00 KST) and partial", () => {
    const now = new Date("2026-12-06T10:40:00Z"); // 19:40 KST
    const r = resolveRange("today", now);
    expect(r.from.toISOString()).toBe("2026-12-05T15:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-06T15:00:00.000Z");
    expect(r.partial).toBe(true);
  });
  it("a partial range is compared with the same elapsed time before", () => {
    const now = new Date("2026-12-06T10:40:00Z");
    const prev = previousRange(resolveRange("today", now), now);
    expect(prev.from.toISOString()).toBe("2026-12-04T15:00:00.000Z");
    expect(prev.to.toISOString()).toBe("2026-12-05T10:40:00.000Z");
  });
  it("custom ranges are validated", () => {
    const now = new Date("2026-12-06T10:40:00Z");
    expect(() => resolveRange("custom", now, { from: "2026-12-05", to: "2026-12-01" })).toThrow(
      RangeError,
    );
    expect(() => resolveRange("custom", now, { from: "x", to: "2026-12-01" })).toThrow(RangeError);
    expect(() => resolveRange("custom", now, { from: "2025-01-01", to: "2026-12-01" })).toThrow(
      RangeError,
    );
    const r = resolveRange("custom", now, { from: "2026-12-01", to: "2026-12-01" });
    expect(r.to.getTime() - r.from.getTime()).toBe(86_400_000);
  });
});

describe("parseBoothBatch", () => {
  const now = Date.parse("2026-12-06T10:00:00Z");
  const ctx = {
    nowMs: now,
    kioskId: "k1",
    appBuild: "b1",
    boothNowMs: now + 2000,
    hashSession: hash,
  };
  it("accepts valid events, hashes the session, records skew, never keeps the raw id", () => {
    const sid = uuid(99);
    const r = parseBoothBatch(
      [
        {
          id: uuid(1),
          type: "session_started",
          at: now,
          seq: 0,
          session: sid,
          meta: { lang: "ko", extra: "x" },
        },
      ],
      ctx,
    );
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.session).toBe(`h:${sid}`);
    expect(r.events[0]!.skewMs).toBe(2000);
    expect(r.events[0]!.meta).toEqual({ lang: "ko" });
    expect(JSON.stringify(r.events)).not.toContain(`"${sid}"`);
    expect(r.handled).toEqual([uuid(1)]);
  });
  it("refuses malformed items by reason and still lets the booth forget them", () => {
    const r = parseBoothBatch(
      [
        null,
        { id: "nope", type: "session_started", at: now },
        { id: uuid(2), type: "kiosk_heartbeat", at: now },
        { id: uuid(3), type: "capture_started", at: now + MAX_FUTURE_MS + 3000, session: uuid(9) },
        { id: uuid(4), type: "capture_started", at: now },
      ],
      ctx,
    );
    expect(r.events).toHaveLength(0);
    expect(r.rejected).toMatchObject({ shape: 1, id: 1, type: 1, future: 1, session: 1 });
    expect(r.handled.sort()).toEqual([uuid(2), uuid(3), uuid(4)].sort());
  });
  it("caps the batch", () => {
    const items = Array.from({ length: MAX_BATCH + 3 }, (_, i) => ({
      id: uuid(i + 10),
      type: "perf_sample",
      at: now,
      meta: { code: "qr", ms: 5, profile: "modern" },
    }));
    const r = parseBoothBatch(items, ctx);
    expect(r.events).toHaveLength(MAX_BATCH);
    expect(r.rejected.batch_overflow).toBe(3);
  });
  it("is not an array → nothing", () => {
    expect(parseBoothBatch({}, ctx).events).toEqual([]);
  });
});

describe("taxonomy privacy", () => {
  it("no event spec carries a field that could hold a token, link, name or text", () => {
    const banned = /token|url|link|email|phone|name|ip|ua|agent|text|message|path/i;
    for (const t of EVENT_TYPES)
      for (const k of Object.keys(EVENT_SPECS[t].meta ?? {})) expect(k).not.toMatch(banned);
  });
  it("cleanMeta drops unknown keys and over-long strings", () => {
    expect(cleanMeta("session_started", { lang: "ko", token: "abc" })).toEqual({ lang: "ko" });
    expect(cleanMeta("image_served", { mode: "https://x/p/abc" })).toEqual({});
  });
});

describe("stores", () => {
  const ev = (id: string, at: string): AnalyticsEvent =>
    serverEvent({ id, type: "photo_page_opened", at: new Date(at), photoId: "p1" });
  it("dedupes by id and lists half-open ranges", async () => {
    const s = new MemoryAnalyticsStore();
    expect(
      await s.insert([ev("a", "2026-12-06T00:00:00Z"), ev("b", "2026-12-06T01:00:00Z")]),
    ).toEqual({ inserted: 2, duplicates: 0 });
    expect(await s.insert([ev("a", "2026-12-06T00:00:00Z")])).toEqual({
      inserted: 0,
      duplicates: 1,
    });
    const list = await s.list("2026-12-06T00:00:00Z", "2026-12-06T01:00:00Z", 10);
    expect(list.map((e) => e.id)).toEqual(["a"]);
    expect(await s.purgeBefore("2026-12-06T00:30:00Z")).toBe(1);
  });
  it("the file store persists and reloads", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "ana-"));
    const file = path.join(dir, "analytics.json");
    const a = new FileAnalyticsStore(file, 1);
    await a.insert([ev("x", "2026-12-06T00:00:00Z")]);
    await a.flush();
    expect(JSON.parse(await readFile(file, "utf8")).events).toHaveLength(1);
    const b = new FileAnalyticsStore(file, 1);
    expect((await b.summary()).rows).toBe(1);
    expect((await b.insert([ev("x", "2026-12-06T00:00:00Z")])).duplicates).toBe(1);
  });
});

describe("booth queue", () => {
  const mem = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      m,
    };
  };
  it("keeps events across reloads until acknowledged", () => {
    const st = mem();
    let n = 0;
    const q = new BoothAnalyticsQueue(
      st,
      10,
      () => 1,
      () => uuid(++n),
    );
    q.push("session_started", "s", { lang: "ko" });
    q.push("capture_started", "s");
    const again = new BoothAnalyticsQueue(
      st,
      10,
      () => 1,
      () => uuid(++n),
    );
    expect(again.size).toBe(2);
    again.ack([uuid(1)]);
    expect(again.peek(10).map((e) => e.type)).toEqual(["capture_started"]);
    expect(st.m.has(QUEUE_KEY)).toBe(true);
  });
  it("drops speed samples first when full and counts every drop", () => {
    let n = 0;
    const q = new BoothAnalyticsQueue(
      null,
      3,
      () => 1,
      () => uuid(++n),
    );
    q.push("perf_sample", null, { code: "qr", ms: 1, profile: "modern" });
    q.push("session_started", "s");
    q.push("capture_started", "s");
    q.push("capture_completed", "s");
    expect(q.peek(10).map((e) => e.type)).toEqual([
      "session_started",
      "capture_started",
      "capture_completed",
    ]);
    expect(q.takeDropped()).toBe(1);
    expect(q.takeDropped()).toBe(0);
  });
  it("turned off: forgets and records nothing; storage errors never throw", () => {
    const bad = {
      getItem: () => {
        throw new Error("x");
      },
      setItem: () => {
        throw new Error("x");
      },
    };
    const q = new BoothAnalyticsQueue(
      bad,
      3,
      () => 1,
      () => uuid(1),
    );
    q.push("session_started", "s");
    expect(q.size).toBe(1);
    q.setEnabled(false);
    q.push("capture_started", "s");
    expect(q.size).toBe(0);
  });
});
