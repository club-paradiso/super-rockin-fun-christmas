import { canvasToBlob } from "@/lib/canvas";
import { applyTone } from "@/lib/compositor/tone";
import { coverCrop } from "@/lib/compositor/geometry";
import type { PhotoTone } from "@/lib/compositor/types";
import type { PhotoStage } from "@/lib/kiosk/photo-stages";
import { runPhotoStages } from "@/lib/kiosk/photo-stages";

export const papers = { milk: "#fffaf0", ink: "#20221e", sage: "#c6d1b2", rose: "#f5cec1" };
export type Paper = keyof typeof papers;
export const filters = {
  plain: "원본",
  film: "필름",
  flash: "플래시",
  mono: "흑백",
  sepia: "세피아",
} as const;
export type Tone = PhotoTone | "plain";

function sheet(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw Error("canvas unavailable");
  return ctx;
}

export function expose(video: HTMLVideoElement, mirror: boolean) {
  if (video.readyState < 2 || !video.videoWidth || video.srcObject === null)
    throw Error("camera stopped");
  const ctx = sheet(1080, 810);
  const r = coverCrop(video.videoWidth, video.videoHeight, 4 / 3);
  if (mirror) ctx.setTransform(-1, 0, 0, 1, 1080, 0);
  ctx.drawImage(video, r.x, r.y, r.width, r.height, 0, 0, 1080, 810);
  return ctx.canvas;
}

export function layout(grid: boolean) {
  return {
    width: grid ? 2280 : 1200,
    height: grid ? 1920 : 3600,
    slots: Array.from({ length: 4 }, (_, i) => ({
      x: grid ? 40 + (i % 2) * 1120 : 60,
      y: 60 + (grid ? Math.floor(i / 2) : i) * 844,
    })),
  };
}

export async function framePng(file: File) {
  if (file.size > 8 * 1024 * 1024) throw Error("8 MB 이하 PNG를 골라 주세요.");
  const head = new DataView(await file.slice(0, 24).arrayBuffer());
  if (
    head.byteLength !== 24 ||
    head.getUint32(0) !== 0x89504e47 ||
    head.getUint32(4) !== 0x0d0a1a0a ||
    head.getUint32(16) !== 1200 ||
    head.getUint32(20) !== 3600
  )
    throw Error("1200 × 3600 px 투명 PNG만 사용할 수 있어요.");
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const ctx = sheet(1200, 3600);
    ctx.drawImage(img, 0, 0);
    img.removeAttribute("src");
    for (const { x, y } of layout(false).slots) {
      if (ctx.getImageData(x + 540, y + 405, 1, 1).data[3]! > 240)
        throw Error("사진이 보이도록 네 칸의 중앙을 투명하게 비워 주세요.");
    }
    return ctx.canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function template() {
  const ctx = sheet(1200, 3600);
  ctx.fillStyle = papers.milk;
  ctx.fillRect(0, 0, 1200, 3600);
  for (const { x, y } of layout(false).slots) ctx.clearRect(x, y, 1080, 810);
  return canvasToBlob(ctx.canvas, "image/png");
}

export async function develop(
  shots: HTMLCanvasElement[],
  stage: PhotoStage | null,
  tone: Tone,
  paper: Paper,
  grid: boolean,
  overlay: HTMLCanvasElement | null,
) {
  const { width, height, slots } = layout(grid);
  const ctx = sheet(width, height);
  ctx.fillStyle = papers[paper];
  ctx.fillRect(0, 0, width, height);
  const photos = await runPhotoStages(
    shots.map((source) => ({ source, width: 1080, height: 810 })),
    { "skin-retouch": stage },
  );
  try {
    photos.images.forEach(({ source }, i) => {
      const { x, y } = slots[i]!;
      ctx.drawImage(source, x, y, 1080, 810);
      if (tone !== "plain") {
        const pixels = ctx.getImageData(x, y, 1080, 810);
        applyTone(pixels.data, tone);
        ctx.putImageData(pixels, x, y);
      }
    });
    if (overlay) ctx.drawImage(overlay, 0, 0);
    else {
      ctx.fillStyle = paper === "ink" ? papers.milk : papers.ink;
      ctx.font = "48px Georgia, serif";
      ctx.textAlign = "center";
      const now = new Date();
      ctx.fillText(
        [now.getFullYear(), now.getMonth() + 1, now.getDate()]
          .map((n) => String(n).padStart(2, "0"))
          .join("  ·  "),
        width / 2,
        height - 64,
      );
    }
    const photo = await canvasToBlob(ctx.canvas, "image/jpeg", 0.96);
    const story = sheet(1080, 1920);
    story.fillStyle = paper === "ink" ? "#373933" : "#e6e1d8";
    story.fillRect(0, 0, 1080, 1920);
    const scale = Math.min(1000 / width, 1792 / height);
    story.drawImage(
      ctx.canvas,
      (1080 - width * scale) / 2,
      (1920 - height * scale) / 2,
      width * scale,
      height * scale,
    );
    return { photo, story: await canvasToBlob(story.canvas, "image/jpeg", 0.95) };
  } finally {
    photos.release();
    ctx.canvas.width = 0;
  }
}
