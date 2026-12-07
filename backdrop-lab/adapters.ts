import { MEDIAPIPE_NOSIMD, MEDIAPIPE_VERSION, MODELS } from "@/lib/backdrop-lab/config";
import { stretchTransform } from "@/lib/backdrop-lab/coords";
import { sha256Hex } from "@/lib/backdrop-lab/sha";
import {
  LabError,
  type CaptureFrame,
  type MatteAdapter,
  type MatteEnvelope,
} from "@/lib/backdrop-lab/types";
import { jsHeapUsed } from "./browser";

/**
 * The two candidates behind one interface. What they share is the capture and its coordinates;
 * each keeps its own resizing, normalisation and tensor layout to itself.
 */

interface VisionMask {
  width: number;
  height: number;
  getAsFloat32Array(): Float32Array;
}
interface VisionSegmenter {
  segment(image: ImageData): { confidenceMasks?: VisionMask[]; close(): void };
  close(): void;
}
interface VisionModule {
  ImageSegmenter: {
    createFromOptions(
      fileset: { wasmLoaderPath: string; wasmBinaryPath: string },
      options: unknown,
    ): Promise<VisionSegmenter>;
  };
}

export type MediaPipeRuntime = "nosimd" | "simd";

/**
 * MediaPipe Image Segmenter with SelfieSegmenter Landscape, on the page's own thread (the
 * `segment` call blocks; no Worker and no OffscreenCanvas are used). The non-SIMD runtime is the
 * booth's own copy; the SIMD one comes from the lab host and is a desktop comparison only.
 */
export function mediaPipeAdapter(
  host: () => string | null,
  runtime: () => MediaPipeRuntime,
): MatteAdapter & { describe(): string } {
  let segmenter: VisionSegmenter | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let loaded: MediaPipeRuntime | null = null;
  let initMs = 0;
  let inferences = 0;

  const dispose = () => {
    try {
      segmenter?.close();
    } catch {
      // A segmenter that will not close is dropped all the same.
    }
    segmenter = null;
    loaded = null;
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas = null;
    }
  };

  return {
    modelId: "selfie",
    cancel: "none",
    describe: () =>
      `tasks-vision ${MEDIAPIPE_VERSION} · wasm ${loaded ?? runtime()} · CPU delegate · main thread`,
    async init() {
      const want = runtime();
      if (segmenter && loaded === want) return;
      dispose();
      const base = host();
      if (!base) throw new LabError("unavailable", "no_host");
      const start = performance.now();
      const response = await fetch(`${base}/${MODELS.selfie.hostPath}`, {
        cache: "no-store",
      }).catch(() => null);
      if (!response?.ok) throw new LabError("unavailable", "weights_missing");
      const weights = new Uint8Array(await response.arrayBuffer());
      if ((await sha256Hex(weights)) !== MODELS.selfie.weightsSha256)
        throw new LabError("unavailable", "weights_sha");
      const fileset =
        want === "nosimd"
          ? MEDIAPIPE_NOSIMD
          : {
              wasmLoaderPath: `${base}/runtime/mediapipe/vision_wasm_internal.js`,
              wasmBinaryPath: `${base}/runtime/mediapipe/vision_wasm_internal.wasm`,
            };
      const vision = (await import("@mediapipe/tasks-vision")) as unknown as VisionModule;
      // MediaPipe wants a WebGL canvas of its own even with the CPU delegate (iOS has failed without).
      canvas = document.createElement("canvas");
      try {
        segmenter = await vision.ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: weights, delegate: "CPU" },
          runningMode: "IMAGE",
          outputCategoryMask: false,
          outputConfidenceMasks: true,
          canvas,
        });
      } catch {
        dispose();
        throw new LabError("init", "runtime");
      }
      loaded = want;
      initMs = performance.now() - start;
      inferences = 0;
    },
    async segment(frame: CaptureFrame): Promise<MatteEnvelope> {
      if (!segmenter) throw new LabError("init", "not_ready");
      const t0 = performance.now();
      const image = new ImageData(new Uint8ClampedArray(frame.data), frame.width, frame.height);
      const t1 = performance.now();
      const result = segmenter.segment(image);
      const t2 = performance.now();
      try {
        const masks = result.confidenceMasks ?? [];
        // This export gives ONE confidence mask (person). Should a build give two (background,
        // person), the second is the person; anything else is not a contract the lab knows.
        const index = masks.length === 1 ? 0 : masks.length === 2 ? 1 : -1;
        const mask = masks[index];
        if (!mask) throw new LabError("quality", `mask_count_${masks.length}`);
        const data = new Float32Array(mask.getAsFloat32Array());
        const t3 = performance.now();
        const first = inferences === 0;
        inferences += 1;
        const heap = jsHeapUsed();
        return {
          version: 1,
          modelId: "selfie",
          outputKind: "person-confidence",
          weightsSha256: MODELS.selfie.weightsSha256,
          runtime: `@mediapipe/tasks-vision ${MEDIAPIPE_VERSION}`,
          backend: `wasm-${loaded}-cpu-main-thread`,
          inputWidth: frame.width,
          inputHeight: frame.height,
          modelWidth: MODELS.selfie.inputWidth,
          modelHeight: MODELS.selfie.inputHeight,
          maskCount: masks.length,
          maskIndex: index,
          // The runtime resizes the capture to 256×144 itself and answers at the capture's size.
          transform: stretchTransform(
            frame.width,
            frame.height,
            MODELS.selfie.inputWidth,
            MODELS.selfie.inputHeight,
            mask.width === frame.width && mask.height === frame.height,
          ),
          mask: { width: mask.width, height: mask.height, data },
          timings: {
            initMs: first ? initMs : 0,
            preprocessMs: t1 - t0,
            inferMs: t2 - t1,
            readbackMs: t3 - t2,
            firstInference: first,
          },
          memory: heap === null ? {} : { pageJsHeapUsedBytes: heap },
        };
      } finally {
        result.close();
      }
    },
    dispose,
  };
}

