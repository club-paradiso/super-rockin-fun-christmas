import {
  FRINGE,
  ISLANDS,
  LAB_VERSION,
  MARKER_LIMITS,
  MASK_LIMITS,
  MEDIAPIPE_VERSION,
  MODELS,
  PLACEMENT,
  REFINE,
  RUN_LIMITS,
} from "./config";
import type { MarkerReading } from "./fixtures";
import type { RunRecord } from "./session";

/**
 * What leaves the lab when somebody presses "export": the environment, the configuration, the
 * timings, the error codes and the ids. Never a picture, a mask, a file name or a path: the
 * builders below copy named fields only, so a new field has to be added here on purpose.
 */
export interface LabEnvironment {
  userAgent: string;
  /** Typed in by the person running the check; a browser cannot know its own device. */
  deviceLabel: string;
  capabilities: Record<string, string | number | boolean | null>;
}

export interface MarkerRow extends MarkerReading {
  jobId: string;
  /** `plate` for the whole 4:3 output, else a slot key. */
  view: string;
}

const round = (v: number | undefined) =>
  typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;

function runRow(r: RunRecord) {
  const t = r.timings;
  const m = r.mask;
  return {
    jobId: r.jobId,
    sessionId: r.sessionId,
    generation: r.generation,
    captureId: r.captureId,
    sourceId: r.sourceId,
    adapterId: r.adapterId,
    refine: r.refine,
    cleanup: r.cleanup,
    islandsFound: r.islands?.found ?? null,
    islandsRemoved: r.islands?.removed ?? null,
    islandsRemovedShare: r.islands ? round(r.islands.removedShare * 100) : null,
    fringe: r.fringe,
    edgeColourChangedShare: r.edgeColour ? round(r.edgeColour.changedShare * 100) : null,
    edgeColourLeftShare: r.edgeColour ? round(r.edgeColour.leftShare * 100) : null,
    edgeColourMeanChange: r.edgeColour ? round(r.edgeColour.meanChange) : null,
    edgeAlphaLoweredShare: r.edgeColour ? round(r.edgeColour.loweredShare * 100) : null,
    edgeAlphaMeanDrop: r.edgeColour ? round(r.edgeColour.meanDrop) : null,
    placement: r.placement,
    backdropZoom: r.framing?.zoom ?? null,
    backdropCropX: r.framing?.x ?? null,
    backdropCropY: r.framing?.y ?? null,
    backdropFlip: r.framing?.flip ?? null,
    backdropId: r.backdropId,
    backdropFormat: r.format,
    backdropFallback: r.backdropFallback,
    profile: r.profile,
    width: r.width,
    height: r.height,
    state: r.state,
    errorCode: r.errorCode,
    errorDetail: r.errorDetail,
    retriesUsed: r.retriesUsed,
    outputId: r.outputId,
    outputSha256: r.outputSha256,
    outputBytes: r.outputBytes,
    runtime: r.runtime,
    backend: r.backend,
    modelWidth: r.modelWidth,
    modelHeight: r.modelHeight,
    maskCount: r.maskCount,
    matteFromCache: t.matteFromCache ?? null,
    firstInference: t.firstInference ?? null,
    initMs: round(t.initMs),
    preprocessMs: round(t.preprocessMs),
    inferMs: round(t.inferMs),
    readbackMs: round(t.readbackMs),
    refineMs: round(t.refineMs),
    compositeMs: round(t.compositeMs),
    encodeMs: round(t.encodeMs),
    totalMs: round(t.totalMs),
    maskFailure: m.failure ?? "",
    maskFlags: (m.flags ?? []).join("+"),
    maskCoverage: round((m.coverage ?? NaN) * 100),
    maskSoftShare: round((m.softShare ?? NaN) * 100),
    maskPieces: m.pieces ?? null,
    maskHoles: m.holes ?? null,
    memory: Object.fromEntries(
      Object.entries(r.memory).map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : null]),
    ),
  };
}

export function buildExport(input: {
  environment: LabEnvironment;
  runs: readonly RunRecord[];
  markers: readonly MarkerRow[];
  heldBytes: Record<string, number>;
  responsiveness: { samples: number; longestBlockMs: number };
  exportedAt: string;
}) {
  return {
    kind: "studio-shalom-backdrop-lab",
    labVersion: LAB_VERSION,
    status: "PROVISIONAL",
    exportedAt: input.exportedAt,
    environment: {
      userAgent: input.environment.userAgent,
      deviceLabel: input.environment.deviceLabel,
      capabilities: { ...input.environment.capabilities },
    },
    configuration: {
      models: Object.values(MODELS).map((model) => ({
        id: model.id,
        weightsSha256: model.weightsSha256,
        weightsBytes: model.weightsBytes,
        input: `${model.inputWidth}x${model.inputHeight}`,
        outputKind: model.outputKind,
      })),
      mediapipe: MEDIAPIPE_VERSION,
      refine: REFINE,
      islands: ISLANDS,
      fringe: FRINGE,
      placement: PLACEMENT,
      maskLimits: MASK_LIMITS,
      markerLimits: MARKER_LIMITS,
      runLimits: RUN_LIMITS,
    },
    sampleCount: input.runs.length,
    runs: input.runs.map(runRow),
    markers: input.markers.map((m) => ({
      jobId: m.jobId,
      view: m.view,
      markerId: m.id,
      kind: m.kind,
      role: m.role,
      pixels: m.pixels,
      contrast: round(m.contrast),
      value: round(m.value),
      verdict: m.verdict,
    })),
    heldBytes: { ...input.heldBytes },
    responsiveness: { ...input.responsiveness },
  };
}

const cell = (value: unknown): string => {
  const text =
    value === null || value === undefined
      ? ""
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** The runs as CSV, one row per job, the same named fields as the JSON. */
export function runsCsv(runs: readonly RunRecord[]): string {
  const rows = runs.map(runRow);
  const head = Object.keys(
    rows[0] ??
      runRow({
        timings: {},
        mask: {},
        memory: {},
      } as unknown as RunRecord),
  );
  return (
    [
      head.join(","),
      ...rows.map((r) => head.map((k) => cell((r as Record<string, unknown>)[k])).join(",")),
    ].join("\n") + "\n"
  );
}
