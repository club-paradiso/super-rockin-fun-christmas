// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/backdrop-lab/route";

/** Where /backdrop-lab answers at all. A closed lab and a visitor without a session look the same. */
describe("/backdrop-lab route", () => {
  afterEach(() => vi.unstubAllEnvs());
  const ask = (headers: Record<string, string> = {}) =>
    GET(
      new Request("http://booth.example/backdrop-lab", {
        headers: { host: "booth.example", ...headers },
      }),
    );

  it("is a 404 on a production deployment that did not ask for it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BACKDROP_LAB", "");
    const response = await ask();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("is a 404 on a Vercel preview too, unlike the other lab pages", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("BACKDROP_LAB", "");
    expect((await ask()).status).toBe(404);
  });

  it("BACKDROP_LAB=0 closes it in development as well", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BACKDROP_LAB", "0");
    expect((await ask()).status).toBe(404);
  });

  it("with BACKDROP_LAB=1 in production, a visitor without a staff session gets the same 404", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("BACKDROP_LAB", "1");
    const response = await ask({ cookie: "ftl_admin=forged; ftl_staff=forged; ftl_kiosk=forged" });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  });

  it("where it is open, the page may talk to the lab host and to nothing of the booth", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BACKDROP_LAB", "");
    vi.stubEnv("BACKDROP_LAB_HOST", "http://127.0.0.1:8787");
    const response = await ask();
    // 503 where the bundle has not been built (a fresh checkout); the policy is on the 200.
    if (response.status === 503) return;
    expect(response.status).toBe(200);
    const csp = response.headers.get("content-security-policy") ?? "";
    const connect = /connect-src ([^;]*)/.exec(csp)?.[1]?.split(" ") ?? [];
    expect(connect).toEqual([
      "http://booth.example/retouch/mediapipe/",
      "http://booth.example/backdrop-lab-assets/",
      "http://127.0.0.1:8787",
    ]);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'none'");
    const html = await response.text();
    expect(html).toContain('<meta name="backdrop-lab-host" content="http://127.0.0.1:8787">');
    expect(html).not.toMatch(/_next|\/api\//);
  });

  it("a lab host that is neither loopback nor https is not passed on", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("BACKDROP_LAB", "");
    vi.stubEnv("BACKDROP_LAB_HOST", "http://192.168.0.7:8787");
    const response = await ask();
    if (response.status === 503) return;
    expect(await response.text()).toContain('<meta name="backdrop-lab-host" content="">');
    expect(response.headers.get("content-security-policy")).not.toContain("192.168");
  });
});
