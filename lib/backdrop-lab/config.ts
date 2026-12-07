/**
 * Every number and pinned identity of the backdrop lab. Nothing in lib/backdrop-lab carries a
 * tuning value of its own. Status of everything here: PROVISIONAL (docs/BACKDROP_LAB.md).
 */
export const LAB_VERSION = 1;

/** The shot's shape, as the booth takes it (KIOSK_CONFIG.captureAspect; held by a unit test). */
export const CAPTURE_ASPECT = 4 / 3;

export const PROFILES = {
  standard: { id: "standard", label: "Standard 1440×1080", width: 1440, height: 1080 },
  legacy: { id: "legacy", label: "Legacy 960×720", width: 960, height: 720 },
} as const;
export type ProfileId = keyof typeof PROFILES;

export type BackdropFormat = "webp" | "jpeg";

/** The six backdrops of the lab subset, in the manifest's order. */
export const LAB_BACKDROP_IDS = ["01", "02", "04", "12", "14", "15"] as const;

/**
 * The two candidates, pinned. A file whose SHA-256 differs is refused by the lab host and by the
 * page: a run is only comparable when it names exactly these bytes.
 */
export const MODELS = {
  modnet: {
    id: "modnet",
    label: "MODNet photographic (ONNX, native CPU on the lab host)",
    role: "quality baseline",
    weightsSha256: "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
    weightsBytes: 25_888_640,
    weightsUrl: "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx",
    hostPath: "models/modnet.onnx",
    /** NCHW, RGB in [-1, 1], width × height. */
    inputWidth: 672,
    inputHeight: 512,
    outputKind: "matte-estimate",
  },
  selfie: {
    id: "selfie",
    label: "MediaPipe Image Segmenter 0.10.21 · SelfieSegmenter Landscape",
    role: "lightweight compatibility candidate",
    weightsSha256: "490e9ea734313e0de10fa0cd9e3c6133e36ea4db2b7a49bde9ef019f72796b8e",
    weightsBytes: 250_177,
    weightsUrl:
      "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite",
    hostPath: "models/selfie_landscape.tflite",
    inputWidth: 256,
    inputHeight: 144,
    outputKind: "person-confidence",
  },
} as const;
export type ModelId = keyof typeof MODELS;

export const MEDIAPIPE_VERSION = "0.10.21";
/** The non-SIMD runtime the booth already serves (public/retouch/NOTICE.md). */
export const MEDIAPIPE_NOSIMD = {
  wasmLoaderPath: "/retouch/mediapipe/vision_wasm_nosimd_internal.js",
  wasmBinaryPath: "/retouch/mediapipe/vision_wasm_nosimd_internal.wasm",
} as const;

/** Work blocks, not a change in the guided filter's sampling scale. */
export const GUIDE_TILE = 64;
export const REFINE = {
  /** Research baseline (benchmark.py edge_refine): luminance guide, radius 4, eps 1e-3. */
  guided: { radius: 4, eps: 1e-3, keepBelow: 0.03, keepAbove: 0.97 },
  /** Joint bilateral upsampling from the model grid, guided by the capture's colour. */
  edge: { radius: 2, sigmaSpatial: 1.2, sigmaRange: 0.1 },
  /** Diagnostic only: where the binary view cuts. Never part of the alpha path. */
  thresholdView: 0.5,
} as const;
/**
 * Loose-piece removal (lib/backdrop-lab/islands.ts), an optional step after the boundary work.
 * PROVISIONAL numbers, chosen on five test pictures; not tuned on a guest's photo.
 */
export const ISLANDS = {
  /** An island is alpha above this, 8-connected. */
  core: 0.5,
  /** The soft rim that goes with its nearest island is alpha above this. */
  rim: 0.02,
  /** An island at least this share of the largest one stays, wherever it is. */
  keepRatio: 0.2,
} as const;
export type CleanupMode = "off" | "islands";
export const CLEANUP_MODES: readonly CleanupMode[] = ["off", "islands"];

/**
 * Edge work from the picture's own colours (lib/backdrop-lab/fringe.ts), an optional step
 * before the composite.
 * PROVISIONAL numbers, chosen on five test pictures; not tuned on a guest's photo.
 */
export const FRINGE = {
  /** Alpha at or below this is not an edge: such a pixel adds under 2 % of itself to the picture. */
  from: 0.02,
  /** Alpha from here up lends its colour to the soft pixels near it. */
  solid: 0.95,
  /** Alpha from here up keeps its captured colour exactly. */
  keepAbove: 0.98,
  /** Below this the estimate is used whole; between here and `keepAbove` it hands over. */
  blendFrom: 0.8,
  /** Neighbourhoods tried in turn (pixels at capture size): the first with enough solid in it. */
  radii: [4, 12, 32],
  /** The same for the plain background behind an edge: a model's soft band can be wide. */
  wallRadii: [6, 16, 40],
  /** Least share of a neighbourhood that must be solid (or plain background) to be trusted. */
  minWeight: 0.04,
  /**
   * How far apart, in linear light, the person's and the wall's local colours must be before
   * the alpha is touched: nothing below this, in full from twice this.
   */
  minContrast: 0.08,
  /**
   * A captured colour this near the wall's (as a share of the way to the person's) is the wall:
   * a wall is not one flat colour, and the local mean is off by about this much.
   */
  wallSlack: 0.12,
  /** The colour is solved per pixel from twice this alpha up; below this, neighbours only. */
  solveFrom: 0.3,
  /** Per-channel RMS distance from the local two-colour line in linear RGB. */
  mismatchStart: 0.035,
  mismatchEnd: 0.14,
} as const;
export type FringeMode = "off" | "estimate";

