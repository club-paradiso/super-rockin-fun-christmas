// @vitest-environment node
import { describe, expect, it } from "vitest";
import { REFINE } from "@/lib/backdrop-lab/config";
import {
  compositeOver,
  linearToSrgb,
  premultiply,
  srgbToLinear,
  unpremultiply,
} from "@/lib/backdrop-lab/composite";
import { inspectMask } from "@/lib/backdrop-lab/mask";
import {
  boxMean,
  edgeAwareUpsample,
  guidedRefine,
  refineAlpha,
  thresholdView,
} from "@/lib/backdrop-lab/refine";
import { LabError, type Plane } from "@/lib/backdrop-lab/types";
import { pixel, solid } from "../helpers/backdrop-lab";

const plane = (width: number, height: number, fill: (x: number, y: number) => number): Plane => {
  const data = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = fill(x, y);
  return { width, height, data };
};

describe("alpha and colour", () => {
  it("round-trips every 8-bit value through linear light", () => {
    for (let v = 0; v < 256; v++) expect(linearToSrgb(srgbToLinear(v))).toBe(v);
  });

  it("gives the backdrop at 0, the capture at 1 and the linear-light middle at 0.5", () => {
    const fg = solid(3, 1, [0, 0, 0]);
    const bg = solid(3, 1, [255, 255, 255]);
    const out = compositeOver(fg, bg, { width: 3, height: 1, data: new Float32Array([0, 0.5, 1]) });
    expect(pixel(out, 0, 0)).toEqual([255, 255, 255]);
    expect(pixel(out, 2, 0)).toEqual([0, 0, 0]);
    // Half the light of white is sRGB 188, not 128: mixing happens in linear light.
    expect(pixel(out, 1, 0)).toEqual([188, 188, 188]);
    const colour = compositeOver(solid(1, 1, [200, 40, 90]), solid(1, 1, [20, 160, 240]), {
      width: 1,
      height: 1,
      data: new Float32Array([0.25]),
    });
    const expected = [200, 40, 90].map((f, c) =>
      linearToSrgb(srgbToLinear(f) * 0.25 + srgbToLinear([20, 160, 240][c]!) * 0.75),
    );
    expect(pixel(colour, 0, 0)).toEqual(expected);
  });

  it("lets nothing of a fully transparent pixel through, whatever its colour (no halo)", () => {
    // The capture's own pixel under alpha 0 is the old room: a loud green here.
    const out = compositeOver(solid(2, 2, [0, 255, 0]), solid(2, 2, [240, 236, 228]), {
      width: 2,
      height: 2,
      data: new Float32Array(4),
    });
    for (let p = 0; p < 4; p++) expect(pixel(out, p % 2, p >> 1)).toEqual([240, 236, 228]);
  });

  it("averages a transparent edge correctly only when premultiplied", () => {
    // An opaque red pixel beside a transparent green one, averaged into one pixel.
    const a = premultiply([255, 0, 0], 1);
    const b = premultiply([0, 255, 0], 0);
    const mean = [0, 1, 2, 3].map((i) => (a[i]! + b[i]!) / 2) as unknown as readonly [
      number,
      number,
      number,
      number,
    ];
    const back = unpremultiply(mean);
    expect(back.alpha).toBe(0.5);
    expect(back.rgb).toEqual([255, 0, 0]);
    expect(unpremultiply([0, 0, 0, 0]).alpha).toBe(0);
  });

  it("refuses pictures of different sizes and an alpha that is not a number", () => {
    const one = solid(2, 2, [1, 2, 3]);
    expect(() =>
      compositeOver(one, solid(2, 3, [1, 2, 3]), {
        width: 2,
        height: 2,
        data: new Float32Array(4),
      }),
    ).toThrow(LabError);
    expect(() =>
      compositeOver(one, one, { width: 2, height: 2, data: new Float32Array([0, NaN, 0, 0]) }),
    ).toThrow(/alpha_nan/);
  });
});

