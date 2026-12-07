import { describe, expect, it } from "vitest";
import { BACKDROP_CONFIG } from "@/lib/backdrop/config";
import { confidenceToAlpha } from "@/lib/backdrop/alpha";
import { guidedRefine, lumaOf } from "@/lib/backdrop/refine";
import { modelShape } from "@/lib/backdrop/segmenter";

const W = 160;
const H = 120;
const OPTS = BACKDROP_CONFIG.refine;

/** A dark person shape (a disc and a body) on a light wall: the truth, 1 = person. */
function scene() {
  const truth = new Float32Array(W * H);
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const head = (x - 80) ** 2 + (y - 40) ** 2 < 22 ** 2;
      const body = y > 62 && Math.abs(x - 80) < 34 + (y - 62) * 0.3;
      const p = head || body ? 1 : 0;
      truth[y * W + x] = p;
      // Person dark (a little texture), wall light (a little texture).
      const noise = ((x * 7 + y * 13) % 11) - 5;
      const v = p ? 60 + noise : 200 + noise;
      rgba.set([v, v * 0.95, v * 0.9, 255], (y * W + x) * 4);
    }
  return { truth, rgba };
}

/**
 * What a small model answers: the truth seen on a coarse grid (8× smaller), scaled back up with
 * bilinear weights and shifted a little, as MediaPipe's soft ramp lies near, not on, the edge.
 */
function coarse(truth: Float32Array, factor = 8, shift = 2) {
  const w = W / factor;
  const h = H / factor;
  const low = new Float32Array(w * h);
  for (let v = 0; v < h; v++)
    for (let u = 0; u < w; u++) {
      let sum = 0;
      for (let y = 0; y < factor; y++)
        for (let x = 0; x < factor; x++) sum += truth[(v * factor + y) * W + u * factor + x]!;
      low[v * w + u] = sum / (factor * factor);
    }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w - 1, Math.max(0, (x - shift + 0.5) / factor - 0.5));
      const fy = Math.min(h - 1, Math.max(0, (y + 0.5) / factor - 0.5));
      const x0 = Math.floor(fx),
        y0 = Math.floor(fy);
      const x1 = Math.min(w - 1, x0 + 1),
        y1 = Math.min(h - 1, y0 + 1);
      const tx = fx - x0,
        ty = fy - y0;
      const top = low[y0 * w + x0]! * (1 - tx) + low[y0 * w + x1]! * tx;
      const bottom = low[y1 * w + x0]! * (1 - tx) + low[y1 * w + x1]! * tx;
      out[y * W + x] = top * (1 - ty) + bottom * ty;
    }
  return out;
}

const meanError = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
};

describe("배경 설정 · the edge put onto the photo's own edge (guided filter)", () => {
  it("brings a coarse, shifted answer much closer to the real outline (the alpha that is composited)", () => {
    const { truth, rgba } = scene();
    const luma = lumaOf(rgba, W * H);
    const { low, high } = BACKDROP_CONFIG.alpha;
    const asAlpha = (c: ArrayLike<number>) =>
      Array.from(confidenceToAlpha(c, low, high), (v) => v / 255);
    // The model's grid 2–8× coarser than the working size, its ramp 2 px off the real edge.
    for (const factor of [2, 4, 8]) {
      const seed = coarse(truth, factor, 2);
      const refined = guidedRefine(seed, luma, W, H, OPTS);
      const before = meanError(asAlpha(seed), truth);
      const after = meanError(asAlpha(refined), truth);
      // A measured fact about this synthetic picture (0.41–0.30 of before), not a promise
      // about a real photo.
      expect(after, `factor ${factor}`).toBeLessThan(before * 0.5);
    }
  });

  it("never changes a pixel the model is sure of", () => {
    const { truth, rgba } = scene();
    const seed = coarse(truth);
    const refined = guidedRefine(seed, lumaOf(rgba, W * H), W, H, OPTS);
    for (let i = 0; i < seed.length; i++)
      if (seed[i]! <= OPTS.keepBelow || seed[i]! >= OPTS.keepAbove)
        expect(refined[i]).toBe(seed[i]);
  });

  it("cannot invent an edge the photo does not show (flat photo: the answer stays)", () => {
    const { truth } = scene();
    const seed = coarse(truth);
    const flat = new Float32Array(W * H).fill(0.5);
    const refined = guidedRefine(seed, flat, W, H, OPTS);
    // With no brightness change the fit is the local mean of the answer: no sharper than it.
    expect(meanError(refined, truth)).toBeGreaterThanOrEqual(meanError(seed, truth) * 0.95);
    for (const v of refined) expect(v >= 0 && v <= 1).toBe(true);
  });

  it("does not write to its input, and refuses a guide of another size", () => {
    const { truth, rgba } = scene();
    const seed = coarse(truth);
    const copy = seed.slice();
    guidedRefine(seed, lumaOf(rgba, W * H), W, H, OPTS);
    expect(seed).toEqual(copy);
    expect(() => guidedRefine(seed, new Float32Array(10), W, H, OPTS)).toThrow();
  });
});

describe("배경 설정 · which model a photo goes to", () => {
  it("sends the booth's 4:3 shots to the landscape model, upright and square photos to the square one", () => {
    expect(modelShape(1280, 960)).toBe("landscape");
    expect(modelShape(1600, 900)).toBe("landscape");
    expect(modelShape(1200, 1200)).toBe("square");
    expect(modelShape(1200, 1600)).toBe("square");
  });
});
