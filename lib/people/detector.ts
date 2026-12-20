import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { PEOPLE_CONFIG } from "@/config/people";
import { countFaces, decodeYuNet, type FaceBox, type HeadOutputs } from "./decode";

/**
 * The server's face counter (D150): YuNet through onnxruntime-web (WebAssembly, one thread, no
 * native binary, nothing sent anywhere). It answers one question per shot, "how many faces",
 * and keeps nothing: the pixels and the boxes are dropped when the call returns.
 */
export interface FaceCounter {
  /** Faces in one shot (a JPEG or PNG the server prepared itself). Throws when it cannot look. */
  countShot(image: Uint8Array): Promise<number>;
  /** Loads the model before any photo's time starts (a cold load is not a photo's fault). */
  ready?(): Promise<void>;
}

export class PeopleModelError extends Error {
  constructor(readonly code: "model_missing" | "model_hash" | "model_load") {
    super(code);
  }
}

type Ort = typeof import("onnxruntime-web");
type Session = Awaited<ReturnType<Ort["InferenceSession"]["create"]>>;

async function loadSession(): Promise<{ ort: Ort; session: Session }> {
  const file = path.resolve(/* turbopackIgnore: true */ process.cwd(), PEOPLE_CONFIG.model.path);
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    throw new PeopleModelError("model_missing");
  }
  if (createHash("sha256").update(bytes).digest("hex") !== PEOPLE_CONFIG.model.sha256)
    throw new PeopleModelError("model_hash");
  try {
    const ort = await import("onnxruntime-web");
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const session = await ort.InferenceSession.create(new Uint8Array(bytes), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    return { ort, session };
  } catch {
    throw new PeopleModelError("model_load");
  }
}

/** Letterbox `image` (long edge `fit`) into the model's square input, top left, black around. */
async function toInput(image: Uint8Array, fit: number) {
  const size = PEOPLE_CONFIG.model.inputSize;
  const meta = await sharp(image).metadata();
  const w0 = meta.width ?? 0;
  const h0 = meta.height ?? 0;
  if (!w0 || !h0) throw new Error("no_size");
  const k = Math.min(fit / w0, fit / h0);
  const w = Math.max(1, Math.round(w0 * k));
  const h = Math.max(1, Math.round(h0 * k));
  const { data } = await sharp(image)
    .resize(w, h, { fit: "fill" })
    .removeAlpha()
    .extend({ right: size - w, bottom: size - h, background: "#000000" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  // NCHW, BGR, 0–255 (YuNet's own convention: no normalisation).
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    tensor[i] = data[i * 3 + 2]!;
    tensor[plane + i] = data[i * 3 + 1]!;
    tensor[2 * plane + i] = data[i * 3]!;
  }
  return { tensor, scale: w / w0, width: w0, height: h0 };
}

export class YuNetCounter implements FaceCounter {
  private loading: Promise<{ ort: Ort; session: Session }> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  private model() {
    this.loading ??= loadSession();
    // A failed load is tried again next time (a file restored, a transient error).
    this.loading.catch(() => (this.loading = null));
    return this.loading;
  }

  async ready(): Promise<void> {
    await this.model();
  }

  countShot(image: Uint8Array): Promise<number> {
    // One at a time: the WebAssembly heap is shared, and this is background work anyway.
    const run = this.queue.then(() => this.count(image));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async count(image: Uint8Array): Promise<number> {
    const { ort, session } = await this.model();
    const size = PEOPLE_CONFIG.model.inputSize;
    const d = PEOPLE_CONFIG.detection;
    const boxes: FaceBox[] = [];
    let width = 0;
    let height = 0;
    for (const s of [1, ...d.extraScales]) {
      const input = await toInput(image, size * s);
      width = input.width;
      height = input.height;
      const out = await session.run({
        [session.inputNames[0]!]: new ort.Tensor("float32", input.tensor, [1, 3, size, size]),
      });
      const heads = new Map<number, HeadOutputs>();
      for (const stride of PEOPLE_CONFIG.model.strides) {
        const cls = out[`cls_${stride}`]?.data;
        const obj = out[`obj_${stride}`]?.data;
        const bbox = out[`bbox_${stride}`]?.data;
        if (!cls || !obj || !bbox) throw new PeopleModelError("model_load");
        heads.set(stride, {
          cls: cls as Float32Array,
          obj: obj as Float32Array,
          bbox: bbox as Float32Array,
        });
      }
      for (const b of decodeYuNet(heads, size, size, d.minScore))
        boxes.push({
          score: b.score,
          x: b.x / input.scale,
          y: b.y / input.scale,
          w: b.w / input.scale,
          h: b.h / input.scale,
        });
    }
    return countFaces(boxes, width, height, {
      nmsIou: d.nmsIou,
      minFaceShare: d.minFaceShare,
      max: d.maxPerShot,
    });
  }
}
