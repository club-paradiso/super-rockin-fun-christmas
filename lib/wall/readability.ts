import type { FrameDefinition } from "@/lib/compositor/types";
import type { WallFitPlan } from "./fit";
import { lineYAt, framedPhotoBox, phoneCardBox, stripPairBoxes, type Rect } from "./layout";
import { clipReach } from "./themes";

// All distances except the output measurements are in the cut's own coordinates.
// Bounds of a photo at rest on the line, which its size is chosen by. The entrance and the exit
// (wall-hang and wall-unclip, globals.css) swing wider for a moment, by a user decision (D152).
export const READABILITY = {
  swing: 0.85,
  lift: 0.012,
  settle: 0.005,
  edge: 0.012,
  gap: 0.009,
  // D154: strips grow as far as the picture lets them (1.32 and 0.12 stopped them short of it).
  maxGrowth: 1.5,
  minCutShare: 0.14,
  /** A place hangs two strips only while each keeps this share of a lone strip's height (D154). */
  pairShare: 0.82,
  stretch: [1, 1.04, 1.08, 1.12, 1.16, 1.2, 1.24],
  shift: [0, -0.02, 0.02, -0.04, 0.04, -0.06, 0.06],
} as const;

type Frame = Pick<FrameDefinition, "outputWidth" | "outputHeight" | "slots">;

/** The photographed windows, excluding the mat. An oval uses its inscribed ellipse.
 * These are projected template measurements, never an analysis of guest pixels. */
export function cutMetrics(frame: Frame, box: Rect, scale: number) {
  const k = Math.min(box.width / frame.outputWidth, box.height / frame.outputHeight) * scale;
  const cuts = frame.slots.map((s) => ({
    width: s.width * k,
    height: s.height * k,
    area: s.width * s.height * k * k * (s.shape === "ellipse" ? Math.PI / 4 : 1),
  }));
  const area = cuts.reduce((total, c) => total + c.area, 0);
  const mean = area / Math.max(1, cuts.length);
  return {
    cuts,
    area,
    mean,
    deviation: Math.sqrt(
      cuts.reduce((sum, c) => sum + (c.area - mean) ** 2, 0) / Math.max(1, cuts.length),
    ),
    shortest: cuts.length ? Math.min(...cuts.map((c) => Math.min(c.width, c.height))) : 0,
    decoration: 1 - Math.min(1, area / (frame.outputWidth * frame.outputHeight * k * k)),
  };
}

function overlaps(a: Rect, b: Rect) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** Freeze the clips and the scene. Maximise each photograph inside its own part
 * of the rope so a neighbour changing format cannot resize a photo in view.
 * A pair rotates around one pivot and is scaled together, including its gap. */
export function readableBoxes(plan: WallFitPlan, index: number, frames: readonly Frame[]) {
  const { theme, visible, layout, mark } = plan;
  const place = layout.slots[index]!;
  const frame = frames[0];
  const boxes =
    frames.length === 2
      ? stripPairBoxes(place, theme.scene.strip, theme.wideMax)
      : [
          frame
            ? (framedPhotoBox(
                place,
                { width: frame.outputWidth, height: frame.outputHeight },
                theme.wideMax,
              ) ?? place.box)
            : phoneCardBox(place, theme.wideMax),
        ];
  const short = Math.min(visible.width, visible.height);
  const edge = short * READABILITY.edge;
  const halfGap = (short * READABILITY.gap) / 2;
  const before = layout.slots[index - 1],
    after = layout.slots[index + 1];
  const left = Math.max(visible.x + edge, before ? (before.x + place.x) / 2 + halfGap : 0);
  const right = Math.min(
    visible.x + visible.width - edge,
    after ? (place.x + after.x) / 2 - halfGap : layout.width,
  );
  const bottom = Math.min(visible.y + visible.height - edge, layout.height - 40);
  const avoid = [
    ...(theme.protectedScenery ?? []),
    ...(theme.keepClear ?? []),
    ...(mark ? [mark] : []),
  ];
  const radius = place.x - boxes[0]!.x;
  const angle = ((READABILITY.swing + Math.abs(place.tilt)) * Math.PI) / 180;
  const fits = (factor: number) => {
    const h = boxes[0]!.height * factor + theme.scene.strip.drop;
    const span = radius * factor + h * (Math.sin(angle) + READABILITY.settle * Math.sin(angle));
    const y = place.y - clipReach(theme.hang) - h * READABILITY.lift;
    const end = place.y + h * (1 + READABILITY.settle) + radius * factor * Math.sin(angle);
    const rect = { x: place.x - span, y, width: 2 * span, height: end - y };
    return (
      rect.x >= left &&
      rect.x + rect.width <= right &&
      end <= bottom &&
      !avoid.some((b) => overlaps(rect, b))
    );
  };
  // Give small cuts more room than single portraits. Cap enlargement on very
  // open cuts so the decorations and the scenery still read as one composition.
  const smallest = frames.length
    ? Math.min(...frames.map((f, i) => cutMetrics(f, boxes[i]!, plan.scale).shortest))
    : 0;
  const target = short * plan.scale * READABILITY.minCutShare;
  let high = smallest ? Math.min(READABILITY.maxGrowth, Math.max(1.16, target / smallest)) : 1.16;
  let low = 0;
  for (let step = 0; step < 12; step++) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  // A pre-existing clip/title intersection cannot be solved by rescaling.
  const factor = low || 1;
  return boxes.map((b) => ({
    ...b,
    x: place.x + (b.x - place.x) * factor,
    width: b.width * factor,
    height: b.height * factor,
  }));
}

