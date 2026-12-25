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
  base: null as URL | null,
  logs: [] as [string, Record<string, unknown>][],
};

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  after: (fn: () => Promise<void>) => state.next.push(fn),
}));
vi.mock("@/lib/server/env", () => ({
  getServerConfig: () => ({ cronSecret: CRON, publicBaseUrl: state.base }),
}));
vi.mock("@/lib/server/log", () => ({
  logEvent: (event: string, fields: Record<string, unknown>) => state.logs.push([event, fields]),
}));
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
    state.base = null;
    state.logs = [];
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

  it("the next call goes to the public address, not the one Vercel's cron came in on", async () => {
    state.result = { counted: 14, skipped: 0, modelError: null, more: true };
    state.base = new URL("https://booth.example");
    const fetchMock = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    await call(`Bearer ${CRON}`);
    await state.next[0]!();
    const [url] = fetchMock.mock.calls[0] as unknown as [URL];
    expect(String(url)).toBe("https://booth.example/api/cron/people-count?hop=1");
    vi.unstubAllGlobals();
  });

  it("a refused next call is logged; one still running at the time limit is not a failure", async () => {
    state.result = { counted: 14, skipped: 0, modelError: null, more: true };
    const failures = () => state.logs.filter(([e]) => e === "people_count_hop_failed");
    const answers: [() => Promise<Response>, string | null][] = [
      [async () => new Response("", { status: 401 }), "http_401"],
      [async () => new Response(null, { status: 302 }), "http_302"],
      [() => Promise.reject(new TypeError("fetch failed")), "network"],
      [() => Promise.reject(new DOMException("", "TimeoutError")), null],
      [async () => new Response("{}"), null],
    ];
    for (const [answer, reason] of answers) {
      state.next = [];
      state.logs = [];
      vi.stubGlobal("fetch", vi.fn(answer));
      await call(`Bearer ${CRON}`);
      await state.next[0]!();
      expect(failures()).toEqual(reason ? [["people_count_hop_failed", { hop: 1, reason }]] : []);
    }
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
