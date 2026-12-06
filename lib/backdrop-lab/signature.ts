/**
 * What a file is, read from its own first bytes: the type by its signature and the stored size
 * from its header. An imported test picture and every backdrop go through this before a decoder
 * sees them; a name or a declared MIME type is never taken on trust.
 */
export type ImageKind = "jpeg" | "png" | "webp";

export interface ImageHeader {
  kind: ImageKind;
  mime: "image/jpeg" | "image/png" | "image/webp";
  /** As stored, before any EXIF orientation. */
  width: number;
  height: number;
  /** EXIF orientation 1–8 (1 when absent or unreadable). JPEG only. */
  orientation: number;
}

const ascii = (b: Uint8Array, at: number, n: number) =>
  String.fromCharCode(...b.subarray(at, at + n));
const be16 = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const be32 = (b: Uint8Array, at: number) =>
  ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const le16 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const le24 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);

export function sniffKind(b: Uint8Array): ImageKind | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && be32(b, 0) === 0x89504e47 && be32(b, 4) === 0x0d0a1a0a) return "png";
  if (b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return "webp";
  return null;
}

/** Orientation from a JPEG APP1 Exif segment's payload (after the marker and length). */
function exifOrientation(b: Uint8Array, at: number, end: number): number {
  if (end - at < 14 || ascii(b, at, 4) !== "Exif") return 1;
  const tiff = at + 6;
  const little = ascii(b, tiff, 2) === "II";
  if (!little && ascii(b, tiff, 2) !== "MM") return 1;
  const u16 = (o: number) => (little ? le16(b, o) : be16(b, o));
  const u32 = (o: number) => (little ? (le16(b, o) | (le16(b, o + 2) << 16)) >>> 0 : be32(b, o));
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > end) break;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

function jpegHeader(b: Uint8Array): ImageHeader | null {
  let at = 2;
  let orientation = 1;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = be16(b, at + 2);
    if (length < 2) return null;
    if (marker === 0xe1) orientation = exifOrientation(b, at + 4, at + 2 + length) || orientation;
    // SOF0–SOF15 except DHT (C4), JPG (C8) and DAC (CC) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return null;
      return {
        kind: "jpeg",
        mime: "image/jpeg",
        height: be16(b, at + 5),
        width: be16(b, at + 7),
        orientation,
      };
    }
    at += 2 + length;
  }
  return null;
}

function webpHeader(b: Uint8Array): ImageHeader | null {
  if (b.length < 30) return null;
  const chunk = ascii(b, 12, 4);
  let width = 0;
  let height = 0;
  if (chunk === "VP8 ") {
    width = le16(b, 26) & 0x3fff;
    height = le16(b, 28) & 0x3fff;
  } else if (chunk === "VP8L") {
    const bits = (b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24)) >>> 0;
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (chunk === "VP8X") {
    width = le24(b, 24) + 1;
    height = le24(b, 27) + 1;
  } else return null;
  return { kind: "webp", mime: "image/webp", width, height, orientation: 1 };
}

/** The header of a JPEG, PNG or WebP, or null for anything else (or a file cut short). */
export function readImageHeader(b: Uint8Array): ImageHeader | null {
  const kind = sniffKind(b);
  if (kind === "jpeg") return jpegHeader(b);
  if (kind === "webp") return webpHeader(b);
  if (kind === "png") {
    if (b.length < 24 || ascii(b, 12, 4) !== "IHDR") return null;
    return {
      kind: "png",
      mime: "image/png",
      width: be32(b, 16),
      height: be32(b, 20),
      orientation: 1,
    };
  }
  return null;
}
