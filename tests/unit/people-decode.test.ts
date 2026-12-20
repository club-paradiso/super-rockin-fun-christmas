import { describe, expect, it } from "vitest";
import {
  countFaces,
  decodeYuNet,
  iou,
  nms,
  peopleOfPhoto,
  type FaceBox,
  type HeadOutputs,
} from "@/lib/people/decode";

/** A head of a W × W input at `stride` with one confident cell. */
function head(width: number, stride: number, cells: { r: number; c: number; score: number }[]) {
  const n = (width / stride) ** 2;
  const cls = new Float32Array(n);
  const obj = new Float32Array(n);
  const bbox = new Float32Array(n * 4);
  for (const { r, c, score } of cells) {
    const i = r * (width / stride) + c;
    cls[i] = score;
    obj[i] = score;
    bbox[i * 4] = 0.5;
    bbox[i * 4 + 1] = 0.5;
    bbox[i * 4 + 2] = Math.log(4); // 4 strides wide
    bbox[i * 4 + 3] = Math.log(5);
  }
  return { cls, obj, bbox } satisfies HeadOutputs;
}

const box = (x: number, y: number, w: number, score = 0.9): FaceBox => ({ x, y, w, h: w, score });

describe("「촬영 인원」 decoding (D150)", () => {
  it("decodes YuNet's heads the way OpenCV does", () => {
    const heads = new Map([[16, head(64, 16, [{ r: 1, c: 2, score: 0.9 }])]]);
    const [b] = decodeYuNet(heads, 64, 64, 0.8);
    expect(b).toBeDefined();
    expect(b!.score).toBeCloseTo(0.9);
    // centre ((2 + 0.5)·16, (1 + 0.5)·16) = (40, 24); size 64 × 80
    expect(b!.w).toBeCloseTo(64);
    expect(b!.h).toBeCloseTo(80);
    expect(b!.x + b!.w / 2).toBeCloseTo(40);
    expect(b!.y + b!.h / 2).toBeCloseTo(24);
  });

  it("drops cells under the score and clamps the class and objectness to [0, 1]", () => {
    const h = head(64, 32, [
      { r: 0, c: 0, score: 0.7 },
      { r: 1, c: 1, score: 1.4 },
    ]);
    const out = decodeYuNet(new Map([[32, h]]), 64, 64, 0.8);
    expect(out).toHaveLength(1);
    expect(out[0]!.score).toBe(1);
  });

  it("keeps one box per face (non-maximum suppression)", () => {
    const a = box(0, 0, 100, 0.95);
    const b = box(10, 5, 100, 0.9);
    const c = box(300, 0, 100, 0.85);
    expect(iou(a, b)).toBeGreaterThan(0.3);
    expect(nms([b, c, a], 0.3)).toEqual([a, c]);
  });

  it("counts faces inside the shot, not too small, with a ceiling", () => {
    const opts = { nmsIou: 0.3, minFaceShare: 0.05, max: 3 };
    // 640 × 480 shot: minimum width 24 px.
    expect(countFaces([box(10, 10, 60), box(200, 10, 60)], 640, 480, opts)).toBe(2);
    expect(countFaces([box(10, 10, 20)], 640, 480, opts)).toBe(0); // too small
    expect(countFaces([box(630, 10, 60)], 640, 480, opts)).toBe(0); // centre outside
    expect(countFaces([box(0, 0, 60), box(5, 5, 60)], 640, 480, opts)).toBe(1); // same face
    const many = [0, 1, 2, 3, 4].map((i) => box(i * 100, 10, 60));
    expect(countFaces(many, 640, 480, opts)).toBe(3);
  });

  it("a photo's people are its fullest shot; no shot looked at is unknown, never 0", () => {
    expect(peopleOfPhoto([2, 3, 3, 1])).toBe(3);
    expect(peopleOfPhoto([null, 2, null])).toBe(2);
    expect(peopleOfPhoto([0, 0])).toBe(0);
    expect(peopleOfPhoto([null, null])).toBeNull();
    expect(peopleOfPhoto([])).toBeNull();
  });
});
