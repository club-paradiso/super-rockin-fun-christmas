import { coverCrop, type Rect } from "@/lib/compositor/geometry";

/**
 * The session video looks like the photos (D130, a user request 2026-11-29: "좌우 반전 맞추기,
 * 틀 칸 모양으로 자르기"): the booth draws the live camera picture into a small canvas, cut and
 * mirrored exactly as each shot is (`grabFrame`: cover-cropped to `captureAspect`, mirrored with
 * `KIOSK_CONFIG.mirror`) and then to the chosen frame's slot shape, centred, as the preview window
 * shows it (`previewAspect`, `lib/kiosk/preview-shape.ts`). The canvas's own stream is what the
 * recorder (`lib/kiosk/recorder.ts`) records.
 *
 * Best-effort like the rest of the video: without `captureStream` there is no framed stream and
 * the booth records the camera stream as it is. The drawing never touches the photo, its crop or
 * the composite; it only reads the preview's `<video>`, the same frames the guest sees, and skips
 * a tick when there is nothing to draw. The camera engine's tilt correction (D120) is not drawn.
 */

export interface VideoFramePlan {
  /** Size of the recorded picture (even numbers: H.264 encoders need them). */
  width: number;
  height: number;
  /** The part of the camera frame that is drawn. */
  crop: Rect;
  mirror: boolean;
}

export interface VideoShape {
  /** `KIOSK_CONFIG.captureAspect`: the shape every shot is taken at. */
  captureAspect: number;
  /** The frame's slot shape (`previewAspect`), or `captureAspect` for a frame of mixed slots. */
  windowAspect: number;
  mirror: boolean;
  /** Longest edge of the recorded picture in pixels. */
  maxEdge: number;
}

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2));

/** Size of the recorded picture for a slot shape: the long edge is `maxEdge`. */
export function videoSize(
  windowAspect: number,
  maxEdge: number,
): { width: number; height: number } {
  return windowAspect >= 1
    ? { width: even(maxEdge), height: even(maxEdge / windowAspect) }
    : { width: even(maxEdge * windowAspect), height: even(maxEdge) };
}

/**
 * Which part of a `srcWidth × srcHeight` camera frame the video shows: the shot's centred cover
 * crop to `captureAspect`, then the slot's centred cover crop of that. Null for a frame with no
 * size yet (the camera is still starting).
 */
export function videoFramePlan(
  srcWidth: number,
  srcHeight: number,
  shape: VideoShape,
): VideoFramePlan | null {
  if (!(srcWidth > 0 && srcHeight > 0)) return null;
  if (!(shape.captureAspect > 0 && shape.windowAspect > 0 && shape.maxEdge > 0)) return null;
  const shot = coverCrop(srcWidth, srcHeight, shape.captureAspect);
  const slot = coverCrop(shot.width, shot.height, shape.windowAspect);
  return {
    ...videoSize(shape.windowAspect, shape.maxEdge),
    crop: { x: shot.x + slot.x, y: shot.y + slot.y, width: slot.width, height: slot.height },
    mirror: shape.mirror,
  };
}

/** What the drawing needs from a `<video>`. */
export interface VideoFrameSource {
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly readyState: number;
}

export interface FramedCanvas<Stream> {
  width: number;
  height: number;
  getContext(kind: "2d"): FramedContext | null;
  captureStream?: (fps?: number) => Stream;
}

export interface FramedContext {
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  drawImage(
    image: never,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillStyle: unknown;
}

export interface FramedVideoDeps<Stream> {
  createCanvas(width: number, height: number): FramedCanvas<Stream>;
  /** Calls `tick` every `ms` until the returned function is called. */
  every(ms: number, tick: () => void): () => void;
  /** Empties a canvas and ends its stream for good (`forget`). */
  release?(canvas: FramedCanvas<Stream>, stream: Stream): void;
}

/** HAVE_CURRENT_DATA: the element has a frame to draw. */
const HAVE_CURRENT_DATA = 2;

/**
 * One framed stream per session. `open()` gives the stream (the same one until `close()`, so a
 * camera taken again mid-session keeps the same file); the canvas is redrawn `fps` times a
 * second from whatever `<video>` `getVideo()` returns at that moment.
 */
export class FramedVideo<Stream = MediaStream> {
  private canvas: FramedCanvas<Stream> | null = null;
  private ctx: FramedContext | null = null;
  private stream: Stream | null = null;
  private shape: VideoShape | null = null;
  private stopTimer: (() => void) | null = null;
  private failed = false;
  /** The last canvas made and its stream: still holding a picture after `close()`. */
  private last: { canvas: FramedCanvas<Stream>; stream: Stream } | null = null;

