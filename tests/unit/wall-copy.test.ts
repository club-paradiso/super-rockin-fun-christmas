// @vitest-environment node
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makeWallImage } from "@/lib/storage/thumbnail";

/** A soft vertical edge between two greys, as the browser's shrinking leaves one. */
async function softEdge(width: number, height: number) {
  const row = Array.from({ length: width }, (_, x) =>
    Math.round(90 + 80 / (1 + Math.exp(-(x - width / 2)))),
  );
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      data.fill(row[x]!, (y * width + x) * 3, (y * width + x) * 3 + 3);
  return sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

describe("the wall copy (D153)", () => {
  it("keeps the size, never enlarges, and makes edges clearer without touching flat areas", async () => {
    const out = await makeWallImage(new Uint8Array(await softEdge(200, 600)), 1800);
    const { data, info } = await sharp(out).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([200, 600]);
    const at = (x: number) => data[300 * info.width + x]!;
    let steepest = 0;
    for (let x = 80; x < 120; x++) steepest = Math.max(steepest, at(x + 1) - at(x));
    expect(steepest).toBeGreaterThan(18.5); // unsharpened: 18
    for (const x of [10, 40]) expect(Math.abs(at(x) - 90)).toBeLessThanOrEqual(1);
    for (const x of [160, 190]) expect(Math.abs(at(x) - 170)).toBeLessThanOrEqual(1);
    // No halo a viewer would see.
    expect(Math.min(...data)).toBeGreaterThan(80);
    expect(Math.max(...data)).toBeLessThan(180);
  });
});
