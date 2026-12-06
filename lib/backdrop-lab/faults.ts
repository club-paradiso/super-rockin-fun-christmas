import { LabError, type CaptureFrame, type MatteAdapter, type MatteEnvelope } from "./types";

/**
 * Failures on purpose, for the drills: an adapter that behaves like a model that will not
 * start, never answers, answers nonsense, or runs the page out of memory. The lab's rule for
 * every one of them is the same: no output, and never the original picture instead.
 */
export const FAULTS = [
  "none",
  "init_fail",
  "init_fail_once",
  "timeout",
  "mask_nan",
  "mask_empty",
  "mask_full",
  "mask_wrong_size",
  "mask_truncated",
  "oom",
  "composite_fail",
  "composite_fail_once",
  "encode_fail",
  "encode_fail_once",
] as const;
export type Fault = (typeof FAULTS)[number];

export function isFault(value: string | null): value is Fault {
  return (FAULTS as readonly string[]).includes(value ?? "");
}

/** Wraps an adapter so that it fails in one chosen way. `fault()` is read at each call. */
export function withFault(adapter: MatteAdapter, fault: () => Fault): MatteAdapter {
  let initFailures = 0;
  const spoil = (envelope: MatteEnvelope, kind: Fault): MatteEnvelope => {
    const { mask } = envelope;
    if (kind === "mask_nan") {
      const data = new Float32Array(mask.data);
      data[Math.floor(data.length / 2)] = NaN;
      return { ...envelope, mask: { ...mask, data } };
    }
    if (kind === "mask_empty")
      return { ...envelope, mask: { ...mask, data: new Float32Array(mask.data.length) } };
    if (kind === "mask_full") {
      return { ...envelope, mask: { ...mask, data: new Float32Array(mask.data.length).fill(1) } };
    }
    if (kind === "mask_wrong_size") {
      const width = Math.max(1, mask.width >> 1);
      const height = Math.max(1, mask.height >> 1);
      return {
        ...envelope,
        mask: { width, height, data: new Float32Array(width * height).fill(0.5) },
      };
    }
    if (kind === "mask_truncated") {
      return {
        ...envelope,
        mask: { ...mask, data: mask.data.slice(0, Math.floor(mask.data.length / 2)) },
      };
    }
    return envelope;
  };
  return {
    modelId: adapter.modelId,
    cancel: adapter.cancel,
    async init(signal) {
      const kind = fault();
      if (kind === "init_fail") throw new LabError("init", "forced");
      if (kind === "init_fail_once" && initFailures === 0) {
        initFailures += 1;
        throw new LabError("init", "forced_once");
      }
      await adapter.init(signal);
    },
    async segment(frame: CaptureFrame, signal?: AbortSignal) {
      const kind = fault();
      if (kind === "timeout") return new Promise<MatteEnvelope>(() => undefined);
      // What a page sees when an allocation cannot be met; a stand-in, not a real OOM.
      if (kind === "oom") throw new RangeError("Array buffer allocation failed");
      return spoil(await adapter.segment(frame, signal), kind);
    },
    dispose: () => adapter.dispose(),
  };
}
