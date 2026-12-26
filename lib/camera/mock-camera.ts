import {
  FONT_STACK,
  createDomCanvas,
  get2d,
  type CanvasFactory,
  type CanvasLike,
} from "@/lib/canvas";
import { grabFrame } from "./capture";
import {
  CameraError,
  type CameraDevice,
  type CameraProvider,
  type CapturedFrame,
  type CaptureOptions,
} from "./types";

export interface MockCameraOptions {
  createCanvas?: CanvasFactory;
  width?: number;
  height?: number;
  /** Make start() fail, to exercise error screens. */
  failWith?: CameraError["kind"];
  /** Animate a live preview stream (needs canvas.captureStream; skipped when absent). */
  animate?: boolean;
  /**
   * Pictures the camera "sees", one per shot in turn. None, or none that load: the test chart.
   */
  photos?: readonly string[];
}

/** The booth's own sample pictures (Figma's, the ones the frame previews use): no guest is in them. */
export const MOCK_CAMERA_PHOTOS = [1, 2, 3, 4].map((n) => `/frames/v2/samples/sample-${n}.jpg`);
/** A slow network never holds the camera's start longer than this; the chart is shown instead. */
const PHOTO_WAIT_MS = 4000;

/** Ready to draw, or null (missing file, no decoder, too slow). */
function loadPhoto(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = setTimeout(() => resolve(null), PHOTO_WAIT_MS);
    const done = (value: HTMLImageElement | null) => {
      clearTimeout(timer);
      resolve(value);
    };
    img.onload = () => done(img.naturalWidth > 0 ? img : null);
    img.onerror = () => done(null);
    img.src = src;
  });
}

/**
 * Generated "camera" for CI, Claude sessions and machines without a webcam. A 16:9 picture that
 * moves a little and changes with every capture: the sample people when it is given `photos`
 * (`?camera=mock`), otherwise a drawn test chart with an asymmetric "L" marker, so a mirrored or
 * tilted result can be measured (`?camera=mock&scene=chart`, and unit tests).
 */
export class MockCamera implements CameraProvider {
  readonly kind = "mock" as const;
  readonly width: number;
  readonly height: number;
  private readonly createCanvas: CanvasFactory;
  private source: CanvasLike | null = null;
  private stream: MediaStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private tick = 0;
  private listeners = new Set<() => void>();
  private photos: HTMLImageElement[] = [];
  captureCount = 0;

  constructor(private readonly options: MockCameraOptions = {}) {
    this.createCanvas = options.createCanvas ?? createDomCanvas;
    this.width = options.width ?? 1280;
    this.height = options.height ?? 720;
  }

  async start(): Promise<void> {
    this.stop();
    if (this.options.failWith) throw new CameraError(this.options.failWith, "mock failure");
    const source = this.createCanvas(this.width, this.height);
    this.source = source;
    if (this.options.photos?.length && this.photos.length === 0) {
      const photos = await Promise.all(this.options.photos.map(loadPhoto));
      // Stopped (or started again) while the pictures were loading: that call owns the camera now.
      if (this.source !== source) return;
      this.photos = photos.filter((p) => p !== null);
    }
    this.draw();
    const captureStream = (this.source as Partial<HTMLCanvasElement>).captureStream;
    if (this.options.animate !== false && typeof captureStream === "function") {
      this.stream = captureStream.call(this.source, 24);
      this.timer = setInterval(() => {
        this.tick++;
        this.draw();
      }, 1000 / 24);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    // Every start makes a new picture: give this one's pixels back now rather than whenever the
    // browser collects it (captured frames are their own canvases and are not touched).
    if (this.source) this.source.width = this.source.height = 0;
    this.source = null;
  }

  isActive(): boolean {
    return this.source !== null;
  }

  getStream(): MediaStream | null {
    return this.stream;
  }

  isStalled(): boolean {
    return false;
  }

  async capture(options: CaptureOptions): Promise<CapturedFrame> {
    if (!this.source) throw new CameraError("failed", "Mock camera is not running");
    // The picture on screen is the picture taken; the next one comes up after it. The chart
    // counts first, so its number is the shot's own.
    if (this.photos.length === 0) this.captureCount++;
    this.draw();
    const frame = grabFrame(
      this.source as unknown as CanvasImageSource,
      this.width,
      this.height,
      options,
      this.createCanvas,
    );
    if (this.photos.length > 0) {
      this.captureCount++;
      this.draw();
    }
    return frame;
  }

  async listDevices(): Promise<CameraDevice[]> {
    return [{ deviceId: "mock", label: "Mock camera" }];
  }

  onDisconnect(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Test hook: behave like an unplugged camera. */
  simulateDisconnect(): void {
    this.stop();
    this.listeners.forEach((l) => l());
  }

  private draw() {
    if (!this.source) return;
    const ctx = get2d(this.source);
    const { width: w, height: h } = this;
    const photo = this.photos[this.captureCount % this.photos.length];
    if (photo) return this.drawPhoto(photo);
    const hue = (this.captureCount * 47 + 210) % 360;
    ctx.fillStyle = `hsl(${hue} 35% 14%)`;
    ctx.fillRect(0, 0, w, h);

    // A warm moving "light" so the preview visibly lives.
    const t = this.tick / 24;
    const lx = w / 2 + Math.cos(t) * w * 0.25;
    const ly = h / 2 + Math.sin(t * 1.3) * h * 0.18;
    ctx.fillStyle = "rgba(255, 210, 140, 0.9)";
    ctx.beginPath();
    ctx.arc(lx, ly, h * 0.08, 0, Math.PI * 2);
    ctx.fill();

    // Orientation marker: an "L" top-left, inside the 4:3 center crop. Mirrored output shows
    // it top-right and reversed.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(w * 0.18, h * 0.1, w * 0.02, h * 0.2);
    ctx.fillRect(w * 0.18, h * 0.28, w * 0.08, h * 0.02);

    ctx.fillStyle = "#f6e7c8";
    ctx.font = `700 ${Math.round(h * 0.16)}px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`MOCK ${this.captureCount || "·"}`, w / 2, h * 0.82);
  }

  /**
   * The sample picture over the whole 16:9 frame, drifting slowly so the preview visibly lives
   * and no two shots are the same picture, not even of the same sample.
   */
  private drawPhoto(photo: HTMLImageElement) {
    if (!this.source) return;
    const ctx = get2d(this.source);
    const { width: w, height: h } = this;
    const t = (this.tick / 24) * 0.6 + this.captureCount * 0.9;
    const scale = Math.max(w / photo.naturalWidth, h / photo.naturalHeight) * 1.04;
    const dw = photo.naturalWidth * scale;
    const dh = photo.naturalHeight * scale;
    const x = (w - dw) * (0.5 + 0.4 * Math.sin(t));
    const y = (h - dh) * (0.5 + 0.1 * Math.cos(t * 0.7));
    ctx.drawImage(photo, x, y, dw, dh);
  }
}
