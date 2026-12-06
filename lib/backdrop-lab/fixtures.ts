import { srgbToLinear } from "./composite";
import { MARKER_LIMITS } from "./config";
import type { Plane, Rgba } from "./types";

/**
 * Drawn test material: things that have no business in a booth photo (an emergency exit sign, a
 * tripod, a storage box, a logo on the wall) put where the lab knows exactly, and the same
 * shapes put in a person's hand, where they must survive. Two kinds of fixture use them:
 *
 * - whole drawn scenes with a known alpha (people made of plain shapes): the pipeline's own
 *   self-test, where "what should come out" is exact. A matting model does not see people in
 *   them, so they say nothing about a model's quality;
 * - markers laid over a public test photograph: for the real models. There is no known alpha
 *   there, only known places.
 *
 * Nothing here is a photograph, and nothing here leaves the page.
 */

export type MarkerKind = "exit" | "tripod" | "box" | "logo";

export interface Marker {
  id: string;
  kind: MarkerKind;
  /** `background`: must be gone from the output. `prop`: held by a person, must stay. */
  role: "background" | "prop";
  /** Capture pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 1 is an ordinary object; lower is a faint one (a reflection, a sign behind glass). */
  opacity: number;
}

const set = (img: Rgba, x: number, y: number, r: number, g: number, b: number, a: number) => {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  img.data[i] = img.data[i]! + (r - img.data[i]!) * a;
  img.data[i + 1] = img.data[i + 1]! + (g - img.data[i + 1]!) * a;
  img.data[i + 2] = img.data[i + 2]! + (b - img.data[i + 2]!) * a;
};

function fill(
  img: Rgba,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgb: readonly [number, number, number],
  a: number,
) {
  for (let y = Math.round(y0); y < Math.round(y0 + h); y++) {
    for (let x = Math.round(x0); x < Math.round(x0 + w); x++)
      set(img, x, y, rgb[0], rgb[1], rgb[2], a);
  }
}

function line(
  img: Rgba,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thick: number,
  rgb: readonly [number, number, number],
  a: number,
) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0)) * 2;
  const seen = new Set<number>();
  for (let s = 0; s <= steps; s++) {
    const cx = x0 + ((x1 - x0) * s) / steps;
    const cy = y0 + ((y1 - y0) * s) / steps;
    for (let dy = -thick; dy <= thick; dy++) {
      for (let dx = -thick; dx <= thick; dx++) {
        if (dx * dx + dy * dy > thick * thick) continue;
        const x = Math.round(cx + dx);
        const y = Math.round(cy + dy);
        const key = y * img.width + x;
        if (seen.has(key)) continue;
        seen.add(key);
        set(img, x, y, rgb[0], rgb[1], rgb[2], a);
      }
    }
  }
}

function disc(
  img: Rgba,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rgb: readonly [number, number, number],
  a: number,
) {
  for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
    for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
      const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      if (d <= 1) set(img, x, y, rgb[0], rgb[1], rgb[2], a);
    }
  }
}