  constructor(
    private readonly deps: FramedVideoDeps<Stream>,
    private readonly fps: number,
    private readonly getVideo: () => VideoFrameSource | null,
  ) {}

  /** The framed stream for this session's shape, or null when this browser cannot make one. */
  open(shape: VideoShape): Stream | null {
    if (this.failed) return null;
    if (this.stream && this.shape && sameShape(this.shape, shape)) return this.stream;
    this.close();
    try {
      const { width, height } = videoSize(shape.windowAspect, shape.maxEdge);
      const canvas = this.deps.createCanvas(width, height);
      const ctx = canvas.getContext("2d");
      if (!ctx || typeof canvas.captureStream !== "function") return null;
      // Black until the first frame: a stream with no frame yet may never start on Safari.
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, height);
      // The draw timer already sets the cadence. A second FPS gate can miss a paint
      // when the two clocks drift, leaving a duplicate frame followed by a gap.
      const stream = canvas.captureStream();
      this.last = { canvas, stream };
      this.canvas = canvas;
      this.ctx = ctx;
      this.stream = stream;
      this.shape = shape;
      this.draw();
      this.stopTimer = this.deps.every(Math.round(1000 / this.fps), () => this.draw());
      return stream;
    } catch {
      this.failed = true;
      this.close();
      return null;
    }
  }

  /** Stop drawing and let the canvas go. The next `open()` makes a new stream. */
  close(): void {
    this.stopTimer?.();
    this.stopTimer = null;
    this.canvas = null;
    this.ctx = null;
    this.stream = null;
    this.shape = null;
  }

  /**
   * `close()`, and the last picture goes too (the booth without a server, D155, between guests).
   * Not part of `close()`: the recorder may still be writing its last frames then.
   */
  forget(): void {
    this.close();
    if (this.last) this.deps.release?.(this.last.canvas, this.last.stream);
    this.last = null;
  }

  /** One picture: nothing when the camera has no frame (the last picture stays). */
  draw(): void {
    const ctx = this.ctx;
    const shape = this.shape;
    if (!ctx || !shape) return;
    const video = this.getVideo();
    if (!video || video.readyState < HAVE_CURRENT_DATA) return;
    const plan = videoFramePlan(video.videoWidth, video.videoHeight, shape);
    if (!plan) return;
    try {
      const { crop, width, height } = plan;
      if (plan.mirror) ctx.setTransform(-1, 0, 0, 1, width, 0);
      else ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(video as never, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } catch {
      // A frame that cannot be drawn this tick (the camera is switching) is skipped.
    }
  }
}

function sameShape(a: VideoShape, b: VideoShape): boolean {
  return (
    a.captureAspect === b.captureAspect &&
    a.windowAspect === b.windowAspect &&
    a.mirror === b.mirror &&
    a.maxEdge === b.maxEdge
  );
}

/** The browser's canvas and timer, or null where there is no document (server render). */
export function browserFramedVideoDeps(): FramedVideoDeps<MediaStream> | null {
  if (typeof document === "undefined") return null;
  return {
    createCanvas: (width, height) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas as unknown as FramedCanvas<MediaStream>;
    },
    every: (ms, tick) => {
      const id = setInterval(tick, ms);
      return () => clearInterval(id);
    },
    release: (canvas, stream) => {
      stream.getTracks().forEach((track) => track.stop());
      const element = canvas as unknown as HTMLCanvasElement;
      element.width = element.height = 0;
    },
  };
}
