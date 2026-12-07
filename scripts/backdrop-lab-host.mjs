#!/usr/bin/env node
/**
 * The backdrop lab's local host: a small server on this machine's loopback address that gives
 * the /backdrop-lab page the things the repository does not carry (docs/BACKDROP_LAB.md):
 *
 *   - the Curation backdrops, straight from the unpacked input package (LAB_INPUT_DIR), each
 *     one only if the manifest lists it and its SHA-256 is the manifest's;
 *   - the two models' weights and the public test photographs, each only if its SHA-256 is the
 *     pinned one (benchmark/scripts/inputs.json);
 *   - MODNet itself: the page posts a capture's pixels, this process runs the ONNX model on the
 *     CPU and answers with the matte.
 *
 * What it never does: write a picture to disk, log anything about a picture, keep a picture
 * after its answer, or talk to any other machine. One inference at a time.
 *
 * It listens on 127.0.0.1 only. `--bind` to another address is accepted only with
 * `--assets-only`, which removes the MODNet endpoint: backdrops and weights are not private, a
 * test photograph in transit over a LAN is a decision this tool does not take.
 *
 *   LAB_INPUT_DIR=/path/to/unpacked node scripts/backdrop-lab-host.mjs [--port 8787]
 *       [--origin http://127.0.0.1:3000] [--inputs <dir with models/ and fixtures/>]
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const options = (name) =>
  args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]] : []));

const PORT = Number(option("port", process.env.BACKDROP_LAB_PORT ?? "8787"));
const BIND = option("bind", "127.0.0.1");
const ASSETS_ONLY = flag("assets-only");
const INPUT_DIR = process.env.LAB_INPUT_DIR ? path.resolve(process.env.LAB_INPUT_DIR) : null;
const INPUTS = path.resolve(
  option("inputs", INPUT_DIR ? path.join(INPUT_DIR, "lab-inputs") : "lab-inputs"),
);
const ORIGINS = new Set(
  options("origin").length ? options("origin") : ["http://127.0.0.1:3000", "http://localhost:3000"],
);

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);
if (!LOOPBACK.has(BIND) && !ASSETS_ONLY) {
  console.error(
    `[lab-host] --bind ${BIND} needs --assets-only: MODNet takes photographs on loopback only.`,
  );
  process.exit(2);
}

const PINNED = {
  modnet: {
    file: "models/modnet.onnx",
    sha256: "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
    width: 672,
    height: 512,
  },
  selfie: {
    file: "models/selfie_landscape.tflite",
    sha256: "490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e",
  },
};
const MAX_SIDE = 2048;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const log = (...parts) => console.log("[lab-host]", ...parts);

// ── what may be served ───────────────────────────────────────────────────────────────────────

/** url path → { file, type, sha256 }. Built once; nothing outside it is ever read. */
const served = new Map();
const problems = [];
const TYPES = {
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".tflite": "application/octet-stream",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
};

function offer(url, file, expectedSha) {
  if (!existsSync(file) || !statSync(file).isFile()) return `missing`;
  const bytes = readFileSync(file);
  const actual = sha256(bytes);
  if (expectedSha && actual !== expectedSha) return `sha256 mismatch`;
  served.set(url, {
    file,
    type: TYPES[path.extname(file)] ?? "application/octet-stream",
    sha256: actual,
    bytes: bytes.length,
  });
  return null;
}

let manifest = null;
if (!INPUT_DIR) problems.push("LAB_INPUT_DIR is not set: no backdrops");
else {
  const manifestFile = path.join(INPUT_DIR, "assets/metadata/backdrop-manifest.json");
  if (!existsSync(manifestFile))
    problems.push("backdrop-manifest.json not found under LAB_INPUT_DIR/assets/metadata");
  else {
    manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
    for (const row of manifest.backdrops ?? []) {
      for (const asset of Object.values(row.assets ?? {})) {
        if (
          typeof asset.assetPath !== "string" ||
          !/^[a-z0-9][a-z0-9/_-]*\.(webp|jpg)$/.test(asset.assetPath)
        ) {
          problems.push(`manifest path refused: ${row.id}`);
          continue;
        }
        const failed = offer(
          `/assets/${asset.assetPath}`,
          path.join(INPUT_DIR, "assets", asset.assetPath),
          asset.sha256,
        );
        if (failed) problems.push(`backdrop ${asset.assetPath}: ${failed}`);
      }
    }
  }
}