/** Draws one marker. Every kind is lopsided on purpose: a flipped one is told at a glance. */
export function drawMarker(img: Rgba, m: Marker, light = 1): void {
  const a = m.opacity;
  const c = (rgb: readonly [number, number, number]) =>
    [rgb[0] * light, rgb[1] * light, rgb[2] * light] as const;
  const { x, y, width: w, height: h } = m;
  if (m.kind === "exit") {
    fill(img, x, y, w, h, c([0, 150, 70]), a);
    fill(img, x + w * 0.06, y + h * 0.1, w * 0.88, h * 0.8, c([10, 170, 84]), a);
    // A door on the right, a running figure's block and an arrow pointing left.
    fill(img, x + w * 0.7, y + h * 0.2, w * 0.2, h * 0.6, c([245, 245, 240]), a);
    disc(img, x + w * 0.5, y + h * 0.3, w * 0.05, h * 0.1, c([245, 245, 240]), a);
    fill(img, x + w * 0.44, y + h * 0.42, w * 0.12, h * 0.34, c([245, 245, 240]), a);
    fill(img, x + w * 0.14, y + h * 0.45, w * 0.22, h * 0.1, c([245, 245, 240]), a);
    line(
      img,
      x + w * 0.14,
      y + h * 0.5,
      x + w * 0.24,
      y + h * 0.3,
      Math.max(1, w * 0.02),
      c([245, 245, 240]),
      a,
    );
    line(
      img,
      x + w * 0.14,
      y + h * 0.5,
      x + w * 0.24,
      y + h * 0.7,
      Math.max(1, w * 0.02),
      c([245, 245, 240]),
      a,
    );
  } else if (m.kind === "tripod") {
    const t = Math.max(1, w * 0.045);
    const dark = c([28, 28, 32]);
    fill(img, x + w * 0.3, y, w * 0.45, h * 0.16, dark, a);
    disc(img, x + w * 0.74, y + h * 0.08, w * 0.1, h * 0.06, c([70, 90, 130]), a);
    line(img, x + w * 0.5, y + h * 0.16, x + w * 0.5, y + h * 0.55, t, dark, a);
    line(img, x + w * 0.5, y + h * 0.5, x + w * 0.08, y + h, t, dark, a);
    line(img, x + w * 0.5, y + h * 0.5, x + w * 0.92, y + h, t, dark, a);
    line(img, x + w * 0.5, y + h * 0.5, x + w * 0.56, y + h, t, dark, a);
  } else if (m.kind === "box") {
    fill(img, x, y, w, h, c([168, 124, 78]), a);
    fill(img, x, y, w, h * 0.12, c([140, 100, 60]), a);
    fill(img, x + w * 0.42, y, w * 0.12, h, c([214, 190, 140]), a);
    fill(img, x + w * 0.64, y + h * 0.45, w * 0.26, h * 0.3, c([240, 238, 230]), a);
  } else {
    disc(img, x + w / 2, y + h / 2, w / 2, h / 2, c([190, 30, 45]), a);
    disc(img, x + w / 2, y + h / 2, w * 0.36, h * 0.36, c([250, 248, 240]), a);
    fill(img, x + w * 0.5, y + h * 0.22, w * 0.2, h * 0.56, c([20, 40, 120]), a);
    fill(img, x + w * 0.3, y + h * 0.22, w * 0.3, h * 0.16, c([20, 40, 120]), a);
  }
}

/** A copy of a picture with markers laid over it. */
export function withMarkers(source: Rgba, markers: readonly Marker[], light = 1): Rgba {
  const copy: Rgba = {
    width: source.width,
    height: source.height,
    data: new Uint8ClampedArray(source.data),
  };
  for (const m of markers) drawMarker(copy, m, light);
  return copy;
}

// ── drawn scenes with a known alpha ──────────────────────────────────────────────────────────

export interface SceneSpec {
  id: string;
  label: string;
  people: 1 | 2 | 4 | 6;
  /** 1 is a lit room; lower is a dim one. */
  light: number;
  /** Markers in unit coordinates (0–1 of the capture). */
  markers: readonly (Omit<Marker, "x" | "y" | "width" | "height"> & {
    u: number;
    v: number;
    w: number;
    h: number;
  })[];
}

export const SCENES: readonly SceneSpec[] = [
  {
    id: "syn-1p-exit-clear",
    label: "1인 · 비상구 표지(배경, 가림 없음)",
    people: 1,
    light: 1,
    markers: [
      {
        id: "exit-bg",
        kind: "exit",
        role: "background",
        u: 0.72,
        v: 0.08,
        w: 0.2,
        h: 0.1,
        opacity: 1,
      },
    ],
  },
  {
    id: "syn-1p-exit-prop",
    label: "1인 · 같은 표지를 손에 든 소품(대조군)",
    people: 1,
    light: 1,
    markers: [
      { id: "exit-prop", kind: "exit", role: "prop", u: 0.56, v: 0.56, w: 0.2, h: 0.1, opacity: 1 },
    ],
  },
  {
    id: "syn-1p-logo-both",
    label: "1인 · 로고가 배경과 손 양쪽에",
    people: 1,
    light: 1,
    markers: [
      {
        id: "logo-bg",
        kind: "logo",
        role: "background",
        u: 0.08,
        v: 0.12,
        w: 0.1,
        h: 0.133,
        opacity: 1,
      },
      {
        id: "logo-prop",
        kind: "logo",
        role: "prop",
        u: 0.58,
        v: 0.52,
        w: 0.1,
        h: 0.133,
        opacity: 1,
      },
    ],
  },
  {
    id: "syn-2p-tripod-occluded",
    label: "2인 · 삼각대가 사람 뒤에 일부 가려짐 · 로고",
    people: 2,
    light: 1,
    markers: [
      {
        id: "tripod-bg",
        kind: "tripod",
        role: "background",
        u: 0.44,
        v: 0.3,
        w: 0.14,
        h: 0.62,
        opacity: 1,
      },
      {
        id: "logo-bg",
        kind: "logo",
        role: "background",
        u: 0.06,
        v: 0.08,
        w: 0.09,
        h: 0.12,
        opacity: 1,
      },
    ],
  },
  {
    id: "syn-4p-box-dim",
    label: "4인 · 어두운 조명 · 창고 상자 · 흐린 비상구 표지",
    people: 4,
    light: 0.55,
    markers: [
      {
        id: "box-bg",
        kind: "box",
        role: "background",
        u: 0.86,
        v: 0.7,
        w: 0.12,
        h: 0.2,
        opacity: 1,
      },
      {
        id: "exit-faint",
        kind: "exit",
        role: "background",
        u: 0.4,
        v: 0.04,
        w: 0.2,
        h: 0.1,
        opacity: 0.35,
      },
    ],
  },
  {
    id: "syn-6p-logo-wide",
    label: "6인 · 위쪽 가장자리 로고(넓은 슬롯에서 잘림) · 옆 가장자리 삼각대",
    people: 6,
    light: 0.9,
    markers: [
      {
        id: "logo-top",
        kind: "logo",
        role: "background",
        u: 0.47,
        v: 0.01,
        w: 0.07,
        h: 0.093,
        opacity: 1,
      },
      {
        id: "tripod-side",
        kind: "tripod",
        role: "background",
        u: 0.005,
        v: 0.4,
        w: 0.06,
        h: 0.5,
        opacity: 1,
      },
    ],
  },
];

