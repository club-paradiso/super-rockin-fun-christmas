import data from "@/config/backdrops.json";

/**
 * 「배경 설정」 (2026-12-07, a user decision): the guest may put a scene behind the people
 * in their photos, on the photo choice screen, only while staff have the switch on in /admin
 * (`backdropAllowed`, lib/kiosk/backdrop-gate.ts).
 *
 * The scenes are the user's STUDIO SHALOM First Collection (15 design candidates, 4:3), resized
 * only, by `npm run backdrops:build` from config/backdrops.json. The person is found by MediaPipe's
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
  /**
   * Two shapes of the same Selfie Segmenter. The booth's 4:3 shots go to the landscape model
   * (input 256 × 144); a phone photo that is upright or square (「내 사진으로 참여하기」) goes to
   * the square one (256 × 256), which squeezes it far less. A photo at least `landscapeFrom` wide
   * for its height is landscape. The square model is loaded only when such a photo comes.
   */
  modelPath: "/backdrops/model/selfie_segmenter_landscape.tflite",
  /** SHA-256 of the model file (tests/unit/backdrops.test.ts), as pinned by BACKDROP LAB. */
  modelSha256: "490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e",
  squareModelPath: "/backdrops/model/selfie_segmenter.tflite",
  squareModelSha256: "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b",
  landscapeFrom: 1.2,
  /**
   * The person's confidence becomes the picture's alpha between these two: under `low` the
   * backdrop, over `high` the person, a smooth step between (a soft edge, never a hard cut-out).
   */
  alpha: { low: 0.3, high: 0.7 },
  /**
   * The model's soft edge put onto the photo's own edge (lib/backdrop/refine.ts): a guided filter
   * on the photo's brightness, in the uncertain band only. The research baseline of BACKDROP LAB
   * (radius 4, ε 1e-3), at the segmenter's working size (`segmentEdge`), not the photo's.
   */
  refine: { radius: 4, eps: 1e-3, keepBelow: 0.03, keepAbove: 0.97, tile: 64 },
  /**
   * The mask is blurred by this share of the picture's short side before it is used: the refined
   * edge is the photo's, so only a trace of softness is added (0.006 before the refinement).
   */
  featherShare: 0.003,
  /** The longest edge the segmenter is given (its own input is 256 × 144). */
  segmentEdge: 512,
  /** Loading the model longer than this: the row is not offered (the booth goes on without it). */
  loadTimeoutMs: 20_000,
  /**
   * On the choice screen the people of each photo are found ahead, starting this long after the
   * screen opened (its first paint and its pictures come first), one photo per turn.
   */
  aheadDelayMs: 400,
  /** The composites kept per photo (the latest backdrops); every mask is kept. */
  keptPerPhoto: 2,
  /** One photo longer than this: the backdrop is given up for this guest. */
  photoTimeoutMs: 8_000,
} as const;
