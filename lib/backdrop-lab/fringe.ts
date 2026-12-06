import { linearToSrgb, srgbToLinear } from "./composite";
import { FRINGE } from "./config";
import { boxMean } from "./refine";
import { LabError, type Plane, type Rgba } from "./types";

/**
 * Edge work from the picture's own colours: an optional step before the composite, off unless a
 * person turns it on.
 *
 * A pixel on a soft edge (a strand of hair, the rim of a shoulder) was photographed as a mix of
 * the person and the wall behind them, and the model's soft band is often wider than the real
 * edge. Composited as it is, that band carries the old wall onto the new backdrop: a light rim
 * round dark hair on a dark backdrop. For each soft pixel this step looks at two local colours,
 * the solid person beside it (F) and the plain background beside it (B), and
 *
 * 1. lowers the alpha toward where the captured colour sits between B and F, only where F and
 *    B are far enough apart to tell (a pixel that looks like the wall is the wall);
 * 2. takes the wall's share out of the colour, C = aF + (1 − a)B solved for F, and falls back
 *    to the neighbours' colour where the alpha is too small for that to be stable.
 *
 * What holds whatever the picture is:
 * - a pixel the alpha calls solid (`keepAbove` and up) keeps its alpha and its captured colour;
 * - an alpha is only ever lowered, never raised: the step cannot add anything to a person;
 * - a pixel at or below `from` is not touched;
 * - a soft pixel with no solid person or no plain background near enough is not touched.
 * What it gets wrong, because F and B are estimates from neighbours:
 * - a light detail on a soft edge over a light wall (a grey hair, a glasses rim the model left
 *   half transparent) looks like the wall and is thinned;
 * - where the person and the wall have nearly the same colour it does nothing to the alpha.
 */

export interface FringeReport {
  /** Share of the picture's pixels on a soft edge (`from` < alpha < `keepAbove`). */
  softShare: number;
  /** Share of the picture's pixels whose colour was changed. */
  changedShare: number;
  /** Soft pixels left as they were because no solid person or no plain background was near. */
  leftShare: number;
  /** Mean change over the changed pixels, in 8-bit levels per channel. */
  meanChange: number;
  /** Share of the picture's pixels whose alpha was lowered by more than 0.01. */
  loweredShare: number;
  /** Mean drop in alpha over those pixels. */
  meanDrop: number;
}

export interface FringeResult {
  foreground: Rgba;
  /** The alpha to composite with: the one given, lowered on some soft pixels. */
  alpha: Plane;
  report: FringeReport;
}

const smooth = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/** Local mean colour (linear light) of the pixels `pick` chooses, over each radius in turn. */
function localColour(
  image: Rgba,
  alpha: Plane,
  pick: (a: number) => boolean,
  radii: readonly number[],
) {
  const { width, height } = image;
  const n = width * height;
  const weight = new Float32Array(n);
  const channels = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    if (!pick(alpha.data[p]!)) continue;
    weight[p] = 1;
    channels[0]![p] = srgbToLinear(image.data[i]!);
    channels[1]![p] = srgbToLinear(image.data[i + 1]!);
    channels[2]![p] = srgbToLinear(image.data[i + 2]!);
  }
  return radii.map((r) => ({
    weight: boxMean(weight, width, height, r),
    rgb: channels.map((c) => boxMean(c, width, height, r)),
  }));
}

/** The capture and its alpha with the old background taken out of the soft edges. */
export function estimateEdgeColour(image: Rgba, alpha: Plane, options = FRINGE): FringeResult {
  const { width, height } = image;
  if (alpha.width !== width || alpha.height !== height) {
    throw new LabError("composite", "size_mismatch");
  }
  const n = width * height;
  const src = image.data;
  let soft = 0;
  for (let p = 0; p < n; p++) {
    const a = alpha.data[p]!;
    if (a > options.from && a < options.keepAbove) soft++;
  }
  const report: FringeReport = {
    softShare: soft / n,
    changedShare: 0,
    leftShare: 0,
    meanChange: 0,
    loweredShare: 0,
    meanDrop: 0,
  };
  if (soft === 0) return { foreground: image, alpha, report };

  const person = localColour(image, alpha, (a) => a >= options.solid, options.radii);
  const wall = localColour(image, alpha, (a) => a <= options.from, options.wallRadii);
  const out = new Uint8ClampedArray(src);
  const outAlpha = new Float32Array(alpha.data);
  let changed = 0;
  let left = 0;
  let total = 0;
  let lowered = 0;
  let drop = 0;
  const f = [0, 0, 0];
  const b = [0, 0, 0];
  const c = [0, 0, 0];
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = alpha.data[p]!;
    if (!(a > options.from) || a >= options.keepAbove) continue;
    const near = person.find((q) => q.weight[p]! >= options.minWeight);
    if (!near) {
      left++;
      continue;
    }
    const behind = wall.find((q) => q.weight[p]! >= options.minWeight);
    if (!behind) {
      // Without the wall's colour nothing can be told apart: painting the neighbours' colour
      // over such a pixel only trades a light rim for a dark one.
      left++;
      continue;
    }
    for (let k = 0; k < 3; k++) {
      f[k] = near.rgb[k]![p]! / near.weight[p]!;
      c[k] = srgbToLinear(src[i + k]!);
      b[k] = behind.rgb[k]![p]! / behind.weight[p]!;
    }
    let next = a;
    let sure = 0;
    {
      // Where the captured colour sits on the line from the wall to the person.
      let dot = 0;
      let length2 = 0;
      for (let k = 0; k < 3; k++) {
        const d = f[k]! - b[k]!;
        dot += (c[k]! - b[k]!) * d;
        length2 += d * d;
      }
      sure = smooth(options.minContrast, options.minContrast * 2, Math.sqrt(length2));
      if (sure > 0) {
        const along = dot / length2;
        const seen = Math.min(
          1,
          Math.max(0, (along - options.wallSlack) / (1 - options.wallSlack)),
        );
        next = a + sure * (Math.min(a, seen) - a);
      }
    }
    if (a - next > 0.01) {
      lowered++;
      drop += a - next;
    }
    outAlpha[p] = next;
    if (!(next > 0)) continue;
    // The person's own colour at this pixel where that can be solved, the neighbours' otherwise.
    const exact = sure * smooth(options.solveFrom, options.solveFrom * 2, next);
    const keep = smooth(options.blendFrom, options.keepAbove, next);
    let moved = 0;
    for (let k = 0; k < 3; k++) {
      // Solved from C = aF + (1 − a)B, and held between the captured colour and the
      // neighbours': dividing by a small alpha turns camera noise into colours nobody wore.
      const lo = Math.min(c[k]!, f[k]!);
      const hi = Math.max(c[k]!, f[k]!);
      const solved =
        exact > 0 ? Math.min(hi, Math.max(lo, (c[k]! - (1 - next) * b[k]!) / next)) : f[k]!;
      const estimate = f[k]! * (1 - exact) + solved * exact;
      const value = linearToSrgb(c[k]! * keep + estimate * (1 - keep));
      moved += Math.abs(value - src[i + k]!);
      out[i + k] = value;
    }
    if (moved > 0) {
      changed++;
      total += moved / 3;
    }
  }
  report.changedShare = changed / n;
  report.leftShare = left / n;
  report.meanChange = changed > 0 ? total / changed : 0;
  report.loweredShare = lowered / n;
  report.meanDrop = lowered > 0 ? drop / lowered : 0;
  return {
    foreground: { width, height, data: out },
    alpha: { width, height, data: outAlpha },
    report,
  };
}