const selfieProblem = offer(
  "/models/selfie_landscape.tflite",
  path.join(INPUTS, PINNED.selfie.file),
  PINNED.selfie.sha256,
);
if (selfieProblem) problems.push(`selfie_landscape.tflite: ${selfieProblem}`);

/** The public test photographs: only the files inputs.json names, only with its hashes. */
const fixtures = [];
const inputsJson = INPUT_DIR ? path.join(INPUT_DIR, "benchmark/scripts/inputs.json") : null;
if (inputsJson && existsSync(inputsJson)) {
  for (const item of JSON.parse(readFileSync(inputsJson, "utf8"))) {
    if (!item.path?.startsWith("fixtures/")) continue;
    const name = path.basename(item.path);
    const failed = offer(`/fixtures/${name}`, path.join(INPUTS, item.path), item.sha256);
    if (failed) problems.push(`fixture ${name}: ${failed}`);
    else
      fixtures.push({
        id: name.replace(/\.[a-z]+$/, ""),
        file: name,
        sha256: item.sha256,
        credit: String(item.credit ?? ""),
      });
  }
}

// The SIMD build of the same MediaPipe release, for the desktop comparison row only.
for (const name of ["vision_wasm_internal.js", "vision_wasm_internal.wasm"]) {
  offer(
    `/runtime/mediapipe/${name}`,
    path.join(repo, "node_modules/@mediapipe/tasks-vision/wasm", name),
    null,
  );
}

// ── MODNet ───────────────────────────────────────────────────────────────────────────────────

// Parallelise a single CPU inference, never the queue. Reserve a core for the browser.
const requestedThreads = process.env.BACKDROP_LAB_THREADS;
if (requestedThreads !== undefined && !/^[1-4]$/.test(requestedThreads))
  throw new Error("BACKDROP_LAB_THREADS must be 1, 2, 3 or 4");
const threads = Number(requestedThreads ?? Math.max(1, Math.min(4, availableParallelism() - 1)));
const modnet = {
  state: "unavailable",
  reason: "",
  runtime: "",
  session: null,
  ort: null,
  sharp: null,
  initMs: 0,
  inferences: 0,
};
const modnetFile = path.join(INPUTS, PINNED.modnet.file);

function modnetCheck() {
  if (ASSETS_ONLY) return "assets_only";
  if (!existsSync(modnetFile)) return "weights_missing";
  if (sha256(readFileSync(modnetFile)) !== PINNED.modnet.sha256) return "weights_sha256";
  try {
    const require = createRequire(path.join(repo, "tools/backdrop-lab-host/package.json"));
    modnet.ort = require("onnxruntime-node");
    modnet.runtime = `onnxruntime-node ${require("onnxruntime-node/package.json").version}`;
  } catch {
    return "runtime_missing";
  }
  try {
    modnet.sharp = createRequire(path.join(repo, "package.json"))("sharp");
  } catch {
    return "sharp_missing";
  }
  return "";
}
modnet.reason = modnetCheck();
modnet.state = modnet.reason ? "unavailable" : "idle";

async function modnetInit() {
  if (modnet.session) return 0;
  if (modnet.state === "unavailable")
    throw Object.assign(new Error(modnet.reason), { status: 503 });
  const start = performance.now();
  modnet.session = await modnet.ort.InferenceSession.create(modnetFile, {
    executionProviders: ["cpu"],
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
  });
  const input = modnet.session.inputNames[0];
  const meta = modnet.session.inputMetadata?.[0];
  if (meta?.shape && (meta.shape.length !== 4 || meta.shape[1] !== 3)) {
    modnet.session = null;
    throw Object.assign(new Error("model_input"), { status: 500 });
  }
  modnet.input = input;
  modnet.output = modnet.session.outputNames[0];
  modnet.initMs = performance.now() - start;
  modnet.state = "ready";
  return modnet.initMs;
}

