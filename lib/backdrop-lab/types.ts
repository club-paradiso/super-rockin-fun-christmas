import type { Placement } from "./placement";
import type {
  BackdropFormat,
  CleanupMode,
  FringeMode,
  ModelId,
  ProfileId,
  RefineMode,
} from "./config";

/** Why a job did not produce an output. One code per job, never free text from a runtime. */
export type LabErrorCode =
  | "init"
  | "decode"
  | "infer"
  | "quality"
  | "composite"
  | "encode"
  | "timeout"
  | "stale"
  | "cancel"
  | "unavailable"
  | "memory"
  | "retry_exhausted"
  | "asset";

export class LabError extends Error {
  constructor(
    readonly code: LabErrorCode,
    /** A short machine-readable detail (e.g. `mask_empty`), never a picture or a path. */
    readonly detail: string = "",
  ) {
    super(detail ? `${code}:${detail}` : code);
    this.name = "LabError";
  }
}

export const asLabError = (error: unknown, fallback: LabErrorCode): LabError => {
  if (error instanceof LabError) return error;
  // An allocation that failed is the nearest thing a page sees to running out of memory.
  if (error instanceof RangeError) return new LabError("memory", "allocation");
  return new LabError(fallback, error instanceof Error ? error.name : "unknown");
};

/** A straight-alpha, sRGB-encoded, 8-bit picture: R G B A per pixel, rows top to bottom. */
export interface Rgba {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** One value per pixel in [0, 1], rows top to bottom, left to right, origin top left. */
export interface Plane {
  width: number;
  height: number;
  data: Float32Array;
}

export type FitMode = "cover" | "pad";

/** A test picture brought into the capture's own coordinates: upright, 4:3, mirrored or not. */
export interface CaptureFrame extends Rgba {
  captureId: string;
  /** What was read: a fixture id, or `import` for a file somebody chose (its name is not kept). */
  sourceId: string;
  /** SHA-256 of the bytes that were decoded, or of the pixels for a drawn fixture. */
  sourceSha256: string;
  /** EXIF orientation of the file (1 when there is none). */
  orientation: number;
  /** Who turned the picture upright: the browser's decoder, the lab, or nobody (orientation 1). */
  orientedBy: "browser" | "lab" | "none";
  mirrored: boolean;
  fit: FitMode;
  profile: ProfileId;
}

/** How model pixels relate to capture pixels. Both adapters stretch; neither pads. */
export interface ModelTransform {
  kind: "stretch";
  /** model px per capture px, per axis */
  scaleX: number;
  scaleY: number;
  flipX: false;
  /** Whether the runtime already brought the output back to capture size. */
  outputAtCaptureSize: boolean;
}

export interface MatteTimings {
  /** Creating the model in this page or process. 0 when it was already up. */
  initMs: number;
  preprocessMs: number;
  inferMs: number;
  readbackMs: number;
  /** True for the first inference after that init. */
  firstInference: boolean;
}

/** What every adapter returns: the model's own output with everything needed to place it. */
export interface MatteEnvelope {
  version: 1;
  modelId: ModelId | "synthetic";
  /** `person-confidence` is a probability of "person"; `matte-estimate` an alpha estimate. */
  outputKind: "person-confidence" | "matte-estimate" | "ground-truth";
  weightsSha256: string;
  runtime: string;
  backend: string;
  inputWidth: number;
  inputHeight: number;
  modelWidth: number;
  modelHeight: number;
  /** How many confidence masks the runtime gave, and which one was read. */
  maskCount: number;
  maskIndex: number;
  transform: ModelTransform;
  mask: Plane;
  timings: MatteTimings;
  /** Memory the adapter can speak for, each named for what it is. */
  memory: Record<string, number>;
}

export interface MatteAdapter {
  readonly modelId: MatteEnvelope["modelId"];
  /** `none`: a started inference runs to its end and the slot stays taken until then. */
  readonly cancel: "none" | "abortable";
  /** Brings the model up. Safe to call again. */
  init(signal?: AbortSignal): Promise<void>;
  segment(frame: CaptureFrame, signal?: AbortSignal): Promise<MatteEnvelope>;
  dispose(): void;
}

export interface BackdropPlate extends Rgba {
  backdropId: string;
  /** SHA-256 of the file as the manifest lists it, checked against the bytes that were read. */
  assetSha256: string;
  profile: ProfileId;
  format: BackdropFormat;
  /** True when the JPEG stood in because the WebP could not be used. */
  fallback: boolean;
  releaseStatus: string;
}

export interface RenderRequest {
  captureId: string;
  modelId: MatteEnvelope["modelId"];
  refine: RefineMode;
  /** Loose-piece removal after the boundary work. Left out means "off". */
  cleanup?: CleanupMode;
  /** Edge colour estimated from the solid pixels beside it. Left out means "off". */
  fringe?: FringeMode;
  placement?: Placement;
  backdropId: string;
  format: BackdropFormat;
}

export interface StageTimings extends MatteTimings {
  refineMs: number;
  compositeMs: number;
  encodeMs: number;
  totalMs: number;
  /** Whether the matte came from this session's cache (then init/infer are 0). */
  matteFromCache: boolean;
}
