import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

const out = "public/people-scan";
await mkdir(out, { recursive: true });
const assets = [
  "models/people/face_detection_yunet_2023mar.onnx",
  "models/people/NOTICE.md",
  ...["ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"].map(
    (f) => "node_modules/onnxruntime-web/dist/" + f,
  ),
  ...[
    "dist/face-api.js",
    "model/face_recognition_model.bin",
    "model/face_recognition_model-weights_manifest.json",
    "LICENSE",
  ].map((f) => "node_modules/@vladmandic/face-api/" + f),
  ...["", "-simd", "-threaded-simd"].map(
    (s) => "node_modules/@tensorflow/tfjs-backend-wasm/dist/tfjs-backend-wasm" + s + ".wasm",
  ),
];
await Promise.all(assets.map((f) => copyFile(f, out + "/" + f.split("/").at(-1))));
await build({
  entryPoints: ["lib/people/unique.worker.ts"],
  outfile: out + "/worker.js",
  bundle: true,
  format: "iife",
  target: "es2022",
  minify: true,
});
