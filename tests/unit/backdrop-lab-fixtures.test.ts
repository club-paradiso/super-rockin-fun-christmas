// @vitest-environment node
import { describe, expect, it } from "vitest";
import { LAB_SLOTS, MARKER_LIMITS, PROFILES } from "@/lib/backdrop-lab/config";
import { slotRect } from "@/lib/backdrop-lab/coords";
import {
  SCENES,
  buildScene,
  markerShareInRect,
  readMarker,
  withMarkers,
  type Marker,
} from "@/lib/backdrop-lab/fixtures";
import { inspectMask } from "@/lib/backdrop-lab/mask";
import { syntheticAdapter, type KnownTruth } from "@/lib/backdrop-lab/synthetic";
import {
  controllerWith,
  corners,
  decodeToRgba,
  frameOf,
  plate,
  sha,
  solid,
} from "../helpers/backdrop-lab";

/**
 * The drawn fixtures and what is measured on them, through the lab's own pipeline to the bytes
 * of a JPEG and back. The point of the pair "clean / with residue" is to show that the
 * measurement tells them apart: a diagnostic that passes both would be worth nothing.
 */
const { width, height } = PROFILES.legacy;
const MILK = [236, 228, 214] as const;
const VELVET = [70, 18, 30] as const;

async function throughTheLab(
  sceneId: string,
  residual: number,
  backdrop: readonly [number, number, number],
  refine: "raw" | "edge" | "guided" = "raw",
) {
  const scene = buildScene(
    SCENES.find((s) => s.id === sceneId)!,
    width,
    height,
  );
  const frame = frameOf(scene.source, "legacy", sceneId);
  const truths = new Map<string, KnownTruth>([
    [frame.captureId, { alpha: scene.alpha, markers: scene.markers }],
  ]);
  const { controller } = controllerWith(
    { synthetic: syntheticAdapter((id) => truths.get(id), residual) },
    { backdrops: { "01": plate("legacy", backdrop) } },
  );
  controller.addCapture(frame);
  const result = await controller.render({
    captureId: frame.captureId,
    adapterId: "synthetic",
    refine,
    backdropId: "01",
    format: "webp",
  });
  const output = await decodeToRgba(result.output.bytes);
  const readings = scene.markers.map((m) =>
    readMarker(m, output, scene.source, result.backdrop, scene.alpha),
  );
  return { scene, result, output, readings };
}

describe("drawn scenes", () => {
  it("are the same pixels every time, with 1, 2, 4 and 6 people", () => {
    expect(SCENES.map((s) => s.people).sort()).toEqual([1, 1, 1, 2, 4, 6]);
    for (const spec of SCENES) {
      const a = buildScene(spec, width, height);
      const b = buildScene(spec, width, height);
      expect(sha(new Uint8Array(a.source.data.buffer)), spec.id).toBe(
        sha(new Uint8Array(b.source.data.buffer)),
      );
      const report = inspectMask(a.alpha);
      expect(report.ok, spec.id).toBe(true);
      // Up to two people stand apart; a group of four or six overlaps, as a real group does.
      if (spec.people <= 2) expect(report.pieces, spec.id).toBe(spec.people);
      else expect(report.pieces, spec.id).toBeLessThanOrEqual(spec.people);
    }
  });

  it("draw markers that are not their own mirror image", () => {
    for (const kind of ["exit", "tripod", "box", "logo"] as const) {
      const m: Marker = {
        id: kind,
        kind,
        role: "background",
        x: 8,
        y: 8,
        width: 80,
        height: 60,
        opacity: 1,
      };
      const img = withMarkers(solid(96, 76, [128, 128, 128]), [m]);
      const flipped = withMarkers(solid(96, 76, [128, 128, 128]), [m]);
      for (let y = 0; y < 76; y++) {
        const row = flipped.data.subarray(y * 96 * 4, (y + 1) * 96 * 4);
        const copy = new Uint8ClampedArray(row);
        for (let x = 0; x < 96; x++) row.set(copy.subarray((95 - x) * 4, (96 - x) * 4), x * 4);
      }
      expect(sha(new Uint8Array(img.data.buffer)), kind).not.toBe(
        sha(new Uint8Array(flipped.data.buffer)),
      );
      expect(corners(img)).toEqual(Array(4).fill("128,128,128"));
    }
  });
});

