import { RUN_LIMITS } from "@/lib/backdrop-lab/config";
import { orientRgba, orientedSize } from "@/lib/backdrop-lab/coords";
import { readImageHeader, type ImageHeader } from "@/lib/backdrop-lab/signature";
import { LabError, type Rgba } from "@/lib/backdrop-lab/types";

/**
 * Everything of the lab that needs a real browser: decoding a file, encoding a JPEG, asking
 * what this engine can do. Canvases made here are working surfaces: each is emptied (its
 * backing store given back) before the function that made it returns.
 */

/** A 2×1 JPEG stored with EXIF orientation 6: an engine that turns pictures upright shows it 1×2. */
const EXIF_PROBE =
  "data:image/jpeg;base64,/9j/4QC8RXhpZgAASUkqAAgAAAAGABIBAwABAAAABgAAABoBBQABAAAAVgAAABsBBQABAAAAXgAAACgBAwABAAAAAgAAABMCAwABAAAAAQAAAGmHBAABAAAAZgAAAAAAAAA4YwAA6AMAADhjAADoAwAABgAAkAcABAAAADAyMTABkQcABAAAAAECAwAAoAcABAAAADAxMDABoAMAAQAAAP//AAACoAQAAQAAAAIAAAADoAQAAQAAAAEAAAAAAAAA/+IB8ElDQ19QUk9GSUxFAAEBAAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5keem/Vlo+AbaDI4VVRvdPqgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDD8AAAXd///zJgAAB5AAAP2S///7of///aIAAAPcAADAcVhZWiAAAAAAAABvoAAAOPIAAAOPWFlaIAAAAAAAAGKWAAC3iQAAGNpYWVogAAAAAAAAJKAAAA+FAAC2xHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb/9sAQwAQCwwODAoQDg0OEhEQExgoGhgWFhgxIyUdKDozPTw5Mzg3QEhcTkBEV0U3OFBtUVdfYmdoZz5NcXlwZHhcZWdj/9sAQwEREhIYFRgvGhovY0I4QmNjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj/8AAEQgAAQACAwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAD/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/EABQBAQAAAAAAAAAAAAAAAAAAAAD/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCgAP/Z";

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new LabError("decode", "image"));
    img.src = url;
  });
}

let exifByBrowser: Promise<boolean> | null = null;
/** Whether this engine applies EXIF orientation when it decodes an <img>. Asked once. */
export function browserAppliesExif(): Promise<boolean> {
  exifByBrowser ??= loadImage(EXIF_PROBE).then(
    (img) => img.naturalWidth === 1 && img.naturalHeight === 2,
    () => false,
  );
  return exifByBrowser;
}

const release = (canvas: HTMLCanvasElement) => {
  canvas.width = 0;
  canvas.height = 0;
};

export interface Decoded {
  image: Rgba;
  header: ImageHeader;
  orientedBy: "browser" | "lab" | "none";
}

/**
 * A JPEG, PNG or WebP as upright pixels. The type and size come from the file's own bytes; the
 * EXIF orientation is applied exactly once, by the browser if it does that, else here.
 */
export async function decodeBytes(
  bytes: Uint8Array,
  options: { forceFail?: boolean } = {},
): Promise<Decoded> {
  const header = readImageHeader(bytes);
  if (!header) throw new LabError("decode", "signature");
  if (bytes.byteLength > RUN_LIMITS.importMaxBytes) throw new LabError("decode", "too_large");
  if (header.width > RUN_LIMITS.importMaxSide || header.height > RUN_LIMITS.importMaxSide) {
    throw new LabError("decode", "too_wide");
  }
  if (options.forceFail) throw new LabError("decode", "forced");
  const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: header.mime }));
  let img: HTMLImageElement;
  try {
    img = await loadImage(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  const canvas = document.createElement("canvas");
  try {
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new LabError("decode", "canvas");
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let image: Rgba = { width: data.width, height: data.height, data: data.data };
    const upright = orientedSize(header.width, header.height, header.orientation);
    let orientedBy: Decoded["orientedBy"] = "none";
    if (header.orientation !== 1) {
      if (await browserAppliesExif()) orientedBy = "browser";
      else {
        image = orientRgba(image, header.orientation);
        orientedBy = "lab";
      }
    }
    // Whoever turned it, the result must be the upright size the header promises.
    if (image.width !== upright.width || image.height !== upright.height) {
      throw new LabError("decode", "orientation");
    }
    return { image, header, orientedBy };
  } finally {
    release(canvas);
    img.src = "";
  }
}

/** A picture as JPEG bytes, through this engine's own encoder. */
export async function encodeJpeg(image: Rgba, quality: number): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new LabError("encode", "canvas");
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
      0,
      0,
    );
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (!blob || blob.type !== "image/jpeg") throw new LabError("encode", "blob");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    release(canvas);
  }
}

