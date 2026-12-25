import { describe, expect, it } from "vitest";
import { coverCrop } from "@/lib/compositor/geometry";
import { previewAspect } from "@/lib/kiosk/preview-shape";
import { OFFERED_V2_FRAMES } from "@/config/frames/v2";
import {
  FramedVideo,
  videoFramePlan,
  videoSize,
  type FramedCanvas,
  type FramedContext,
  type VideoShape,
} from "@/lib/kiosk/video-canvas";

/** The session video's framed copy (D130): the same crop and mirror as the photo and preview. */

const SHAPE: VideoShape = { captureAspect: 4 / 3, windowAspect: 1, mirror: true, maxEdge: 720 };

describe("videoFramePlan", () => {
  it("is the photo's 4:3 crop, then the slot's centred crop of it", () => {
    for (const [w, h] of [
      [1920, 1080],
      [1280, 720],
      [640, 480],
      [1080, 1920],
    ] as const) {
      for (const windowAspect of [4 / 3, 1, 0.75, 1.76, 600 / 1800]) {
        const plan = videoFramePlan(w, h, { ...SHAPE, windowAspect })!;
        const shot = coverCrop(w, h, 4 / 3);
        const slot = coverCrop(shot.width, shot.height, windowAspect);
        expect(plan.crop.x).toBeCloseTo(shot.x + slot.x, 6);
        expect(plan.crop.y).toBeCloseTo(shot.y + slot.y, 6);
        expect(plan.crop.width / plan.crop.height).toBeCloseTo(windowAspect, 6);
        // Inside the shot: the video never shows what the photo cannot.
        expect(plan.crop.x).toBeGreaterThanOrEqual(shot.x - 1e-9);
        expect(plan.crop.x + plan.crop.width).toBeLessThanOrEqual(shot.x + shot.width + 1e-9);
        expect(plan.crop.y + plan.crop.height).toBeLessThanOrEqual(shot.y + shot.height + 1e-9);
        // Never stretched: the picture has the crop's shape (to the even-pixel rounding).
        expect(Math.abs(plan.width / plan.height - windowAspect) / windowAspect).toBeLessThan(0.02);
        expect(plan.width % 2).toBe(0);
        expect(plan.height % 2).toBe(0);
        expect(Math.max(plan.width, plan.height)).toBe(720);
      }
    }
  });

  it("a 16:9 camera and a wide slot: cut from the 4:3 shot, not from the whole camera frame", () => {
    const plan = videoFramePlan(1920, 1080, { ...SHAPE, windowAspect: 1.76 })!;
    // The shot is 1440 × 1080 in the middle; the slot keeps its full width.
    expect(plan.crop.x).toBeCloseTo(240, 6);
    expect(plan.crop.width).toBeCloseTo(1440, 6);
    expect(plan.crop.height).toBeCloseTo(1440 / 1.76, 6);
  });

  it("every offered frame gets a picture of its preview's shape", () => {
    for (const frame of OFFERED_V2_FRAMES) {
      const aspect = previewAspect(frame, 4 / 3);
      const { width, height } = videoSize(aspect, 480);
      expect(Math.abs(width / height - aspect) / aspect).toBeLessThan(0.02);
    }
  });

  it("no frame size yet, or a broken shape: nothing to draw", () => {
    expect(videoFramePlan(0, 720, SHAPE)).toBeNull();
    expect(videoFramePlan(1280, 720, { ...SHAPE, windowAspect: 0 })).toBeNull();
    expect(videoFramePlan(1280, 720, { ...SHAPE, maxEdge: Number.NaN })).toBeNull();
  });
});

class FakeCtx implements FramedContext {
  fillStyle: unknown = "";
  calls: string[] = [];
  setTransform(...m: number[]) {
    this.calls.push(`t:${m.join(",")}`);
  }
  drawImage(_image: never, ...r: number[]) {
    this.calls.push(`d:${r.map((n) => Math.round(n)).join(",")}`);
  }
  fillRect() {
    this.calls.push("fill");
  }
}

