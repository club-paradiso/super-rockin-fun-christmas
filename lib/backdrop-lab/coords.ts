import { coverCrop, type CropFocus, type Rect } from "@/lib/compositor/geometry";
import { CAPTURE_ASPECT, PAD_COLOUR } from "./config";
import type { FitMode, ModelTransform, Plane, Rgba } from "./types";

/**
 * The one place where the lab's coordinate systems meet: file pixels → upright picture → the
 * capture (4:3, mirrored like the booth or not) → a model's grid and back → a frame slot. The
 * 100 % view and the slot crops read the same functions, so they cannot disagree.
 *
 * Convention everywhere: origin top left, x to the right, y down, pixel (i, j) covers
 * [i, i+1) × [j, j+1) and its centre is (i + 0.5, j + 0.5).
 */

/** Size of the upright picture for a stored size and an EXIF orientation. */
export function orientedSize(width: number, height: number, orientation: number) {
  return orientation >= 5 && orientation <= 8
    ? { width: height, height: width }
    : { width, height };
}

/**
 * Where upright pixel (x, y) is found in the stored picture, for EXIF orientations 1–8.
 * `w`, `h` are the STORED size.
 */
function storedIndex(orientation: number, x: number, y: number, w: number, h: number): number {
  let sx = x;
  let sy = y;
  switch (orientation) {
    case 2:
      sx = w - 1 - x;
      break;
    case 3:
      sx = w - 1 - x;
      sy = h - 1 - y;
      break;
    case 4:
      sy = h - 1 - y;
      break;
    case 5:
      sx = y;
      sy = x;
      break;
    case 6:
      sx = y;
      sy = h - 1 - x;
      break;
    case 7:
      sx = w - 1 - y;
      sy = h - 1 - x;
      break;
    case 8:
      sx = w - 1 - y;
      sy = x;
      break;
    default:
      break;
  }
  return sy * w + sx;
}

/** Turns a stored picture upright. Call it once, and only when the decoder has not already. */
export function orientRgba(source: Rgba, orientation: number): Rgba {
  if (orientation <= 1 || orientation > 8) return source;
  const { width, height } = orientedSize(source.width, source.height, orientation);
  const out = new Uint8ClampedArray(width * height * 4);
  const from = new Uint32Array(
    source.data.buffer,
    source.data.byteOffset,
    source.width * source.height,
  );
  const to = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      to[y * width + x] = from[storedIndex(orientation, x, y, source.width, source.height)]!;
    }
  }
  return { width, height, data: out };
}

/** The orientation that undoes `orientation` (to build test files from an upright picture). */
export function inverseOrientation(orientation: number): number {
  return orientation === 6 ? 8 : orientation === 8 ? 6 : orientation;
}

export function mirrorRgba(source: Rgba): Rgba {
  const { width, height } = source;
  const out = new Uint8ClampedArray(source.data.length);
  const from = new Uint32Array(source.data.buffer, source.data.byteOffset, width * height);
  const to = new Uint32Array(out.buffer);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) to[row + x] = from[row + width - 1 - x]!;
  }
  return { width, height, data: out };
}

export function cropRgba(source: Rgba, rect: Rect): Rgba {
  const x0 = Math.round(rect.x);
  const y0 = Math.round(rect.y);
  const width = Math.max(1, Math.min(source.width - x0, Math.round(rect.width)));
  const height = Math.max(1, Math.min(source.height - y0, Math.round(rect.height)));
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const start = ((y0 + y) * source.width + x0) * 4;
    out.set(source.data.subarray(start, start + width * 4), y * width * 4);
  }
  return { width, height, data: out };
}

/**
 * Resamples to an exact size by averaging the source area under each destination pixel
 * (enlarging falls back to nearest within that area). Deterministic on every engine, which a
 * canvas resize is not; alpha is averaged like a colour (the lab's pictures are opaque here).
 */
export function resizeRgba(source: Rgba, width: number, height: number): Rgba {
  if (source.width === width && source.height === height) return source;
  const out = new Uint8ClampedArray(width * height * 4);
  const sx = source.width / width;
  const sy = source.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * sy);
    const y1 = Math.max(y0 + 1, Math.min(source.height, Math.ceil((y + 1) * sy)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * sx);
      const x1 = Math.max(x0 + 1, Math.min(source.width, Math.ceil((x + 1) * sx)));
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let v = y0; v < y1; v++) {
        let i = (v * source.width + x0) * 4;
        for (let u = x0; u < x1; u++, i += 4) {
          r += source.data[i]!;
          g += source.data[i + 1]!;
          b += source.data[i + 2]!;
          a += source.data[i + 3]!;
        }
      }
      const n = (x1 - x0) * (y1 - y0);
      const o = (y * width + x) * 4;
      out[o] = r / n + 0.5;
      out[o + 1] = g / n + 0.5;
      out[o + 2] = b / n + 0.5;
      out[o + 3] = a / n + 0.5;
    }
  }
  return { width, height, data: out };
}

