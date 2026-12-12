// Moving parts of a wall picture (D147): a short silent loop laid over part of a theme's still
// picture. Run by hand when a source changes:
//
//   node scripts/wall-loops.mjs <source video>   a loop cut from a video (kind "video")
//   node scripts/wall-loops.mjs <theme id>       a loop made from the theme's own picture ("ripple")
//
// A video stays outside the repository (like the backdrops' originals); a ripple reads the theme's
// @2x picture in public/wall/themes. Either way its SHA-256 is checked, so the output always comes
// from the same file. Needs ffmpeg with libx264 and libvpx-vp9.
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
//
// sunset-window (2026-12-12, a user request: "너가 직접 수정하는거는 안되나"): no video. The sea's
// own pixels are moved by a small displacement field that repeats every `seconds`: swells rolling
// toward the shore (up and down, 0 at the horizon, `swell` px at the shore) and a sideways shimmer
// (`shimmer` px). Nothing is blended between two copies, so no wave is ever doubled; nothing is
// invented, so the loop lines up with the picture to the pixel. The sky, the island, the stones,
// the candles, the lanterns and the flowers stay the still picture's (`holes`, box edges).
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
  {
    id: "sunset-window",
    kind: "ripple",
    // The theme's own @2x picture (7680 × 2160), drawn here at the canvas's 1x.
    sha256: "d0b0bbb93d56ba5fa0534388ccbb06cabcc7937b4eef8323bef37d915f70ffd5",
    // Keep equal to `loop` of the theme in config/wall-themes.ts. Canvas px: the sea between the
    // candles and the lanterns, from just under the horizon (y 638) to the stones (y 822).
    crop: { x: 880, y: 636, width: 2280, height: 186 },
    horizon: 638,
    shore: 822,
    seconds: 6,
    fps: 24,
    swell: 3.5,
    shimmer: 2.4,
    // In crop px: the flowers and the candle at the left (canvas x < 1262, y > 766) and the
    // flowers at the right (x > 2975, y > 752), with a few px of margin.
    holes: [
      { x: 0, y: 130, width: 382, height: 56 },
      { x: 2095, y: 116, width: 185, height: 70 },
    ],
    feather: 12,
    holeFeather: 4,
  },
];

const OUT = path.join(process.cwd(), "public/wall/themes");
const arg = process.argv[2];
if (!arg) {
  console.error("usage: node scripts/wall-loops.mjs <source video | theme id>");
  process.exit(1);
}
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
let loop = LOOPS.find((l) => l.kind === "ripple" && l.id === arg);
const source = loop ? path.join(OUT, `${loop.id}@2x.jpg`) : arg;
const hash = sha(source);
if (loop && loop.sha256 !== hash) {
  console.error(`${source} is not the picture this loop was made for (sha256 ${hash})`);
  process.exit(1);
}
loop ??= LOOPS.find((l) => l.kind !== "ripple" && l.sha256 === hash);
if (!loop) {
  console.error(`no loop is made from this file (sha256 ${hash})`);
  process.exit(1);
}
await mkdir(OUT, { recursive: true });
const base = path.join(OUT, `${loop.id}.loop`);

const MP4 = ["-an", "-c:v", "libx264", "-profile:v", "main", "-crf", "18", "-preset", "slow"];
const MP4_END = ["-pix_fmt", "yuv420p", "-movflags", "+faststart", `${base}.mp4`];
const WEBM = ["-an", "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-row-mt", "1"];

if (loop.kind === "ripple") {
  const frames = await ripple(loop, source);
  const { width, height } = loop.crop;
  const input = ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24"];
  const size = ["-s", `${width}x${height}`, "-r", String(loop.fps), "-i", "-"];
  // RGB → BT.709 limited range, written into the file (an untagged file is read with the wrong
  // matrix by some players: a colour shift against the still picture around it). One keyframe for
  // the whole loop: a keyframe every second put a small jump in every second (measured 2.2 levels,
  // against 0.9 between two frames), where one group has it only at the restart (2.3 at CRF 15;
  // the waterfall's is 5.4).
  const color = [
    "-vf",
    "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    "-colorspace",
    "bt709",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-color_range",
    "tv",
    "-g",
    String(Math.round(loop.seconds * loop.fps)),
  ];
  const encode = (args) =>
    execFileSync("ffmpeg", [...input, ...size, ...color, ...args], {
      input: frames,
      maxBuffer: 1 << 20,
    });
  encode([...MP4.map((a) => (a === "18" ? "15" : a)), ...MP4_END]);
  encode([...WEBM, `${base}.webm`]);
} else {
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
  const run = (args) =>
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      source,
      "-filter_complex",
      graph,
      "-map",
      "[out]",
      ...args,
    ]);
  run([...MP4, ...MP4_END]);
  run([...WEBM, `${base}.webm`]);
}

