import { chooseFraming, placeBackdrop, type Framing, type Placement } from "./placement";
import {
  MODELS,
  PROFILES,
  RUN_LIMITS,
  type BackdropFormat,
  type CleanupMode,
  type FringeMode,
  type ProfileId,
  type RefineMode,
  type RunLimits,
} from "./config";
import { compositeOver } from "./composite";
import { estimateEdgeColour, type FringeReport, type FringeResult } from "./fringe";
import { removeIslands, type IslandReport, type IslandResult } from "./islands";
import { requireUsableMask, type MaskReport } from "./mask";
import { refineAlpha } from "./refine";
import {
  LabError,
  asLabError,
  type BackdropPlate,
  type CaptureFrame,
  type LabErrorCode,
  type MatteAdapter,
  type MatteEnvelope,
  type Plane,
  type RenderRequest,
  type Rgba,
  type StageTimings,
} from "./types";

/**
 * The lab's session rules, with nothing of the browser in them (every outside thing is handed
 * in), so each rule below is a unit test:
 *
 * - One inference at a time. A model that cannot be interrupted keeps the slot until it has
 *   really finished, whatever happened to the job that started it.
 * - A result is applied only to the session, generation and render revision that asked for it.
 *   Anything that arrives late is dropped, never shown and never delivered.
 * - An output exists only as a finished, hashed JPEG. There is no path from a failure to "the
 *   original picture instead": a job that fails leaves nothing behind.
 * - A matte is reused while only the backdrop changes, and never across captures, sessions,
 *   models or settings.
 * - The mock QR hands out exactly the bytes it was issued for, and is issued only for a verified
 *   output of the session that is on screen.
 */

export type AdapterId = MatteEnvelope["modelId"] | "synthetic-residual";

export interface LabDeps {
  adapters: Partial<Record<AdapterId, MatteAdapter>>;
  loadBackdrop(id: string, profile: ProfileId, format: BackdropFormat): Promise<BackdropPlate>;
  encodeJpeg(image: Rgba, quality: number): Promise<Uint8Array>;
  sha256(bytes: Uint8Array): Promise<string>;
  /** Monotonic milliseconds, for timings. */
  now(): number;
  /** Wall-clock milliseconds, for the mock link's lifetime. */
  wallClock(): number;
  newId(prefix: string): string;
  /** Lets the page breathe between two stages (and lets a reset land). */
  pause(): Promise<void>;
  limits?: Partial<RunLimits>;
}

export type JobState = "queued" | "running" | "verified" | "failed" | "canceled" | "stale";

export interface Job {
  jobId: string;
  sessionId: string;
  generation: number;
  captureId: string;
  adapterId: AdapterId;
  renderRevision: string;
  request: LabRenderRequest;
  state: JobState;
  error: { code: LabErrorCode; detail: string } | null;
  /** Retries this job's chain has used (the limit is one). */
  retriesUsed: number;
  retryOf: string | null;
}

export interface LabRenderRequest extends Omit<RenderRequest, "modelId"> {
  adapterId: AdapterId;
}

/** The only thing the lab ever "delivers": one finished JPEG, bound to where it came from. */
export interface OutputRecord {
  readonly outputId: string;
  readonly sessionId: string;
  readonly generation: number;
  readonly captureId: string;
  readonly jobId: string;
  readonly renderRevision: string;
  readonly adapterId: AdapterId;
  readonly backdropId: string;
  readonly assetSha256: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly state: "VERIFIED";
}

export interface RenderResult {
  job: Job;
  output: OutputRecord;
  envelope: MatteEnvelope;
  maskReport: MaskReport;
  /** The alpha that was composited: after the boundary work and whichever optional steps were asked for. */
  alpha: Plane;
  /** What loose-piece removal did; null when it was off. */
  islands: IslandReport | null;
  /** What the edge-colour step did; null when it was off. */
  edgeColour: FringeReport | null;
  composite: Rgba;
  backdrop: BackdropPlate;
  framing: Framing;
  timings: StageTimings;
}