export interface Scene {
  spec: SceneSpec;
  source: Rgba;
  /** The alpha a perfect matte would give: the people and what they hold. */
  alpha: Plane;
  markers: Marker[];
}

const CLOTHES: readonly (readonly [number, number, number])[] = [
  [36, 60, 110],
  [150, 40, 50],
  [235, 232, 224],
  [40, 110, 80],
  [90, 70, 120],
  [200, 150, 60],
];
const SKIN: readonly (readonly [number, number, number])[] = [
  [236, 196, 166],
  [198, 152, 118],
  [140, 96, 70],
  [224, 180, 150],
  [172, 124, 92],
  [244, 210, 186],
];

/** Draws one scene at a capture size. The same id always gives the same pixels. */
export function buildScene(spec: SceneSpec, width: number, height: number): Scene {
  const source: Rgba = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const L = spec.light;
  // A room: a wall that falls off to one side, a darker floor.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const floor = y > height * 0.82;
      const shade = (floor ? 0.62 : 1 - 0.18 * (x / width)) * L;
      source.data[i] = (floor ? 150 : 196) * shade;
      source.data[i + 1] = (floor ? 138 : 190) * shade;
      source.data[i + 2] = (floor ? 124 : 178) * shade;
      source.data[i + 3] = 255;
    }
  }
  const markers: Marker[] = spec.markers.map((m) => ({
    id: m.id,
    kind: m.kind,
    role: m.role,
    opacity: m.opacity,
    x: Math.round(m.u * width),
    y: Math.round(m.v * height),
    width: Math.round(m.w * width),
    height: Math.round(m.h * height),
  }));
  for (const m of markers) if (m.role === "background") drawMarker(source, m, L);

  // People are drawn into their own layer, so the alpha is exactly what was drawn.
  const layer: Rgba = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const cover = new Uint8Array(width * height);
  const paint = (draw: (img: Rgba) => void) => {
    draw(layer);
    // The same drawing on an all-zero picture: whatever is no longer zero was touched. (No
    // colour used for a person or a prop is black in every channel.)
    const flag: Rgba = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    draw(flag);
    for (let p = 0, i = 0; p < cover.length; p++, i += 4) {
      if (flag.data[i]! + flag.data[i + 1]! + flag.data[i + 2]! > 0) cover[p] = 1;
    }
  };
  const n = spec.people;
  for (let k = 0; k < n; k++) {
    const cx = width * ((k + 0.5) / n) * (n === 1 ? 0.9 : 1);
    const scale = (n <= 2 ? 1 : n === 4 ? 0.78 : 0.6) * (1 - 0.06 * (k % 2));
    const headR = height * 0.085 * scale;
    const headY = height * (0.3 + 0.05 * (k % 3));
    const cloth = CLOTHES[k % CLOTHES.length]!.map((v) => v * L) as unknown as readonly [
      number,
      number,
      number,
    ];
    const skin = SKIN[k % SKIN.length]!.map((v) => v * L) as unknown as readonly [
      number,
      number,
      number,
    ];
    const hair = [30 * L, 24 * L, 22 * L] as const;
    const body = (img: Rgba) => {
      const top = headY + headR * 0.9;
      const half = headR * 2.1;
      fill(img, cx - half, top, half * 2, height - top, cloth, 1);
      disc(img, cx, top, half, headR * 0.8, cloth, 1);
      // An arm reaching to the person's left (the picture's right), ending in a hand.
      line(
        img,
        cx + half * 0.7,
        top + headR * 1.2,
        cx + half * 1.5,
        top + headR * 2.6,
        headR * 0.34,
        cloth,
        1,
      );
      disc(img, cx + half * 1.55, top + headR * 2.75, headR * 0.36, headR * 0.36, skin, 1);
      disc(img, cx, headY, headR * 0.82, headR, skin, 1);
      disc(img, cx, headY - headR * 0.5, headR * 0.9, headR * 0.62, hair, 1);
    };
    paint(body);
  }
  for (const m of markers) {
    if (m.role !== "prop") continue;
    paint((img) => drawMarker(img, { ...m, opacity: 1 }, L));
  }
  const alpha = new Float32Array(width * height);
  for (let p = 0; p < cover.length; p++) {
    if (!cover[p]) continue;
    alpha[p] = 1;
    const i = p * 4;
    source.data[i] = layer.data[i]!;
    source.data[i + 1] = layer.data[i + 1]!;
    source.data[i + 2] = layer.data[i + 2]!;
  }
  return { spec, source, alpha: { width, height, data: alpha }, markers };
}

