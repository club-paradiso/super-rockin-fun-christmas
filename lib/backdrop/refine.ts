/**
 * The person's confidence brought onto the photo's own edges (2026-12-07, 배경 성능).
 *
 * The segmenter answers on a small grid (256 × 144, or 256 × 256), scaled up by MediaPipe: its
 * edge is a soft ramp a few pixels wide that lies roughly where the person ends, not exactly. A
 * guided filter (He et al.) fits, in each small window, the confidence as a straight function of
 * the photo's brightness, so where the photo has a clear edge (a dark shoulder on a light wall)
 * the ramp moves onto that edge and becomes as sharp as the photo's.
 *
 * What holds whatever the photo is:
 * - only the uncertain band is changed: a pixel the model is sure of (under `keepBelow` or over
 *   `keepAbove`) keeps its value, so nothing far from an edge can be added or taken away;
 * - tiles with no uncertain pixel are skipped, which is most of the picture (the cost);
 * - where the photo has no edge (person and wall of one brightness) the fit is flat and the
 *   model's own ramp stays: the filter can only follow an edge the photo shows.
 *
 * The same arithmetic as BACKDROP LAB's `guided` path (lib/backdrop-lab/refine.ts, the research
 * baseline), written again here because the booth never imports the lab.
 */

export interface GuidedOptions {
  radius: number;
  eps: number;
  keepBelow: number;
  keepAbove: number;
  /** Tiles of this side are skipped when they hold no uncertain pixel. */
  tile: number;
}

/** Rec. 709 luminance 0–1 of RGBA bytes. */
export function lumaOf(rgba: ArrayLike<number>, pixels: number): Float32Array {
  const out = new Float32Array(pixels);
  for (let p = 0, i = 0; p < pixels; p++, i += 4)
    out[p] = (rgba[i]! * 0.2126 + rgba[i + 1]! * 0.7152 + rgba[i + 2]! * 0.0722) / 255;
  return out;
}

/** In place: mean over a (2r+1)² window, the edge pixels repeated outward. */
function meanInPlace(
  values: Float32Array,
  w: number,
  h: number,
  r: number,
  tmp: Float32Array,
  sums: Float64Array,
): void {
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

/**
 * The confidence (0–1, `width × height`) refined on `luma` (the photo's brightness at the same
 * size). Returns a new array; the input is not written to.
 */
export function guidedRefine(
  confidence: ArrayLike<number>,
  luma: Float32Array,
  width: number,
  height: number,
  options: GuidedOptions,
): Float32Array {
  const { radius: r, eps, keepBelow, keepAbove, tile } = options;
  if (luma.length !== width * height || confidence.length !== width * height)
    throw new Error("guide and confidence must be the same size");
  const out = Float32Array.from(confidence);
  if (r < 1) return out;
  // Two means in a row need 2r of context on every side.
  const halo = 2 * r;
  const side = tile + 2 * halo;
  const buffer = () => new Float32Array(side * side);
  const g = buffer(),
    a = buffer(),
    gg = buffer(),
    ga = buffer(),
    tmp = buffer();
  const sums = new Float64Array(side);
  for (let y = 0; y < height; y += tile)
    for (let x = 0; x < width; x += tile) {
      const right = Math.min(width, x + tile);
      const bottom = Math.min(height, y + tile);
      let active = false;
      for (let v = y; v < bottom && !active; v++)
        for (let u = x; u < right; u++) {
          const s = confidence[v * width + u]!;
          if (s > keepBelow && s < keepAbove) {
            active = true;
            break;
          }
        }
      if (!active) continue;
      const left = Math.max(0, x - halo);
      const top = Math.max(0, y - halo);
      const w = Math.min(width, right + halo) - left;
      const h = Math.min(height, bottom + halo) - top;
      for (let v = 0; v < h; v++) {
        let pos = (v + top) * width + left;
        for (let i = v * w; i < (v + 1) * w; i++, pos++) {
          const lum = luma[pos]!;
          const c = confidence[pos]!;
          g[i] = lum;
          a[i] = c;
          gg[i] = lum * lum;
          ga[i] = lum * c;
        }
      }
      meanInPlace(g, w, h, r, tmp, sums);
      meanInPlace(a, w, h, r, tmp, sums);
      meanInPlace(gg, w, h, r, tmp, sums);
      meanInPlace(ga, w, h, r, tmp, sums);
      // The fitted slope and offset of each window, in the two moment buffers.
      for (let i = 0; i < w * h; i++) {
        const variance = Math.max(0, gg[i]! - g[i]! * g[i]!);
        const slope = (ga[i]! - g[i]! * a[i]!) / (variance + eps);
        gg[i] = slope;
        ga[i] = a[i]! - slope * g[i]!;
      }
      meanInPlace(gg, w, h, r, tmp, sums);
      meanInPlace(ga, w, h, r, tmp, sums);
      for (let v = y; v < bottom; v++)
        for (let u = x; u < right; u++) {
          const pos = v * width + u;
          const s = confidence[pos]!;
          if (s <= keepBelow || s >= keepAbove) continue;
          const i = (v - top) * w + u - left;
          const fitted = gg[i]! * luma[pos]! + ga[i]!;
          out[pos] = fitted < 0 ? 0 : fitted > 1 ? 1 : fitted;
        }
    }
  return out;
}