/** One row of the metrics export: numbers, codes and ids. Never a pixel. */
export interface RunRecord {
  jobId: string;
  sessionId: string;
  generation: number;
  captureId: string;
  sourceId: string;
  adapterId: AdapterId;
  refine: RefineMode;
  cleanup: CleanupMode;
  /** What loose-piece removal did; null when it was off or the job did not get that far. */
  islands: IslandReport | null;
  fringe: FringeMode;
  placement: Placement["mode"];
  framing: Framing | null;
  /** What the edge-colour step did; null when it was off or the job did not get that far. */
  edgeColour: FringeReport | null;
  backdropId: string;
  format: BackdropFormat;
  profile: ProfileId;
  width: number;
  height: number;
  state: JobState;
  errorCode: LabErrorCode | "";
  errorDetail: string;
  retriesUsed: number;
  outputId: string;
  outputSha256: string;
  outputBytes: number;
  backdropFallback: boolean;
  timings: Partial<StageTimings>;
  mask: Partial<MaskReport>;
  runtime: string;
  backend: string;
  modelWidth: number;
  modelHeight: number;
  maskCount: number;
  memory: Record<string, number>;
}

const RETRYABLE: ReadonlySet<LabErrorCode> = new Set([
  "init",
  "infer",
  "timeout",
  "asset",
  "composite",
  "encode",
]);

export type DeliveryRefusal =
  "not_verified" | "stale_session" | "not_found" | "expired" | "hash_mismatch";

export class DeliveryError extends Error {
  constructor(readonly reason: DeliveryRefusal) {
    super(reason);
    this.name = "DeliveryError";
  }
}

interface MockLink {
  mockId: string;
  sessionId: string;
  outputId: string;
  sha256: string;
  bytes: Uint8Array;
  expiresAt: number;
}

interface Deferred {
  promise: Promise<never>;
  reject(error: LabError): void;
}
function deferred(): Deferred {
  let reject!: (error: LabError) => void;
  const promise = new Promise<never>((_, r) => (reject = r));
  // A job nobody is waiting on any more must not become an unhandled rejection.
  promise.catch(() => undefined);
  return { promise, reject };
}

export class LabController {
  sessionId: string;
  generation = 0;
  /** How many times each adapter was really asked to segment (the cache test reads this). */
  readonly inferenceCalls = new Map<AdapterId, number>();
  readonly runs: RunRecord[] = [];
  /** Forced failures still to come, for the fault drills (each call uses one up). */
  readonly faults = { composite: 0, encode: 0 };

  private readonly limits: RunLimits;
  private readonly captures = new Map<string, CaptureFrame>();
  private readonly mattes = new Map<string, { envelope: MatteEnvelope; report: MaskReport }>();
  private readonly matteInflight = new Map<
    string,
    Promise<{ envelope: MatteEnvelope; report: MaskReport; fresh: boolean }>
  >();
  private readonly alphas = new Map<string, Plane>();
  /** Alphas after loose-piece removal, kept apart from the ones it was given. */
  private readonly cleaned = new Map<string, IslandResult>();
  /** Captures with their soft edges recoloured, one per alpha they were made for. */
  private readonly recoloured = new Map<string, FringeResult>();
  private readonly outputs = new Map<string, OutputRecord>();
  private readonly wanted = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<RenderResult>>();
  private readonly jobs = new Map<string, Job>();
  private readonly cancels = new Map<string, { stop: Deferred; abort: AbortController }>();
  private readonly links = new Map<string, MockLink>();
  private readonly ready = new Set<AdapterId>();
  /** Settles when the inference that holds the slot has really ended. */
  private slot: Promise<void> = Promise.resolve();
  private slotBusy = false;
  /** Who holds the slot, and how to take it back when that executor is shut down. */
  private holder: { adapterId: AdapterId; release(): void } | null = null;

  constructor(private readonly deps: LabDeps) {
    this.limits = { ...RUN_LIMITS, ...deps.limits };
    this.sessionId = deps.newId("session");
  }

  // ── session ────────────────────────────────────────────────────────────────────────────────