describe("boundary refinement", () => {
  it("means over a window with the edge repeated, as the research code pads", () => {
    const w = 7;
    const h = 5;
    const src = new Float32Array(w * h).map((_, i) => ((i * 37) % 11) / 10);
    const r = 2;
    const out = boxMean(src, w, h, r);
    const clamp = (v: number, hi: number) => Math.min(hi, Math.max(0, v));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++)
            sum += src[clamp(y + dy, h - 1) * w + clamp(x + dx, w - 1)]!;
        }
        expect(out[y * w + x]).toBeCloseTo(sum / 25, 5);
      }
    }
  });

  it("leaves alpha the model is sure of exactly as it was (guided)", () => {
    const image = solid(40, 30, [90, 90, 90]);
    for (let y = 0; y < 30; y++) for (let x = 20; x < 40; x++) image.data[(y * 40 + x) * 4] = 220;
    const seed = plane(40, 30, (x) => (x < 17 ? 1 : x > 23 ? 0 : 1 - (x - 17) / 6));
    const out = guidedRefine(image, seed);
    for (let i = 0; i < seed.data.length; i++) {
      const s = seed.data[i]!;
      if (s <= REFINE.guided.keepBelow || s >= REFINE.guided.keepAbove) expect(out.data[i]).toBe(s);
      expect(out.data[i]).toBeGreaterThanOrEqual(0);
      expect(out.data[i]).toBeLessThanOrEqual(1);
    }
  });

  it("pulls a soft model edge onto the picture's own edge (edge-aware)", () => {
    // The picture's edge is at x = 60, between two cells of the coarse mask: bilinear weights
    // smear the step over a cell's width, the picture's own luminance keeps it a step.
    const image = solid(120, 40, [30, 30, 30]);
    for (let y = 0; y < 40; y++)
      for (let x = 60; x < 120; x++) image.data.fill(230, (y * 120 + x) * 4, (y * 120 + x) * 4 + 3);
    const low = plane(30, 10, (x) => (x < 15 ? 1 : 0));
    const raw = refineAlpha(image, low, "raw");
    const edge = edgeAwareUpsample(image, low);
    const softness = (p: Plane) => p.data.reduce((n, v) => n + (v > 0.1 && v < 0.9 ? 1 : 0), 0);
    expect(softness(edge)).toBeLessThan(softness(raw) / 2);
    expect(edge.data[20 * 120 + 57]).toBeGreaterThan(0.9);
    expect(edge.data[20 * 120 + 62]).toBeLessThan(0.1);
  });

  it("gives three different alphas from one model answer, none of them binary", () => {
    const image = solid(96, 72, [60, 60, 60]);
    for (let y = 0; y < 72; y++)
      for (let x = 50; x < 96; x++) image.data[(y * 96 + x) * 4 + 1] = 200;
    const low = plane(24, 18, (x, y) => Math.min(1, Math.max(0, (13 - x) / 3 + (y % 2) * 0.1)));
    const [raw, edge, guided] = (["raw", "edge", "guided"] as const).map((m) =>
      refineAlpha(image, low, m),
    );
    const differs = (a: Plane, b: Plane) => a.data.some((v, i) => Math.abs(v - b.data[i]!) > 0.02);
    expect(differs(raw!, edge!)).toBe(true);
    expect(differs(raw!, guided!)).toBe(true);
    expect(differs(edge!, guided!)).toBe(true);
    for (const p of [raw!, edge!, guided!]) {
      expect(inspectMask(p).ok).toBe(true);
      expect(p.data.some((v) => v > 0.2 && v < 0.8)).toBe(true);
    }
  });

  it("keeps the threshold a view: it changes no alpha", () => {
    const alpha = plane(8, 8, (x) => x / 7);
    const copy = new Float32Array(alpha.data);
    const view = thresholdView(alpha);
    expect(alpha.data).toEqual(copy);
    expect(new Set(view.data)).toEqual(new Set([0, 1]));
  });
});

