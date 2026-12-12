// Moving parts of a wall picture (D143): a short silent loop laid over part of a theme's still
// picture. Run by hand when a source video changes:
//
//   node scripts/wall-loops.mjs <source video>
//
// The source stays outside the repository (like the backdrops' originals); its SHA-256 is
// checked so the output always comes from the same file. Needs ffmpeg with libx264 and libvpx-vp9.
//
// waterfall-sanctuary: the user's sanctuary photograph (1672 × 941) animated by Gemini Omni Flash
// (2026-12-12, image to video, 1280 × 720, 10 s, 24 fps; the prompt asked for a locked-off camera
// and only the water moving). Measured before use: the video lines up with the photograph to the
// pixel and does not drift from its first frame to its last; it is about 3 levels darker, so it
// gets a small gain. Only the middle window is kept (`crop`, in video pixels), as a 9 s loop whose
// last second dissolves into its first. The mask keeps the cross of the still picture (the
// video's own cross is never shown) and fades the edges into the still.
// The second take of the same prompt replaced the first (e05d97bb…) the same day: aligned and
// still just as well, its water about 12 % livelier and even over the 10 s, where the first take
// slowed by about a tenth from start to end (a visible beat on a 9 s loop).
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const LOOPS = [
  {
    id: "waterfall-sanctuary",
    sha256: "157a47e96b02a16bce0bd65dcd0d6b321c67b3bc3ac3991317ebfac0921b1a04",
    // Keep equal to `loop` of the theme in config/wall-themes.ts (which places it in the picture).
    crop: { x: 394, y: 156, width: 490, height: 334 },
    gain: [1.028, 1.024, 1.023],
    seconds: 10,
    dissolve: 1,
    // In crop pixels: the cross's two bars, measured in the photograph (vertical x 823–846,
    // y 259–612; horizontal x 728–939, y 345–366), with a 3 px margin: the still cross shows there
    // and the water flows right up to it.
    holes: [
      { x: 233, y: 39, width: 24, height: 277 },
      { x: 160, y: 105, width: 168, height: 22 },
    ],
    feather: 10,
    holeFeather: 1.2,
  },
];

const OUT = path.join(process.cwd(), "public/wall/themes");
const source = process.argv[2];
if (!source) {
  console.error("usage: node scripts/wall-loops.mjs <source video>");
  process.exit(1);
}
const hash = createHash("sha256").update(readFileSync(source)).digest("hex");
const loop = LOOPS.find((l) => l.sha256 === hash);
if (!loop) {
  console.error(`no loop is made from this file (sha256 ${hash})`);
  process.exit(1);
}
await mkdir(OUT, { recursive: true });

const { crop, gain, seconds, dissolve } = loop;
const [r, g, b] = gain;
const graph = [
  `[0:v]crop=${crop.width}:${crop.height}:${crop.x}:${crop.y},`,
  `colorchannelmixer=rr=${r}:gg=${g}:bb=${b},format=yuv420p,split=3[a][b][c]`,
  `;[a]trim=${dissolve}:${seconds - dissolve},setpts=PTS-STARTPTS[mid]`,
  `;[b]trim=${seconds - dissolve}:${seconds},setpts=PTS-STARTPTS[tail]`,
  `;[c]trim=0:${dissolve},setpts=PTS-STARTPTS[head]`,
  `;[tail][head]blend=all_expr='A*(1-T/${dissolve})+B*(T/${dissolve})'[join]`,
  `;[mid][join]concat=n=2:v=1[out]`,
].join("");

const run = (args) => execFileSync("ffmpeg", ["-v", "error", "-y", "-i", source, ...args]);
const base = path.join(OUT, `${loop.id}.loop`);
run([
  "-filter_complex",
  graph,
  "-map",
  "[out]",
  "-an",
  "-c:v",
  "libx264",
  "-profile:v",
  "main",
  "-crf",
  "18",
  "-preset",
  "slow",
  "-pix_fmt",
  "yuv420p",
  "-movflags",
  "+faststart",
  `${base}.mp4`,
]);
run([
  "-filter_complex",
  graph,
  "-map",
  "[out]",
  "-an",
  "-c:v",
  "libvpx-vp9",
  "-crf",
  "30",
  "-b:v",
  "0",
  "-row-mt",
  "1",
  `${base}.webm`,
]);

// The mask: white = the loop shows, black = the still picture shows. Edges and the cross's hole
// fade over `feather` px, so no seam is drawn.
const { width, height } = crop;
const f = loop.feather;
const holes = loop.holes
  .map((h) => `<rect x="${h.x}" y="${h.y}" width="${h.width}" height="${h.height}" fill="#000"/>`)
  .join("");
const svg = (body) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`,
  );
const edges = await sharp(
  svg(`<rect width="${width}" height="${height}" fill="#000"/>
<rect x="${f}" y="${f}" width="${width - 2 * f}" height="${height - 2 * f}" fill="#fff"/>`),
)
  .blur(f / 2)
  .greyscale()
  .raw()
  .toBuffer();
// The cross's hole has a narrow edge: a wide one would let the still panes around it show.
const cross = await sharp(svg(`<rect width="${width}" height="${height}" fill="#fff"/>${holes}`))
  .blur(loop.holeFeather)
  .greyscale()
  .raw()
  .toBuffer();
// CSS masks read the alpha channel (Safari's -webkit-mask reads nothing else): white pixels whose
// alpha is the mask.
const alpha = Buffer.alloc(width * height);
for (let i = 0; i < alpha.length; i++) alpha[i] = Math.min(edges[i], cross[i]);
const mask = await sharp({
  create: { width, height, channels: 3, background: "#ffffff" },
})
  .joinChannel(alpha, { raw: { width, height, channels: 1 } })
  .png()
  .toBuffer();
await writeFile(`${base}-mask.png`, mask);
console.log(`${loop.id}: ${base}.mp4, .webm, -mask.png`);