describe("marker measurement, on the decoded JPEG", () => {
  it("finds nothing left of a background marker in a clean composite", async () => {
    for (const backdrop of [MILK, VELVET]) {
      const { readings } = await throughTheLab("syn-1p-exit-clear", 0, backdrop);
      expect(readings).toHaveLength(1);
      expect(readings[0]).toMatchObject({ role: "background", verdict: "ok" });
      expect(readings[0]!.value).toBeLessThan(MARKER_LIMITS.residual / 2);
    }
  });

  it("finds a faint leftover (alpha 0.12) of the same marker", async () => {
    for (const backdrop of [MILK, VELVET]) {
      const { readings, result } = await throughTheLab("syn-1p-exit-clear", 0.12, backdrop);
      // The mask's numbers are fine: only the measurement at the marker says something is there.
      expect(result.maskReport.ok).toBe(true);
      expect(readings[0]!.verdict).toBe("left_behind");
      expect(readings[0]!.value).toBeGreaterThan(MARKER_LIMITS.residual);
    }
  });

  it("keeps the held prop, and tells when it is lost", async () => {
    const kept = await throughTheLab("syn-1p-exit-prop", 0, MILK);
    expect(kept.readings[0]).toMatchObject({ role: "prop", verdict: "ok" });
    expect(kept.readings[0]!.value).toBeLessThan(0.1);

    // The same scene with the prop cut out of the alpha: what a model that drops props gives.
    const scene = kept.scene;
    const prop = scene.markers[0]!;
    const cut = new Float32Array(scene.alpha.data);
    for (let y = prop.y; y < prop.y + prop.height; y++)
      cut.fill(0, y * width + prop.x, y * width + prop.x + prop.width);
    const frame = frameOf(scene.source, "legacy");
    const { controller } = controllerWith(
      {
        synthetic: syntheticAdapter(() => ({
          alpha: { width, height, data: cut },
          markers: scene.markers,
        })),
      },
      { backdrops: { "01": plate("legacy", MILK) } },
    );
    controller.addCapture(frame);
    const result = await controller.render({
      captureId: frame.captureId,
      adapterId: "synthetic",
      refine: "raw",
      backdropId: "01",
      format: "webp",
    });
    const reading = readMarker(
      prop,
      await decodeToRgba(result.output.bytes),
      scene.source,
      result.backdrop,
    );
    expect(reading.verdict).toBe("lost");
    expect(reading.value).toBeGreaterThan(0.8);
  });

  it("judges the same shape differently in the background and in the hand", async () => {
    const clean = await throughTheLab("syn-1p-logo-both", 0, MILK);
    expect(clean.readings.map((r) => `${r.id}:${r.verdict}`)).toEqual([
      "logo-bg:ok",
      "logo-prop:ok",
    ]);
    const spoiled = await throughTheLab("syn-1p-logo-both", 0.15, MILK);
    expect(spoiled.readings.map((r) => `${r.id}:${r.verdict}`)).toEqual([
      "logo-bg:left_behind",
      "logo-prop:ok",
    ]);
  });

  it("measures an occluded marker only where no person stands, dim light and low opacity included", async () => {
    const clean = await throughTheLab("syn-2p-tripod-occluded", 0, MILK);
    const spoiled = await throughTheLab("syn-2p-tripod-occluded", 0.12, MILK);
    const tripod = clean.scene.markers.find((m) => m.id === "tripod-bg")!;
    const whole = tripod.width * tripod.height;
    expect(clean.readings[0]!.pixels).toBeLessThan(whole);
    expect(clean.readings.every((r) => r.verdict === "ok")).toBe(true);
    expect(spoiled.readings.every((r) => r.verdict === "left_behind")).toBe(true);

    const dimClean = await throughTheLab("syn-4p-box-dim", 0, VELVET);
    const dimSpoiled = await throughTheLab("syn-4p-box-dim", 0.2, VELVET);
    expect(dimClean.readings.map((r) => r.verdict)).toEqual(["ok", "ok"]);
    expect(dimSpoiled.readings.find((r) => r.id === "box-bg")!.verdict).toBe("left_behind");
    // The faint sign is a weak signal even when it is fully there: the measurement says so.
    expect(dimSpoiled.readings.find((r) => r.id === "exit-faint")!.verdict).toMatch(
      /left_behind|cannot_tell/,
    );
  });

  it("says it cannot tell when the marker and the backdrop are the same colour", () => {
    const m: Marker = {
      id: "ghost",
      kind: "box",
      role: "background",
      x: 10,
      y: 10,
      width: 40,
      height: 40,
      opacity: 1,
    };
    const same = solid(96, 72, [168, 124, 78]);
    expect(readMarker(m, same, same, same).verdict).toBe("cannot_tell");
  });

  it("gives the same verdicts after edge and guided refinement", async () => {
    for (const refine of ["edge", "guided"] as const) {
      expect((await throughTheLab("syn-1p-exit-clear", 0, MILK, refine)).readings[0]!.verdict).toBe(
        "ok",
      );
      expect(
        (await throughTheLab("syn-1p-exit-clear", 0.12, MILK, refine)).readings[0]!.verdict,
      ).toBe("left_behind");
    }
  });

  it("knows which slots still show a marker", () => {
    const scene = buildScene(
      SCENES.find((s) => s.id === "syn-6p-logo-wide")!,
      width,
      height,
    );
    const top = scene.markers.find((m) => m.id === "logo-top")!;
    const side = scene.markers.find((m) => m.id === "tripod-side")!;
    const share = (m: Marker, key: string) => {
      const slot = LAB_SLOTS.find((s) => s.key === key)!;
      return markerShareInRect(m, slotRect(width, height, slot.width, slot.height));
    };
    expect(share(top, "native")).toBe(1);
    // The widest slot loses the top of the picture, the square ones lose its sides.
    expect(share(top, "meme-emoji")).toBe(0);
    expect(share(side, "meme-emoji")).toBeGreaterThan(0.9);
    expect(share(side, "polaroid1")).toBe(0);
    expect(share(top, "polaroid1")).toBe(1);
  });
});