/**
 * Which places may hang two strips (D154, a user request: the multi-cut photos were too small
 * beside the polaroids). Two strips share the width a polaroid gets, so where a lone strip can
 * run far down the picture the pair is much smaller: there one strip hangs alone, large.
 */
export function pairPlaces(plan: WallFitPlan, strip: Frame): boolean[] {
  return plan.layout.slots.map(
    (_, i) =>
      readableBoxes(plan, i, [strip, strip])[0]!.height >=
      READABILITY.pairShare * readableBoxes(plan, i, [strip])[0]!.height,
  );
}

/** Try symmetric spacing changes and small translations along the same rope.
 * Use fixed catalog samples so a feed refresh cannot move the clips. Reject
 * positions that cannot even fit the original hanging hardware. */
export function spaceClips(plan: WallFitPlan, strip: Frame, wide: Frame): WallFitPlan {
  const { theme, layout, visible, mark } = plan;
  if (theme.hang.kind !== "clip" || layout.slots.length < 2) return plan;
  const clip = theme.hang;
  const centre = (layout.slots[0]!.x + layout.slots.at(-1)!.x) / 2;
  // When the art gives the title a full horizontal band, keep it even at
  // the raised ends of the rope. Reserve both an entrance lift and a gap
  // for tilted clips. Side and footer marks use the rectangle test below.
  const top = Math.min(...layout.slots.map((s) => s.y - clip.lineY));
  const titleEnd = mark ? mark.y + mark.height : 0;
  const clearance =
    (theme.scene.strip.height * READABILITY.maxGrowth + theme.scene.strip.drop) *
    (READABILITY.lift + READABILITY.gap);
  const clipFloor = mark && top > titleEnd ? Math.min(top, titleEnd + clearance) : visible.y;
  const obstacles = [
    ...(theme.protectedScenery ?? []),
    ...(theme.keepClear ?? []),
    ...(mark ? [mark] : []),
  ];
  let best = plan,
    score = -Infinity;
  for (const stretch of READABILITY.stretch)
    for (const shift of READABILITY.shift) {
      const slots = layout.slots.map((s) => {
        const x = centre + (s.x - centre) * stretch + visible.width * shift;
        const y = lineYAt(theme.scene.line, x);
        return {
          ...s,
          x,
          y,
          box: { ...s.box, x: x - s.box.width / 2, y: y + theme.scene.strip.drop },
        };
      });
      if (
        slots.some((s) => {
          const x = s.x - theme.wideMax / 2,
            y = s.y - clip.lineY;
          return (
            x < visible.x ||
            x + theme.wideMax > visible.x + visible.width ||
            y < Math.max(visible.y, clipFloor) ||
            (theme.rope && (s.x < theme.rope.x1 || s.x > theme.rope.x2)) ||
            obstacles.some((b) => overlaps({ x, y, width: theme.wideMax, height: clip.height }, b))
          );
        })
      )
        continue;
      const candidate = { ...plan, layout: { ...layout, slots } };
      // Score the worst position most heavily. Use the mean to break ties,
      // preferring the original artwork when gains are negligible.
      const gains: number[] = [];
      for (let i = 0; i < slots.length; i++) {
        for (const frames of [[strip, strip], [wide], [strip]]) {
          const b = readableBoxes(candidate, i, frames)[0]!;
          const base =
            frames.length === 2
              ? stripPairBoxes(slots[i]!, theme.scene.strip, theme.wideMax)[0]
              : (framedPhotoBox(
                  slots[i]!,
                  { width: frames[0]!.outputWidth, height: frames[0]!.outputHeight },
                  theme.wideMax,
                ) ?? slots[i]!.box);
          gains.push(b.height / base.height);
        }
      }
      const mean = gains.reduce((a, b) => a + b, 0) / gains.length;
      const value = Math.min(...gains) * 2 + mean - Math.abs(shift) * 0.25 - (stretch - 1) * 0.03;
      if (value > score) {
        best = candidate;
        score = value;
      }
    }
  return best;
}
