import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 「촬영 인원」 (D150): the model and the WebAssembly runtime reach a Vercel function only through
 * `outputFileTracingIncludes`, and Next matches each key against the route's app path, route
 * groups included. A key that names no route adds nothing and says nothing: on 2026-12-20
 * "/admin/analytics" (the page is under `(staff)`) left that page without the model
 * (`model_missing` on /admin/analytics, measured in the build's .nft.json).
 */
describe("people count: files traced into the functions that count", () => {
  const config = readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
  const block = /outputFileTracingIncludes:\s*\{([\s\S]*?)\n\s*\},/.exec(config)?.[1] ?? "";
  const keys = [...block.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]!);

  it("lists the heartbeat and the analytics page", () => {
    expect(keys).toEqual(["/api/kiosk/heartbeat", "/admin/(staff)/analytics"]);
  });

  it.each(keys)("%s is a real app route (page or route handler)", (key) => {
    const dir = path.join(process.cwd(), "app", key);
    const found = ["page.tsx", "page.ts", "route.ts", "route.tsx"].some((f) =>
      existsSync(path.join(dir, f)),
    );
    expect(found, `app${key}`).toBe(true);
  });
});
