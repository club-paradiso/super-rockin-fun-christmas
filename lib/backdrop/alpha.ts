/**
 * The person's confidence (0–1 per pixel, from the segmenter) as an alpha channel: under `low`
 * fully backdrop, over `high` fully person, a smooth step in between. Pure arithmetic, so the
 * edge is the same on every device and in the tests.
 */
export function confidenceToAlpha(
  confidence: ArrayLike<number>,
  low: number,
  high: number,
): Uint8ClampedArray {
  if (!(high > low)) throw new Error("high must be above low");
  const out = new Uint8ClampedArray(confidence.length);
  const span = high - low;
  for (let i = 0; i < confidence.length; i++) {
    const c = confidence[i]!;
    const t = c <= low ? 0 : c >= high ? 1 : (c - low) / span;
    out[i] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  return out;
}

/** The share of pixels that are person (alpha over half): a mask with none is not a portrait. */
export function personShare(alpha: ArrayLike<number>): number {
  if (alpha.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < alpha.length; i++) if (alpha[i]! >= 128) n++;
  return n / alpha.length;
}

/**
 * A soft edge without `ctx.filter` (Safari 15 has none): a box blur of radius `r`, run twice
 * (close to a Gaussian), across then down. `r` 0 hands back a copy.
 */
export function blurAlpha(
  alpha: Uint8ClampedArray,
  width: number,
  height: number,
  r: number,
): Uint8ClampedArray {
  const radius = Math.max(0, Math.round(r));
  if (radius === 0) return alpha.slice();
  const a: Uint8ClampedArray = alpha.slice();
  const b = new Uint8ClampedArray(alpha.length);
  for (let pass = 0; pass < 2; pass++) {
    boxLine(a, b, width, height, radius, true);
    boxLine(b, a, width, height, radius, false);
  }
  return a;
}

function boxLine(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  width: number,
  height: number,
  r: number,
  across: boolean,
): void {
  const lines = across ? height : width;
  const length = across ? width : height;
  const step = across ? 1 : width;
  for (let line = 0; line < lines; line++) {
    const start = across ? line * width : line;
    let sum = 0;
    // The window starts as the edge pixel repeated (no dark rim at the picture's edge).
    for (let k = -r; k <= r; k++) sum += src[start + Math.min(length - 1, Math.max(0, k)) * step]!;
    const size = 2 * r + 1;
    for (let i = 0; i < length; i++) {
      dst[start + i * step] = Math.round(sum / size);
      const out = Math.max(0, i - r);
      const into = Math.min(length - 1, i + r + 1);
      sum += src[start + into * step]! - src[start + out * step]!;
    }
  }
}
