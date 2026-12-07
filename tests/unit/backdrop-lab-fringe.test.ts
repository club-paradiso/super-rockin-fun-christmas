import { describe, expect, it } from "vitest";

import { compositeOver } from "@/lib/backdrop-lab/composite";
import { FRINGE } from "@/lib/backdrop-lab/config";
import { estimateEdgeColour } from "@/lib/backdrop-lab/fringe";
import type { Plane, Rgba } from "@/lib/backdrop-lab/types";

const W = 64;
const H = 40;
const HAIR = [30, 25, 20] as const;
const WALL = [235, 235, 230] as const;
const NAVY = [20, 25, 60] as const;

/**
 * A dark head on a light wall with a soft edge `soft` pixels wide at x = 32: the camera saw
 * each edge pixel as hair and wall mixed by its alpha, which is exactly what the step is for.
 */
function scene(soft = 6): { image: Rgba; alpha: Plane } {
  const data = new Uint8ClampedArray(W * H * 4);
  const a = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const t = Math.min(1, Math.max(0, (32 + soft / 2 - x) / soft));
      const p = y * W + x;
      a[p] = t;
      for (let c = 0; c < 3; c++) data[p * 4 + c] = Math.round(HAIR[c]! * t + WALL[c]! * (1 - t));
      data[p * 4 + 3] = 255;
    }
  return { image: { width: W, height: H, data }, alpha: { width: W, height: H, data: a } };
}
const solid = (rgb: readonly number[]): Rgba => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let p = 0; p < W * H; p++) data.set([rgb[0]!, rgb[1]!, rgb[2]!, 255], p * 4);
  return { width: W, height: H, data };
};
const px = (image: Rgba, x: number, y: number) => [
  ...image.data.slice((y * W + x) * 4, (y * W + x) * 4 + 3),
];