  /**
   * Ends the session: every job of it is cancelled, every picture, matte and output of it is
   * let go, and a new session id begins. Mock links already issued stay bound to their own
   * bytes until they expire; nothing new can be issued for the old session.
   */
  reset(): void {
    for (const [jobId] of this.cancels) this.stop(jobId, new LabError("stale", "session_reset"));
    this.generation += 1;
    this.sessionId = this.deps.newId("session");
    this.captures.clear();
    this.mattes.clear();
    this.matteInflight.clear();
    this.alphas.clear();
    this.cleaned.clear();
    this.recoloured.clear();
    this.outputs.clear();
    this.wanted.clear();
    this.inflight.clear();
  }

  /**
   * `reset`, and the mock links, the adapters and the run log too: nothing of any session is
   * left. (`reset` keeps the run log on purpose: it is the benchmark's record, ids, times and
   * codes only, and one export covers several sessions.)
   */
  purge(): void {
    this.reset();
    this.links.clear();
    this.runs.length = 0;
    for (const [id, adapter] of Object.entries(this.deps.adapters)) {
      adapter?.dispose();
      this.ready.delete(id as AdapterId);
    }
  }

  /**
   * Shuts an adapter's executor down (its model is closed, its request dropped) and, if it was
   * the one holding the slot, frees the slot: the only way past a model that never answers.
   * The adapter starts again from nothing the next time it is asked.
   */
  terminate(adapterId: AdapterId): void {
    this.deps.adapters[adapterId]?.dispose();
    this.ready.delete(adapterId);
    if (this.holder?.adapterId === adapterId) this.holder.release();
  }

  get inferenceBusy(): boolean {
    return this.slotBusy;
  }

  /** Bytes of pictures and planes this session is holding, by kind. */
  heldBytes(): Record<string, number> {
    const sum = (values: Iterable<{ data: { byteLength: number } }>) => {
      let total = 0;
      for (const v of values) total += v.data.byteLength;
      return total;
    };
    let outputs = 0;
    for (const o of this.outputs.values()) outputs += o.bytes.byteLength;
    let links = 0;
    for (const l of this.links.values()) links += l.bytes.byteLength;
    return {
      captures: sum(this.captures.values()),
      mattes: sum([...this.mattes.values()].map((m) => m.envelope.mask)),
      alphas: sum(this.alphas.values()) + sum([...this.cleaned.values()].map((c) => c.alpha)),
      edgeColours:
        sum([...this.recoloured.values()].map((c) => c.foreground)) +
        sum([...this.recoloured.values()].map((c) => c.alpha)),
      outputs,
      mockLinks: links,
    };
  }

  addCapture(frame: CaptureFrame): string {
    const profile = PROFILES[frame.profile];
    if (frame.width !== profile.width || frame.height !== profile.height) {
      throw new LabError("decode", "capture_size");
    }
    if (frame.data.length !== frame.width * frame.height * 4)
      throw new LabError("decode", "capture_bytes");
    this.captures.set(frame.captureId, frame);
    return frame.captureId;
  }

  capture(captureId: string): CaptureFrame | undefined {
    return this.captures.get(captureId);
  }

  // ── keys ───────────────────────────────────────────────────────────────────────────────────

  private matteKey(frame: CaptureFrame, adapterId: AdapterId): string {
    const model = adapterId === "modnet" || adapterId === "selfie" ? MODELS[adapterId] : null;
    return JSON.stringify([
      this.sessionId,
      this.generation,
      frame.captureId,
      frame.sourceSha256,
      frame.orientation,
      frame.orientedBy,
      frame.mirrored,
      frame.fit,
      frame.profile,
      frame.width,
      frame.height,
      adapterId,
      model?.weightsSha256 ?? adapterId,
      model ? `${model.inputWidth}x${model.inputHeight}` : "",
    ]);
  }

  /** What one finished picture is: the matte, how it was refined, what it stands on, how it is encoded. */
  renderRevision(request: LabRenderRequest, assetSha256 = ""): string {
    const frame = this.captures.get(request.captureId);
    return JSON.stringify([
      frame ? this.matteKey(frame, request.adapterId) : `missing:${request.captureId}`,
      request.refine,
      request.cleanup ?? "off",
      request.fringe ?? "off",
      request.placement ?? { mode: "original" },
      request.backdropId,
      request.format,
      assetSha256,
      this.limits.jpegQuality,
    ]);
  }

