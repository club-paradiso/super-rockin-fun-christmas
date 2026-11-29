#!/usr/bin/env node
/**
 * The QR that opens 문의 채팅 (/help), for printing and sticking beside the booth and the wall.
 *
 *   node scripts/help-qr.mjs                         # https://studio-shalom.vercel.app/help
 *   node scripts/help-qr.mjs https://other.example   # another origin
 *
 * Writes into public/help-qr/ (so /admin can link to them):
 *   help-qr.svg     the code alone, vector (any size)
 *   help-qr.png     the code alone, 1600 px
 *   help-sign.png   an A5 sign (1748 × 2480, 300 dpi): the lockup, two lines, the code, the address
 *   help-sign.svg   the same sign as a vector file, text as text (needs Noto Sans KR to edit)
 *
 * The code holds the address only: no token, nothing about a person. Error correction "Q" (25 %),
 * so a scuffed or taped-over print still scans. The sign is drawn by Chromium with this project's
 * own fonts (Playwright, a dev dependency); without it only the two code files are written.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import QRCode from "qrcode";

const root = path.resolve(import.meta.dirname, "..");
const origin = (process.argv[2] ?? "https://studio-shalom.vercel.app").replace(/\/+$/, "");
const url = `${origin}/help`;
if (!/^https:\/\/[a-z0-9.-]+$/i.test(origin)) {
  console.error(
    `The address must be an https origin, e.g. https://studio-shalom.vercel.app (got "${origin}")`,
  );
  process.exit(1);
}

const out = path.join(root, "public", "help-qr");
await mkdir(out, { recursive: true });

const INK = "#2b1a10";
const PAPER = "#f6eee4";
const BACKDROP = "#ddbda1";
const options = { errorCorrectionLevel: "Q", margin: 4, color: { dark: INK, light: "#ffffff" } };

const qrSvg = await QRCode.toString(url, { ...options, type: "svg" });
await writeFile(path.join(out, "help-qr.svg"), qrSvg);
await QRCode.toFile(path.join(out, "help-qr.png"), url, { ...options, width: 1600 });

// The sign. A5 at 300 dpi; every measure below is in those pixels.
const W = 1748;
const H = 2480;
const lockup = (await readFile(path.join(root, "public", "frames", "shalom-lockup.svg"), "utf8"))
  .replace(/<\?xml[^>]*>/, "")
  .replace(/<title>[^<]*<\/title>/, "");
const code = qrSvg
  .replace(/<\?xml[^>]*>/, "")
  .replace("<svg ", '<svg x="374" y="1010" width="1000" height="1000" ');
const sign = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <title>STUDIO SHALOM 문의 QR</title>
  <rect width="${W}" height="${H}" fill="${BACKDROP}"/>
  <rect x="110" y="110" width="${W - 220}" height="${H - 220}" rx="56" fill="${PAPER}" stroke="${INK}" stroke-opacity="0.18" stroke-width="4"/>
  <svg x="${(W - 760) / 2}" y="230" width="760" height="281" viewBox="0 0 422 156.13">${lockup.replace(/<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "")}</svg>
  <g font-family="'Noto Sans KR Variable', 'Noto Sans KR', sans-serif" fill="${INK}" text-anchor="middle">
    <text x="${W / 2}" y="700" font-size="124" font-weight="800">궁금한 점이 있으세요?</text>
    <text x="${W / 2}" y="826" font-size="70" font-weight="500">휴대폰 카메라로 QR을 비춰 주세요</text>
    <text x="${W / 2}" y="930" font-size="58" font-weight="500" fill-opacity="0.78">Questions? Scan with your phone camera.</text>
    <rect x="344" y="980" width="1060" height="1060" rx="40" fill="#ffffff" stroke="${INK}" stroke-opacity="0.25" stroke-width="4"/>
    ${code}
    <text x="${W / 2}" y="2160" font-size="62" font-weight="700">${url.replace(/^https:\/\//, "")}</text>
    <text x="${W / 2}" y="2254" font-size="48" font-weight="500" fill-opacity="0.78">자주 묻는 질문 · 상담사 연결 · 한국어 / English</text>
  </g>
</svg>`;
await writeFile(path.join(out, "help-sign.svg"), sign);

let drew = false;
const html = path.join(out, ".sign.html");
try {
  const { chromium } = await import("playwright");
  // A machine that ships its own Chromium says where it is (the same variable the E2E run uses).
  const executablePath = process.env.E2E_CHROMIUM_PATH || undefined;
  const css = pathToFileURL(
    path.join(root, "node_modules", "@fontsource-variable", "noto-sans-kr", "index.css"),
  ).href;
  await writeFile(
    html,
    `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${css}"><style>html,body{margin:0}svg{display:block}</style>${sign}`,
  );
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  try {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.goto(pathToFileURL(html).href);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(out, "help-sign.png"), type: "png" });
    drew = true;
  } finally {
    await browser.close();
  }
} catch (err) {
  console.warn(
    `help-sign.png was not drawn (${err instanceof Error ? err.message.split("\n")[0] : err}).`,
  );
} finally {
  await rm(html, { force: true });
}

console.log(`QR → ${url}`);
console.log(
  `  public/help-qr/help-qr.svg, help-qr.png, help-sign.svg${drew ? ", help-sign.png" : ""}`,
);