describe("edge colour", () => {
  it("takes the old wall out of a soft edge: no light rim on a dark backdrop", () => {
    const { image, alpha } = scene();
    const { foreground, report } = estimateEdgeColour(image, alpha);
    const before = compositeOver(image, solid(NAVY), alpha);
    const after = compositeOver(foreground, solid(NAVY), alpha);
    // Along the edge nothing may be lighter than both the hair and the new backdrop by much.
    const ceiling = Math.max(HAIR[0], NAVY[0]) + 12;
    let worstBefore = 0;
    let worstAfter = 0;
    for (let x = 26; x < 40; x++) {
      worstBefore = Math.max(worstBefore, px(before, x, 20)[0]!);
      worstAfter = Math.max(worstAfter, px(after, x, 20)[0]!);
    }
    expect(worstBefore).toBeGreaterThan(ceiling + 30); // the rim is really there without the step
    expect(worstAfter).toBeLessThanOrEqual(ceiling);
    expect(report.changedShare).toBeGreaterThan(0);
    expect(report.meanChange).toBeGreaterThan(1);
  });

  it("keeps every pixel the alpha calls solid exactly as captured, and never writes to the capture", () => {
    const { image, alpha } = scene();
    const copy = new Uint8ClampedArray(image.data);
    const { foreground, alpha: next } = estimateEdgeColour(image, alpha);
    expect(image.data).toEqual(copy);
    for (let p = 0; p < W * H; p++) {
      const a = alpha.data[p]!;
      if (a >= FRINGE.keepAbove || !(a > FRINGE.from)) expect(next.data[p]).toBe(a);
      if (a >= FRINGE.keepAbove || !(a > FRINGE.from))
        for (let c = 0; c < 3; c++) expect(foreground.data[p * 4 + c]).toBe(image.data[p * 4 + c]);
    }
  });

  it("returns the very same picture when no pixel is soft", () => {
    const { image } = scene();
    const hard: Plane = {
      width: W,
      height: H,
      data: new Float32Array(W * H).map((_, p) => (p % W < 32 ? 1 : 0)),
    };
    const { foreground, report } = estimateEdgeColour(image, hard);
    expect(foreground).toBe(image);
    expect(report).toEqual({
      softShare: 0,
      changedShare: 0,
      leftShare: 0,
      meanChange: 0,
      loweredShare: 0,
      meanDrop: 0,
    });
  });

  it("leaves a soft pixel alone when nothing solid is near enough to lend a colour", () => {
    const { image } = scene();
    // A faint smudge far from anybody: alpha 0.3, no solid pixel in the whole picture.
    const a = new Float32Array(W * H);
    for (let y = 10; y < 14; y++) for (let x = 50; x < 54; x++) a[y * W + x] = 0.3;
    const { foreground, report } = estimateEdgeColour(image, { width: W, height: H, data: a });
    expect(report.changedShare).toBe(0);
    expect(report.leftShare).toBeCloseTo(16 / (W * H), 6);
    expect(px(foreground, 51, 11)).toEqual(px(image, 51, 11));
  });

  it("LIMIT: a light detail on a soft edge over a light wall looks like the wall and is thinned", () => {
    const { image, alpha } = scene();
    // One white pixel in the middle of the soft edge (a grey hair, a reflection).
    const p = 20 * W + 32;
    image.data.set([255, 255, 255, 255], p * 4);
    const result = estimateEdgeColour(image, alpha);
    expect(alpha.data[p]).toBeGreaterThan(0.4);
    expect(result.alpha.data[p]).toBeLessThan(0.1);
  });

  it("lowers the alpha of a band that is wider than the real edge, and never raises one", () => {
    // The model's soft band reaches 6 pixels into plain wall: alpha 0.5 where the camera saw wall only.
    const { image, alpha } = scene(2);
    for (let y = 0; y < H; y++) for (let x = 34; x < 40; x++) alpha.data[y * W + x] = 0.5;
    const before = new Float32Array(alpha.data);
    const result = estimateEdgeColour(image, alpha);
    expect(alpha.data).toEqual(before); // the alpha given is not written to
    for (let x = 35; x < 40; x++) expect(result.alpha.data[20 * W + x]).toBeLessThan(0.05);
    for (let p = 0; p < W * H; p++) expect(result.alpha.data[p]!).toBeLessThanOrEqual(before[p]!);
    expect(result.report.loweredShare).toBeGreaterThan(0.05);
    // On the new backdrop the band is gone instead of a grey veil.
    const after = compositeOver(result.foreground, solid(NAVY), result.alpha);
    expect(px(after, 38, 20)[0]!).toBeLessThanOrEqual(NAVY[0] + 6);
  });

  it("does not touch the alpha where the person and the wall have nearly the same colour", () => {
    const { image, alpha } = scene();
    // The same picture with a wall as dark as the hair.
    for (let p = 0; p < W * H; p++) image.data.set([34, 28, 24, 255], p * 4);
    const result = estimateEdgeColour(image, alpha);
    expect(result.report.loweredShare).toBe(0);
    for (let p = 0; p < W * H; p++) expect(result.alpha.data[p]).toBe(alpha.data[p]);
  });

  it("refuses an alpha of another size", () => {
    const { image } = scene();
    expect(() =>
      estimateEdgeColour(image, { width: 2, height: 2, data: new Float32Array(4) }),
    ).toThrow(/size_mismatch/);
  });
});

it("retains a coloured detail that cannot be a mixture of the nearby hair and wall", () => {
  const { image, alpha } = scene();
  for (let y = 0; y < H; y++) image.data.set([245, 18, 55, 255], 4 * (y * W + 32));
  const result = estimateEdgeColour(image, alpha);
  for (let y = 0; y < H; y++) {
    expect(px(result.foreground, 32, y)).toEqual([245, 18, 55]);
    expect(result.alpha.data[y * W + 32]).toBe(alpha.data[y * W + 32]);
  }
});

it("wraps the running sums without leaking old rows into a new edge", () => {
  const height = H * 6 + 1;
  const { image, alpha } = scene();
  const data = new Uint8ClampedArray(W * height * 4);
  const mask = new Float32Array(W * height);
  for (let y = 0; y < height; y++) {
    data.set(image.data.subarray(0, W * 4), y * W * 4);
    mask.set(alpha.data.subarray(0, W), y * W);
    // In the upper band only, the wall spills into an uncertain pixel.
    data.set(WALL, (y * W + 32) * 4);
    if (y > 100) for (let x = 0; x < W; x++) data.set([34, 28, 24, 255], (y * W + x) * 4);
  }
  const result = estimateEdgeColour({ width: W, height, data }, { width: W, height, data: mask });
  for (const y of [0, 1, 80, 81, 82, 90, 170, height - 1]) {
    const p = y * W + 32;
    if (y < 100) expect(result.alpha.data[p]).toBe(0);
    else expect(result.alpha.data[p]).toBe(mask[p]);
  }
});
