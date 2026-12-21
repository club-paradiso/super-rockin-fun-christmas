// next start can see the entire checkout. A deployed function only gets its own traced files.
import { access, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const required = [
  "models/people/face_detection_yunet_2023mar.onnx",
  "node_modules/onnxruntime-web/dist/ort.node.min.mjs",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
];

for (const entry of ["api/cron/people-count/route", "api/admin/people-count/route"]) {
  const trace = resolve(".next/server/app", entry + ".js.nft.json");
  const { files } = JSON.parse(await readFile(trace, "utf8"));
  const included = new Set(files.map((file) => resolve(dirname(trace), file)));
  for (const file of required) {
    if (!included.has(resolve(file)))
      throw new Error(`Missing ${file} in ${entry} deployment trace`);
    await access(file);
  }
  console.log(`[people] ${entry} includes YuNet and ONNX Runtime`);
}
