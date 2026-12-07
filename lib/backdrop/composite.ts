import { coverCrop } from "@/lib/compositor/geometry";

/** A person mask: alpha 0–255 (255 = person), `width × height`, any size (scaled to the photo). */
export interface PersonMask {
  alpha: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface SizedSource {
  source: CanvasImageSource;
  width: number;
  height: number;
}

export type MakeCanvas = (width: number, height: number) => HTMLCanvasElement;

/**
 * The photo with `backdrop` behind its people: the backdrop cover-cropped to the photo (centred,
 * never stretched), then the photo kept only where the mask says person, with the mask's soft
 * edge. The photo itself is never moved or scaled, so a backdrop changes nothing but what is
 * behind the people. Plain 2D canvas (globalCompositeOperation), no `ctx.filter`: Safari 15.
 */
export function compositeBackdrop(
  photo: SizedSource,
  mask: PersonMask,
  backdrop: SizedSource,
  makeCanvas: MakeCanvas,
): HTMLCanvasElement {
  const { width, height } = photo;
  const maskCanvas = makeCanvas(mask.width, mask.height);
  const person = makeCanvas(width, height);
  const out = makeCanvas(width, height);
  try {
    const mctx = maskCanvas.getContext("2d");
    const pctx = person.getContext("2d");
    const octx = out.getContext("2d");
    if (!mctx || !pctx || !octx) throw new Error("no 2d context");
    const rgba = new Uint8ClampedArray(mask.width * mask.height * 4);
    for (let i = 0; i < mask.alpha.length; i++) rgba[i * 4 + 3] = mask.alpha[i]!;
    mctx.putImageData(new ImageData(rgba, mask.width, mask.height), 0, 0);

    pctx.drawImage(photo.source, 0, 0, width, height);
    pctx.globalCompositeOperation = "destination-in";
    pctx.imageSmoothingEnabled = true;
    pctx.imageSmoothingQuality = "high";
    pctx.drawImage(maskCanvas, 0, 0, width, height);

    const crop = coverCrop(backdrop.width, backdrop.height, width / height);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = "high";
    octx.drawImage(backdrop.source, crop.x, crop.y, crop.width, crop.height, 0, 0, width, height);
    octx.drawImage(person, 0, 0);
    return out;
  } finally {
    // A 2 GB tablet gets a canvas's memory back only when it is emptied.
    maskCanvas.width = maskCanvas.height = 0;
    person.width = person.height = 0;
  }
}
