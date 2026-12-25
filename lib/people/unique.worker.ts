import { PEOPLE_CONFIG } from "@/config/people";
import { decodeYuNet, shotFaces, type FaceBox, type HeadOutputs } from "./decode";
import { UniqueCounter, type Census, type ScanRange, type ScanUpdate } from "./unique";

// Standalone dedicated worker. No external model host, local storage or per-person output.
declare const importScripts: (...paths: string[]) => void;
declare const ort: typeof import("onnxruntime-web");
declare const faceapi: {
  env: { setEnv(env: object): void };
  tf: {
    setWasmPaths(path: string): void;
    setBackend(name: string): Promise<boolean>;
    browser: { fromPixels(data: ImageData): { dispose(): void } };
  };
  nets: { faceRecognitionNet: { loadFromUri(path: string): Promise<void> } };
  computeFaceDescriptor(tensor: unknown): Promise<Float32Array>;
};

const root = new URL("./", self.location.href).href;
const send = (message: ScanUpdate) => self.postMessage(message);
async function load() {
  importScripts(root + "ort.wasm.min.js", root + "face-api.js");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = root;
  faceapi.env.setEnv({
    Canvas: OffscreenCanvas,
    Image: ImageBitmap,
    Video: class {},
    ImageData,
    fetch: self.fetch.bind(self),
    createCanvasElement: () => new OffscreenCanvas(1, 1),
  });
  faceapi.tf.setWasmPaths(root);
  if (!(await faceapi.tf.setBackend("wasm"))) throw new Error("runtime");
  await faceapi.nets.faceRecognitionNet.loadFromUri(root);
  return ort.InferenceSession.create(root + "face_detection_yunet_2023mar.onnx", {
    executionProviders: ["wasm"],
  });
}

type Detector = Awaited<ReturnType<typeof load>>;

/** Same two YuNet scales and suppression as the existing headcount. The worker alone
 * uses the extra five points for aligning the face before comparison. */
async function detect(model: Detector, image: ImageBitmap) {
  const { inputSize: size, strides } = PEOPLE_CONFIG.model;
  const { detection } = PEOPLE_CONFIG;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const boxes: FaceBox[] = [];
  for (const scale of [1, ...detection.extraScales]) {
    const k = (size * scale) / Math.max(image.width, image.height);
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, size, size);
    ctx.drawImage(image, 0, 0, image.width * k, image.height * k);
    const pixels = ctx.getImageData(0, 0, size, size).data;
    const plane = size * size;
    const tensor = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      tensor[i] = pixels[i * 4 + 2]!;
      tensor[plane + i] = pixels[i * 4 + 1]!;
      tensor[2 * plane + i] = pixels[i * 4]!;
    }
    const out = await model.run({
      [model.inputNames[0]!]: new ort.Tensor("float32", tensor, [1, 3, size, size]),
    });
    const heads = new Map<number, HeadOutputs>();
    for (const stride of strides) {
      const head = (key: string) => out[key + "_" + stride]!.data as Float32Array;
      heads.set(stride, {
        cls: head("cls"),
        obj: head("obj"),
        bbox: head("bbox"),
        kps: head("kps"),
      });
    }
    for (const b of decodeYuNet(heads, size, size, detection.minScore))
      boxes.push({
        score: b.score,
        x: b.x / k,
        y: b.y / k,
        w: b.w / k,
        h: b.h / k,
        points: b.points!.map((n) => n / k),
      });
  }
  return shotFaces(boxes, image.width, image.height, { ...detection, max: detection.maxPerShot });
}

async function descriptor(image: ImageBitmap, points: number[]) {
  // Place the eyes horizontally. Match the descriptor network's dlib-style crop:
  // eye-to-mouth distance ≈ 45% of its side, mean of eyes and mouth at (50%, 43%).
  const [x, y, u, v, , , a, b, c, d] = points as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const mx = (a + c) / 2,
    my = (b + d) / 2;
  const side = (Math.hypot(x - mx, y - my) + Math.hypot(u - mx, v - my)) / 0.9;
  if (!Number.isFinite(side) || side < 8) throw new Error("alignment");
  const ctx = new OffscreenCanvas(150, 150).getContext("2d")!;
  ctx.translate(75, 64.5);
  ctx.scale(150 / side, 150 / side);
  ctx.rotate(-Math.atan2(v - y, u - x));
  ctx.drawImage(image, -(x + u + mx) / 3, -(y + v + my) / 3);
  const tensor = faceapi.tf.browser.fromPixels(ctx.getImageData(0, 0, 150, 150));
  try {
    return await faceapi.computeFaceDescriptor(tensor);
  } finally {
    tensor.dispose();
  }
}

