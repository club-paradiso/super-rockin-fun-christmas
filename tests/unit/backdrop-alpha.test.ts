import { describe, expect, it } from "vitest";
import { blurAlpha, confidenceToAlpha, personShare } from "@/lib/backdrop/alpha";

describe("person confidence → alpha", () => {
  it("is backdrop under low, person over high, a smooth step between", () => {
    const a = confidenceToAlpha([0, 0.3, 0.5, 0.7, 1], 0.3, 0.7);
    expect(Array.from(a)).toEqual([0, 0, 128, 255, 255]);
    const ramp = confidenceToAlpha([0.35, 0.45, 0.55, 0.65], 0.3, 0.7);
    for (let i = 1; i < ramp.length; i++) expect(ramp[i]!).toBeGreaterThan(ramp[i - 1]!);
  });

  it("refuses a band that is not a band", () => {
    expect(() => confidenceToAlpha([0.5], 0.7, 0.3)).toThrow();
  });

  it("counts the person share (empty is none)", () => {
    expect(personShare([])).toBe(0);
    expect(personShare([0, 127, 128, 255])).toBe(0.5);
  });
});

describe("the soft edge (box blur, no ctx.filter)", () => {
  it("radius 0 is a copy, and a flat mask stays flat (no dark rim at the edge)", () => {
    const flat = new Uint8ClampedArray(6 * 4).fill(255);
    const copy = blurAlpha(flat, 6, 4, 0);
    expect(copy).not.toBe(flat);
    expect(Array.from(copy)).toEqual(Array.from(flat));
    expect(Array.from(blurAlpha(flat, 6, 4, 2)).every((v) => v === 255)).toBe(true);
  });

  it("softens a hard edge without moving it", () => {
    const w = 10;
    const h = 1;
    const hard = new Uint8ClampedArray(w * h).map((_, i) => (i < 5 ? 0 : 255));
    const soft = blurAlpha(hard, w, h, 1);
    expect(soft[0]).toBe(0);
    expect(soft[w - 1]).toBe(255);
    expect(soft[4]!).toBeGreaterThan(0);
    expect(soft[5]!).toBeLessThan(255);
    for (let i = 1; i < w; i++) expect(soft[i]!).toBeGreaterThanOrEqual(soft[i - 1]!);
  });
});
