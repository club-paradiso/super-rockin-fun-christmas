import { GUIDE_TILE, REFINE, type RefineMode } from "./config";
import { upsamplePlane } from "./coords";
import type { Plane, Rgba } from "./types";

/**
 * Boundary work between a model's answer and the alpha that is composited. Three independent
 * paths from the same model output, so they can be compared side by side:
 *
 * - `raw`     the model's grid brought to capture size with bilinear weights, nothing more
 * - `edge`    joint bilateral upsampling: the same grid, weighted by the capture's own luminance
 * - `guided`  `raw`, then a luminance-guided local fit in the uncertain band only (the research
 *             baseline, benchmark.py `edge_refine`)
 *
 * None of them thresholds, erodes, blurs or feathers. A refinement can sharpen or move an
 * uncertain edge; it cannot bring back a hand the model lost or remove an object the model kept.
 * Taking away a loose piece the model kept is a separate, optional step after these
 * (`removeIslands`, lib/backdrop-lab/islands.ts), never part of a refinement path.
 */

/** Rec. 709 luminance of the sRGB-encoded bytes, 0–1 (the research guide; not linearised). */
export function luminance(image: Rgba): Float32Array {
  const out = new Float32Array(image.width * image.height);
  const d = image.data;
  for (let i = 0, p = 0; p < out.length; i += 4, p++) {
    out[p] = (d[i]! * 0.2126 + d[i + 1]! * 0.7152 + d[i + 2]! * 0.0722) / 255;
  }
  return out;
}

/** Mean over a (2r+1)² window with the edge pixels repeated outward (NumPy `pad(mode="edge")`). */
export function boxMean(src: Float32Array, width: number, height: number, r: number): Float32Array {
  const out = src.slice();
  meanInPlace(out, width, height, r, new Float32Array(src.length), new Float64Array(width));
  return out;
}

// Separable sliding sums. Keep the intermediate horizontal means in float32 as before.
// Vertical updates run across contiguous rows rather than walking the image one column at a time.
function meanInPlace(
  values: Float32Array,
  w: number,
  h: number,
  r: number,
  tmp: Float32Array,
  sums: Float64Array,
) {
  const k = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = (r + 1) * values[row]!;
    for (let x = 1; x <= r; x++) sum += values[row + Math.min(x, w - 1)]!;
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / k;
      sum += values[row + Math.min(w - 1, x + r + 1)]! - values[row + Math.max(0, x - r)]!;
    }
  }
  for (let x = 0; x < w; x++) sums[x] = tmp[x]! * (r + 1);
  for (let y = 1; y <= r; y++) {
    const row = Math.min(h - 1, y) * w;
    for (let x = 0; x < w; x++) sums[x] = sums[x]! + tmp[row + x]!;
  }
  for (let y = 0; y < h; y++) {
    const next = Math.min(h - 1, y + r + 1) * w;
    const prev = Math.max(0, y - r) * w;
    for (let x = 0; x < w; x++) {
      values[y * w + x] = sums[x]! / k;
      sums[x] = sums[x]! + tmp[next + x]! - tmp[prev + x]!;
    }
  }
}

export function guidedRefine(
  image: Rgba,
  seed: Plane,
  options: { radius: number; eps: number; keepBelow: number; keepAbove: number } = REFINE.guided,
): Plane {
  const { width, height, data: p } = seed;
  const { radius: r, keepBelow, keepAbove, eps } = options;
  const out = p.slice();
  // Two successive radius-r means need 2r of context on all sides. Clip only at the
  // actual image border so that the repeat-edge rule also applies to the second pass.
  const halo = 2 * r;
  const side = GUIDE_TILE + 2 * halo;
  const buffer = () => new Float32Array(side * side);
  const gray = buffer(),
    g = buffer(),
    a = buffer(),
    gg = buffer(),
    ga = buffer(),
    tmp = buffer();
  const sums = new Float64Array(side);
  const d = image.data;
  for (let y = 0; y < height; y += GUIDE_TILE)
    for (let x = 0; x < width; x += GUIDE_TILE) {
      const right = Math.min(width, x + GUIDE_TILE),
        bottom = Math.min(height, y + GUIDE_TILE);
      let active = false;
      for (let v = y; v < bottom && !active; v++)
        for (let u = x; u < right; u++) {
          const s = p[v * width + u]!;
          if (s > keepBelow && s < keepAbove) {
            active = true;
            break;
          }
        }
      if (!active) continue;
      const left = Math.max(0, x - halo),
        top = Math.max(0, y - halo);
      const w = Math.min(width, right + halo) - left,
        h = Math.min(height, bottom + halo) - top;
      for (let v = 0; v < h; v++) {
        let pos = (v + top) * width + left;
        for (let i = v * w; i < (v + 1) * w; i++, pos++) {
          const j = pos * 4;
          gray[i] = g[i] = (d[j]! * 0.2126 + d[j + 1]! * 0.7152 + d[j + 2]! * 0.0722) / 255;
          a[i] = p[pos]!;
          gg[i] = g[i]! * g[i]!;
          ga[i] = g[i]! * a[i]!;
        }
      }
      for (const field of [g, a, gg, ga]) meanInPlace(field, w, h, r, tmp, sums);
      // Recycle the two moment buffers for the fitted slope and offset.
      for (let i = 0; i < w * h; i++) {
        const variance = Math.max(0, gg[i]! - g[i]! * g[i]!);
        gg[i] = (ga[i]! - g[i]! * a[i]!) / (variance + eps);
        ga[i] = a[i]! - gg[i]! * g[i]!;
      }
      meanInPlace(gg, w, h, r, tmp, sums);
      meanInPlace(ga, w, h, r, tmp, sums);
      for (let v = y; v < bottom; v++)
        for (let u = x; u < right; u++) {
          const pos = v * width + u,
            s = p[pos]!;
          if (s <= keepBelow || s >= keepAbove) continue;
          const i = (v - top) * w + u - left;
          out[pos] = Math.min(1, Math.max(0, gg[i]! * gray[i]! + ga[i]!));
        }
    }
  return { width, height, data: out };
}