/** One at a time: a second request waits for the first to end, whoever is still listening. */
let queue = Promise.resolve();
function serial(work) {
  const next = queue.then(work, work);
  queue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function modnetSegment(rgba, width, height) {
  await modnetInit();
  const { width: mw, height: mh } = PINNED.modnet;
  const t0 = performance.now();
  // The adapter's own preprocessing, as the research ran it: Lanczos to 672×512 (a plain
  // stretch, no padding), RGB to [-1, 1], NCHW.
  const rgb = await modnet
    .sharp(rgba, { raw: { width, height, channels: 4 } })
    .removeAlpha()
    .resize(mw, mh, { fit: "fill", kernel: "lanczos3" })
    .raw()
    .toBuffer();
  const plane = mw * mh;
  const tensor = new Float32Array(plane * 3);
  for (let p = 0, i = 0; p < plane; p++, i += 3) {
    tensor[p] = rgb[i] / 127.5 - 1;
    tensor[plane + p] = rgb[i + 1] / 127.5 - 1;
    tensor[2 * plane + p] = rgb[i + 2] / 127.5 - 1;
  }
  const t1 = performance.now();
  const result = await modnet.session.run({
    [modnet.input]: new modnet.ort.Tensor("float32", tensor, [1, 3, mh, mw]),
  });
  const t2 = performance.now();
  const out = result[modnet.output];
  const dims = out.dims.map(Number);
  if (dims.length !== 4 || dims[2] !== mh || dims[3] !== mw || out.data.length !== plane) {
    throw Object.assign(new Error("model_output"), { status: 500 });
  }
  const first = modnet.inferences === 0;
  modnet.inferences += 1;
  return {
    matte: Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength),
    headers: {
      "x-lab-model-width": String(mw),
      "x-lab-model-height": String(mh),
      // The session's one start-up, reported with the first inference of this process only
      // (the page asks /modnet/init first, so "what this call waited for" would always be 0).
      "x-lab-init-ms": (first ? modnet.initMs : 0).toFixed(2),
      "x-lab-preprocess-ms": (t1 - t0).toFixed(2),
      "x-lab-infer-ms": (t2 - t1).toFixed(2),
      "x-lab-first": first ? "1" : "0",
      "x-lab-runtime": modnet.runtime,
      "x-lab-threads": String(threads),
      "x-lab-weights-sha256": PINNED.modnet.sha256,
      "x-lab-rss-bytes": String(process.memoryUsage().rss),
      "x-lab-peak-rss-bytes": String(process.resourceUsage().maxRSS * 1024),
    },
  };
}

// ── http ─────────────────────────────────────────────────────────────────────────────────────

const EXPOSED =
  "x-lab-model-width, x-lab-model-height, x-lab-init-ms, x-lab-preprocess-ms, x-lab-infer-ms, x-lab-first, x-lab-threads, x-lab-runtime, x-lab-weights-sha256, x-lab-rss-bytes, x-lab-peak-rss-bytes, x-lab-sha256";

function cors(req) {
  const origin = req.headers.origin;
  if (!origin) return { ok: req.method === "GET", headers: {} };
  if (!ORIGINS.has(origin)) return { ok: false, headers: {} };
  return {
    ok: true,
    headers: {
      "access-control-allow-origin": origin,
      vary: "Origin",
      "access-control-expose-headers": EXPOSED,
    },
  };
}