class AccessError extends Error {}
async function request(range: ScanRange, page: { id: string } | { afterId: string }) {
  for (let i = 0; ; i++) {
    // A brief network fault in a long scan must not discard every earlier
    // photo. Retries happen before any match state for this photo is changed.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    let res: Response;
    try {
      res = await fetch("/api/admin/analytics/unique", {
        signal: controller.signal,
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...range, ...page }),
      });
    } catch (err) {
      if (i >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
      continue;
    } finally {
      clearTimeout(timeout);
    }
    if (res.status === 401 || res.status === 403) throw new AccessError();
    if (res.status === 429 && i < 2) {
      await new Promise((r) => setTimeout(r, 30000));
      continue;
    }
    if (res.status >= 500 && i < 2) {
      await new Promise((r) => setTimeout(r, 1200));
      continue;
    }
    return res;
  }
}

async function photo(
  model: Detector,
  range: ScanRange,
  id: string,
  counter: UniqueCounter,
  stats: Census,
) {
  const res = await request(range, { id });
  if (res.status === 404) {
    // Deleted or expired between listing and reading. Still a capture.
    stats.total--;
    stats.unavailable++;
    return;
  }
  if (res.status === 422 || res.status >= 500) {
    stats.failed++;
    return;
  }
  if (!res.ok) throw new Error("failed");
  const shots = (await res.formData()).getAll("shot");
  if (!shots.length) throw new Error("no_shots");
  let missed = false;

  for (const shot of shots) {
    if (typeof shot === "string") throw new Error("format");
    const vectors: Float32Array[] = [];
    let image: ImageBitmap | undefined;
    try {
      image = await createImageBitmap(shot);
      for (const box of await detect(model, image)) {
        try {
          vectors.push(await descriptor(image, box.points!));
        } catch {
          // Keep readable people from this same shot. Mark the photo incomplete.
          missed = true;
        }
      }
      counter.addShot(vectors);
      stats.shots++;
      stats.appearances += vectors.length;
    } catch {
      missed = true;
    } finally {
      image?.close();
      for (const v of vectors) v.fill(0);
    }
  }
  const found = counter.finishPhoto();
  if (missed) {
    stats.failed++;
    if (found > 0) stats.partial++;
  } else {
    stats.checked++;
    if (!found) stats.empty++;
  }
}

async function scan(range: ScanRange & { snapshot?: number }) {
  const stats: Census = {
    snapshot: 0,
    total: 0,
    attendances: 0,
    partial: 0,
    unavailable: 0,
    checked: 0,
    failed: 0,
    empty: 0,
    shots: 0,
    appearances: 0,
    unique: 0,
    captures: 0,
  };
  const counter = new UniqueCounter();
  const ids = new Set<string>();
  let step: "load" | "scan" = "scan";
  try {
    let afterId = "";
    for (;;) {
      const res = await request(range, { afterId });
      if (!res.ok) throw new Error("list");
      const page: { snapshot: number; ids: string[]; unavailable: number; next: string | null } =
        await res.json();
      if (range.snapshot !== undefined && range.snapshot !== page.snapshot)
        throw new Error("snapshot");
      range.snapshot = page.snapshot;
      stats.snapshot = page.snapshot;
      for (const id of page.ids) {
        if (ids.has(id)) throw new Error("duplicate_record");
        ids.add(id);
      }
      stats.unavailable += page.unavailable;
      if (!page.next) break;
      if (page.next <= afterId) throw new Error("cursor");
      afterId = page.next;
    }
    stats.total = ids.size;
    if (ids.size) {
      send({ phase: "running", census: stats });
      step = "load";
      const model = await load();
      step = "scan";
      for (const id of ids) {
        await photo(model, range, id, counter, stats);
        stats.attendances = counter.attendances;
        send({ phase: "running", census: stats });
      }
    }
    Object.assign(stats, counter.resolve());
    send({ phase: "complete", census: stats });
  } catch (err) {
    send({ phase: "error", reason: err instanceof AccessError ? "access" : step });
  } finally {
    counter.clear();
    self.close();
  }
}
self.onmessage = (e: MessageEvent<ScanRange>) => {
  self.onmessage = null;
  void scan(e.data);
};
