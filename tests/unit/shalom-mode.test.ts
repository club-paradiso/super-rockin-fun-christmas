// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EVENT_CLOSED_HEADER, shalomMode } from "@/lib/booth/mode";
import { boothCsp } from "@/lib/booth/csp";
import { HttpCloudClient } from "@/lib/cloud/client";
import { config as proxyConfig, proxy } from "@/proxy";

const ORIGIN = "https://lights.example.org";
const HUB = "h".repeat(48);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function closed() {
  vi.stubEnv("SHALOM_MODE", "public");
}
function configured() {
  vi.stubEnv("PHOTO_STORE", "local");
  vi.stubEnv("FTL_DATA_DIR", path.join(os.tmpdir(), `ftl-closed-${process.pid}`));
  vi.stubEnv("KIOSK_SESSION_SECRET", "s".repeat(48));
  vi.stubEnv("KIOSK_ENROLL_SECRET", "enroll-secret-for-tests-only");
  vi.stubEnv("PUBLIC_BASE_URL", ORIGIN);
  vi.stubEnv("HUB_SYNC_SECRET", HUB);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
}

describe("SHALOM_MODE", () => {
  it('is "event" unless it says exactly "public"', () => {
    for (const value of [undefined, "", "event", "Public!", "off", "local"])
      expect(shalomMode({ SHALOM_MODE: value })).toBe("event");
    expect(shalomMode({ SHALOM_MODE: " PUBLIC " })).toBe("public");
  });

  it("asks the proxy about the front door, the booths and the staff pages only", () => {
    expect(proxyConfig.matcher).toEqual(["/", "/kiosk/:path*", "/booth/:path*", "/admin/:path*"]);
  });

  it("event: / and every /kiosk page go through untouched", async () => {
    for (const path of ["/", "/kiosk/enroll", "/kiosk/frontend", "/kiosk/legacy"]) {
      const res = await proxy(new NextRequest(ORIGIN + path));
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("content-security-policy"), path).toBeNull();
    }
  });

  it("public: / and every /kiosk page lead to /booth, whatever renderer was chosen", async () => {
    closed();
    for (const path of ["/", "/kiosk", "/kiosk/", "/kiosk/enroll?code=1", "/kiosk/legacy"]) {
      const res = await proxy(
        new NextRequest(ORIGIN + path, { headers: { cookie: "ftl_kiosk_frontend=legacy" } }),
      );
      expect(res.headers.get("location"), path).toBe(`${ORIGIN}/booth`);
      expect(res.status).toBe(307);
      // Never remembered by a browser or a CDN: the event can be opened again.
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
    const posted = await proxy(new NextRequest(`${ORIGIN}/kiosk/frontend`, { method: "POST" }));
    expect(posted.status).toBe(303);
  });

  it("public: a dedicated wall address and the staff pages keep what they had", async () => {
    closed();
    vi.stubEnv("WALL_HOSTS", "wall.example.org");
    for (const path of ["/", "/kiosk/enroll"]) {
      const res = await proxy(
        new NextRequest(`https://wall.example.org${path}`, {
          headers: { host: "wall.example.org" },
        }),
      );
      expect(res.headers.get("location"), path).toBeNull();
    }
    expect((await proxy(new NextRequest(`${ORIGIN}/admin`))).headers.get("location")).toBeNull();
  });
});