  private paneKey(request: LabRenderRequest): string {
    return `${request.captureId}|${request.adapterId}`;
  }

  // ── jobs ───────────────────────────────────────────────────────────────────────────────────

  job(jobId: string): Job | undefined {
    return this.jobs.get(jobId);
  }

  private stop(jobId: string, error: LabError): void {
    const handle = this.cancels.get(jobId);
    const job = this.jobs.get(jobId);
    if (!handle || !job) return;
    if (this.deps.adapters[job.adapterId]?.cancel === "abortable") handle.abort.abort();
    handle.stop.reject(error);
  }

  /** Cancels a running or waiting job. Its inference, if it cannot be interrupted, still ends by itself. */
  cancel(jobId: string): void {
    this.stop(jobId, new LabError("cancel"));
  }

  /**
   * Asks for one finished picture. The same request made twice while the first is in flight is
   * one job. `retryOf` asks again for a job that failed at a step that can be recovered; a
   * chain gets one retry.
   */
  render(request: LabRenderRequest, options: { retryOf?: string } = {}): Promise<RenderResult> {
    const revision = this.renderRevision(request);
    const existing = this.inflight.get(revision);
    if (existing && !options.retryOf) return existing;

    let retriesUsed = 0;
    if (options.retryOf) {
      const failed = this.jobs.get(options.retryOf);
      if (
        !failed ||
        failed.sessionId !== this.sessionId ||
        failed.state !== "failed" ||
        !failed.error ||
        !RETRYABLE.has(failed.error.code) ||
        failed.retriesUsed >= this.limits.maxRetries
      ) {
        return Promise.reject(new LabError("retry_exhausted"));
      }
      retriesUsed = failed.retriesUsed + 1;
    }
    const job: Job = {
      jobId: this.deps.newId("job"),
      sessionId: this.sessionId,
      generation: this.generation,
      captureId: request.captureId,
      adapterId: request.adapterId,
      renderRevision: revision,
      request,
      state: "queued",
      error: null,
      retriesUsed,
      retryOf: options.retryOf ?? null,
    };
    this.jobs.set(job.jobId, job);
    this.wanted.set(this.paneKey(request), revision);
    const handle = { stop: deferred(), abort: new AbortController() };
    this.cancels.set(job.jobId, handle);

    const record: RunRecord = {
      jobId: job.jobId,
      sessionId: job.sessionId,
      generation: job.generation,
      captureId: request.captureId,
      sourceId: this.captures.get(request.captureId)?.sourceId ?? "",
      adapterId: request.adapterId,
      refine: request.refine,
      cleanup: request.cleanup ?? "off",
      islands: null,
      fringe: request.fringe ?? "off",
      placement: request.placement?.mode ?? "original",
      framing: null,
      edgeColour: null,
      backdropId: request.backdropId,
      format: request.format,
      profile: this.captures.get(request.captureId)?.profile ?? "standard",
      width: this.captures.get(request.captureId)?.width ?? 0,
      height: this.captures.get(request.captureId)?.height ?? 0,
      state: "queued",
      errorCode: "",
      errorDetail: "",
      retriesUsed,
      outputId: "",
      outputSha256: "",
      outputBytes: 0,
      backdropFallback: false,
      timings: {},
      mask: {},
      runtime: "",
      backend: "",
      modelWidth: 0,
      modelHeight: 0,
      maskCount: 0,
      memory: {},
    };
    this.runs.push(record);

    const promise = this.work(job, handle, record)
      .then((result) => {
        job.state = "verified";
        record.state = "verified";
        return result;
      })
      .catch((error: unknown) => {
        const lab = asLabError(error, "infer");
        job.state = lab.code === "cancel" ? "canceled" : lab.code === "stale" ? "stale" : "failed";
        job.error = { code: lab.code, detail: lab.detail };
        record.state = job.state;
        record.errorCode = lab.code;
        record.errorDetail = lab.detail;
        record.retriesUsed = job.retriesUsed;
        throw lab;
      })
      .finally(() => {
        this.cancels.delete(job.jobId);
        if (this.inflight.get(revision) === promise) this.inflight.delete(revision);
      });
    this.inflight.set(revision, promise);
    return promise;
  }

