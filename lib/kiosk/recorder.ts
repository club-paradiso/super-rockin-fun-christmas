import { VIDEO_MIMES, baseVideoMime, type VideoMime } from "@/lib/video/format";

/**
 * Session video for the booth (D72, D129): a silent clip of the whole shooting, one file per
 * session.
 *
 * One MediaRecorder runs for the session: `record()` from the first countdown, `pause()` only
 * while the camera is taken again (then `record()` goes on in the same file), `finish()` when
 * shooting is over. Paused time is not in the file. The stream it is given is normally the
 * booth's framed copy of the camera (`lib/kiosk/video-canvas.ts`: mirrored and cut to the frame's
 * slot like the photo), else the camera stream itself.
 *
 * Limits: at `maxSeconds`, or when the next second might pass `maxBytes`, the file is closed
 * there and kept (the end of a long session is left out, the clip stays). Only a file that is
 * over the byte cap anyway is dropped: a server would refuse it (413).
 *
 * Strictly best-effort. Every method is safe to call in any state and never throws: when the
 * browser cannot record, something fails, or the result is over the size cap, `finish()` gives
 * null and the session simply has no video. Photography never waits for anything in here.
 *
 * No DOM types are required: the MediaRecorder is injected, so Vitest drives this with a fake.
 */
export interface RecorderLike {
  readonly state: "inactive" | "recording" | "paused";
  readonly mimeType: string;
  start(timesliceMs?: number): void;
  pause(): void;
  resume(): void;
  stop(): void;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface RecorderEnv<Stream> {
  /** `new MediaRecorder(stream, options)`. Never asked for audio: the stream has no audio track. */
  create(stream: Stream, options: { mimeType: string; videoBitsPerSecond: number }): RecorderLike;
  isTypeSupported(mime: string): boolean;
}

export interface RecorderLimits {
  maxSeconds: number;
  maxBytes: number;
  bitsPerSecond: number;
}

export interface RecordedVideo {
  mime: VideoMime;
  blob: Blob;
  seconds: number;
}

/** MP4 when the browser can record it (plays on every phone), else WebM, else nothing. */
export function pickVideoMime(isTypeSupported: (mime: string) => boolean): VideoMime | null {
  for (const mime of VIDEO_MIMES) {
    try {
      if (isTypeSupported(mime)) return mime;
    } catch {
      // A broken implementation counts as "not supported".
    }
  }
  return null;
}

/** The browser's own MediaRecorder, or null where there is none (then no video is made). */
export function browserRecorderEnv(): RecorderEnv<MediaStream> | null {
  if (typeof MediaRecorder === "undefined") return null;
  return {
    create: (stream, options) => new MediaRecorder(stream, options) as unknown as RecorderLike,
    isTypeSupported: (mime) => MediaRecorder.isTypeSupported(mime),
  };
}

/** `?video=0` on the booth address: no session video on this booth (D129, a staff check). */
export function videoOffInAddress(
  search: string = typeof location === "undefined" ? "" : location.search,
): boolean {
  try {
    return new URLSearchParams(search).get("video") === "0";
  } catch {
    return false;
  }
}

/** Chunks arrive this often while recording, so the size is known before the next shot. */
const TIMESLICE_MS = 1000;
/** How long finish() waits for the recorder's last chunk before giving up. */
const STOP_TIMEOUT_MS = 4000;
/** How much more recording the size check keeps room for (chunks arrive every second). */
const HEADROOM_SECONDS = 2;

interface Take<Stream> {
  stream: Stream;
  recorder: RecorderLike;
  mime: VideoMime;
  chunks: Blob[];
  bytes: number;
  /** Recorded so far, not counting a segment that is still running. */
  ms: number;
  segmentStart: number | null;
  failed: boolean;
  /** Closed early at a limit: what is there is kept, nothing more is added. */
  sealed: boolean;
  stopped: Promise<void>;
}

export class SessionRecorder<Stream = MediaStream> {
  private take: Take<Stream> | null = null;

  constructor(
    private readonly env: RecorderEnv<Stream> | null,
    private readonly limits: RecorderLimits,
    private readonly now: () => number = Date.now,
  ) {}

  /** True while a segment is being recorded. */
  get recording(): boolean {
    return this.take?.segmentStart != null;
  }

