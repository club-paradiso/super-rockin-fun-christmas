import { KIOSK_CONFIG } from "@/config/kiosk";

/**
 * iPad mini 4 ends at iPadOS 15. iOS WebKit 15 does not have all of the CSS/JS
 * features or memory headroom expected by the standard Next 16 kiosk.
 *
 * This does NOT claim official Next.js support for Safari 15. It supplies a
 * deliberately smaller render budget, with a smaller session video.
 * Generic "Macintosh" desktop Safari must not be mistaken for an iPad.
 */
export interface BrowserSignature {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}

export function isLegacyIOS15({ userAgent, platform, maxTouchPoints }: BrowserSignature): boolean {
  const explicitIOS15 = /\b(?:CPU (?:iPhone )?OS) 15[_.]/.test(userAgent);
  if (explicitIOS15 && /\b(iPad|iPhone|iPod)\b/.test(userAgent)) return true;
  // iPadOS 13+ can request the desktop site; it then advertises "Macintosh".
  // The touch count distinguishes it from an actual macOS Safari browser.
  return (
    /Macintosh/.test(userAgent) &&
    platform === "MacIntel" &&
    (maxTouchPoints ?? 0) > 1 &&
    /Version\/15\./.test(userAgent) &&
    /Safari\//.test(userAgent) &&
    !/(?:CriOS|FxiOS|EdgiOS)/.test(userAgent)
  );
}

export function legacyIOS15InBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return isLegacyIOS15({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
  });
}

export const STANDARD_RENDER_BUDGET = {
  cameraWidth: 1920,
  cameraHeight: 1080,
  captureMaxWidth: KIOSK_CONFIG.captureMaxWidth,
  outputScale: KIOSK_CONFIG.outputScale,
  /** No narrower rule of its own: every frame is saved at `outputScale`. */
  outputMinWidth: 0,
  thumbScale: KIOSK_CONFIG.thumbScale,
  recordVideo: true,
  /**
   * Session video (D130): the framed copy's long edge, frames per second and target bitrate.
   * 30 s at 740 kbit/s plus 25% encoder overshoot fits the existing 3.5 MB storage limit.
   */
  videoMaxEdge: 720,
  videoFps: 24,
  videoBitsPerSecond: 740_000,
  /** Longest edge of a shot redrawn in a colour look for the review and choice screens. */
  gradedShotEdge: 480,
  /** Longest edge of the picture on a colour chip. */
  lookChipEdge: 280,
  /** The frame picker draws its nine previews itself (today's date, the booth's own canvas). */
  staticPickThumbs: false,
  /** Every frame's art and fonts are loaded when the page opens. */
  lazyFrameKit: false,
  /** The shots are drawn ahead in every colour look, so a tap on a colour finds them ready. */
  prefetchLookShots: true,
} as const;

export const LEGACY_IOS15_RENDER_BUDGET = {
  // The mini 4 is an A8/2 GB iPad. Avoid a 1080p MediaRecorder and seven 1600px canvases
  // competing with the 1200x3600 compositor, thumbnails and WebKit's GPU caches.
  cameraWidth: 1280,
  cameraHeight: 720,
  captureMaxWidth: 960,
  // The frame art and the fallback print are 1×. The print itself goes up to `outputMinWidth`.
  outputScale: 1,
  // D153: a 600-wide frame saved at 1× kept about half of what the 960 × 720 shots hold (a film4
  // slot is 540 px wide), so it is saved at 2×. The 1200-wide polaroid already uses every pixel
  // of the shot and stays at 1×: more would only be a bigger file.
  outputMinWidth: 1200,
  thumbScale: 0.35,
  // D130: keep the framed copy smaller than the camera stream. Verify shutter timing and
  // playback on the actual A8 alongside the compositor (docs/DEVICE_ACCEPTANCE.md).
  recordVideo: true,
  videoMaxEdge: 576,
  videoFps: 20,
  videoBitsPerSecond: 680_000,
  // 속도 (2026-11-27): less canvas work and fewer decoded pictures on the A8.
  // The screens show these copies about 200 CSS px wide: smaller copies, a third of the pixels.
  gradedShotEdge: 320,
  lookChipEdge: 200,
  // The picker shows ready-made pictures (public/kiosk-thumbs) instead of composing nine frames.
  staticPickThumbs: true,
  // Only the chosen frame's art and fonts are loaded, when it is chosen (lib/kiosk/frame-kit.ts).
  lazyFrameKit: true,
  // 8 looks × the shots is too much to draw behind the guest here: drawn on the tap instead.
  prefetchLookShots: false,
} as const;

export function kioskRenderBudget(
  legacyIOS15: boolean,
): typeof STANDARD_RENDER_BUDGET | typeof LEGACY_IOS15_RENDER_BUDGET {
  return legacyIOS15 ? LEGACY_IOS15_RENDER_BUDGET : STANDARD_RENDER_BUDGET;
}

/**
 * The scales to save a frame at, best first (D153). The second, when there is one, is what the
 * booth saved before: if a tablet short of memory cannot make the larger picture, the guest gets
 * that one, never none. `?hq=0` on the booth address keeps to it (a staff switch for one booth).
 */
export function savedScales(
  budget: { outputScale: number; outputMinWidth: number },
  frameWidth: number,
  search: string = typeof location === "undefined" ? "" : location.search,
): number[] {
  const base = budget.outputScale;
  const best = Math.min(KIOSK_CONFIG.outputScale, budget.outputMinWidth / frameWidth);
  const off = new URLSearchParams(search).get("hq") === "0";
  return best > base && !off ? [best, base] : [base];
}
