import { MASK_LIMITS } from "./config";
import { LabError, type Plane } from "./types";

/**
 * What can be told about a mask from its numbers alone. A mask that fails here is certainly
 * unusable; a mask that passes is NOT thereby good: it may keep a tripod, drop a hand or lose a
 * whole person and still be a perfectly valid array. That part is a person's judgement at 100 %
 * (and, for the drawn fixtures, the marker measurements in fixtures.ts).
 */
export type MaskFailure =
  "mask_shape" | "mask_nonfinite" | "mask_range" | "mask_empty" | "mask_full";

export type MaskFlag = "fragments" | "holes" | "touches_every_edge" | "mostly_soft";

export interface MaskReport {
  ok: boolean;
  failure: MaskFailure | null;
  flags: MaskFlag[];
  width: number;
  height: number;
  min: number;
  max: number;
  /** Share of pixels above 0.5. */
  coverage: number;
  /** Share of pixels that are neither clearly in nor clearly out (0.03–0.97). */
  softShare: number;
  /** Separate foreground pieces and enclosed holes found on the coarse grid. */
  pieces: number;
  holes: number;
}

const blank = (width: number, height: number, failure: MaskFailure): MaskReport => ({
  ok: false,
  failure,
  flags: [],
  width,
  height,
  min: NaN,
  max: NaN,
  coverage: NaN,
  softShare: NaN,
  pieces: 0,
  holes: 0,
});

/** Connected regions (4-neighbour) of `value` on a binary grid: sizes, and whether each touches the border. */
function regions(grid: Uint8Array, w: number, h: number, value: number) {
  const seen = new Uint8Array(grid.length);
  const stack = new Int32Array(grid.length);
  const found: { size: number; border: boolean }[] = [];
  for (let start = 0; start < grid.length; start++) {
    if (seen[start] || grid[start] !== value) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    let size = 0;
    let border = false;
    while (top > 0) {
      const at = stack[--top]!;
      size++;
      const x = at % w;
      const y = (at / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      const push = (n: number) => {
        if (!seen[n] && grid[n] === value) {
          seen[n] = 1;
          stack[top++] = n;
        }
      };
      if (x > 0) push(at - 1);
      if (x < w - 1) push(at + 1);
      if (y > 0) push(at - w);
      if (y < h - 1) push(at + w);
    }
    found.push({ size, border });
  }
  return found;
}

export function inspectMask(
  mask: { width: number; height: number; data: ArrayLike<number> },
  expected?: { width: number; height: number },
): MaskReport {
  const { width, height, data } = mask;
  const n = width * height;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length !== n ||
    (expected && (expected.width !== width || expected.height !== height))
  ) {
    return blank(width, height, "mask_shape");
  }
  let min = Infinity;
  let max = -Infinity;
  let inside = 0;
  let soft = 0;
  for (let i = 0; i < n; i++) {
    const v = data[i]!;
    if (!Number.isFinite(v)) return blank(width, height, "mask_nonfinite");
    if (v < min) min = v;
    if (v > max) max = v;
    if (v > 0.5) inside++;
    if (v > 0.03 && v < 0.97) soft++;
  }
  const coverage = inside / n;
  const report: MaskReport = {
    ok: true,
    failure: null,
    flags: [],
    width,
    height,
    min,
    max,
    coverage,
    softShare: soft / n,
    pieces: 0,
    holes: 0,
  };
  const fail = (failure: MaskFailure): MaskReport => ({ ...report, ok: false, failure });
  if (min < -MASK_LIMITS.rangeSlack || max > 1 + MASK_LIMITS.rangeSlack) return fail("mask_range");
  if (max < MASK_LIMITS.emptyPeak || coverage < MASK_LIMITS.emptyCoverage)
    return fail("mask_empty");
  if (coverage > MASK_LIMITS.fullCoverage) return fail("mask_full");

  // Pieces and holes on a coarse grid (nearest sample): cheap, and blind to anything smaller
  // than a grid cell.
  const gw = Math.min(width, MASK_LIMITS.gridWidth);
  const gh = Math.max(1, Math.round((height * gw) / width));
  const grid = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const sy = Math.min(height - 1, Math.floor(((y + 0.5) * height) / gh));
    for (let x = 0; x < gw; x++) {
      const sx = Math.min(width - 1, Math.floor(((x + 0.5) * width) / gw));
      grid[y * gw + x] = data[sy * width + sx]! > 0.5 ? 1 : 0;
    }
  }
  const cells = gw * gh;
  const fg = regions(grid, gw, gh, 1).filter((r) => r.size / cells >= MASK_LIMITS.fragmentMinShare);
  const holes = regions(grid, gw, gh, 0).filter(
    (r) => !r.border && r.size / cells >= MASK_LIMITS.holeMinShare,
  );
  report.pieces = fg.length;
  report.holes = holes.length;
  if (fg.length > 1) report.flags.push("fragments");
  if (holes.length > 0) report.flags.push("holes");
  if (report.softShare > 0.5) report.flags.push("mostly_soft");
  let edges = 0;
  const edge = (from: number, step: number, count: number) => {
    for (let i = 0; i < count; i++) if (grid[from + i * step]) return 1;
    return 0;
  };
  edges += edge(0, 1, gw) + edge((gh - 1) * gw, 1, gw) + edge(0, gw, gh) + edge(gw - 1, gw, gh);
  if (edges === 4) report.flags.push("touches_every_edge");
  return report;
}

/** Throws the job's `quality` error for a mask that cannot be used. */
export function requireUsableMask(mask: Plane, expected?: { width: number; height: number }) {
  const report = inspectMask(mask, expected);
  if (!report.ok) throw new LabError("quality", report.failure ?? "mask");
  return report;
}