  private async work(
    job: Job,
    handle: { stop: Deferred; abort: AbortController },
    record: RunRecord,
  ): Promise<RenderResult> {
    const { request } = job;
    const started = this.deps.now();
    const live = () => {
      if (job.sessionId !== this.sessionId || job.generation !== this.generation) {
        throw new LabError("stale", "session");
      }
    };
    const current = () => {
      live();
      if (this.wanted.get(this.paneKey(request)) !== job.renderRevision) {
        throw new LabError("stale", "revision");
      }
    };
    /** Waits for a step, unless the job is cancelled or its session ends first. */
    const step = <T>(work: Promise<T>): Promise<T> => Promise.race([work, handle.stop.promise]);
    /** One more try for a step that can be recovered here, if the chain has a retry left. */
    const recover = async <T>(code: LabErrorCode, run: () => T | Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        const lab = asLabError(error, code);
        if (lab.code !== code || job.retriesUsed >= this.limits.maxRetries) throw lab;
        job.retriesUsed += 1;
        current();
        return await run();
      }
    };

    job.state = "running";
    record.state = "running";
    const frame = this.captures.get(request.captureId);
    if (!frame) throw new LabError("stale", "capture");

    const plate = await step(
      this.deps
        .loadBackdrop(request.backdropId, frame.profile, request.format)
        .catch((e: unknown) => {
          throw asLabError(e, "asset");
        }),
    );
    current();
    if (plate.width !== frame.width || plate.height !== frame.height) {
      throw new LabError("asset", "backdrop_size");
    }
    record.backdropFallback = plate.fallback;

    const matteKey = this.matteKey(frame, request.adapterId);
    const cached = this.mattes.get(matteKey);
    const matte = cached
      ? { ...cached, fresh: false }
      : await step(this.matteOnce(matteKey, job, frame, handle.abort.signal));
    current();
    const { envelope, report } = matte;
    record.runtime = envelope.runtime;
    record.backend = envelope.backend;
    record.modelWidth = envelope.modelWidth;
    record.modelHeight = envelope.modelHeight;
    record.maskCount = envelope.maskCount;
    record.memory = envelope.memory;
    record.mask = report;

    const refineStart = this.deps.now();
    const alphaKey = `${matteKey}|${request.refine}`;
    let alpha = this.alphas.get(alphaKey);
    if (!alpha) {
      await step(this.deps.pause());
      current();
      alpha = refineAlpha(frame, envelope.mask, request.refine);
      requireUsableMask(alpha, frame);
      this.alphas.set(alphaKey, alpha);
    }
    if ((request.cleanup ?? "off") === "islands") {
      // Its own cache entry: the alpha without the step stays what the model and the refinement gave.
      const cleanKey = `${alphaKey}|islands`;
      let clean = this.cleaned.get(cleanKey);
      if (!clean) {
        await step(this.deps.pause());
        current();
        clean = removeIslands(alpha);
        requireUsableMask(clean.alpha, frame);
        this.cleaned.set(cleanKey, clean);
      }
      alpha = clean.alpha;
      record.islands = clean.report;
    }
    let foreground: Rgba = frame;
    if ((request.fringe ?? "off") === "estimate") {
      // The capture itself is never written to: this is a second picture, for the composite only.
      const colourKey = `${alphaKey}|${request.cleanup ?? "off"}|fringe`;
      let colour = this.recoloured.get(colourKey);
      if (!colour) {
        await step(this.deps.pause());
        current();
        colour = estimateEdgeColour(frame, alpha);
        requireUsableMask(colour.alpha, frame);
        this.recoloured.set(colourKey, colour);
      }
      foreground = colour.foreground;
      alpha = colour.alpha;
      record.edgeColour = colour.report;
    }
    const refineMs = this.deps.now() - refineStart;

