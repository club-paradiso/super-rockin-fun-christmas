// 「배경 설정」 backdrop pictures. Run after config/backdrops.json changes, with the user's unzipped
// Backdrops_Collection_FINAL package (kept outside the repository):
//
//   npm run backdrops:build -- /path/to/STUDIO_SHALOM_Backdrops_Collection_FINAL
//
// Each original (1448 x 1086, 4:3) is checked against its SHA-256 in the config, then only resized
// to `output` (public/backdrops/<id>.jpg) and to a chip for the booth's choice row
// (<id>.chip.jpg). No crop, no colour or light change; metadata is stripped. A hash that does not
// match stops the build. tests/unit/backdrops.test.ts checks the result.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const from = process.argv[2];
if (!from) {
  console.error("usage: npm run backdrops:build -- <unzipped Backdrops_Collection_FINAL folder>");
  process.exit(1);
}
const config = JSON.parse(await readFile(path.join(root, "config/backdrops.json"), "utf8"));
const { width, height, quality, chipWidth, chipHeight } = config.output;

for (const b of config.backdrops) {
  const bytes = await readFile(path.join(from, b.source));
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== b.sha256) throw new Error(`${b.id}: ${b.source} is not the original (sha256 ${sha})`);
  const meta = await sharp(bytes).metadata();
  if (meta.width * 3 !== meta.height * 4)
    throw new Error(`${b.id}: not 4:3 (${meta.width}x${meta.height})`);
  await sharp(bytes)
    .resize(width, height, { kernel: "lanczos3" })
    .jpeg({ quality, mozjpeg: true })
    .toFile(path.join(root, "public/backdrops", `${b.id}.jpg`));
  await sharp(bytes)
    .resize(chipWidth, chipHeight, { kernel: "lanczos3" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toFile(path.join(root, "public/backdrops", `${b.id}.chip.jpg`));
  console.log(`backdrop ${b.id} (${meta.width}x${meta.height})`);
}
