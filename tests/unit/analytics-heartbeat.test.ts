// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * PROJECT INSIGHT booth events ride the heartbeat (own file: the heartbeat is rate limited per
 * booth). Idempotent by id, raw session id never stored, a failing store never fails the beat.
 */
const ORIGIN = "http://192.168.0.10:3000";
const ENROLL = "enroll-secret-for-tests-only";
let dir: string;
let kiosk = "";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SESSION = "11111111-2222-4333-8444-555555555555";

const post = (url: string, body: unknown, cookie?: string) =>
  new Request(`${ORIGIN}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ftl-ana-hb-"));
  Object.assign(process.env, {
    FTL_ROLE: "hub",
    FTL_DATA_DIR: dir,
    PHOTO_STORE: "local",
    KIOSK_SESSION_SECRET: "s".repeat(48),
    KIOSK_ENROLL_SECRET: ENROLL,
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { POST: enroll } = await import("@/app/api/kiosk/enroll/route");
  const res = await enroll(post("/api/kiosk/enroll", { secret: ENROLL, label: "계측" }));
  kiosk = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("booth events in the heartbeat", () => {
  it("stores, acknowledges, dedupes and never keeps the raw session id", async () => {
    const { resetAnalyticsForTests, getAnalyticsStore } = await import("@/lib/analytics/server");
    const { MemoryAnalyticsStore } = await import("@/lib/analytics/store");
    resetAnalyticsForTests(new MemoryAnalyticsStore());
    const { POST } = await import("@/app/api/kiosk/heartbeat/route");
    const now = Date.now();
    const events = [
      {
        id: id(1),
        type: "session_started",
        at: now - 1000,
        seq: 0,
        session: SESSION,
        meta: { lang: "ko" },
      },
      {
        id: id(2),
        type: "frame_selected",
        at: now - 500,
        seq: 1,
        session: SESSION,
        meta: { card: "film", frame: "film4-cream", isDefaultCard: true },
      },
      { id: id(3), type: "kiosk_heartbeat", at: now, seq: 2 }, // a server-only type: refused for good
    ];
    const res = await POST(
      post("/api/kiosk/heartbeat", { queueDepth: 0, analytics: events, analyticsNow: now }, kiosk),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.analytics).toBe(true);
    expect([...body.analyticsAck].sort()).toEqual([id(1), id(2), id(3)]);
    // Resent (the answer was lost): stored once.
    await POST(
      post(
        "/api/kiosk/heartbeat",
        { queueDepth: 0, analytics: events.slice(0, 2), analyticsNow: now },
        kiosk,
      ),
    );
    const rows = await getAnalyticsStore().list(
      "2000-01-01T00:00:00Z",
      "2100-01-01T00:00:00Z",
      100,
    );
    const booth = rows.filter((r) => r.source === "booth");
    expect(booth.map((r) => r.type).sort()).toEqual(["frame_selected", "session_started"]);
    expect(rows.filter((r) => r.type === "kiosk_heartbeat")).toHaveLength(1); // one per kiosk-minute
    expect(JSON.stringify(rows)).not.toContain(SESSION);
  });

  it("a store that fails does not fail the beat, and nothing is acknowledged so the booth resends", async () => {
    const { resetAnalyticsForTests } = await import("@/lib/analytics/server");
    const { MemoryAnalyticsStore } = await import("@/lib/analytics/store");
    const broken = new MemoryAnalyticsStore();
    broken.insert = () => Promise.reject(new Error("down"));
    resetAnalyticsForTests(broken);
    const { POST } = await import("@/app/api/kiosk/heartbeat/route");
    const now = Date.now();
    const res = await POST(
      post(
        "/api/kiosk/heartbeat",
        {
          queueDepth: 0,
          analytics: [{ id: id(9), type: "capture_started", at: now, seq: 3, session: SESSION }],
          analyticsNow: now,
        },
        kiosk,
      ),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).analyticsAck ?? []).not.toContain(id(9));
  });
});
