import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { PROFILES, type BackdropFormat, type ProfileId } from "@/lib/backdrop-lab/config";
import { stretchTransform } from "@/lib/backdrop-lab/coords";
import { LabController, type LabDeps } from "@/lib/backdrop-lab/session";
import type {
  BackdropPlate,
  CaptureFrame,
  MatteAdapter,
  MatteEnvelope,
  Rgba,
} from "@/lib/backdrop-lab/types";

/** Helpers for the backdrop lab's tests. Every picture here is drawn; none is a photograph. */

export const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function solid(width: number, height: number, rgb: readonly [number, number, number]): Rgba {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

/** A picture no symmetry of the square maps onto itself: four different corners. */
export function cornerChart(width: number, height: number): Rgba {
  const img = solid(width, height, [128, 128, 128]);
  const paint = (x0: number, y0: number, rgb: readonly [number, number, number]) => {
    for (let y = y0; y < y0 + height / 4; y++) {
      for (let x = x0; x < x0 + width / 4; x++) {
        const i = (y * width + x) * 4;
        img.data[i] = rgb[0];
        img.data[i + 1] = rgb[1];
        img.data[i + 2] = rgb[2];
      }
    }
  };
  paint(0, 0, [255, 0, 0]);
  paint(width - width / 4, 0, [0, 255, 0]);
  paint(0, height - height / 4, [0, 0, 255]);
  paint(width - width / 4, height - height / 4, [255, 255, 0]);
  return img;
}

export const pixel = (img: Rgba, x: number, y: number) => {
  const i = (y * img.width + x) * 4;
  return [img.data[i]!, img.data[i + 1]!, img.data[i + 2]!] as const;
};

/** Which colour sits in each corner: TL, TR, BL, BR. */
export const corners = (img: Rgba) =>
  [
    pixel(img, 1, 1),
    pixel(img, img.width - 2, 1),
    pixel(img, 1, img.height - 2),
    pixel(img, img.width - 2, img.height - 2),
  ].map((c) => c.join(","));

export async function encodeJpeg(image: Rgba, quality = 0.92): Promise<Uint8Array> {
  const buffer = await sharp(
    Buffer.from(image.data.buffer, image.data.byteOffset, image.data.length),
    {
      raw: { width: image.width, height: image.height, channels: 4 },
    },
  )
    .removeAlpha()
    .jpeg({ quality: Math.round(quality * 100) })
    .toBuffer();
  return new Uint8Array(buffer);
}

export async function decodeToRgba(bytes: Uint8Array): Promise<Rgba> {
  const { data, info } = await sharp(Buffer.from(bytes))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
}

export function frameOf(image: Rgba, profile: ProfileId, sourceId = "drawn"): CaptureFrame {
  return {
    ...image,
    captureId: `capture_${randomUUID()}`,
    sourceId,
    sourceSha256: sha(new Uint8Array(image.data.buffer)),
    orientation: 1,
    orientedBy: "none",
    mirrored: false,
    fit: "cover",
    profile,
  };
}

export function plate(
  profile: ProfileId,
  rgb: readonly [number, number, number],
  id = "01",
): BackdropPlate {
  const p = PROFILES[profile];
  return {
    ...solid(p.width, p.height, rgb),
    backdropId: id,
    assetSha256: sha(new Uint8Array(rgb)) + id,
    profile,
    format: "webp",
    fallback: false,
    releaseStatus: "RELEASE PENDING",
  };
}

export interface Gate<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}
export function gate<T>(): Gate<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

export function envelopeFor(frame: CaptureFrame, data: Float32Array): MatteEnvelope {
  return {
    version: 1,
    modelId: "synthetic",
    outputKind: "ground-truth",
    weightsSha256: "",
    runtime: "test",
    backend: "test",
    inputWidth: frame.width,
    inputHeight: frame.height,
    modelWidth: frame.width,
    modelHeight: frame.height,
    maskCount: 1,
    maskIndex: 0,
    transform: stretchTransform(frame.width, frame.height, frame.width, frame.height, true),
    mask: { width: frame.width, height: frame.height, data },
    timings: { initMs: 1, preprocessMs: 1, inferMs: 1, readbackMs: 1, firstInference: false },
    memory: {},
  };
}

/** The left half of the picture is "person". */
export function halfMask(frame: CaptureFrame): Float32Array {
  const data = new Float32Array(frame.width * frame.height);
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width / 2; x++) data[y * frame.width + x] = 1;
  }
  return data;
}

/**
 * An adapter the test holds the strings of: each `segment` call waits until the test lets it
 * go, so "A answers after B started" is a line of test code, not a race.
 */
export function heldAdapter(cancel: MatteAdapter["cancel"] = "none") {
  const calls: { frame: CaptureFrame; gate: Gate<MatteEnvelope>; signal?: AbortSignal }[] = [];
  let running = 0;
  let peak = 0;
  const adapter: MatteAdapter = {
    modelId: "synthetic",
    cancel,
    init: async () => undefined,
    segment(frame, signal) {
      const g = gate<MatteEnvelope>();
      calls.push({ frame, gate: g, signal });
      running += 1;
      peak = Math.max(peak, running);
      const done = () => (running -= 1);
      g.promise.then(done, done);
      if (cancel === "abortable") {
        signal?.addEventListener("abort", () =>
          g.reject(new DOMException("aborted", "AbortError")),
        );
      }
      return g.promise;
    },
    dispose: () => undefined,
  };
  return {
    adapter,
    calls,
    peak: () => peak,
    /** Lets call `index` answer with the half mask of its own frame. */
    answer(index: number) {
      const call = calls[index]!;
      call.gate.resolve(envelopeFor(call.frame, halfMask(call.frame)));
    },
  };
}

export const tick = async (times = 12) => {
  for (let i = 0; i < times; i++) await new Promise((r) => setTimeout(r, 0));
};

export function controllerWith(
  adapters: LabDeps["adapters"],
  options: {
    backdrops?: Record<string, BackdropPlate>;
    limits?: LabDeps["limits"];
    encode?: LabDeps["encodeJpeg"];
    clock?: { now: number };
  } = {},
) {
  const clock = options.clock ?? { now: 1_000_000 };
  const loads: string[] = [];
  const controller = new LabController({
    adapters,
    async loadBackdrop(id: string, profile: ProfileId, format: BackdropFormat) {
      loads.push(`${id}/${profile}/${format}`);
      const found = options.backdrops?.[id];
      if (found) return found;
      const tint = Number.parseInt(id, 10) * 9;
      return plate(profile, [200 - tint, 180, 60 + tint], id);
    },
    encodeJpeg: options.encode ?? encodeJpeg,
    sha256: async (bytes) => sha(bytes),
    now: () => performance.now(),
    wallClock: () => clock.now,
    newId: (prefix) => `${prefix}_${randomUUID()}`,
    pause: () => new Promise((r) => setTimeout(r, 0)),
    limits: options.limits,
  });
  return { controller, loads, clock };
}
