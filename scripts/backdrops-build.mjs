// 「배경 설정」 backdrop pictures (2026-12-07). Run after config/backdrops.json or a wall picture
// changes:
//
//   npm run backdrops:build
//
// Each backdrop is a 4:3 cut (1440 x 1080) of a media-wall picture, public/wall/themes/<source>.jpg
// (the Figma image fills of `SS 03 · 미디어월 시안`, see scripts/wall-backgrounds.mjs), scaled to
// `output` and written to public/backdrops/<id>.jpg, with a small chip picture <id>.chip.jpg for the
// booth's choice row. Metadata is stripped. tests/unit/backdrops.test.ts checks the result.
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const config = JSON.parse(await readFile(path.join(root, "config/backdrops.json"), "utf8"));
const { width, height, quality, chipWidth, chipHeight } = config.output;
const CUT = { width: 1440, height: 1080 };

for (const b of config.backdrops) {
  const source = path.join(root, "public/wall/themes", `${b.source}.jpg`);
  const cut = sharp(source).extract({ left: b.left, top: 0, ...CUT });
  const buffer = await cut.toBuffer();
  await sharp(buffer)
    .resize(width, height)
    .jpeg({ quality, mozjpeg: true })
    .toFile(path.join(root, "public/backdrops", `${b.id}.jpg`));
  await sharp(buffer)
    .resize(chipWidth, chipHeight)
    .jpeg({ quality: 80, mozjpeg: true })
    .toFile(path.join(root, "public/backdrops", `${b.id}.chip.jpg`));
  console.log(`backdrop ${b.id}`);
}
