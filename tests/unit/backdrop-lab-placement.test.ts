// @vitest-environment node
import { describe, expect, it } from "vitest";
import { chooseFraming, placeBackdrop } from "@/lib/backdrop-lab/placement";
import { compositeOver } from "@/lib/backdrop-lab/composite";
import { pixel, plate, solid } from "../helpers/backdrop-lab";

const width = 160,
  height = 120;
const mask = (left: number, right: number) => ({
  width,
  height,
  data: Float32Array.from({ length: width * height }, (_, i) => {
    const x = (i % width) / width;
    return x >= left && x < right ? 1 : 0;
  }),
});
const identity = { zoom: 1, x: 0.5, y: 0.5, flip: false };
const auto = { mode: "auto" } as const;

describe("placement of the backdrop alone", () => {
  it("keeps paper, the window, unknown designs and unobstructed compositions intact", () => {
    for (const id of ["01", "02", "unknown"])
      expect(chooseFraming(id, mask(0, 0.45), auto)).toEqual(identity);
    for (const id of ["04", "12", "14", "15"])
      expect(chooseFraming(id, mask(0.47, 0.53), auto)).toEqual(identity);
  });
  it("puts the guide star on the open side without changing the silhouette", () => {
    const left = mask(0, 0.4);
    const before = left.data.slice();
    expect(chooseFraming("15", left, auto).flip).toBe(true);
    expect(chooseFraming("15", mask(0.6, 1), auto).flip).toBe(false);
    expect(left.data).toEqual(before);
  });
  it("can move a prism edge clear of a silhouette without mirroring the light", () => {
    const choice = chooseFraming("14", mask(0.33, 0.38), auto);
    expect(choice.flip).toBe(false);
    expect(choice.zoom).toBeGreaterThan(1);
    expect(choice.zoom).toBeLessThanOrEqual(1.12);
    const edge = 0.35 * choice.zoom - choice.x * (choice.zoom - 1);
    expect(edge < 0.33 || edge >= 0.38).toBe(true);
  });
  it("maps the selected crop at pixel centres, including corners, without moving opaque people", () => {
    const p = { ...plate("legacy", [1, 2, 3]), ...solid(width, height, [0, 0, 100]) };
    for (let i = 0; i < width * height; i++) {
      p.data[i * 4] = i % width;
      p.data[i * 4 + 1] = Math.floor(i / width);
    }
    const original = p.data.slice();
    const alpha = mask(0.25, 0.75);
    expect(placeBackdrop(p, identity)).toBe(p);
    for (const x of [0, 1])
      for (const y of [0, 1])
        for (const flip of [false, true]) {
          const framing = chooseFraming("15", alpha, { mode: "manual", zoom: 1.2, x, y, flip });
          const b = placeBackdrop(p, framing);
          expect(b.assetSha256).toBe(p.assetSha256);
          const out = compositeOver(solid(width, height, [200, 201, 202]), b, alpha);
          expect(pixel(out, 80, 60)).toEqual([200, 201, 202]);
          for (const u of [0, width - 1])
            for (const v of [0, height - 1]) {
              const sx = (u + 0.5 + width * 0.2 * x) / 1.2 - 0.5;
              const sy = (v + 0.5 + height * 0.2 * y) / 1.2 - 0.5;
              expect(pixel(out, u, v)).toEqual([
                Math.max(0, Math.round(flip ? width - 1 - sx : sx)),
                Math.max(0, Math.round(sy)),
                100,
              ]);
            }
          expect(b.data.every((n, i) => i % 4 !== 3 || n === 255)).toBe(true);
        }
    expect(p.data).toEqual(original);
  });
  it("rejects out of bounds placement instead of leaving gaps", () => {
    for (const bad of [{ zoom: 0.9 }, { zoom: 1.21 }, { x: NaN }, { y: -1 }, { x: 1.01 }])
      expect(() =>
        chooseFraming("12", mask(0, 0.5), { mode: "manual", ...identity, ...bad }),
      ).toThrow("placement_range");
  });
});