/**
 * MODNet on the lab host: the capture's pixels go to this machine's loopback address, the
 * host resizes and normalises them as the research did, runs the model on the CPU and answers
 * with the matte at the model's own 672×512. Without a host the adapter says so and does
 * nothing else.
 */
export function modnetHostAdapter(
  host: () => string | null,
): MatteAdapter & { describe(): string } {
  let runtime = "";
  let threads: number | undefined;
  let abort: AbortController | null = null;
  const number = (response: Response, name: string) => Number(response.headers.get(name) ?? "NaN");
  return {
    modelId: "modnet",
    // The host finishes an inference it has started; the lab waits for it rather than pretend.
    cancel: "none",
    describe: () =>
      `${runtime || "onnxruntime-node"} · CPU · ${threads ?? "?"} thread(s) · lab host`,
    async init() {
      const base = host();
      if (!base) throw new LabError("unavailable", "no_host");
      const health = await fetch(`${base}/health`, { cache: "no-store" }).catch(() => null);
      if (!health?.ok) throw new LabError("unavailable", "host_unreachable");
      const state = (await health.json()) as {
        modnet?: { state?: string; reason?: string; weightsSha256?: string };
      };
      if (state.modnet?.state === "unavailable")
        throw new LabError("unavailable", state.modnet.reason || "modnet");
      if (state.modnet?.weightsSha256 !== MODELS.modnet.weightsSha256)
        throw new LabError("unavailable", "weights_sha");
      const init = await fetch(`${base}/modnet/init`, { method: "POST", cache: "no-store" }).catch(
        () => null,
      );
      if (!init?.ok) throw new LabError("init", "host");
      const info = (await init.json()) as { runtime?: string; threads?: number };
      runtime = String(info.runtime ?? "");
      threads = info.threads ?? 1;
    },
    async segment(frame: CaptureFrame): Promise<MatteEnvelope> {
      const base = host();
      if (!base) throw new LabError("unavailable", "no_host");
      abort = new AbortController();
      const t0 = performance.now();
      let response: Response;
      try {
        response = await fetch(`${base}/modnet/segment`, {
          method: "POST",
          cache: "no-store",
          signal: abort.signal,
          headers: {
            "content-type": "application/octet-stream",
            "x-lab-width": String(frame.width),
            "x-lab-height": String(frame.height),
          },
          body: new Uint8Array(frame.data).buffer,
        });
      } catch {
        throw new LabError("infer", "host_request");
      }
      if (!response.ok) throw new LabError("infer", `host_${response.status}`);
      const buffer = await response.arrayBuffer();
      const t1 = performance.now();
      const modelWidth = number(response, "x-lab-model-width");
      const modelHeight = number(response, "x-lab-model-height");
      if (modelWidth !== MODELS.modnet.inputWidth || modelHeight !== MODELS.modnet.inputHeight) {
        throw new LabError("quality", "model_size");
      }
      if (buffer.byteLength !== modelWidth * modelHeight * 4)
        throw new LabError("quality", "mask_shape");
      const inferMs = number(response, "x-lab-infer-ms");
      const preprocessMs = number(response, "x-lab-preprocess-ms");
      runtime = response.headers.get("x-lab-runtime") ?? runtime;
      threads = number(response, "x-lab-threads") || threads || 1;
      return {
        version: 1,
        modelId: "modnet",
        outputKind: "matte-estimate",
        weightsSha256: response.headers.get("x-lab-weights-sha256") ?? "",
        runtime,
        backend: `native-cpu-${threads}-thread-lab-host`,
        inputWidth: frame.width,
        inputHeight: frame.height,
        modelWidth,
        modelHeight,
        maskCount: 1,
        maskIndex: 0,
        transform: stretchTransform(frame.width, frame.height, modelWidth, modelHeight, false),
        mask: { width: modelWidth, height: modelHeight, data: new Float32Array(buffer) },
        timings: {
          initMs: number(response, "x-lab-init-ms") || 0,
          preprocessMs,
          inferMs,
          // What the trip cost on top of the host's own work: sending pixels, receiving the matte.
          readbackMs: Math.max(0, t1 - t0 - inferMs - preprocessMs),
          firstInference: response.headers.get("x-lab-first") === "1",
        },
        memory: {
          hostRssBytes: number(response, "x-lab-rss-bytes"),
          hostPeakRssBytes: number(response, "x-lab-peak-rss-bytes"),
        },
      };
    },
    dispose() {
      abort?.abort();
      abort = null;
    },
  };
}