    await step(this.deps.pause());
    current();
    const compositeStart = this.deps.now();
    const { composite, backdrop, framing } = await recover("composite", () => {
      if (this.faults.composite > 0) {
        this.faults.composite -= 1;
        throw new LabError("composite", "forced");
      }
      const framing = chooseFraming(
        plate.backdropId,
        alpha,
        request.placement ?? { mode: "original" },
      );
      const backdrop = placeBackdrop(plate, framing);
      return { composite: compositeOver(foreground, backdrop, alpha), backdrop, framing };
    });
    record.framing = framing;
    const compositeMs = this.deps.now() - compositeStart;

    await step(this.deps.pause());
    current();
    const encodeStart = this.deps.now();
    const bytes = await recover("encode", async () => {
      if (this.faults.encode > 0) {
        this.faults.encode -= 1;
        throw new LabError("encode", "forced");
      }
      const encoded = await step(
        this.deps.encodeJpeg(composite, this.limits.jpegQuality).catch((e: unknown) => {
          throw asLabError(e, "encode");
        }),
      );
      if (encoded.length < 4 || encoded[0] !== 0xff || encoded[1] !== 0xd8) {
        throw new LabError("encode", "not_jpeg");
      }
      return encoded;
    });
    // The record keeps its own copy: nothing that happens to the encoder's buffer can change it.
    const frozen = bytes.slice();
    const sha256 = await step(this.deps.sha256(frozen));
    const encodeMs = this.deps.now() - encodeStart;
    current();

    const output: OutputRecord = Object.freeze({
      outputId: this.deps.newId("output"),
      sessionId: job.sessionId,
      generation: job.generation,
      captureId: frame.captureId,
      jobId: job.jobId,
      renderRevision: job.renderRevision,
      adapterId: request.adapterId,
      backdropId: backdrop.backdropId,
      assetSha256: backdrop.assetSha256,
      width: composite.width,
      height: composite.height,
      bytes: frozen,
      sha256,
      state: "VERIFIED" as const,
    });
    this.outputs.set(output.outputId, output);

