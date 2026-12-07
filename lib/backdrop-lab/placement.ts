import { PLACEMENT as P } from "./config";
import { mirrorRgba } from "./coords";
import { LabError, type BackdropPlate, type Plane } from "./types";

/** x/y select the crop within the available travel (0 = left/top, 1 = right/bottom). */
export interface Framing {
  zoom: number;
  x: number;
  y: number;
  flip: boolean;
}
export type Placement = { mode: "original" | "auto" } | ({ mode: "manual" } & Framing);
const original: Framing = { zoom: 1, x: 0.5, y: 0.5, flip: false };

export function chooseFraming(id: string, alpha: Plane, choice: Placement): Framing {
  if (choice.mode === "original") return original;
  if (choice.mode === "manual") {
    const { zoom, x, y, flip } = choice;
    if (!(zoom >= 1 && zoom <= P.manualMax / 100 && x >= 0 && x <= 1 && y >= 0 && y <= 1)) {
      throw new LabError("composite", "placement_range");
    }
    return { zoom, x, y, flip };
  }
  if (!Object.prototype.hasOwnProperty.call(P.motifs, id)) return original;
  const motifs = P.motifs[id as keyof typeof P.motifs];
  const { width, height, data } = alpha;
  // Score a sparse disk inside each motif, in output coordinates. Cropping a detail out
  // counts as fully obscuring it. Never search over the photograph or move the person.
  function cost({ zoom, x, y, flip }: Framing) {
    let loss = 0,
      weight = 0;
    const n = P.samplesPerRadius;
    for (const [cx, cy, rx, ry, w] of motifs) {
      for (let j = -n; j <= n; j++) {
        const v = Math.floor(((cy + (ry * j) / n) * zoom - y * (zoom - 1)) * height);
        for (let i = -n; i <= n; i++) {
          if (i * i + j * j > n * n) continue;
          const sx = cx + (rx * i) / n;
          const u = Math.floor(((flip ? 1 - sx : sx) * zoom - x * (zoom - 1)) * width);
          loss += w * (u < 0 || u >= width || v < 0 || v >= height ? 1 : data[v * width + u]!);
          weight += w;
        }
      }
    }
    return loss / weight + (zoom - 1) * P.zoomCost + (flip ? P.mirrorCost : 0);
  }
  let best = original,
    min = cost(original);
  for (const flip of (P.reversible as readonly string[]).includes(id) ? [false, true] : [false]) {
    for (const zoom of P.autoZoom) {
      const anchors = zoom === 1 ? [0.5] : P.anchors;
      for (const x of anchors)
        for (const y of anchors) {
          const candidate = { zoom, x, y, flip };
          const score = cost(candidate);
          if (score < min) {
            best = candidate;
            min = score;
          }
        }
    }
  }
  return best;
}

/** Pixel-centred inverse map. One bilinear pass on the opaque plate only; no padded margins. */
export function placeBackdrop(plate: BackdropPlate, framing: Framing): BackdropPlate {
  const { zoom, x, y, flip } = framing;
  if (zoom === 1) return flip ? { ...plate, ...mirrorRgba(plate) } : plate;
  const { width, height, data } = plate;
  const out = new Uint8ClampedArray(data.length);
  const offset = (size: number, anchor: number, p: number) =>
    Math.min(size - 1, Math.max(0, (p + 0.5 + anchor * (zoom - 1) * size) / zoom - 0.5));
  const columns = new Int32Array(width);
  const weights = new Float32Array(width);
  for (let u = 0; u < width; u++) {
    const sx = offset(width, x, u);
    const source = flip ? width - 1 - sx : sx;
    columns[u] = Math.floor(source);
    weights[u] = source - columns[u]!;
  }
  for (let v = 0; v < height; v++) {
    const sy = offset(height, y, v);
    const row = Math.floor(sy);
    const dy = sy - row;
    const stride = row + 1 < height ? width * 4 : 0;
    for (let u = 0; u < width; u++) {
      const col = columns[u]!,
        dx = weights[u]!;
      const left = (row * width + col) * 4,
        right = col + 1 < width ? left + 4 : left;
      const dest = (v * width + u) * 4;
      for (let c = 0; c < 3; c++) {
        const a = left + c,
          b = right + c;
        const top = data[a]! * (1 - dx) + data[b]! * dx;
        const bottom = data[a + stride]! * (1 - dx) + data[b + stride]! * dx;
        out[dest + c] = top * (1 - dy) + bottom * dy;
      }
      out[dest + 3] = 255;
    }
  }
  return { ...plate, data: out };
}
