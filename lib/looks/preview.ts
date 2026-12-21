import type { CapturedFrame } from "@/lib/camera/types";
import type { CanvasLike } from "@/lib/canvas";
import type { PhotoGrader } from "@/lib/compositor/compose";

/**
 * The selection screen has two sizes: one small chip for shot 0 and one larger copy per shot.
 * Resample once per size. The input stays clean: every grade reads it, but only ever writes to
 * the renderer's own canvas. Encode that canvas immediately, before the next grade reuses it.
 */
export class PreviewSources {
  private readonly copies = new Map<CapturedFrame, Map<number, HTMLCanvasElement>>();

  private source(shot: CapturedFrame, edge: number) {
    let sizes = this.copies.get(shot);
    if (!sizes) this.copies.set(shot, (sizes = new Map()));
    const cached = sizes.get(edge);
    if (cached) return cached;
    const scale = Math.min(1, edge / Math.max(shot.width, shot.height));
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(shot.width * scale));
    small.height = Math.max(1, Math.round(shot.height * scale));
    const ctx = small.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(shot.canvas as unknown as CanvasImageSource, 0, 0, small.width, small.height);
    sizes.set(edge, small);
    return small;
  }

  url(
    shot: CapturedFrame,
    grade: PhotoGrader | undefined,
    index: number,
    edge: number,
  ): string | null {
    try {
      const small = this.source(shot, edge);
      if (!small) return null;
      const output = grade
        ? grade(small as unknown as CanvasLike, small.width, small.height, index)
        : small;
      if (!(output instanceof HTMLCanvasElement)) return null;
      const url = output.toDataURL("image/jpeg", 0.85);
      return url === "data:," ? null : url;
    } catch {
      return null;
    }
  }

  /** Release backing stores on backdrop change, confirmation, reset and unmount (WebKit). */
  clear() {
    for (const sizes of this.copies.values())
      for (const canvas of sizes.values()) canvas.width = canvas.height = 0;
    this.copies.clear();
  }
}