describe("what a mask's numbers can and cannot say", () => {
  const person = plane(96, 72, (x, y) => (x > 30 && x < 60 && y > 10 ? 1 : 0));

  it("accepts a plausible mask and reports its shape", () => {
    const report = inspectMask(person);
    expect(report).toMatchObject({ ok: true, failure: null, pieces: 1, holes: 0 });
    expect(report.coverage).toBeGreaterThan(0.2);
  });

  it("refuses the wrong shape, a cut-short array, NaN, infinity and values out of range", () => {
    expect(inspectMask(person, { width: 96, height: 71 }).failure).toBe("mask_shape");
    expect(inspectMask({ ...person, data: person.data.slice(0, 100) }).failure).toBe("mask_shape");
    const nan = new Float32Array(person.data);
    nan[5] = NaN;
    expect(inspectMask({ ...person, data: nan }).failure).toBe("mask_nonfinite");
    const inf = new Float32Array(person.data);
    inf[5] = Infinity;
    expect(inspectMask({ ...person, data: inf }).failure).toBe("mask_nonfinite");
    const big = new Float32Array(person.data);
    big[5] = 1.5;
    expect(inspectMask({ ...person, data: big }).failure).toBe("mask_range");
    const neg = new Float32Array(person.data);
    neg[5] = -0.2;
    expect(inspectMask({ ...person, data: neg }).failure).toBe("mask_range");
  });

  it("refuses a mask with nobody in it and a mask that is the whole picture", () => {
    expect(inspectMask(plane(96, 72, () => 0)).failure).toBe("mask_empty");
    expect(inspectMask(plane(96, 72, () => 0.01)).failure).toBe("mask_empty");
    expect(inspectMask(plane(96, 72, () => 1)).failure).toBe("mask_full");
  });

  it("flags separate pieces and holes without calling them failures", () => {
    const two = plane(96, 72, (x, y) =>
      ((x > 10 && x < 30) || (x > 60 && x < 80)) && y > 20 ? 1 : 0,
    );
    expect(inspectMask(two)).toMatchObject({ ok: true, pieces: 2 });
    expect(inspectMask(two).flags).toContain("fragments");
    const holed = plane(96, 72, (x, y) =>
      x > 20 && x < 70 && y > 10 && !(x > 40 && x < 50 && y > 30 && y < 40) ? 1 : 0,
    );
    expect(inspectMask(holed).flags).toContain("holes");
  });

  it("passes a mask that is valid and wrong: numbers alone do not see a kept tripod", () => {
    const withTripod = plane(96, 72, (x, y) =>
      (x > 30 && x < 60 && y > 10) || (x > 59 && x < 66 && y > 30) ? 1 : 0,
    );
    expect(inspectMask(withTripod)).toMatchObject({ ok: true, pieces: 1, flags: [] });
  });
});

it("guided tiles agree with a whole-image fit across both seams and clipped borders", () => {
  const w = 151,
    h = 137;
  const image = solid(w, h, [20, 50, 90]);
  const seed = plane(w, h, (x, y) => (x < 50 && y < 50 ? 1 : ((x * 37 + y * 19) % 101) / 100));
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    const red = (i * 29) % 256;
    image.data[i * 4] = red;
    gray[i] = (red * 0.2126 + 50 * 0.7152 + 90 * 0.0722) / 255;
  }
  const { radius, eps, keepAbove, keepBelow } = REFINE.guided;
  const mean = (v: Float32Array) => boxMean(v, w, h, radius);
  const a = seed.data;
  const g = mean(gray),
    p = mean(a);
  const gg = mean(gray.map((v) => v * v)),
    gp = mean(gray.map((v, i) => v * a[i]!));
  const slope = gp.map((v, i) => (v - g[i]! * p[i]!) / (Math.max(0, gg[i]! - g[i]! ** 2) + eps));
  const offset = p.map((v, i) => v - slope[i]! * g[i]!);
  const m = mean(slope),
    b = mean(offset);
  const expected = a.map((v, i) =>
    v <= keepBelow || v >= keepAbove ? v : Math.min(1, Math.max(0, gray[i]! * m[i]! + b[i]!)),
  );
  const got = guidedRefine(image, seed);
  expect(got.data).toEqual(expected);
});