/**
 * Brings an upright picture into the capture: `cover` cuts the middle 4:3 as the booth's camera
 * does; `pad` keeps the whole picture between bars (the research runs' letterbox), for test
 * pictures whose people would otherwise be cut away. The mirror is applied here, once.
 */
export function toCapture(
  upright: Rgba,
  width: number,
  height: number,
  fit: FitMode,
  mirror: boolean,
): Rgba {
  let frame: Rgba;
  if (fit === "cover") {
    const rect = coverCrop(upright.width, upright.height, CAPTURE_ASPECT);
    frame = resizeRgba(cropRgba(upright, rect), width, height);
  } else {
    const scale = Math.min(width / upright.width, height / upright.height);
    const w = Math.max(1, Math.round(upright.width * scale));
    const h = Math.max(1, Math.round(upright.height * scale));
    const inner = resizeRgba(upright, w, h);
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
      data[i] = PAD_COLOUR[0];
      data[i + 1] = PAD_COLOUR[1];
      data[i + 2] = PAD_COLOUR[2];
      data[i + 3] = 255;
    }
    const ox = Math.floor((width - w) / 2);
    const oy = Math.floor((height - h) / 2);
    for (let y = 0; y < h; y++) {
      data.set(inner.data.subarray(y * w * 4, (y + 1) * w * 4), ((oy + y) * width + ox) * 4);
    }
    frame = { width, height, data };
  }
  return mirror ? mirrorRgba(frame) : frame;
}

/** Both candidates stretch the capture onto their grid; neither pads and neither flips. */
export function stretchTransform(
  captureWidth: number,
  captureHeight: number,
  modelWidth: number,
  modelHeight: number,
  outputAtCaptureSize: boolean,
): ModelTransform {
  return {
    kind: "stretch",
    scaleX: modelWidth / captureWidth,
    scaleY: modelHeight / captureHeight,
    flipX: false,
    outputAtCaptureSize,
  };
}

/** A capture point on a model's grid, and back. Continuous coordinates (pixel centres at .5). */
export const captureToModel = (t: ModelTransform, x: number, y: number) => ({
  x: x * t.scaleX,
  y: y * t.scaleY,
});
export const modelToCapture = (t: ModelTransform, x: number, y: number) => ({
  x: x / t.scaleX,
  y: y / t.scaleY,
});

/**
 * A mask on any grid brought to the capture's size with bilinear weights, pixel centres aligned
 * (the inverse of the stretch above). This is the "raw" view: the model's answer and nothing
 * else.
 */
export function upsamplePlane(mask: Plane, width: number, height: number): Plane {
  if (mask.width === width && mask.height === height) return mask;
  const out = new Float32Array(width * height);
  const fx = mask.width / width;
  const fy = mask.height / height;
  const xi0 = new Int32Array(width);
  const xi1 = new Int32Array(width);
  const xw = new Float32Array(width);
  for (let x = 0; x < width; x++) {
    const s = Math.min(mask.width - 1, Math.max(0, (x + 0.5) * fx - 0.5));
    xi0[x] = Math.floor(s);
    xi1[x] = Math.min(mask.width - 1, xi0[x]! + 1);
    xw[x] = s - xi0[x]!;
  }
  for (let y = 0; y < height; y++) {
    const s = Math.min(mask.height - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(s);
    const y1 = Math.min(mask.height - 1, y0 + 1);
    const wy = s - y0;
    const r0 = y0 * mask.width;
    const r1 = y1 * mask.width;
    for (let x = 0; x < width; x++) {
      const a = mask.data[r0 + xi0[x]!]!;
      const b = mask.data[r0 + xi1[x]!]!;
      const c = mask.data[r1 + xi0[x]!]!;
      const d = mask.data[r1 + xi1[x]!]!;
      const top = a + (b - a) * xw[x]!;
      const bottom = c + (d - c) * xw[x]!;
      out[y * width + x] = top + (bottom - top) * wy;
    }
  }
  return { width, height, data: out };
}

/** The part of the capture a slot of `slotWidth` × `slotHeight` shows: the booth's cover crop. */
export function slotRect(
  captureWidth: number,
  captureHeight: number,
  slotWidth: number,
  slotHeight: number,
  focus?: CropFocus,
): Rect {
  return coverCrop(captureWidth, captureHeight, slotWidth / slotHeight, focus);
}

/**
 * A backdrop placed behind the capture. The default is the same centred cover as everything
 * else; an experimental anchor moves the BACKDROP only, never the person.
 */
export function backdropRect(
  backdropWidth: number,
  backdropHeight: number,
  focus?: CropFocus,
): Rect {
  return coverCrop(backdropWidth, backdropHeight, CAPTURE_ASPECT, focus);
}
