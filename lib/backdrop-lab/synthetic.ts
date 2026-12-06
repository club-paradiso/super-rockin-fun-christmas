import { stretchTransform } from "./coords";
import type { Marker } from "./fixtures";
import { LabError, type CaptureFrame, type MatteAdapter, type Plane } from "./types";

export interface KnownTruth {
  alpha: Plane;
  markers: readonly Marker[];
}

/**
 * The "model" of the drawn scenes: it answers with the alpha the scene was drawn with. With
 * `residual` it also leaves a faint trace of every background marker, which is the mistake the
 * marker measurement exists to catch: the pair proves that the measurement tells a clean
 * picture from a spoiled one, through the same refinement, composite and JPEG as a real model.
 * It knows nothing about a photograph and refuses one.
 */
export function syntheticAdapter(
  truthOf: (captureId: string) => KnownTruth | undefined,
  residual: number = 0,
): MatteAdapter {
  return {
    modelId: "synthetic",
    cancel: "none",
    init: async () => undefined,
    async segment(frame: CaptureFrame) {
      const truth = truthOf(frame.captureId);
      if (!truth) throw new LabError("unavailable", "no_ground_truth");
      const data = new Float32Array(truth.alpha.data);
      if (residual > 0) {
        for (const m of truth.markers) {
          if (m.role !== "background") continue;
          for (let y = Math.max(0, m.y); y < Math.min(frame.height, m.y + m.height); y++) {
            for (let x = Math.max(0, m.x); x < Math.min(frame.width, m.x + m.width); x++) {
              const p = y * frame.width + x;
              if (data[p]! < residual) data[p] = residual;
            }
          }
        }
      }
      return {
        version: 1,
        modelId: "synthetic",
        outputKind: "ground-truth",
        weightsSha256: "",
        runtime: residual > 0 ? `drawn alpha + ${residual} residual` : "drawn alpha",
        backend: "none",
        inputWidth: frame.width,
        inputHeight: frame.height,
        modelWidth: frame.width,
        modelHeight: frame.height,
        maskCount: 1,
        maskIndex: 0,
        transform: stretchTransform(frame.width, frame.height, frame.width, frame.height, true),
        mask: { width: frame.width, height: frame.height, data },
        timings: { initMs: 0, preprocessMs: 0, inferMs: 0, readbackMs: 0, firstInference: false },
        memory: {},
      };
    },
    dispose: () => undefined,
  };
}
