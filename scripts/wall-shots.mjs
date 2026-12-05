// Screenshots of the media wall for looking through by eye (D134): every theme at the LED board's
// size, half of it, the 32:9 wall and a 16:9 TV, with strips, mixed formats, an empty wall,
// low-spec mode and three entrances. The feed and the photos are mocked in the browser (the
// booth's Figma reference pictures in tests/fixtures), so no guest photo and no server state is
// involved; any running build of the app will do.
//
//   node scripts/wall-shots.mjs <port> <outDir> [part of a name]
//
// CHROMIUM_PATH: a Chromium to use instead of Playwright's own.
import { chromium } from "playwright";
import sharp from "sharp";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
const [port, out, filter] = process.argv.slice(2);
const ROOT = path.join(import.meta.dirname, "..");
const THEMES = [
  "peace-wall",
  "snowy-chapel",
  "star-of-peace",
  "bethlehem",
  "sunset-window",
  "pastel-coast",
  "festive-lights",
  "winter-sea",
];
const SIZES = [
  [3096, 1290],
  [1548, 645],
  [3840, 1080],
  [1920, 1080],
];
const STRIPS = [
  "film4-cream",
  "film4-red",
  "meme4-analyzing",
  "film4-cream",
  "film4-red",
  "meme4-emoji",
  "film4-red",
  "film4-cream",
  "meme4-yaho",
  "film4-cream",
];
const MIXED = [
  "polaroid1",
  "film4-cream",
  "check2-red",
  "film35-natural",
  "lace1",
  "polaroid3",
  "check2-blue",
  "polaroid1-date",
];
const cache = new Map();
async function jpeg(frame) {
  if (!cache.has(frame))
    cache.set(
      frame,
      await sharp(await readFile(`${ROOT}/tests/fixtures/figma-parity/ref-${frame}.webp`))
        .resize({ width: 900 })
        .jpeg({ quality: 88 })
        .toBuffer(),
    );
  return cache.get(frame);
}
await mkdir(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ["--no-sandbox"],
});
async function shot({ theme, size: [w, h], kind, query = "photos=4", name, effect, waitMs }) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const frames = kind === "empty" ? [] : kind === "mixed" ? MIXED : STRIPS;
  const photos = frames.map((f, i) => ({
    id: `00000000-0000-4000-8000-00000000000${i}`,
    frameId: f,
    createdAt: new Date(Date.now() - (i + 1) * 3600e3).toISOString(),
  }));
  const themeNow = typeof theme === "function" ? theme : () => theme;
  await page.route("**/api/wall/feed*", (r) =>
    r.fulfill({
      json: {
        mode: "live",
        audience: "public",
        theme: themeNow(),
        ordering: "newest",
        photos,
        showNow: [],
        ...(effect
          ? {
              showNow: [photos[0].id],
              effects: { [photos[0].id]: effect },
              showNowAt: { [photos[0].id]: new Date().toISOString() },
            }
          : {}),
        pace: { visibleMs: 600000 },
      },
    }),
  );
  await page.route("**/api/wall/photos/*/image*", async (r) => {
    const id = new URL(r.request().url()).pathname.split("/")[4];
    const p = photos.find((x) => x.id === id);
    r.fulfill({ contentType: "image/jpeg", body: await jpeg(p.frameId) });
  });
  await page.goto(`http://127.0.0.1:${port}/wall?${query}`);
  await page.waitForSelector('[data-testid="wall"][data-fit]:not([data-fit=""])');
  if (frames.length) {
    const want = Math.min(frames.length, 4);
    await page
      .waitForFunction(
        (n) => document.querySelectorAll('[data-testid="wall-photo"]').length >= n,
        want,
        { timeout: 60000 },
      )
      .catch(() => {});
  }
  await page.waitForTimeout(waitMs ?? (frames.length ? 4500 : 1500));
  const info = await page.evaluate(() => {
    const m = document.querySelector('[data-testid="wall"]');
    return {
      fit: m.dataset.fit,
      scale: m.dataset.fitScale,
      cov: m.dataset.fitCoverage,
      photos: document.querySelectorAll('[data-testid="wall-photo"]').length,
      ambient: !!document.querySelector('[data-testid="wall-ambient"]'),
      dpr: devicePixelRatio,
      vw: innerWidth,
      vh: innerHeight,
      bg: [...document.querySelectorAll("img")]
        .map((i) => i.getAttribute("src"))
        .filter((s) => s && s.includes("/wall/themes/")),
    };
  });
  const file = `${out}/${name}.jpg`;
  await page.screenshot({ path: file, type: "jpeg", quality: 85 });
  console.log(name, JSON.stringify(info));
  await ctx.close();
}
const jobs = [];
for (const theme of THEMES)
  for (const size of SIZES)
    for (const kind of ["four", "empty", "mixed"]) {
      if (kind !== "four" && size[0] !== 3096 && size[0] !== 1920) continue;
      jobs.push({ theme, size, kind, name: `${theme}_${size[0]}x${size[1]}_${kind}` });
    }
for (const theme of THEMES)
  jobs.push({
    theme,
    size: [3096, 1290],
    kind: "four",
    query: "photos=4&lite=1",
    name: `${theme}_3096x1290_lite`,
  });
for (const effect of ["carry", "wipe", "cuts"])
  jobs.push({
    theme: "festive-lights",
    size: [3096, 1290],
    kind: "four",
    effect,
    waitMs: 900,
    name: `fx_${effect}_3096x1290`,
  });
const todo = jobs.filter((j) => !filter || j.name.includes(filter));
const N = 4;
await Promise.all(
  Array.from({ length: N }, async (_, k) => {
    for (let i = k; i < todo.length; i += N)
      await shot(todo[i]).catch((e) => console.log("FAIL", todo[i].name, e.message));
  }),
);
await browser.close();