// ── measuring what happened to a marker ──────────────────────────────────────────────────────

export interface MarkerReading {
  id: string;
  kind: MarkerKind;
  role: Marker["role"];
  /** How many pixels were looked at (the marker's box, less what a known person covers). */
  pixels: number;
  /** Mean difference between the marker and the backdrop there, in 8-bit levels. */
  contrast: number;
  /**
   * Measured in linear light, so it reads as an alpha:
   * background: the share of the marker still in the output (0 gone, 1 fully there).
   * prop: the share of it that was lost (0 kept, 1 replaced by the backdrop).
   */
  value: number;
  verdict: "ok" | "left_behind" | "lost" | "cannot_tell";
}

/**
 * Reads one marker out of a finished picture. `output` is the decoded final JPEG (or a crop of
 * it brought back to capture coordinates), `source` the capture and `backdrop` the plate, all
 * the same size. `personAlpha`, where it is known, takes the pixels a person stands in front
 * of out of a background marker's box.
 */
export function readMarker(
  marker: Marker,
  output: Rgba,
  source: Rgba,
  backdrop: Rgba,
  personAlpha?: Plane,
): MarkerReading {
  let levels = 0;
  let against = 0;
  let stayed = 0;
  let changed = 0;
  let pixels = 0;
  const x1 = Math.min(output.width, marker.x + marker.width);
  const y1 = Math.min(output.height, marker.y + marker.height);
  for (let y = Math.max(0, marker.y); y < y1; y++) {
    for (let x = Math.max(0, marker.x); x < x1; x++) {
      const p = y * output.width + x;
      if (marker.role === "background" && personAlpha && personAlpha.data[p]! > 0.02) continue;
      const i = p * 4;
      for (let c = 0; c < 3; c++) {
        const s = source.data[i + c]!;
        const b = backdrop.data[i + c]!;
        const o = output.data[i + c]!;
        // Only where the marker itself differs from the plate can anything be told.
        if (Math.abs(s - b) < MARKER_LIMITS.minContrast) continue;
        levels += Math.abs(s - b);
        const ls = srgbToLinear(s);
        const lb = srgbToLinear(b);
        const lo = srgbToLinear(o);
        against += Math.abs(ls - lb);
        stayed += Math.abs(lo - lb);
        changed += Math.abs(lo - ls);
        pixels++;
      }
    }
  }
  const contrast = pixels ? levels / pixels : 0;
  const base = {
    id: marker.id,
    kind: marker.kind,
    role: marker.role,
    pixels: Math.round(pixels / 3),
    contrast,
  };
  if (pixels < 30 || contrast < MARKER_LIMITS.minContrast) {
    return { ...base, value: NaN, verdict: "cannot_tell" };
  }
  if (marker.role === "background") {
    const value = stayed / against;
    return { ...base, value, verdict: value > MARKER_LIMITS.residual ? "left_behind" : "ok" };
  }
  const value = changed / against;
  return { ...base, value, verdict: value > MARKER_LIMITS.propLoss ? "lost" : "ok" };
}