    const t = envelope.timings;
    const timings: StageTimings = {
      initMs: matte.fresh ? t.initMs : 0,
      preprocessMs: matte.fresh ? t.preprocessMs : 0,
      inferMs: matte.fresh ? t.inferMs : 0,
      readbackMs: matte.fresh ? t.readbackMs : 0,
      firstInference: matte.fresh && t.firstInference,
      refineMs,
      compositeMs,
      encodeMs,
      totalMs: this.deps.now() - started,
      matteFromCache: !matte.fresh,
    };
    record.timings = timings;
    record.outputId = output.outputId;
    record.outputSha256 = sha256;
    record.outputBytes = frozen.byteLength;
    record.retriesUsed = job.retriesUsed;
    return {
      job,
      output,
      envelope,
      maskReport: report,
      alpha,
      islands: record.islands,
      edgeColour: record.edgeColour,
      composite,
      backdrop,
      framing,
      timings,
    };
  }

  /** One inference for one matte key, however many renders are waiting for it. */
  private matteOnce(
    key: string,
    job: Job,
    frame: CaptureFrame,
    signal: AbortSignal,
  ): Promise<{ envelope: MatteEnvelope; report: MaskReport; fresh: boolean }> {
    const waiting = this.matteInflight.get(key);
    if (waiting) return waiting;
    const generation = this.generation;
    const promise = this.infer(job, frame, signal)
      .then((found) => {
        // A matte that comes back after its session ended is not kept for anyone.
        if (generation === this.generation && job.sessionId === this.sessionId) {
          this.mattes.set(key, found);
        }
        return { ...found, fresh: true };
      })
      .finally(() => {
        if (this.matteInflight.get(key) === promise) this.matteInflight.delete(key);
      });
    promise.catch(() => undefined);
    this.matteInflight.set(key, promise);
    return promise;
  }

  private async infer(job: Job, frame: CaptureFrame, signal: AbortSignal) {
    const adapter = this.deps.adapters[job.adapterId];
    if (!adapter) throw new LabError("unavailable", "no_adapter");

    // Wait for the slot. The one before us frees it only when its model has really stopped.
    const before = this.slot;
    let free!: () => void;
    this.slot = new Promise<void>((resolve) => (free = resolve));
    await before;
    this.slotBusy = true;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (this.holder?.release === release) this.holder = null;
      this.slotBusy = false;
      free();
    };
    this.holder = { adapterId: job.adapterId, release };

    let running: Promise<MatteEnvelope> | null = null;
    try {
      if (job.sessionId !== this.sessionId || job.generation !== this.generation) {
        throw new LabError("stale", "session");
      }
      if (signal.aborted) throw new LabError("cancel");
      if (!this.ready.has(job.adapterId)) {
        const init = async () => {
          await this.timed(adapter.init(signal), this.limits.initTimeoutMs, "init");
        };
        try {
          await init();
        } catch (error) {
          const lab = asLabError(error, "init");
          if (lab.code !== "init" || job.retriesUsed >= this.limits.maxRetries) throw lab;
          job.retriesUsed += 1;
          await init();
        }
        this.ready.add(job.adapterId);
      }
      this.inferenceCalls.set(job.adapterId, (this.inferenceCalls.get(job.adapterId) ?? 0) + 1);
      running = adapter.segment(frame, signal);
      const envelope = await this.timed(running, this.limits.inferTimeoutMs, "infer");
      const expected = envelope.transform.outputAtCaptureSize
        ? { width: frame.width, height: frame.height }
        : { width: envelope.modelWidth, height: envelope.modelHeight };
      if (envelope.inputWidth !== frame.width || envelope.inputHeight !== frame.height) {
        throw new LabError("quality", "envelope_input");
      }
      if (job.adapterId === "modnet" || job.adapterId === "selfie") {
        if (envelope.weightsSha256 !== MODELS[job.adapterId].weightsSha256) {
          throw new LabError("unavailable", "weights_sha");
        }
      }
      const report = requireUsableMask(envelope.mask, expected);
      return { envelope, report };
    } finally {
      // If the model is still going (a timeout on one that cannot be interrupted), the slot is
      // not ours to give away yet.
      if (running) running.then(release, release);
      else release();
    }
  }

  private timed<T>(work: Promise<T>, ms: number, stage: "init" | "infer"): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new LabError("timeout", stage)), ms);
      work.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(asLabError(error, stage));
        },
      );
    });
  }

  // ── outputs and the mock delivery ──────────────────────────────────────────────────────────

  output(outputId: string): OutputRecord | undefined {
    return this.outputs.get(outputId);
  }

  /**
   * A mock QR for one output. Only a verified output of the session on screen gets one; a
   * candidate, a failure, a cancelled job or anything of an earlier session has no record here
   * to ask for, so there is nothing a caller could pass to get the original picture out.
   */
  issueMockLink(outputId: string): string {
    const output = this.outputs.get(outputId);
    if (!output || output.state !== "VERIFIED") throw new DeliveryError("not_verified");
    if (output.sessionId !== this.sessionId || output.generation !== this.generation) {
      throw new DeliveryError("stale_session");
    }
    const mockId = this.deps.newId("mockqr");
    this.links.set(mockId, {
      mockId,
      sessionId: output.sessionId,
      outputId: output.outputId,
      sha256: output.sha256,
      bytes: output.bytes.slice(),
      expiresAt: this.deps.wallClock() + this.limits.mockLinkTtlMs,
    });
    return mockId;
  }

  /** What a mock QR gives: its own bytes, hashed again on the way out, or a refusal. */
  async readMockLink(mockId: string) {
    const link = this.links.get(mockId);
    if (!link) throw new DeliveryError("not_found");
    if (this.deps.wallClock() >= link.expiresAt) {
      this.links.delete(mockId);
      throw new DeliveryError("expired");
    }
    const sha256 = await this.deps.sha256(link.bytes);
    if (sha256 !== link.sha256) throw new DeliveryError("hash_mismatch");
    return {
      bytes: link.bytes.slice(),
      sha256,
      sessionId: link.sessionId,
      outputId: link.outputId,
    };
  }
}
