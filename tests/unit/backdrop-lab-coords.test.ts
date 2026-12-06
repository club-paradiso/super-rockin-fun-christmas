// @vitest-environment node
import { describe, expect, it } from "vitest";
import { V2_FRAMES } from "@/config/frames/v2";
import { KIOSK_CONFIG } from "@/config/kiosk";
import { CAPTURE_ASPECT, LAB_SLOTS, MODELS, PROFILES } from "@/lib/backdrop-lab/config";
import {
  captureToModel,
  inverseOrientation,
  mirrorRgba,
  modelToCapture,
  orientRgba,
  orientedSize,
  slotRect,
  stretchTransform,
  toCapture,
  upsamplePlane,
} from "@/lib/backdrop-lab/coords";
import { coverCrop } from "@/lib/compositor/geometry";
import { cornerChart, corners, pixel, solid } from "../helpers/backdrop-lab";

const RED = "255,0,0";
const GREEN = "0,255,0";
const BLUE = "0,0,255";
const YELLOW = "255,255,0";

describe("the lab's coordinates", () => {
  it("takes its shot shape from the booth", () => {
    expect(CAPTURE_ASPECT).toBe(KIOSK_CONFIG.captureAspect);
    for (const p of Object.values(PROFILES))
      expect(p.width / p.height).toBeCloseTo(CAPTURE_ASPECT, 10);
  });

  it("turns each of the eight EXIF orientations upright, each differently", () => {
    const upright = cornerChart(16, 8);
    // What each orientation's stored file shows in its corners (TL, TR, BL, BR) for this chart.
    const seen = new Set<string>();
    for (let o = 1; o <= 8; o++) {
      // The stored picture a camera would write so that orientation `o` displays `upright`.
      const stored = orientRgba(upright, inverseOrientation(o));
      seen.add(corners(stored).join("|"));
      const back = orientRgba(stored, o);
      expect({ width: back.width, height: back.height }, `orientation ${o}`).toEqual(
        orientedSize(stored.width, stored.height, o),
      );
      expect(corners(back), `orientation ${o}`).toEqual([RED, GREEN, BLUE, YELLOW]);
    }
    expect(seen.size).toBe(8);
  });

  it("applies an orientation once: twice is a different picture", () => {
    const stored = orientRgba(cornerChart(16, 8), inverseOrientation(6));
    const twice = orientRgba(orientRgba(stored, 6), 6);
    expect(corners(twice)).not.toEqual([RED, GREEN, BLUE, YELLOW]);
  });

  it("mirrors left and right only, and only when asked", () => {
    const chart = cornerChart(16, 12);
    expect(corners(mirrorRgba(chart))).toEqual([GREEN, RED, YELLOW, BLUE]);
    expect(corners(toCapture(chart, 16, 12, "cover", false))).toEqual([RED, GREEN, BLUE, YELLOW]);
    expect(corners(toCapture(chart, 16, 12, "cover", true))).toEqual([GREEN, RED, YELLOW, BLUE]);
  });

  it("covers like the booth's camera and pads like the research runs", () => {
    // A wide picture: cover cuts the sides away, pad keeps them between bars.
    const wide = cornerChart(64, 16);
    const cover = toCapture(wide, 32, 24, "cover", false);
    expect(pixel(cover, 1, 1).join(",")).toBe("128,128,128");
    const pad = toCapture(wide, 32, 24, "pad", false);
    expect(pixel(pad, 1, 1).join(",")).toBe("24,24,24");
    expect(pixel(pad, 1, 9).join(",")).toBe(RED);
    expect(pixel(pad, 30, 14).join(",")).toBe(YELLOW);
  });

  it("maps capture points to each model's grid and back", () => {
    for (const model of Object.values(MODELS)) {
      const t = stretchTransform(1440, 1080, model.inputWidth, model.inputHeight, false);
      expect(t.flipX).toBe(false);
      const m = captureToModel(t, 1440, 1080);
      expect(m.x).toBeCloseTo(model.inputWidth, 8);
      expect(m.y).toBeCloseTo(model.inputHeight, 8);
      const back = modelToCapture(t, m.x / 3, m.y / 5);
      expect(back.x).toBeCloseTo(480, 8);
      expect(back.y).toBeCloseTo(216, 8);
    }
  });

  it("brings a model-grid mask back where it belongs, not flipped and not shifted", () => {
    // One lit block in the top-left quarter of a 672×512 grid.
    const mw = MODELS.modnet.inputWidth;
    const mh = MODELS.modnet.inputHeight;
    const data = new Float32Array(mw * mh);
    for (let y = 64; y < 128; y++) for (let x = 84; x < 168; x++) data[y * mw + x] = 1;
    const up = upsamplePlane({ width: mw, height: mh, data }, 1440, 1080);
    const at = (x: number, y: number) => up.data[y * 1440 + x]!;
    // The block's corners in capture pixels: x 180–360, y 135–270.
    expect(at(270, 202)).toBe(1);
    expect(at(1440 - 270, 202)).toBe(0);
    expect(at(270, 1080 - 202)).toBe(0);
    expect(at(176, 202)).toBeLessThan(0.05);
    expect(at(184, 202)).toBeGreaterThan(0.95);
    expect(at(270, 131)).toBeLessThan(0.05);
    expect(at(270, 139)).toBeGreaterThan(0.95);
  });

  it("cuts a slot exactly as the booth's compositor does", () => {
    for (const slot of LAB_SLOTS) {
      expect(slotRect(1440, 1080, slot.width, slot.height)).toEqual(
        coverCrop(1440, 1080, slot.width / slot.height),
      );
    }
    const wide = slotRect(1440, 1080, 540, 292);
    expect(wide.x).toBe(0);
    expect(wide.y).toBeCloseTo((1080 - (1440 * 292) / 540) / 2, 6);
  });

  it("lists slots that are real slots of the frames on offer", () => {
    const shapes = new Set(
      V2_FRAMES.flatMap((f) =>
        f.slots.map((s) => `${f.id.split("-")[0]}:${(s.width / s.height).toFixed(4)}`),
      ),
    );
    const has = (prefix: string, w: number, h: number) =>
      shapes.has(`${prefix}:${(w / h).toFixed(4)}`);
    expect(has("film4", 540, 372)).toBe(true);
    expect(has("film35", 468, 318)).toBe(true);
    expect(has("film3", 1716, 1688)).toBe(true);
    expect(has("polaroid1", 1077, 1077)).toBe(true);
    const slotShapes = new Set(
      V2_FRAMES.flatMap((f) => f.slots.map((s) => (s.width / s.height).toFixed(4))),
    );
    for (const slot of LAB_SLOTS) {
      if (slot.key === "native") continue;
      expect(slotShapes.has((slot.width / slot.height).toFixed(4)), slot.key).toBe(true);
    }
    // The widest slot any frame has is in the list: that is where the top and bottom are lost.
    const widest = Math.max(...V2_FRAMES.flatMap((f) => f.slots.map((s) => s.width / s.height)));
    expect(Math.max(...LAB_SLOTS.map((s) => s.width / s.height))).toBeCloseTo(widest, 4);
  });

  it("keeps a solid picture solid through every resize", () => {
    const out = toCapture(solid(100, 80, [10, 200, 30]), 96, 72, "cover", true);
    expect(
      new Set(Array.from({ length: 96 * 72 }, (_, p) => pixel(out, p % 96, (p / 96) | 0).join(",")))
        .size,
    ).toBe(1);
  });
});