/**
 * The frames of a ripple loop, rgb24 one after another. Every time term turns a whole number of
 * times in `seconds`, so the last frame runs into the first.
 */
async function ripple(loop, file) {
  const { crop, horizon, shore, seconds, fps } = loop;
  const PAD = 8; // room to read from around the box
  const { data, info } = await sharp(file)
    .resize(3840, 1080, { kernel: "lanczos3" })
    .extract({
      left: crop.x - PAD,
      top: crop.y - PAD,
      width: crop.width + 2 * PAD,
      height: crop.height + 2 * PAD,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sw = info.width;
  const sh = info.height;
  const at = (x, y, c) => data[(y * sw + x) * 3 + c];
  const { width, height } = crop;
  // Per row: how far toward the shore (0 at the horizon), the swell's phase (its wavelength grows
  // toward the shore, as it does in perspective) and the size of the movement.
  const depth = [];
  const phase = [];
  let acc = 0;
  for (let j = 0; j < height; j++) {
    const y = crop.y + j;
    const d = Math.min(Math.max((y - horizon) / (shore - horizon), 0), 1);
    depth.push(d);
    acc += 1 / (6 + 30 * d ** 1.3);
    phase.push(acc);
  }
  const n = Math.round(seconds * fps);
  const out = Buffer.alloc(n * width * height * 3);
  const TAU = 2 * Math.PI;
  let o = 0;
  for (let f = 0; f < n; f++) {
    const t = f / n;
    for (let j = 0; j < height; j++) {
      const d = depth[j];
      const y = crop.y + j;
      // Nothing moves on the horizon line itself, and the sky never does.
      const on = Math.min(Math.max((y - horizon) / 6, 0), 1);
      const ampY = on * (0.3 + (loop.swell - 0.3) * d ** 1.5);
      const ampX = on * (0.4 + (loop.shimmer - 0.4) * d);
      const s = TAU * (phase[j] - 2 * t);
      for (let i = 0; i < width; i++) {
        const x = crop.x + i;
        const dy =
          ampY * (0.7 * Math.sin(s + 1.1 + x / 420) + 0.3 * Math.sin(2 * s + 4.0 - x / 260));
        const dx = ampX * Math.sin(TAU * (y / 7 + x / 900 + 3 * t) + 2.6);
        // Bilinear read at (i + dx, j + dy) in the padded block.
        const fx = Math.min(Math.max(i + PAD + dx, 0), sw - 1.001);
        const fy = Math.min(Math.max(j + PAD + dy, 0), sh - 1.001);
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const ax = fx - x0;
        const ay = fy - y0;
        for (let c = 0; c < 3; c++) {
          const top = at(x0, y0, c) * (1 - ax) + at(x0 + 1, y0, c) * ax;
          const bottom = at(x0, y0 + 1, c) * (1 - ax) + at(x0 + 1, y0 + 1, c) * ax;
          out[o++] = Math.round(top * (1 - ay) + bottom * ay);
        }
      }
    }
  }
  return out;
}

// The mask: white = the loop shows, black = the still picture shows. Edges and the holes
// fade over `feather` px, so no seam is drawn.
const { width, height } = loop.crop;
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
// The holes have their own edge (the cross's is narrow: a wide one would let the still panes
// around it show).
const holeMask = await sharp(svg(`<rect width="${width}" height="${height}" fill="#fff"/>${holes}`))
  .blur(loop.holeFeather)
  .greyscale()
  .raw()
  .toBuffer();
// CSS masks read the alpha channel (Safari's -webkit-mask reads nothing else): white pixels whose
// alpha is the mask.
const alpha = Buffer.alloc(width * height);
for (let i = 0; i < alpha.length; i++) alpha[i] = Math.min(edges[i], holeMask[i]);
const mask = await sharp({
  create: { width, height, channels: 3, background: "#ffffff" },
})
  .joinChannel(alpha, { raw: { width, height, channels: 1 } })
  .png()
  .toBuffer();
await writeFile(`${base}-mask.png`, mask);
console.log(`${loop.id}: ${base}.mp4, .webm, -mask.png`);
