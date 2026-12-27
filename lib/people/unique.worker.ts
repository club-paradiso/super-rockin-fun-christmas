import { PEOPLE_CONFIG } from "@/config/people";
import { decodeYuNet, shotFaces, type FaceBox, type HeadOutputs } from "./decode";
import { ScanFiles, type ScanRow } from "./captures";
import { prepareReview, ReviewSamples, type Mark, type Reply } from "./review";
import { UniqueCounter, type ScanRequest, type ScanUpdate } from "./unique";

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
  return shotFaces(boxes, image.width, image.height, {
    ...detection,
    max: detection.maxPerShot + 1,
  });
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
async function request(range: ScanRequest, page: { id: string } | { afterId: string }) {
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

type DetectionTotals = { shots: number; appearances: number };

async function photo(
  model: Detector,
  range: ScanRequest,
  row: ScanRow,
  files: ScanFiles,
  counter: UniqueCounter,
  stats: DetectionTotals,
  samples?: ReviewSamples,
) {
  let key = row.key;
  if (!row.id || files.alreadyRead(key)) return files.record(row.day, key, "unavailable");
  let shots: FormDataEntryValue[];
  try {
    const res = await request(range, { id: row.id });
    if (res.status === 404) return files.record(row.day, key, "unavailable");
    if (res.status !== 422 && res.status < 500 && !res.ok) throw new AccessError();
    const verified = res.headers.get("x-census-file");
    if (key && verified && key !== verified) throw new Error("file_changed");
    key ??= verified;
    if (files.alreadyRead(key)) return files.record(row.day, key, "unavailable");
    if (!res.ok) throw new Error("unreadable");
    shots = (await res.formData()).getAll("shot");
    if (!shots.length || shots.some((shot) => typeof shot === "string"))
      throw new Error("no_shots");
  } catch (error) {
    if (error instanceof AccessError) throw error;
    return files.record(row.day, key, "failed");
  }
  let missed = false;
  let blankCut = false;
  for (const [cut, shot] of shots.entries()) {
    const marks: Mark[] = [];
    if (typeof shot === "string") throw new Error("format");
    const vectors: Float32Array[] = [];
    let image: ImageBitmap | undefined;
    try {
      image = await createImageBitmap(shot);
      const boxes = await detect(model, image);
      const limit = PEOPLE_CONFIG.detection.maxPerShot;
      if (boxes.length > limit) missed = true;
      for (const box of boxes.slice(0, limit)) {
        try {
          vectors.push(await descriptor(image, box.points!));
          if (samples) {
            const { x, y, w, h } = box;
            marks.push({ id: row.id, key, cut, x, y, w, h });
          }
        } catch {
          missed = true;
        }
      }
      if (!vectors.length) blankCut = true;
      const copies = counter.addShot(vectors);
      if (samples) copies.forEach((face, i) => samples.mark(face, marks[i]!));
      stats.shots++;
      stats.appearances += vectors.length;
    } catch {
      missed = true;
    } finally {
      image?.close();
      for (const v of vectors) v.fill(0);
    }
  }
  // A readable subset helps estimate attendance, but cannot prove the whole group repeated.
  const found = counter.finishPhoto(
    files.firstDay(key, row.day),
    !missed && !blankCut,
    !missed && !blankCut ? samples?.represent : undefined,
  );
  const state = missed ? (found ? "partial" : "failed") : found ? "read" : "empty";
  files.record(row.day, key, state);
}

// Ask the existing, staff-only route again for the current pair. A missing or
// replaced file is never shown from a cache. No labels or selection data in POST.
async function reviewImage(range: ScanRequest, mark: Mark) {
  const response = await request(range, { id: mark.id });
  if (!response.ok || !mark.key || response.headers.get("x-census-file") !== mark.key) return null;
  const shot = (await response.formData()).getAll("shot")[mark.cut];
  return shot instanceof Blob ? createImageBitmap(shot) : null;
}

function draw(canvas: OffscreenCanvas, image: ImageBitmap, box: Mark, slot: number) {
  const size = PEOPLE_CONFIG.review.previewEdge;
  const ctx = canvas.getContext("2d")!;
  const scale = size / Math.max(image.width, image.height);
  const x = size * slot + (size - image.width * scale) / 2,
    y = (size - image.height * scale) / 2;
  ctx.drawImage(image, x, y, image.width * scale, image.height * scale);
  for (const [color, width] of [
    ["#171717", 9],
    ["#ffe74d", 5],
  ] as const) {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.strokeRect(
      x + box.x * scale - 4,
      y + box.y * scale - 4,
      box.w * scale + 8,
      box.h * scale + 8,
    );
  }
}

function waitForReview(index: number) {
  return new Promise<Reply["answer"] | "expired">((resolve) => {
    const timeout = setTimeout(() => resolve("expired"), PEOPLE_CONFIG.review.idleMs);
    self.onmessage = (event: MessageEvent<Reply>) => {
      if (
        event.data.index !== index ||
        !["same", "different", "skip", "back", "finish"].includes(event.data.answer)
      )
        return;
      clearTimeout(timeout);
      self.onmessage = null;
      resolve(event.data.answer);
    };
  });
}

async function reviewPairs(
  range: ScanRequest,
  canvas: OffscreenCanvas,
  review: ReturnType<typeof prepareReview>,
) {
  const { pairs } = review;
  const size = PEOPLE_CONFIG.review.previewEdge;
  canvas.width = 2 * size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const unavailable = new Set<number>();
  let expired = false;
  for (let i = 0; i < pairs.length;) {
    const pair = pairs[i]!;
    let left: ImageBitmap | null = null,
      right: ImageBitmap | null = null;
    try {
      left = await reviewImage(range, pair.left);
      if (left) right = await reviewImage(range, pair.right);
    } catch (err) {
      if (err instanceof AccessError) {
        left?.close();
        throw err;
      }
    }
    if (!left || !right) {
      left?.close();
      right?.close();
      pair.answer = undefined;
      unavailable.add(i++);
      continue;
    }
    unavailable.delete(i);
    try {
      draw(canvas, left, pair.left, 0);
      draw(canvas, right, pair.right, 1);
    } finally {
      left.close();
      right.close();
    }
    send({
      phase: "review",
      index: i,
      total: pairs.length,
      unavailable: unavailable.size,
      answered: pairs.filter((p) => p.answer === "same" || p.answer === "different").length,
    });
    const answer = await waitForReview(i);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (answer === "expired" || answer === "finish") {
      expired = answer === "expired";
      break;
    }
    if (answer === "back") {
      do {
        i--;
      } while (i > 0 && unavailable.has(i));
      i = Math.max(0, i);
      pairs[i]!.answer = undefined;
    } else {
      pair.answer = answer;
      i++;
    }
  }
  return review.finish(unavailable.size, expired);
}

async function scan(range: ScanRequest & { snapshot?: number }, canvas?: OffscreenCanvas) {
  const samples = canvas ? new ReviewSamples() : undefined;
  const stats = { shots: 0, appearances: 0 };
  const files = new ScanFiles();
  const counter = new UniqueCounter();
  const ids = new Set<string>();
  const rows: ScanRow[] = [];
  let step: "load" | "scan" = "scan";
  try {
    let afterId = "";
    for (;;) {
      const res = await request(range, { afterId });
      if (!res.ok) throw new Error("list");
      const page: { snapshot: number; entries: ScanRow[]; next: string | null } = await res.json();
      if (
        !Number.isSafeInteger(page.snapshot) ||
        (range.snapshot !== undefined && range.snapshot !== page.snapshot)
      )
        throw new Error("snapshot");
      range.snapshot = page.snapshot;
      for (const row of page.entries) {
        if (row.id !== null) {
          if (ids.has(row.id)) throw new Error("duplicate_record");
          ids.add(row.id);
        }
        rows.push(row);
      }
      if (page.next === null) break;
      if (!page.next || page.next <= afterId) throw new Error("cursor");
      afterId = page.next;
    }
    const snapshot = range.snapshot;
    // First occurrence is by KST day, never by the UUID pagination order.
    rows.sort((a, b) => a.day.localeCompare(b.day));
    const progress = (done: number) =>
      send({ phase: "running", snapshot, records: rows.length, done });
    let model: Detector | undefined;
    if (ids.size) {
      progress(0);
      step = "load";
      model = await load();
      step = "scan";
    }
    let done = 0;
    for (const row of rows) {
      if (model) await photo(model, range, row, files, counter, stats, samples);
      else files.record(row.day, row.key, "unavailable");
      progress(++done);
    }
    const { counts, days } = files.totals();
    const review = prepareReview(counter, days, samples);
    const { unique, breakdown, audit } = canvas
      ? await reviewPairs(range, canvas, review)
      : review.finish();
    const census = { ...stats, ...counts, snapshot, attendances: counter.attendances, unique };
    send({ phase: "complete", census, breakdown, audit });
  } catch (err) {
    send({ phase: "error", reason: err instanceof AccessError ? "access" : step });
  } finally {
    counter.clear();
    self.close();
  }
}
self.onmessage = (e: MessageEvent<ScanRequest & { canvas?: OffscreenCanvas }>) => {
  self.onmessage = null;
  const { canvas, ...range } = e.data;
  void scan(range, canvas);
};