/**
 * Joint bilateral upsampling: each capture pixel takes the model values around it, weighted by
 * distance on the model's grid and by how close each one's luminance is to its own. A runtime
 * that already answers at capture size (MediaPipe) gets the same filter at scale 1.
 */
export function edgeAwareUpsample(
  image: Rgba,
  mask: Plane,
  options: { radius: number; sigmaSpatial: number; sigmaRange: number } = REFINE.edge,
): Plane {
  const { width, height } = image;
  const gray = luminance(image);
  const fx = mask.width / width;
  const fy = mask.height / height;
  // The guide as each model pixel saw it: the capture's luminance at that pixel's centre.
  const low = new Float32Array(mask.width * mask.height);
  for (let v = 0; v < mask.height; v++) {
    const y = Math.min(height - 1, Math.floor((v + 0.5) / fy));
    for (let u = 0; u < mask.width; u++) {
      const x = Math.min(width - 1, Math.floor((u + 0.5) / fx));
      low[v * mask.width + u] = gray[y * width + x]!;
    }
  }
  const r = options.radius;
  const range = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const d = i / 255 / options.sigmaRange;
    range[i] = Math.exp(-0.5 * d * d);
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const cy = (y + 0.5) * fy - 0.5;
    const v0 = Math.round(cy);
    for (let x = 0; x < width; x++) {
      const cx = (x + 0.5) * fx - 0.5;
      const u0 = Math.round(cx);
      const g = gray[y * width + x]!;
      let sum = 0;
      let weight = 0;
      for (let dv = -r; dv <= r; dv++) {
        const v = v0 + dv;
        if (v < 0 || v >= mask.height) continue;
        const ddy = (v - cy) / options.sigmaSpatial;
        for (let du = -r; du <= r; du++) {
          const u = u0 + du;
          if (u < 0 || u >= mask.width) continue;
          const ddx = (u - cx) / options.sigmaSpatial;
          const q = v * mask.width + u;
          const diff = Math.min(255, Math.round(Math.abs(g - low[q]!) * 255));
          const w = Math.exp(-0.5 * (ddx * ddx + ddy * ddy)) * range[diff]!;
          sum += w * mask.data[q]!;
          weight += w;
        }
      }
      out[y * width + x] = weight > 1e-8 ? sum / weight : 0;
    }
  }
  return { width, height, data: out };
}

/** The alpha at capture size for one refinement path. */
export function refineAlpha(image: Rgba, mask: Plane, mode: RefineMode): Plane {
  if (mode === "edge") return edgeAwareUpsample(image, mask);
  const raw = upsamplePlane(mask, image.width, image.height);
  return mode === "guided" ? guidedRefine(image, raw) : raw;
}

/**
 * The binary view of an alpha, for diagnosis only. Nothing composites with it: a threshold
 * throws away exactly the hair and finger edges the lab is there to judge.
 */
export function thresholdView(alpha: Plane, at: number = REFINE.thresholdView): Plane {
  const out = new Float32Array(alpha.data.length);
  for (let i = 0; i < out.length; i++) out[i] = alpha.data[i]! > at ? 1 : 0;
  return { width: alpha.width, height: alpha.height, data: out };
}
