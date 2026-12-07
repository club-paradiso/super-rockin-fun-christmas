import data from "@/config/backdrops.json";

/**
 * 「배경 설정」 (2026-12-07, a user decision): the guest may put a Christmas scene behind the people
 * in their photos, on the photo choice screen, only while staff have the switch on in /admin
 * (`backdropAllowed`, lib/kiosk/backdrop-gate.ts).
 *
 * The scenes are 4:3 cuts of the media-wall pictures (Figma `SS 03 · 미디어월 시안` image fills),
 * built by `npm run backdrops:build` from config/backdrops.json. The person is found by MediaPipe's
 * Selfie Segmenter (landscape), served by the booth itself (public/backdrops/model, NOTICE.md),
 * run on the device: nothing of a photo or a mask leaves the page.
 */

/** No backdrop: the photo as taken. Always first in the row, and what a guest gets by default. */
export const NO_BACKDROP = "none";

export interface BackdropDef {
  id: string;
  /** The full picture, drawn behind the people (1200 × 900). */
  url: string;
  /** The small picture on the choice row (240 × 180). */
  chipUrl: string;
}

export const BACKDROPS: readonly BackdropDef[] = data.backdrops.map((b) => ({
  id: b.id,
  url: `/backdrops/${b.id}.jpg`,
  chipUrl: `/backdrops/${b.id}.chip.jpg`,
}));

export const BACKDROP_IDS: readonly string[] = BACKDROPS.map((b) => b.id);

/** The row's choices, 「배경 없음」 first. */
export const BACKDROP_CHOICES: readonly string[] = [NO_BACKDROP, ...BACKDROP_IDS];

export function getBackdrop(id: string | null | undefined): BackdropDef | null {
  return BACKDROPS.find((b) => b.id === id) ?? null;
}

export function isBackdropChoice(id: unknown): id is string {
  return typeof id === "string" && BACKDROP_CHOICES.includes(id);
}

/** Every number of the feature. */
export const BACKDROP_CONFIG = {
  wasmLoaderPath: "/retouch/mediapipe/vision_wasm_nosimd_internal.js",
  wasmBinaryPath: "/retouch/mediapipe/vision_wasm_nosimd_internal.wasm",
  modelPath: "/backdrops/model/selfie_segmenter_landscape.tflite",
  /** SHA-256 of the model file (tests/unit/backdrops.test.ts), as pinned by BACKDROP LAB. */
  modelSha256: "490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e",
  /**
   * The person's confidence becomes the picture's alpha between these two: under `low` the
   * backdrop, over `high` the person, a smooth step between (a soft edge, never a hard cut-out).
   */
  alpha: { low: 0.3, high: 0.7 },
  /** The mask is blurred by this share of the picture's short side before it is used. */
  featherShare: 0.006,
  /** The longest edge the segmenter is given (its own input is 256 × 144). */
  segmentEdge: 512,
  /** Loading the model longer than this: the row is not offered (the booth goes on without it). */
  loadTimeoutMs: 20_000,
  /** One photo longer than this: the backdrop is given up for this guest. */
  photoTimeoutMs: 8_000,
} as const;
