import { describe, expect, it } from "vitest";

import { ISLANDS } from "@/lib/backdrop-lab/config";
import { removeIslands } from "@/lib/backdrop-lab/islands";
import type { Plane } from "@/lib/backdrop-lab/types";

const W = 80;
const H = 60;

/** A plane of zeros with rectangles of one alpha each: [x, y, w, h, alpha]. */
function plane(...rects: [number, number, number, number, number][]): Plane {
  const data = new Float32Array(W * H);
  for (const [x, y, w, h, a] of rects)
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) data[j * W + i] = a;
  return { width: W, height: H, data };
}
const at = (p: Plane, x: number, y: number) => p.data[y * W + x]!;

describe("loose-piece removal", () => {
  it("takes away a small piece that touches nobody and leaves the person exactly as they were", () => {
    const person: [number, number, number, number, number] = [20, 10, 30, 40, 1];
    const input = plane(person, [65, 5, 5, 5, 0.9]);
    const { alpha, report } = removeIslands(input);
    expect(report).toMatchObject({ found: 2, kept: 1, removed: 1 });
    expect(report.removedShare).toBeCloseTo(25 / (W * H), 6);
    expect(at(alpha, 67, 7)).toBe(0);
    for (let y = 10; y < 50; y++) for (let x = 20; x < 50; x++) expect(at(alpha, x, y)).toBe(1);
    // The input is not written to.
    expect(at(input, 67, 7)).toBeCloseTo(0.9, 6);
  });

  it("returns the very same alpha when there is nothing to remove", () => {
    const input = plane([20, 10, 30, 40, 1]);
    const { alpha, report } = removeIslands(input);
    expect(alpha).toBe(input);
    expect(report).toMatchObject({ found: 1, kept: 1, removed: 0, removedShare: 0 });
  });

  it("keeps a second person: an island that is not small beside the largest", () => {
    const { alpha, report } = removeIslands(plane([5, 5, 20, 30, 1], [50, 8, 15, 20, 1]));
    expect(report.removed).toBe(0);
    expect(at(alpha, 55, 10)).toBe(1);
  });

  it("keeps a small island that reaches the bottom edge (a person only partly in the picture)", () => {
    const { report } = removeIslands(plane([20, 5, 30, 40, 1], [70, 50, 5, 10, 1]));
    expect(report).toMatchObject({ found: 2, removed: 0 });
  });

  it("cannot remove a piece that touches a person: it is the same island", () => {
    const input = plane([20, 10, 30, 40, 1], [50, 20, 12, 4, 1]);
    const { alpha, report } = removeIslands(input);
    expect(report).toMatchObject({ found: 1, removed: 0 });
    expect(alpha).toBe(input);
  });

  it("LIMIT: a small person standing apart and not reaching the bottom is removed like any small piece", () => {
    const { alpha, report } = removeIslands(plane([10, 5, 40, 50, 1], [65, 10, 6, 14, 1]));
    expect(report.removed).toBe(1);
    expect(at(alpha, 67, 15)).toBe(0);
  });

  it("removes a piece's soft rim with it, and gives a shared haze to the nearer island", () => {
    // Person at x 10–39, piece at x 60–64, a faint haze joining them along one row band.
    const input = plane(
      [40, 20, 20, 5, 0.1],
      [10, 5, 30, 45, 1],
      [60, 20, 5, 5, 1],
      [65, 20, 3, 5, 0.3],
    );
    const { alpha, report } = removeIslands(input);
    expect(report.removed).toBe(1);
    expect(at(alpha, 62, 22)).toBe(0);
    expect(at(alpha, 66, 22)).toBe(0); // the rim beyond the piece
    expect(at(alpha, 58, 22)).toBe(0); // haze nearer the piece
    expect(at(alpha, 42, 22)).toBeCloseTo(0.1, 6); // haze nearer the person stays
  });

  it("never raises an alpha and changes only pixels it sets to 0", () => {
    const input = plane(
      [20, 10, 30, 40, 0.8],
      [2, 2, 4, 4, 0.7],
      [70, 3, 3, 3, 0.6],
      [60, 30, 2, 2, 0.3],
    );
    const { alpha } = removeIslands(input);
    for (let i = 0; i < alpha.data.length; i++) {
      const before = input.data[i]!;
      const after = alpha.data[i]!;
      expect(after === before || after === 0).toBe(true);
    }
    // Faint alpha that is no island's rim (below the core, touching nothing) is left alone.
    expect(at(alpha, 60, 30)).toBeCloseTo(0.3, 6);
  });

  it("keeps an island at the keep ratio and removes one just under it", () => {
    const big = 40 * 50; // 2000
    const atRatio = big * ISLANDS.keepRatio; // 400 = 20 × 20
    const kept = removeIslands(plane([0, 0, 40, 50, 1], [50, 5, 20, atRatio / 20, 1]));
    expect(kept.report.removed).toBe(0);
    const gone = removeIslands(plane([0, 0, 40, 50, 1], [50, 5, 20, atRatio / 20 - 1, 1]));
    expect(gone.report.removed).toBe(1);
  });

  it("does nothing to an empty alpha", () => {
    const input = plane();
    const { alpha, report } = removeIslands(input);
    expect(alpha).toBe(input);
    expect(report).toMatchObject({ found: 0, kept: 0, removed: 0, largestRemovedRatio: 0 });
  });
});
