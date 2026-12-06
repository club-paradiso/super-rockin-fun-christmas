import { LabError, type Plane, type Rgba } from "./types";

/**
 * The lab's alpha and colour contract.
 *
 * - Colour is 8-bit sRGB-encoded; a picture without a profile is read as sRGB (the Curation
 *   policy for the backdrops, and what a canvas gives back).
 * - Alpha is STRAIGHT (not premultiplied): the foreground's colour is the capture's own pixel,
 *   whatever its alpha. It lives in a separate plane at capture size and is never resampled
 *   together with colour, so no picture in the lab is ever resized with a transparent edge.
 * - Mixing happens in linear light: out = lin(fg)·α + lin(bg)·(1 − α), then back to sRGB.
 *   α = 0 gives the backdrop's bytes exactly and α = 1 the capture's bytes exactly.
 * - Slot crops are cut from the finished, opaque composite.
 */

const DECODE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  DECODE[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
const ENCODE_STEPS = 16383;
const ENCODE = new Uint8Array(ENCODE_STEPS + 1);
for (let i = 0; i <= ENCODE_STEPS; i++) {
  const v = i / ENCODE_STEPS;
  const e = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055;
  ENCODE[i] = Math.min(255, Math.max(0, Math.round(e * 255)));
}

export const srgbToLinear = (byte: number): number => DECODE[byte]!;
export const linearToSrgb = (linear: number): number =>
  ENCODE[Math.round(Math.min(1, Math.max(0, linear)) * ENCODE_STEPS)]!;

function sameSize(a: { width: number; height: number }, b: { width: number; height: number }) {
  return a.width === b.width && a.height === b.height;
}

/** The capture over a backdrop, through an alpha plane. All three must be the same size. */
export function compositeOver(foreground: Rgba, background: Rgba, alpha: Plane): Rgba {
  if (!sameSize(foreground, background) || !sameSize(foreground, alpha)) {
    throw new LabError("composite", "size_mismatch");
  }
  const n = alpha.width * alpha.height;
  const out = new Uint8ClampedArray(n * 4);
  const f = foreground.data;
  const b = background.data;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = alpha.data[p]!;
    if (!(a > 0)) {
      if (Number.isNaN(a)) throw new LabError("composite", "alpha_nan");
      out[i] = b[i]!;
      out[i + 1] = b[i + 1]!;
      out[i + 2] = b[i + 2]!;
    } else if (a >= 1) {
      out[i] = f[i]!;
      out[i + 1] = f[i + 1]!;
      out[i + 2] = f[i + 2]!;
    } else {
      const k = 1 - a;
      out[i] = ENCODE[Math.round((DECODE[f[i]!]! * a + DECODE[b[i]!]! * k) * ENCODE_STEPS)]!;
      out[i + 1] =
        ENCODE[Math.round((DECODE[f[i + 1]!]! * a + DECODE[b[i + 1]!]! * k) * ENCODE_STEPS)]!;
      out[i + 2] =
        ENCODE[Math.round((DECODE[f[i + 2]!]! * a + DECODE[b[i + 2]!]! * k) * ENCODE_STEPS)]!;
    }
    out[i + 3] = 255;
  }
  return { width: alpha.width, height: alpha.height, data: out };
}

/** A grey checkerboard at a picture's size: what the cut-out person is shown on. */
export function checkerboard(width: number, height: number, cell = 16): Rgba {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dark = (((x / cell) | 0) + ((y / cell) | 0)) & 1;
      const i = (y * width + x) * 4;
      data[i] = dark ? 0xbc : 0xdd;
      data[i + 1] = dark ? 0xb6 : 0xd7;
      data[i + 2] = dark ? 0xad : 0xcf;
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

/** A plane as a grey picture (0 black, 1 white), for the mask and alpha views. */
export function planeToRgba(plane: Plane): Rgba {
  const data = new Uint8ClampedArray(plane.width * plane.height * 4);
  for (let p = 0, i = 0; p < plane.data.length; p++, i += 4) {
    const v = Math.round(Math.min(1, Math.max(0, plane.data[p]!)) * 255);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  return { width: plane.width, height: plane.height, data };
}

/**
 * Straight colour and alpha as premultiplied linear values, and back: the form a picture with
 * transparency must be in before anything averages its pixels. Kept for the tests that hold the
 * contract above; the lab itself never resamples a transparent picture.
 */
export function premultiply(rgb: readonly [number, number, number], alpha: number) {
  return [
    srgbToLinear(rgb[0]) * alpha,
    srgbToLinear(rgb[1]) * alpha,
    srgbToLinear(rgb[2]) * alpha,
    alpha,
  ] as const;
}
export function unpremultiply(p: readonly [number, number, number, number]) {
  if (!(p[3] > 0)) return { rgb: [0, 0, 0] as const, alpha: 0 };
  return {
    rgb: [linearToSrgb(p[0] / p[3]), linearToSrgb(p[1] / p[3]), linearToSrgb(p[2] / p[3])] as const,
    alpha: p[3],
  };
}
