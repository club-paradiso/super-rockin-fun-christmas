// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { layout } from "@/app/booth/print";
import { POST as photo } from "@/app/api/photos/route";
import { POST as video } from "@/app/api/photos/video/route";
import { POST as consent } from "@/app/api/photos/consent/route";
import { POST as mobile } from "@/app/api/mobile/upload/route";
import { POST as mobileSession } from "@/app/api/mobile/sessions/route";

afterEach(() => vi.unstubAllEnvs());
it("public kiosk takes precedence over old renderer cookies and blocks event writes before parsing", async () => {
  vi.stubEnv("SHALOM_MODE", "public");
  for (const path of ["/kiosk", "/kiosk/legacy", "/kiosk/enroll"]) {
    const res = await proxy(new NextRequest("https://example.org" + path + "?camera=mock"));
    expect(res.headers.get("location")).toBe("https://example.org/booth");
  }
  for (const handler of [photo, video, consent, mobile, mobileSession]) {
    const req = new Request("https://example.org/", { method: "POST", body: "unused" });
    expect((await handler(req)).status).toBe(410);
    expect(req.bodyUsed).toBe(false);
  }
});
it("four distinct 4:3 prints fit both canvases", () => {
  for (const grid of [false, true]) {
    const { slots, width, height } = layout(grid);
    expect(new Set(slots.map((p) => JSON.stringify(p))).size).toBe(4);
    for (const p of slots) {
      expect(p.x + 1080).toBeLessThan(width);
      expect(p.y + 810).toBeLessThan(height);
    }
  }
});
