/**
 * YuNet's output → face boxes → a count (D150). Pure arithmetic, no model, no picture: the unit
 * tests feed it hand-made tensors. The boxes live only inside one call; nothing here is stored,
 * logged or returned beyond the count.
 *
 * Decoding follows OpenCV's FaceDetectorYN (2023-03 model): for each stride s and each cell
 * (row r, column c) of an input of W × H, score = sqrt(clamp(cls) × clamp(obj)), centre
 * ((c + dx)·s, (r + dy)·s), size (exp(dw)·s, exp(dh)·s).
 */

export interface FaceBox {
  /** Optional eye and mouth positions used only for local alignment in the one-shot worker. */
  points?: number[];
  score: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HeadOutputs {
  cls: ArrayLike<number>;
  obj: ArrayLike<number>;
  bbox: ArrayLike<number>;
  kps?: ArrayLike<number>;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function decodeYuNet(
  heads: ReadonlyMap<number, HeadOutputs>,
  width: number,
  height: number,
  minScore: number,
): FaceBox[] {
  const out: FaceBox[] = [];
  for (const [stride, head] of heads) {
    const cols = Math.floor(width / stride);
    const rows = Math.floor(height / stride);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(clamp01(head.cls[i] ?? 0) * clamp01(head.obj[i] ?? 0));
        if (!(score >= minScore)) continue;
        const cx = (c + head.bbox[i * 4]!) * stride;
        const cy = (r + head.bbox[i * 4 + 1]!) * stride;
        const w = Math.exp(head.bbox[i * 4 + 2]!) * stride;
        const h = Math.exp(head.bbox[i * 4 + 3]!) * stride;
        if (!Number.isFinite(cx + cy + w + h) || w <= 0 || h <= 0) continue;
        const box: FaceBox = { score, x: cx - w / 2, y: cy - h / 2, w, h };
        if (head.kps) {
          const points = head.kps;
          box.points = Array.from(
            { length: 10 },
            (_, j) => ((j % 2 ? r : c) + points[i * 10 + j]!) * stride,
          );
        }
        out.push(box);
      }
    }
  }
  return out;
}

export function iou(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Greedy non-maximum suppression, best score first. */
export function nms(boxes: readonly FaceBox[], maxIou: number): FaceBox[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score || a.x - b.x || a.y - b.y);
  const keep: FaceBox[] = [];
  for (const b of sorted) if (!keep.some((k) => iou(k, b) > maxIou)) keep.push(b);
  return keep;
}

/**
 * The faces of one shot, from boxes already mapped to the shot's own pixels (every scale
 * merged). A face counts when it is inside the shot (its centre) and not too small.
 */
export function shotFaces(
  boxes: readonly FaceBox[],
  shotWidth: number,
  shotHeight: number,
  opts: { nmsIou: number; minFaceShare: number; max: number },
): FaceBox[] {
  const minSide = Math.min(shotWidth, shotHeight) * opts.minFaceShare;
  const inside = boxes.filter((b) => {
    const cx = b.x + b.w / 2;
    const cy = b.y + b.h / 2;
    return cx >= 0 && cy >= 0 && cx < shotWidth && cy < shotHeight && b.w >= minSide;
  });
  return nms(inside, opts.nmsIou).slice(0, opts.max);
}

export function countFaces(...args: Parameters<typeof shotFaces>): number {
  return shotFaces(...args).length;
}

/**
 * One photo's number of people from its shots' counts: the most faces any one shot shows. The
 * shots of a photo are the same group a few seconds apart, so the largest is the group (someone
 * who ducked out of one shot is in another). Null when no shot could be looked at.
 */
export function peopleOfPhoto(shotCounts: readonly (number | null)[]): number | null {
  const known = shotCounts.filter((n): n is number => n !== null);
  return known.length ? Math.max(...known) : null;
}
