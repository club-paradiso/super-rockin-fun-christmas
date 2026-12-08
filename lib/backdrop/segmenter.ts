import { oneAtATime } from "@/lib/vision/one-at-a-time";
import { BACKDROP_CONFIG } from "./config";
import { blurAlpha, confidenceToAlpha, personShare } from "./alpha";
import { guidedRefine, lumaOf } from "./refine";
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
  /**
   * The person mask of one photo. Rejects with a BackdropError when there is none to trust. A
   * photo of a shape whose model is not loaded yet loads it first (the square one, phones only).
   */
  find(photo: SizedSource): Promise<PersonMask>;
  dispose(): void;
}

type Segmenter = {
  segment(image: unknown): {
    confidenceMasks?: { getAsFloat32Array(): Float32Array; width: number; height: number }[];
    close(): void;
  };
  close(): void;
};

/** Which model a photo of this shape goes to (BACKDROP_CONFIG.landscapeFrom). */
export function modelShape(
  width: number,
  height: number,
  config = BACKDROP_CONFIG,
): "landscape" | "square" {
  return width >= height * config.landscapeFrom ? "landscape" : "square";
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
 * MediaPipe's Selfie Segmenter, from the booth's own origin: the same non-SIMD runtime as skin
 * retouch (Safari 15 has no WebAssembly SIMD), and the models in public/backdrops/model. CPU
 * delegate, its own canvas (MediaPipe has failed on iOS without one). The landscape model is
 * loaded at once; the square one when the first upright or square photo comes.
 *
 * One photo: drawn at the working size (`segmentEdge`), its person confidence found, refined onto
 * the photo's own edges (lib/backdrop/refine.ts), turned into alpha with a soft step, feathered.
 */
export async function createPersonFinder(config = BACKDROP_CONFIG): Promise<PersonFinder> {
  const create = (modelPath: string) => async () => {
    const vision = (await import("@mediapipe/tasks-vision")) as unknown as VisionModule;
    const fileset = {
      wasmLoaderPath: config.wasmLoaderPath,
      wasmBinaryPath: config.wasmBinaryPath,
    };
    const canvas = document.createElement("canvas");
    return (await vision.ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: modelPath, delegate: "CPU" },
      runningMode: "IMAGE",
      outputCategoryMask: false,
      outputConfidenceMasks: true,
      canvas,
    })) as Segmenter;
  };
  const load = async (modelPath: string): Promise<Segmenter> => {
    try {
      // One MediaPipe task at a time (lib/vision/one-at-a-time.ts): the time limit starts on its turn.
      return await oneAtATime(create(modelPath), (work) =>
        within(work, config.loadTimeoutMs, (late) => late.close()),
      );
    } catch (error) {
      throw error instanceof BackdropError ? error : new BackdropError("init-failed");
    }
  };
  const models: Partial<Record<"landscape" | "square", Promise<Segmenter>>> = {
    landscape: Promise.resolve(await load(config.modelPath)),
  };
  let disposed = false;
  const modelFor = (shape: "landscape" | "square"): Promise<Segmenter> => {
    let model = models[shape];
    if (!model) {
      model = models[shape] = load(config.squareModelPath);
      // A failed load is tried again on the next photo that needs it.
      model.catch(() => {
        if (models[shape] === model) delete models[shape];
      });
    }
    return model;
  };
  const work = document.createElement("canvas");
  return {
    async find(photo) {
      const segmenter = await modelFor(modelShape(photo.width, photo.height, config));
      if (disposed) throw new BackdropError("no-mask");
      const scale = Math.min(1, config.segmentEdge / Math.max(photo.width, photo.height));
      const width = Math.max(1, Math.round(photo.width * scale));
      const height = Math.max(1, Math.round(photo.height * scale));
      work.width = width;
      work.height = height;
      const ctx = work.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new BackdropError("no-mask");
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(photo.source, 0, 0, width, height);
      const pixels = ctx.getImageData(0, 0, width, height);
      const result = segmenter.segment(pixels);
      try {
        const masks = result.confidenceMasks ?? [];
        // This model gives ONE confidence mask (person); a build with two gives the person second.
        const mask = masks.length === 1 ? masks[0] : masks.length === 2 ? masks[1] : undefined;
        if (!mask) throw new BackdropError("no-mask");
        let conf: ArrayLike<number> = mask.getAsFloat32Array();
        // The guide is the photo at the mask's size (MediaPipe answers at the input's size).
        const guide =
          mask.width === width && mask.height === height
            ? pixels.data
            : (() => {
                work.width = mask.width;
                work.height = mask.height;
                ctx.drawImage(photo.source, 0, 0, mask.width, mask.height);
                return ctx.getImageData(0, 0, mask.width, mask.height).data;
              })();
        conf = guidedRefine(
          conf,
          lumaOf(guide, mask.width * mask.height),
          mask.width,
          mask.height,
          config.refine,
        );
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
      disposed = true;
      for (const model of Object.values(models))
        void model?.then((m) => m.close()).catch(() => undefined);
      work.width = work.height = 0;
    },
  };
}
