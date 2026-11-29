import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/staff-auth/next-path";

/** After login, only a page inside /admin on this site (a review alert's link), else /admin. */
describe("safeNextPath", () => {
  it("keeps a staff page with a simple query", () => {
    const p = "/admin/review/6e701f2a-3109-4290-b144-5660865d0704?do=approve";
    expect(safeNextPath(p)).toBe(p);
    expect(safeNextPath("/admin/settings")).toBe("/admin/settings");
  });
  it.each([
    null,
    "",
    "https://evil.example/admin",
    "//evil.example/admin",
    "/admin//evil.example",
    "/\\evil.example",
    "/kiosk",
    "/administrator",
    "/admin/../p/x",
    "/admin?next=https://evil.example",
    "javascript:alert(1)",
    `/admin/${"a".repeat(400)}`,
  ])("refuses %s", (raw) => {
    expect(safeNextPath(raw)).toBe("/admin");
  });
});
