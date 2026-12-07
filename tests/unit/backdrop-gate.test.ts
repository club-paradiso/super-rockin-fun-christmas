import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { backdropAllowed, sessionBackdrop } from "@/lib/kiosk/backdrop-gate";

describe("배경 설정 gate (staff switch, off by default)", () => {
  it("is taken up only on the cover, never under a guest", () => {
    expect(sessionBackdrop("attract", false, true)).toBe(true);
    expect(sessionBackdrop("attract", true, false)).toBe(false);
    for (const phase of ["pick", "options", "shoot", "select", "consent", "qr"]) {
      expect(sessionBackdrop(phase, false, true)).toBe(false);
      expect(sessionBackdrop(phase, true, false)).toBe(true);
    }
  });

  it("allows only an explicit true", () => {
    expect(backdropAllowed(true)).toBe(true);
    for (const v of [false, undefined, null, "true", 1]) expect(backdropAllowed(v)).toBe(false);
  });

  it("the booth gate imports nothing of the research lab", () => {
    const src = readFileSync("lib/kiosk/backdrop-gate.ts", "utf8");
    expect(src).not.toMatch(/from\s+["'][^"']*backdrop-lab/);
  });
});