describe("what is refused while the event is closed", () => {
  /** Every route that takes in something new, and nothing else (docs/LOCAL_BOOTH.md). */
  const INTAKE: Record<string, () => Promise<{ POST: (r: Request) => Promise<Response> }>> = {
    "photos/route.ts": () => import("@/app/api/photos/route"),
    "photos/video/route.ts": () => import("@/app/api/photos/video/route"),
    "mobile/sessions/route.ts": () => import("@/app/api/mobile/sessions/route"),
    "mobile/upload/route.ts": () => import("@/app/api/mobile/upload/route"),
    "hub/photos/route.ts": () => import("@/app/api/hub/photos/route"),
    "hub/photos/video/route.ts": () => import("@/app/api/hub/photos/video/route"),
    "hub/uploads/session/route.ts": () => import("@/app/api/hub/uploads/session/route"),
  };

  const post = (body = "not read") =>
    new Request(`${ORIGIN}/api/x`, {
      method: "POST",
      body,
      headers: { authorization: `Bearer ${HUB}`, origin: ORIGIN },
    });

  it.each(Object.keys(INTAKE))("%s: 410 before the body is read", async (file) => {
    configured();
    closed();
    const request = post();
    const response = await (await INTAKE[file]!()).POST(request);
    expect(response.status).toBe(410);
    expect(response.headers.get(EVENT_CLOSED_HEADER)).toBe("1");
    expect(request.bodyUsed).toBe(false);
  });

  it.each(Object.keys(INTAKE))("%s: not refused in event mode", async (file) => {
    configured();
    // (The phone upload answers 410 to an old QR by itself: the header tells the two apart.)
    const response = await (await INTAKE[file]!()).POST(post());
    expect(response.headers.get(EVENT_CLOSED_HEADER)).toBeNull();
  });

  it("the list is the code's: no other route refuses, and none was forgotten", () => {
    const files = readdirSync("app/api", { recursive: true, encoding: "utf8" })
      .map((f) => f.replaceAll("\\", "/"))
      .filter((f) => f.endsWith("route.ts"));
    const guarded = files.filter((f) =>
      readFileSync(`app/api/${f}`, "utf8").includes("refuseWhenClosed()"),
    );
    expect(guarded.sort()).toEqual([...Object.keys(INTAKE), "photos/consent/route.ts"].sort());
    // Whoever stores a new picture, clip or phone session does it through one of these calls.
    const stores = /(?:service|Service\(\))\s*\.(?:put\w*|attach\w*|createUploadSession)\(/;
    for (const f of files) {
      if (!stores.test(readFileSync(`app/api/${f}`, "utf8"))) continue;
      expect(guarded, `${f} stores something new`).toContain(f);
    }
  });

  it("a hub hears 'closed for now', never 'your copy was deleted'", async () => {
    const answer = (headers: Record<string, string>) =>
      new HttpCloudClient(
        new URL(ORIGIN),
        HUB,
        1_000,
        async () => new Response("{}", { status: 410, headers }),
      ).put({
        sessionId: "x",
        frameId: "f",
        mime: "image/jpeg",
        data: new Uint8Array([1]),
      });
    expect(await answer({ [EVENT_CLOSED_HEADER]: "1" })).toMatchObject({ ok: false, retry: true });
    expect((await answer({ [EVENT_CLOSED_HEADER]: "1" })) as object).not.toHaveProperty("gone");
    expect(await answer({})).toMatchObject({ ok: false, gone: true });
  });
});

describe("the local booth's policy", () => {
  const at = async (path: string, headers: Record<string, string> = {}) =>
    (
      await proxy(
        new NextRequest(ORIGIN + path, { headers: { host: "lights.example.org", ...headers } }),
      )
    ).headers;

  it("is on every /booth page, with a nonce of its own each time", async () => {
    const seen = new Set<string>();
    for (const path of ["/booth", "/booth/", "/booth/legacy", "/booth/probe"]) {
      const policy = (await at(path)).get("content-security-policy")!;
      expect(policy, path).toContain("default-src 'none'");
      expect(policy).toContain("connect-src lights.example.org/looks/ lights.example.org/frames/;");
      seen.add(/'nonce-([^']+)'/.exec(policy)![1]!);
    }
    expect(seen.size).toBe(4);
  });

  it("never opens /api, another site, or evaluation", () => {
    const policy = boothCsp({ nonce: "n", host: "a.example" });
    expect(policy).not.toMatch(/\/api|https?:|\*|unsafe-eval/);
    expect(policy).toMatch(/script-src 'self' 'nonce-n';/);
  });

  it("a Host that is not a host opens nothing", () => {
    for (const host of [null, "", "a.example; script-src *", "a b", "a/../"])
      expect(boothCsp({ nonce: "n", host })).toContain("connect-src 'none';");
  });

  it("gives iPadOS 15 its own renderer, with the policy", async () => {
    const headers = await at("/booth?camera=mock", {
      "user-agent":
        "Mozilla/5.0 (iPad; CPU OS 15_8_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.8 Mobile/15E148 Safari/604.1",
    });
    expect(headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/booth/legacy?camera=mock`);
    expect(headers.get("content-security-policy")).toContain("default-src 'none'");
  });
});