/** Enlarges or reduces with the engine's smooth scaling (only the JPEG stand-in on Standard needs it). */
export function scaleSmooth(image: Rgba, width: number, height: number): Rgba {
  const from = document.createElement("canvas");
  const to = document.createElement("canvas");
  try {
    from.width = image.width;
    from.height = image.height;
    from
      .getContext("2d")!
      .putImageData(
        new ImageData(new Uint8ClampedArray(image.data), image.width, image.height),
        0,
        0,
      );
    to.width = width;
    to.height = height;
    const ctx = to.getContext("2d")!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(from, 0, 0, width, height);
    return { width, height, data: ctx.getImageData(0, 0, width, height).data };
  } finally {
    release(from);
    release(to);
  }
}

async function canDecode(dataUrl: string): Promise<boolean> {
  try {
    const img = await loadImage(dataUrl);
    return img.naturalWidth > 0;
  } catch {
    return false;
  }
}

/**
 * What this engine offers. "The API exists" and "the lab's adapters use it" are different
 * things and are reported as different rows (docs/BACKDROP_LAB.md, 「Worker」).
 */
export async function probeCapabilities(): Promise<
  Record<string, string | number | boolean | null>
> {
  const gl = document.createElement("canvas");
  const context = gl.getContext("webgl");
  const debug = context?.getExtension("WEBGL_debug_renderer_info");
  const renderer =
    context && debug ? String(context.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : null;
  const webgl2 = !!document.createElement("canvas").getContext("webgl2");
  context?.getExtension("WEBGL_lose_context")?.loseContext();
  release(gl);
  let simd = false;
  try {
    // The smallest module that uses a v128 instruction: it validates only where SIMD exists.
    simd = WebAssembly.validate(
      new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0,
        253, 15, 253, 98, 11,
      ]),
    );
  } catch {
    simd = false;
  }
  const memory = (
    performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  ).memory;
  return {
    wasm: typeof WebAssembly !== "undefined",
    wasmSimd: simd,
    sharedArrayBuffer: typeof SharedArrayBuffer !== "undefined",
    crossOriginIsolated: typeof crossOriginIsolated !== "undefined" && crossOriginIsolated,
    workerApi: typeof Worker !== "undefined",
    workerUsedByAdapters: false,
    offscreenCanvasApi: typeof OffscreenCanvas !== "undefined",
    offscreenCanvasUsed: false,
    webgl: !!context,
    webgl2,
    webglRenderer: renderer,
    canvas2d: !!document.createElement("canvas").getContext("2d"),
    webpDecode: await canDecode(
      "data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==",
    ),
    jpegDecode: await canDecode(EXIF_PROBE),
    exifAppliedByBrowser: await browserAppliesExif(),
    createImageBitmapApi: typeof createImageBitmap !== "undefined",
    devicePixelRatio: window.devicePixelRatio,
    hardwareConcurrency: navigator.hardwareConcurrency ?? null,
    jsHeapMeasurable: !!memory,
    jsHeapLimitBytes: memory?.jsHeapSizeLimit ?? null,
  };
}

export const jsHeapUsed = (): number | null =>
  (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ??
  null;

/**
 * How long the page could not answer: a timer that should fire every 16 ms notes the longest
 * gap between two of its turns. Synchronous work (a MediaPipe call, a refinement) shows up
 * here as one long gap.
 */
export function watchResponsiveness() {
  let last = performance.now();
  let longest = 0;
  let samples = 0;
  const timer = window.setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last - 16);
    last = now;
    samples += 1;
  }, 16);
  return {
    read: () => ({ samples, longestBlockMs: Math.round(longest) }),
    restart() {
      longest = 0;
      samples = 0;
      last = performance.now();
    },
    stop: () => window.clearInterval(timer),
  };
}