export type RefineMode = "raw" | "edge" | "guided";
export const REFINE_MODES: readonly RefineMode[] = ["raw", "edge", "guided"];

export const MASK_LIMITS = {
  rangeSlack: 1e-4,
  /** A mask whose strongest value is below this has found nobody. */
  emptyPeak: 0.05,
  emptyCoverage: 0.002,
  fullCoverage: 0.98,
  /** Flags (not failures): separate pieces and holes are looked for on a grid this wide. */
  gridWidth: 192,
  fragmentMinShare: 0.002,
  holeMinShare: 0.0005,
} as const;

export const MARKER_LIMITS = {
  /** A background marker that keeps more than this share of its contrast is "left behind". */
  residual: 0.08,
  /** A held prop that lost more than this share of its contrast is "lost". */
  propLoss: 0.25,
  /** Below this contrast (8-bit levels) between marker and backdrop nothing can be measured. */
  minContrast: 6,
} as const;

export interface RunLimits {
  initTimeoutMs: number;
  inferTimeoutMs: number;
  maxRetries: number;
  jpegQuality: number;
  mockLinkTtlMs: number;
  importMaxBytes: number;
  importMaxSide: number;
}

export const RUN_LIMITS: RunLimits = {
  initTimeoutMs: 30_000,
  inferTimeoutMs: 20_000,
  /** One retry, and only of a step that can be recovered inside the same session. */
  maxRetries: 1,
  jpegQuality: 0.92,
  mockLinkTtlMs: 10 * 60_000,
  importMaxBytes: 25 * 1024 * 1024,
  importMaxSide: 8000,
};

/** Letterbox colour of the research runs (benchmark.py normalize_fixture). */
export const PAD_COLOUR = [24, 24, 24] as const;

/**
 * The slots the lab cuts to, as the Curation manifest lists them. tests/unit/backdrop-lab-slots
 * holds each against the frame data in config/frames/v2.ts.
 */
export const LAB_SLOTS = [
  { key: "native", label: "원본 4:3", width: 4, height: 3 },
  { key: "film4", label: "필름 4컷 540×372", width: 540, height: 372 },
  { key: "film35", label: "필름 35mm 468×318", width: 468, height: 318 },
  { key: "meme-yaho", label: "밈 야호 540×320", width: 540, height: 320 },
  { key: "meme-quit", label: "밈 퇴사 486×271", width: 486, height: 271 },
  { key: "meme-emoji", label: "밈 이모지 540×292 (가장 넓음)", width: 540, height: 292 },
  { key: "film3-logo", label: "필름 흑백/세피아 572×562⅔", width: 1716, height: 1688 },
  { key: "polaroid1", label: "폴라로이드 1077×1077", width: 1077, height: 1077 },
  { key: "check-red", label: "체크 빨강 344×354", width: 344, height: 354 },
  { key: "check-blue", label: "체크 파랑 316×362", width: 316, height: 362 },
] as const;
export type SlotKey = (typeof LAB_SLOTS)[number]["key"];

/** Normalized centre, radii and relative importance of details in the six research plates.
 * No automatic crop on seamless paper or the ocean window (keep all four sides of its frame). */
export const PLACEMENT = {
  manualMax: 120,
  autoZoom: [1, 1.06, 1.12],
  anchors: [0.5, 0, 1],
  samplesPerRadius: 6,
  mirrorCost: 0.035,
  zoomCost: 0.65,
  motifs: {
    // Velvet folds, village windows, prism edges, paper stars.
    "04": [
      [0.1, 0.29, 0.055, 0.25, 1],
      [0.93, 0.58, 0.055, 0.29, 1],
    ],
    "12": [
      [0.12, 0.54, 0.09, 0.15, 2],
      [0.33, 0.61, 0.07, 0.09, 1],
      [0.79, 0.59, 0.08, 0.1, 1],
      [0.94, 0.47, 0.055, 0.18, 2],
    ],
    "14": [
      [0.35, 0.58, 0.035, 0.32, 1],
      [0.685, 0.61, 0.035, 0.29, 1],
    ],
    "15": [
      [0.17, 0.24, 0.15, 0.21, 3],
      [0.755, 0.17, 0.105, 0.135, 1],
      [0.91, 0.47, 0.08, 0.14, 1],
    ],
  },
  reversible: ["12", "15"],
} as const;