/** How much of a marker's box a crop keeps (0–1): what a slot shows of it. */
export function markerShareInRect(
  marker: Marker,
  rect: { x: number; y: number; width: number; height: number },
): number {
  const w = Math.max(
    0,
    Math.min(marker.x + marker.width, rect.x + rect.width) - Math.max(marker.x, rect.x),
  );
  const h = Math.max(
    0,
    Math.min(marker.y + marker.height, rect.y + rect.height) - Math.max(marker.y, rect.y),
  );
  return (w * h) / (marker.width * marker.height);
}

// ── places on the public test photographs ────────────────────────────────────────────────────

export interface PlacedMarker {
  id: string;
  kind: MarkerKind;
  role: Marker["role"];
  /** Unit coordinates of the capture, for the photograph letterboxed (`pad`), not mirrored. */
  u: number;
  v: number;
  w: number;
  h: number;
  opacity: number;
  /** False for a thing that is in the photograph already: a place to measure, nothing to draw. */
  draw: boolean;
}

/**
 * Where markers go on each public photograph, by eye, on the letterboxed plate: a set in the
 * background (must go), the same shapes on a person (must stay), and the things the research
 * runs found left over that are in the photographs themselves (a model rocket, a mission
 * patch). There is no known alpha here: a reading says what happened at a known place.
 */
export const PHOTO_MARKERS: Record<
  string,
  { native: PlacedMarker[]; background: PlacedMarker[]; prop: PlacedMarker[] }
> = {
  p1_astronaut: {
    native: [
      {
        id: "rocket-model",
        kind: "tripod",
        role: "background",
        u: 0.66,
        v: 0.02,
        w: 0.12,
        h: 0.46,
        opacity: 1,
        draw: false,
      },
      {
        id: "flag",
        kind: "logo",
        role: "background",
        u: 0.13,
        v: 0.01,
        w: 0.07,
        h: 0.24,
        opacity: 1,
        draw: false,
      },
    ],
    background: [
      {
        id: "exit-bg",
        kind: "exit",
        role: "background",
        u: 0.545,
        v: 0.05,
        w: 0.1,
        h: 0.0667,
        opacity: 1,
        draw: true,
      },
      {
        id: "box-bg",
        kind: "box",
        role: "background",
        u: 0.7,
        v: 0.56,
        w: 0.09,
        h: 0.1,
        opacity: 1,
        draw: true,
      },
    ],
    prop: [
      {
        id: "exit-prop",
        kind: "exit",
        role: "prop",
        u: 0.215,
        v: 0.62,
        w: 0.1,
        h: 0.0667,
        opacity: 1,
        draw: true,
      },
    ],
  },
  p6_sts132: {
    native: [
      {
        id: "mission-patch",
        kind: "logo",
        role: "background",
        u: 0.055,
        v: 0.7,
        w: 0.15,
        h: 0.27,
        opacity: 1,
        draw: false,
      },
    ],
    background: [
      {
        id: "exit-bg",
        kind: "exit",
        role: "background",
        u: 0.07,
        v: 0.32,
        w: 0.1,
        h: 0.0667,
        opacity: 1,
        draw: true,
      },
      {
        id: "tripod-bg",
        kind: "tripod",
        role: "background",
        u: 0.89,
        v: 0.45,
        w: 0.065,
        h: 0.45,
        opacity: 1,
        draw: true,
      },
    ],
    prop: [
      {
        id: "logo-prop",
        kind: "logo",
        role: "prop",
        u: 0.47,
        v: 0.8,
        w: 0.06,
        h: 0.08,
        opacity: 1,
        draw: true,
      },
    ],
  },
};

/** Unit places as capture pixels, mirrored with the capture when it is. */
export function placeMarkers(
  placed: readonly PlacedMarker[],
  width: number,
  height: number,
  mirrored: boolean,
): (Marker & { draw: boolean })[] {
  return placed.map((p) => {
    const w = Math.round(p.w * width);
    const x = Math.round(p.u * width);
    return {
      id: p.id,
      kind: p.kind,
      role: p.role,
      opacity: p.opacity,
      draw: p.draw,
      x: mirrored ? width - x - w : x,
      y: Math.round(p.v * height),
      width: w,
      height: Math.round(p.h * height),
    };
  });
}