  private begin(stream: Stream): Take<Stream> | null {
    if (!this.env) return null;
    const mime = pickVideoMime(this.env.isTypeSupported);
    if (!mime) return null;
    const recorder = this.env.create(stream, {
      mimeType: mime,
      videoBitsPerSecond: this.limits.bitsPerSecond,
    });
    let resolveStopped = () => {};
    const take: Take<Stream> = {
      stream,
      recorder,
      // Browsers report e.g. "video/webm;codecs=vp8"; only the container matters to us.
      mime: baseVideoMime(recorder.mimeType) ?? mime,
      chunks: [],
      bytes: 0,
      ms: 0,
      segmentStart: null,
      failed: false,
      sealed: false,
      stopped: new Promise<void>((r) => (resolveStopped = r)),
    };
    recorder.ondataavailable = (event) => {
      if (!event.data || event.data.size === 0) return;
      take.chunks.push(event.data);
      take.bytes += event.data.size;
      // Over the cap: there will be no video. Stop spending memory on it.
      if (take.bytes > this.limits.maxBytes) return void this.fail(take);
      // At a limit: close the file here and keep it.
      if (!take.failed && !take.sealed && !this.hasRoom(take)) this.seal(take);
    };
    recorder.onerror = () => this.fail(take);
    recorder.onstop = () => {
      this.closeSegment(take);
      resolveStopped();
    };
    return take;
  }

  private fail(take: Take<Stream>) {
    take.failed = true;
    take.chunks = [];
    this.closeSegment(take);
    try {
      if (take.recorder.state !== "inactive") take.recorder.stop();
    } catch {
      // Already stopped.
    }
  }

  private seal(take: Take<Stream>) {
    take.sealed = true;
    this.closeSegment(take);
    try {
      if (take.recorder.state !== "inactive") take.recorder.stop();
    } catch {
      this.fail(take);
    }
  }

  private closeSegment(take: Take<Stream>) {
    if (take.segmentStart === null) return;
    take.ms += Math.max(0, this.now() - take.segmentStart);
    take.segmentStart = null;
  }

  /** Recorded so far, a running segment included. */
  private elapsedMs(take: Take<Stream>): number {
    return take.ms + (take.segmentStart === null ? 0 : Math.max(0, this.now() - take.segmentStart));
  }

  /** Under the time limit, and the next chunks (plus the last one at stop) still fit. */
  private hasRoom(take: Take<Stream>): boolean {
    if (this.elapsedMs(take) >= this.limits.maxSeconds * 1000) return false;
    // Two seconds with 25 % headroom: encoders overshoot their target bitrate on busy pictures.
    const nextBytes = (this.limits.bitsPerSecond / 8) * HEADROOM_SECONDS * 1.25;
    return take.bytes + nextBytes <= this.limits.maxBytes;
  }

  /**
   * Record from now until pause(). The first call of a session starts the file; later calls
   * append to it while it is under the time and size limits. A different stream starts the
   * video over: one file cannot span two streams (the framed copy stays the same stream when
   * the camera is taken again; the bare camera stream does not).
   */
  record(stream: Stream | null): void {
    if (!stream) return;
    try {
      if (this.take && this.take.stream !== stream) this.discard();
      if (!this.take) {
        const take = this.begin(stream);
        if (!take) return;
        this.take = take;
        take.recorder.start(TIMESLICE_MS);
        take.segmentStart = this.now();
        return;
      }
      const take = this.take;
      if (take.failed || take.sealed || take.segmentStart !== null) return;
      if (take.recorder.state !== "paused") return void this.fail(take); // ended by itself
      if (!this.hasRoom(take)) return;
      take.recorder.resume();
      take.segmentStart = this.now();
    } catch {
      if (this.take) this.fail(this.take);
    }
  }

  /** End the running segment (no-op when nothing is being recorded). */
  pause(): void {
    const take = this.take;
    if (!take || take.segmentStart === null) return;
    try {
      this.closeSegment(take);
      if (take.recorder.state === "recording") take.recorder.pause();
    } catch {
      this.fail(take);
    }
  }

  /**
   * Shooting is over: close the file (or take the one closed at a limit). Null when there is no
   * usable video (nothing recorded, unsupported, failed, empty, or over the size cap). The recorder is ready for a new session.
   */
  async finish(): Promise<RecordedVideo | null> {
    const take = this.take;
    this.take = null;
    if (!take) return null;
    try {
      this.closeSegment(take);
      if (take.recorder.state !== "inactive") take.recorder.stop();
      // When the camera was switched off first, the recorder is already stopping by itself.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finished = await Promise.race([
        take.stopped.then(() => true),
        new Promise<boolean>((r) => (timer = setTimeout(() => r(false), STOP_TIMEOUT_MS))),
      ]);
      clearTimeout(timer);
      if (!finished || take.failed || take.chunks.length === 0) return null;
      const blob = new Blob(take.chunks, { type: take.mime });
      if (blob.size === 0 || blob.size > this.limits.maxBytes) return null;
      return { mime: take.mime, blob, seconds: take.ms / 1000 };
    } catch {
      return null;
    }
  }

  /** Throw the current video away (the guest left, or the camera changed). */
  discard(): void {
    const take = this.take;
    this.take = null;
    if (take) this.fail(take);
  }
}