function send(res, status, headers, body) {
  res.writeHead(status, {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(body);
}
const json = (res, status, headers, value) =>
  send(
    res,
    status,
    { ...headers, "content-type": "application/json; charset=utf-8" },
    JSON.stringify(value),
  );

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("too_large"), { status: 413 }));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function health() {
  return {
    ok: true,
    host: "studio-shalom-backdrop-lab-host",
    version: 1,
    assetsOnly: ASSETS_ONLY,
    manifest: !!manifest,
    backdropFiles: [...served.keys()].filter((k) => k.startsWith("/assets/")).length,
    selfieWeights: served.has("/models/selfie_landscape.tflite"),
    simdRuntime: served.has("/runtime/mediapipe/vision_wasm_internal.wasm"),
    fixtures,
    modnet: {
      state: modnet.state,
      reason: modnet.reason,
      runtime: modnet.runtime,
      weightsSha256: PINNED.modnet.sha256,
      input: [PINNED.modnet.width, PINNED.modnet.height],
      threads,
      inferences: modnet.inferences,
    },
    process: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      rssBytes: process.memoryUsage().rss,
    },
    problems,
  };
}

const server = createServer(async (req, res) => {
  const access = cors(req);
  const url = new URL(req.url ?? "/", "http://lab.invalid");
  if (!access.ok) return json(res, 403, {}, { error: "origin" });
  try {
    if (req.method === "OPTIONS") {
      return send(res, 204, {
        ...access.headers,
        "access-control-allow-methods": "GET, POST",
        "access-control-allow-headers": "content-type, x-lab-width, x-lab-height",
        "access-control-allow-private-network": "true",
        "access-control-max-age": "600",
      });
    }
    if (req.method === "GET" && url.pathname === "/health")
      return json(res, 200, access.headers, health());
    if (req.method === "GET" && url.pathname === "/manifest") {
      return manifest
        ? json(res, 200, access.headers, manifest)
        : json(res, 404, access.headers, { error: "no_manifest" });
    }
    if (req.method === "GET" && served.has(url.pathname)) {
      const entry = served.get(url.pathname);
      return send(
        res,
        200,
        { ...access.headers, "content-type": entry.type, "x-lab-sha256": entry.sha256 },
        readFileSync(entry.file),
      );
    }
    if (req.method === "POST" && url.pathname === "/modnet/init" && !ASSETS_ONLY) {
      const initMs = await serial(modnetInit);
      return json(res, 200, access.headers, {
        state: modnet.state,
        initMs,
        threads,
        runtime: modnet.runtime,
      });
    }
    if (req.method === "POST" && url.pathname === "/modnet/segment" && !ASSETS_ONLY) {
      const width = Number(req.headers["x-lab-width"]);
      const height = Number(req.headers["x-lab-height"]);
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width < 16 ||
        height < 16 ||
        width > MAX_SIDE ||
        height > MAX_SIDE
      ) {
        return json(res, 400, access.headers, { error: "size" });
      }
      const body = await readBody(req, width * height * 4);
      if (body.length !== width * height * 4)
        return json(res, 400, access.headers, { error: "bytes" });
      const { matte, headers } = await serial(() => modnetSegment(body, width, height));
      // Numbers only: the size and the time. Nothing of the picture is ever printed or kept.
      log(`modnet ${width}x${height} infer ${headers["x-lab-infer-ms"]} ms`);
      return send(
        res,
        200,
        { ...access.headers, ...headers, "content-type": "application/octet-stream" },
        matte,
      );
    }
    return json(res, 404, access.headers, { error: "not_found" });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return json(res, status, access.headers, {
      error: status === 500 ? "host_error" : String(error.message),
    });
  }
});

server.listen(PORT, BIND, () => {
  log(`listening on http://${BIND}:${PORT}${ASSETS_ONLY ? " (assets only)" : ""}`);
  log(`origins allowed: ${[...ORIGINS].join(", ")}`);
  log(
    `backdrop files: ${health().backdropFiles}, fixtures: ${fixtures.length}, modnet: ${modnet.state}${modnet.reason ? ` (${modnet.reason})` : ""}`,
  );
  for (const p of problems) log(`note: ${p}`);
});
