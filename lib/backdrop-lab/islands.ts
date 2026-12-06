import { ISLANDS } from "./config";
import type { Plane } from "./types";

/**
 * Loose-piece removal: an optional step after the boundary work, off unless a person turns it on.
 *
 * A matting model sometimes keeps a piece of the background that belongs to nobody: the top of
 * an object behind the people, a chair's corner. Such a piece is an island in the alpha. This
 * step finds the islands and takes away the ones that are small beside the largest one and do
 * not reach the bottom edge of the picture.
 *
 * What it cannot know is what an island is. It measures size and position, nothing else:
 * - a piece that touches a person is part of that person's island and stays (a held object, a
 *   patch on a sleeve, the wall between two heads);
 * - a small person standing apart, far behind the others, is a small island too and is removed
 *   unless they reach the bottom edge. Whoever turns this on has to look for that.
 * It never adds alpha, never moves an edge and never touches a pixel of an island it keeps.
 */

export interface IslandReport {
  /** Solid islands found (alpha above `ISLANDS.core`). */
  found: number;
  kept: number;
  removed: number;
  /** Share of the picture's pixels whose alpha was set to 0. */
  removedShare: number;
  /** The largest removed island as a share of the largest island (0 when none was removed). */
  largestRemovedRatio: number;
}

export interface IslandResult {
  alpha: Plane;
  report: IslandReport;
}

/** Islands of alpha above `core`, 8-connected. `labels` is 0 where there is none, else 1…count. */
function labelIslands(alpha: Plane, core: number) {
  const { width, height, data } = alpha;
  const labels = new Int32Array(width * height);
  const stack = new Int32Array(width * height);
  const areas: number[] = [0];
  const reachesBottom: boolean[] = [false];
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== 0 || !(data[start]! > core)) continue;
    const id = areas.length;
    let area = 0;
    let bottom = false;
    let top = 0;
    stack[top++] = start;
    labels[start] = id;
    while (top > 0) {
      const p = stack[--top]!;
      area++;
      const y = (p / width) | 0;
      const x = p - y * width;
      if (y === height - 1) bottom = true;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const q = ny * width + nx;
          if (labels[q] !== 0 || !(data[q]! > core)) continue;
          labels[q] = id;
          stack[top++] = q;
        }
      }
    }
    areas.push(area);
    reachesBottom.push(bottom);
  }
  return { labels, areas, reachesBottom };
}

/**
 * The alpha without its loose pieces. The soft rim round an island (alpha between `rim` and
 * `core`) goes with the island it is nearest to, so a removed piece leaves no faint outline and
 * a kept one loses none of its edge.
 */
export function removeIslands(alpha: Plane, options = ISLANDS): IslandResult {
  const { width, height, data } = alpha;
  const { labels, areas, reachesBottom } = labelIslands(alpha, options.core);
  const found = areas.length - 1;
  let largest = 0;
  for (let id = 1; id <= found; id++) largest = Math.max(largest, areas[id]!);
  const keep = new Uint8Array(found + 1);
  let kept = 0;
  let largestRemoved = 0;
  for (let id = 1; id <= found; id++) {
    const stays = areas[id]! >= largest * options.keepRatio || reachesBottom[id]!;
    keep[id] = stays ? 1 : 0;
    if (stays) kept++;
    else largestRemoved = Math.max(largestRemoved, areas[id]!);
  }
  const report: IslandReport = {
    found,
    kept,
    removed: found - kept,
    removedShare: 0,
    largestRemovedRatio: largest > 0 ? largestRemoved / largest : 0,
  };
  if (report.removed === 0) return { alpha, report };

  // Give every rim pixel to the island it is nearest to: one breadth-first pass from all islands.
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  for (let p = 0; p < labels.length; p++) if (labels[p] !== 0) queue[tail++] = p;
  while (head < tail) {
    const p = queue[head++]!;
    const id = labels[p]!;
    const y = (p / width) | 0;
    const x = p - y * width;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = y + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        if (nx < 0 || nx >= width) continue;
        const q = ny * width + nx;
        if (labels[q] !== 0 || !(data[q]! > options.rim)) continue;
        labels[q] = id;
        queue[tail++] = q;
      }
    }
  }

  const out = new Float32Array(data);
  let cleared = 0;
  for (let p = 0; p < out.length; p++) {
    const id = labels[p]!;
    if (id !== 0 && keep[id] === 0 && out[p]! > 0) {
      out[p] = 0;
      cleared++;
    }
  }
  report.removedShare = cleared / out.length;
  return { alpha: { width, height, data: out }, report };
}