function setup(opts: { noCapture?: boolean } = {}) {
  const canvases: (FramedCanvas<object> & { ctx: FakeCtx })[] = [];
  const timers: { ms: number; tick: () => void; stopped: boolean }[] = [];
  const released: unknown[] = [];
  let video: { videoWidth: number; videoHeight: number; readyState: number } | null = {
    videoWidth: 1280,
    videoHeight: 720,
    readyState: 4,
  };
  const framed = new FramedVideo<object>(
    {
      createCanvas: (width, height) => {
        const ctx = new FakeCtx();
        const canvas = {
          width,
          height,
          ctx,
          getContext: () => ctx,
          ...(opts.noCapture ? {} : { captureStream: () => ({ canvas: canvases.length }) }),
        };
        canvases.push(canvas);
        return canvas;
      },
      every: (ms, tick) => {
        const timer = { ms, tick, stopped: false };
        timers.push(timer);
        return () => (timer.stopped = true);
      },
      release: (canvas, stream) => released.push(canvas, stream),
    },
    15,
    () => video,
  );
  return { framed, canvases, timers, released, setVideo: (v: typeof video) => (video = v) };
}

describe("FramedVideo", () => {
  it("draws the camera mirrored into the slot's shape, fps times a second", () => {
    const t = setup();
    const stream = t.framed.open(SHAPE);
    expect(stream).not.toBeNull();
    expect(t.canvases).toHaveLength(1);
    expect([t.canvases[0]!.width, t.canvases[0]!.height]).toEqual([720, 720]);
    expect(t.timers[0]!.ms).toBe(67);
    // Black first, then the frame: mirrored (x → width − x), the 720 × 720 middle of 1280 × 720.
    expect(t.canvases[0]!.ctx.calls).toEqual([
      "fill",
      "t:-1,0,0,1,720,0",
      "d:280,0,720,720,0,0,720,720",
      "t:1,0,0,1,0,0",
    ]);
    t.timers[0]!.tick();
    expect(t.canvases[0]!.ctx.calls.filter((c) => c.startsWith("d:"))).toHaveLength(2);
  });

  it("the same stream for the whole session, a camera taken again included", () => {
    const t = setup();
    const first = t.framed.open(SHAPE);
    t.setVideo(null); // the camera is starting again: the last picture stays
    t.timers[0]!.tick();
    t.setVideo({ videoWidth: 640, videoHeight: 480, readyState: 4 });
    expect(t.framed.open(SHAPE)).toBe(first);
    expect(t.canvases).toHaveLength(1);
    t.timers[0]!.tick();
    expect(t.canvases[0]!.ctx.calls.at(-2)).toBe("d:80,0,480,480,0,0,720,720");
  });

  it("a video element with no frame yet is not drawn", () => {
    const t = setup();
    t.setVideo({ videoWidth: 0, videoHeight: 0, readyState: 1 });
    t.framed.open(SHAPE);
    expect(t.canvases[0]!.ctx.calls).toEqual(["fill"]);
  });

  it("close() stops drawing; the next session gets a new stream", () => {
    const t = setup();
    const first = t.framed.open(SHAPE);
    t.framed.close();
    expect(t.timers[0]!.stopped).toBe(true);
    const second = t.framed.open({ ...SHAPE, windowAspect: 0.75 });
    expect(second).not.toBe(first);
    expect([t.canvases[1]!.width, t.canvases[1]!.height]).toEqual([540, 720]);
  });

  it("close() keeps the canvas for the recorder; forget() lets the last one go, once", () => {
    const t = setup();
    const stream = t.framed.open(SHAPE);
    t.framed.close();
    expect(t.released).toEqual([]);
    t.framed.forget();
    expect(t.released).toEqual([t.canvases[0], stream]);
    t.framed.forget();
    expect(t.released).toHaveLength(2);
    // Still open when the guest is gone (a session left while shooting): stopped as well.
    t.framed.open(SHAPE);
    t.framed.forget();
    expect(t.timers[1]!.stopped).toBe(true);
    expect(t.released).toHaveLength(4);
  });

  it("no captureStream: no framed stream (the booth records the camera as it is)", () => {
    const t = setup({ noCapture: true });
    expect(t.framed.open(SHAPE)).toBeNull();
    expect(t.timers).toHaveLength(0);
  });

  it("without mirror the picture is drawn as it comes", () => {
    const t = setup();
    t.framed.open({ ...SHAPE, mirror: false });
    expect(t.canvases[0]!.ctx.calls[1]).toBe("t:1,0,0,1,0,0");
  });
});
