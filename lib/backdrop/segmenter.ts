import { oneAtATime } from "@/lib/vision/one-at-a-time";
import { BACKDROP_CONFIG } from "./config";
import { blurAlpha, confidenceToAlpha, personShare } from "./alpha";
import type { PersonMask, SizedSource } from "./composite";

/** The part of @mediapipe/tasks-vision this module uses. */
interface VisionModule {
  ImageSegmenter: {
    createFromOptions(
      fileset: unknown,
      options: unknown,
    ): Promise<{
      segment(image: unknown): {
        confidenceMasks?: { getAsFloat32Array(): Float32Array; width: number; height: number }[];
        close(): void;
      };
      close(): void;
    }>;
  };
}

export type BackdropErrorCode = "init-failed" | "init-timeout" | "no-mask" | "no-person";

export class BackdropError extends Error {
  constructor(readonly code: BackdropErrorCode) {
    super(code);
  }
}

export interface PersonFinder {
  /** The person mask of one photo. Throws a BackdropError when there is none to trust. */
  find(photo: SizedSource): PersonMask;
  dispose(): void;
}

function within<T>(work: Promise<T>, ms: number, discard: (late: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new BackdropError("init-timeout"));
    }, ms);
    work.then(
      (value) => {
        if (late) return discard(value);
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        if (late) return;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * MediaPipe's Selfie Segmenter (landscape), from the booth's own origin: the same non-SIMD runtime
 * as skin retouch (Safari 15 has no WebAssembly SIMD), and the model in public/backdrops/model.
 * CPU delegate, its own canvas (MediaPipe has failed on iOS without one).
 */
export async function createPersonFinder(config = BACKDROP_CONFIG): Promise<PersonFinder> {
  const load = async () => {
    const vision = (await import("@mediapipe/tasks-vision")) as unknown as VisionModule;
    const fileset = {
      wasmLoaderPath: config.wasmLoaderPath,
      wasmBinaryPath: config.wasmBinaryPath,
    };
    const canvas = document.createElement("canvas");
    return vision.ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: config.modelPath, delegate: "CPU" },
      runningMode: "IMAGE",
      outputCategoryMask: false,
      outputConfidenceMasks: true,
      canvas,
    });
  };
  let segmenter: Awaited<ReturnType<typeof load>>;
  try {
    // One MediaPipe task at a time (lib/vision/one-at-a-time.ts): the time limit starts on its turn.
    segmenter = await oneAtATime(load, (work) =>
      within(work, config.loadTimeoutMs, (late) => late.close()),
    );
  } catch (error) {
    throw error instanceof BackdropError ? error : new BackdropError("init-failed");
  }
  const work = document.createElement("canvas");
  return {
    find(photo) {
      const scale = Math.min(1, config.segmentEdge / Math.max(photo.width, photo.height));
      const width = Math.max(1, Math.round(photo.width * scale));
      const height = Math.max(1, Math.round(photo.height * scale));
      work.width = width;
      work.height = height;
      const ctx = work.getContext("2d");
      if (!ctx) throw new BackdropError("no-mask");
      ctx.drawImage(photo.source, 0, 0, width, height);
      const pixels = ctx.getImageData(0, 0, width, height);
      const result = segmenter.segment(pixels);
      try {
        const masks = result.confidenceMasks ?? [];
        // This model gives ONE confidence mask (person); a build with two gives the person second.
        const mask = masks.length === 1 ? masks[0] : masks.length === 2 ? masks[1] : undefined;
        if (!mask) throw new BackdropError("no-mask");
        const conf = mask.getAsFloat32Array();
        const raw = confidenceToAlpha(conf, config.alpha.low, config.alpha.high);
        // No person: a backdrop would replace the whole photo. Not a portrait; keep it as taken.
        if (personShare(raw) < 0.02) throw new BackdropError("no-person");
        const alpha = blurAlpha(
          raw,
          mask.width,
          mask.height,
          config.featherShare * Math.min(mask.width, mask.height),
        );
        return { alpha, width: mask.width, height: mask.height };
      } finally {
        result.close();
      }
    },
    dispose() {
      segmenter.close();
      work.width = work.height = 0;
    },
  };
}
