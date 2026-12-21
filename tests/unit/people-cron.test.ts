// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * /api/cron/people-count (2026-12-21, a user decision: "분석은 매일 12시랑 22시에"): Vercel calls
 * it at 12:00 and 22:00 Korean time; while photos are left it calls itself again.
 */
const CRON = "c".repeat(40);
const state = {
  enabled: true,
  result: { counted: 0, skipped: 0, modelError: null as string | null, more: false },
  runs: 0,
  next: [] as (() => Promise<void>)[],
};

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => Promise<void>) => state.next.push(fn),
}));
vi.mock("@/lib/server/env", () => ({ getServerConfig: () => ({ cronSecret: CRON }) }));
vi.mock("@/lib/server/log", () => ({ logEvent: () => undefined }));
vi.mock("@/lib/people/server", () => ({
  peopleCountEnabled: () => state.enabled,
  runPeopleCount: async () => {
    state.runs++;
    return state.result;
  },
}));

const call = async (auth?: string, query = "") => {
  const { GET } = await import("@/app/api/cron/people-count/route");
  const res = await GET(
    new Request(`http://localhost/api/cron/people-count${query}`, {
      headers: auth ? { authorization: auth } : {},
    }),
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("people count cron", () => {
  beforeEach(() => {
    state.enabled = true;
    state.result = { counted: 0, skipped: 0, modelError: null, more: false };
    state.runs = 0;
    state.next = [];
  });

  it("needs the cron secret and counts nothing without it", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong")).status).toBe(401);
    expect(state.runs).toBe(0);
  });

  it("counts and answers how many; nothing left, nothing more is started", async () => {
    state.result = { counted: 7, skipped: 1, modelError: null, more: false };
    expect(await call(`Bearer ${CRON}`)).toEqual({ status: 200, body: state.result });
    expect(state.next).toHaveLength(0);
  });

  it("photos left: it calls itself once more, with the secret and the next hop", async () => {
    state.result = { counted: 20, skipped: 0, modelError: null, more: true };
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    expect((await call(`Bearer ${CRON}`, "?hop=4")).status).toBe(200);
    expect(state.next).toHaveLength(1);
    await state.next[0]!();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://localhost/api/cron/people-count?hop=5");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${CRON}`);
    vi.unstubAllGlobals();
  });

  it("stops at the last hop", async () => {
    state.result = { counted: 20, skipped: 0, modelError: null, more: true };
    await call(`Bearer ${CRON}`, "?hop=150");
    expect(state.next).toHaveLength(0);
  });

  it("a model that cannot load is an error, never a quiet 200, and starts nothing more", async () => {
    state.result = { counted: 0, skipped: 0, modelError: "model_missing", more: true };
    const r = await call(`Bearer ${CRON}`);
    expect(r.status).toBe(503);
    expect(r.body.modelError).toBe("model_missing");
    expect(state.next).toHaveLength(0);
  });

  it("switched off: nothing is read", async () => {
    state.enabled = false;
    expect((await call(`Bearer ${CRON}`)).body).toEqual({ counted: 0, off: true });
    expect(state.runs).toBe(0);
  });
});
