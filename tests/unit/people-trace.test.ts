import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * 「촬영 인원」 (D150): the model and the WebAssembly runtime reach a Vercel function only through
 * `outputFileTracingIncludes`, and Next matches each key against the route's app path, route
 * groups included. A key that names no route adds nothing and says nothing: on 2026-12-20
 * "/admin/analytics" (the page is under `(staff)`) left that page without the model
 * (`model_missing` on /admin/analytics, measured in the build's .nft.json). Since 2026-12-21
 * only the scheduled run and 「지금 분석」 count.
 */
describe("people count: files traced into the functions that count", () => {
  const config = readFileSync(path.join(process.cwd(), "next.config.ts"), "utf8");
  const block = /outputFileTracingIncludes:\s*\{([\s\S]*?)\n\s*\},/.exec(config)?.[1] ?? "";
  const keys = [...block.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]!);

  it("lists every route that counts", () => {
    expect(keys).toEqual(["/api/cron/people-count", "/api/admin/people-count"]);
  });

  // Every route that starts a count is traced: a new caller without the model would only say
  // model_missing on Vercel, never in a test run (the files are on disk there).
  it("every route that calls the counter is in the list", () => {
    const files = execSync("grep -rlE 'runPeopleCount|getPeopleCount\\(\\)\\.processDue' app", {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    const routes = files.map(
      (f) => "/" + path.dirname(path.relative("app", f)).split(path.sep).join("/"),
    );
    expect([...routes].sort()).toEqual([...keys].sort());
  });

  it.each(keys)("%s is a real app route (page or route handler)", (key) => {
    const dir = path.join(process.cwd(), "app", key);
    const found = ["page.tsx", "page.ts", "route.ts", "route.tsx"].some((f) =>
      existsSync(path.join(dir, f)),
    );
    expect(found, `app${key}`).toBe(true);
  });
});
