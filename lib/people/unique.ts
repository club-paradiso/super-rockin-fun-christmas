import { participation, type Participation } from "./captures";
import type { CaptureSource } from "@/lib/analytics/captures";
import type { Audit, ReviewFrame, Profile } from "./review";
import { PEOPLE_CONFIG } from "@/config/people";

/** One worker, one selected period. Never serialize the matching state or expose per-person IDs. */
export type ScanRange = { from: string; to: string } | { all: true };
export type ScanRequest = ScanRange & { source: CaptureSource };
export interface Census {
  /** Saved records = distinct files (available + unavailable) + copies. */
  copies?: number;
  unverified?: number;
  snapshot: number;
  total: number;
  unavailable: number;
  checked: number;
  /** Includes photos with only some usable cuts. */
  failed: number;
  partial: number;
  /** Each group contributes once per saved photo, regardless of its number of cuts. */
  attendances: number;
  empty: number;
  shots: number;
  appearances: number;
  unique: number;
}
export type ScanUpdate =
  | { phase: "running"; snapshot: number; records: number; done: number }
  | ReviewFrame
  | { phase: "complete"; census: Census; breakdown: Participation; audit: Audit }
  | { phase: "error"; reason: "access" | "load" | "scan" };

// A photo contributes one sample per participant, regardless of its number
// of cuts. Neither samples nor associations leave this worker.
type Group = { mean: Float32Array; samples: Float32Array[] };

function distance(a: Float32Array, b: Float32Array, limit: number) {
  let sum = 0;
  const max = limit * limit;
  for (let i = 0; i < a.length; i++) {
    sum += (a[i]! - b[i]!) ** 2;
    if (sum > max) return Infinity;
  }
  return Math.sqrt(sum);
}

function compareFaces(a: Float32Array, b: Float32Array) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i]! - b[i]!;
  }
  return 0;
}

// Start with the strongest co-occurrence constraints. Break ties by
// contents, never by photo UUID, download order or detector confidence.
function compareSets(a: Float32Array[], b: Float32Array[]) {
  if (a.length !== b.length) return b.length - a.length;
  for (let i = 0; i < a.length; i++) {
    const delta = compareFaces(a[i]!, b[i]!);
    if (delta) return delta;
  }
  return 0;
}

// All references below are run-local. Constraints only refer to an earlier photo
// in the same deterministic assignment order. Reviewed photos are disjoint.
export type MatchOptions = {
  profile?: Profile;
  assignments?: Map<Float32Array, number>;
  compare?: (later: Float32Array, earlier: Float32Array, uncertain: boolean) => void;
  decisions?: ReadonlyMap<Float32Array, { earlier: Float32Array; same: boolean }>;
};

function assign(groups: Group[], faces: Float32Array[], options?: MatchOptions) {
  const { anchorDistance, separationRatio } = PEOPLE_CONFIG.matching;
  const { review, matching } = PEOPLE_CONFIG;
  const primaryDistance =
    options?.profile === "strict"
      ? review.strictDistance
      : options?.profile === "loose"
        ? review.looseDistance
        : matching.primaryDistance;
  const limit = faces.length === 1 ? primaryDistance : PEOPLE_CONFIG.matching.fallbackDistance;
  const candidates = faces.map(() => [] as { j: number; d: number }[]);
  const nearest: (Float32Array | undefined)[] = [];
  const reserved = new Map<number, number>();
  const blocked = new Map<number, number>();
  faces.forEach((face, i) => {
    const answer = options?.decisions?.get(face);
    if (!answer) return;
    const j = options?.assignments?.get(answer.earlier);
    if (j === undefined || reserved.size || blocked.size) throw new Error("invalid_review");
    if (answer.same) reserved.set(j, i);
    else blocked.set(i, j);
  });
  faces.forEach((face, i) => {
    let best: number = review.sampleDistance;
    groups.forEach(({ mean, samples }, j) => {
      if (blocked.get(i) === j || reserved.has(j)) return;
      const d = distance(mean, face, options?.compare ? Math.max(best, limit) : limit);
      if (options?.compare && d <= best) {
        best = d;
        nearest[i] = samples[0];
      }
      if (d > limit) return;
      // A single intermediate observation cannot bridge two distant faces.
      if (samples.every((s) => distance(s, face, anchorDistance) <= anchorDistance))
        candidates[i]!.push({ j, d });
    });
  });
  // Greedy nearest-first can create a phantom person when one face has two
  // possible groups and another has only one. Allow reassignment along a
  // path of valid matches only. No group is reused within the same shot.
  const uncertain = new Set<number>();
  for (const [i, list] of candidates.entries()) {
    if (reserved.size && reserved.values().next().value === i) {
      list.length = 0;
      continue;
    }
    list.sort((a, b) => a.d - b.d);
    const [first, second] = list;
    if (options && first && second && first.d > separationRatio * second.d) {
      // No clear best candidate. Do not force a match to increase coverage.
      uncertain.add(i);
      // Only the sensitivity run explores the nearest admissible tie.
      if (options.profile !== "loose") list.length = 0;
    }
  }
  const owners = new Map<number, number>();
  const place = (i: number, tried: Set<number>): boolean => {
    for (const { j, d } of candidates[i]!) {
      if (d > primaryDistance) break;
      if (tried.has(j) || owners.has(j)) continue;
      owners.set(j, i);
      return true;
    }
    for (const { j, d } of candidates[i]!) {
      if (d > primaryDistance) break;
      if (tried.has(j)) continue;
      tried.add(j);
      if (place(owners.get(j)!, tried)) {
        owners.set(j, i);
        return true;
      }
    }
    return false;
  };
  const order = candidates.map((list, i) => ({ i, distance: list[0]?.d ?? Infinity }));
  for (const { i } of order.sort((a, b) => a.distance - b.distance)) place(i, new Set());
  const matched = new Set(owners.values());

  // A weaker edge cannot establish an independent match, even in a group.
  // Allow one fallback when two strong matches compete for the same face
  // or group. Only the original strong pairs can participate, once each.
  const pairs = new Map(owners);
  const freeChoice = (i: number) => candidates[i]!.find(({ j }) => !owners.has(j));
  for (const { i } of order) {
    if (matched.has(i)) continue;
    for (const { j, d } of candidates[i]!) {
      const other = pairs.get(j);
      // A repeated, identical observation is already accounted for.
      if (other === undefined || candidates[other]![0]!.d === 0) continue;
      const alternate = freeChoice(other);
      if (alternate && (d <= primaryDistance || alternate.d <= primaryDistance)) {
        owners.set(alternate.j, other);
        owners.set(j, i);
      } else {
        const own = freeChoice(i);
        if (!own || d > primaryDistance) continue;
        owners.set(own.j, i);
      }
      pairs.delete(j);
      matched.add(i);
      break;
    }
  }
  // Reserved groups never compete with automated assignments, even in fallback.
  for (const [j, i] of reserved) {
    owners.set(j, i);
    matched.add(i);
  }
  const members: number[] = [];
  for (const [j, i] of owners) {
    members.push(j);
    const { mean, samples } = groups[j]!;
    const face = faces[i]!;
    options?.assignments?.set(face, j);
    options?.compare?.(face, samples[0]!, false);
    samples.push(face);
    for (let k = 0; k < mean.length; k++) {
      mean[k] = mean[k]! + (face[k]! - mean[k]!) / samples.length;
    }
  }
  faces.forEach((face, i) => {
    if (!matched.has(i)) {
      const prior = nearest[i];
      if (prior) options?.compare?.(face, prior, uncertain.has(i));
      options?.assignments?.set(face, groups.length);
      members.push(groups.length);
      groups.push({ mean: face.slice(), samples: [face] });
    }
  });
  return { members, ambiguous: uncertain.size > 0 };
}

function representatives(
  sets: Float32Array[][],
  represent?: (mean: Float32Array, sample: Float32Array) => void,
) {
  const groups: Group[] = [];
  for (const faces of sets) faces.sort(compareFaces);
  for (const faces of sets.sort(compareSets)) assign(groups, faces);
  if (represent) for (const g of groups) represent(g.mean, g.samples[0]!);
  return groups.map((g) => g.mean);
}

function erase(sets: Float32Array[][]) {
  for (const faces of sets) for (const face of faces) face.fill(0);
  sets.length = 0;
}

export class UniqueCounter {
  private readonly shots: Float32Array[][] = [];
  private readonly photos: { faces: Float32Array[]; day: string; comparable: boolean }[] = [];
  private visits = 0;

  addShot(faces: readonly Float32Array[]) {
    for (const face of faces) {
      if (face.length !== 128 || !face.every(Number.isFinite) || !face.some(Boolean))
        throw new Error("bad_descriptor");
    }
    const copies = faces.map((face) => face.slice());
    if (copies.length) this.shots.push(copies);
    return copies;
  }

  // No earlier photo can change how many people attended this capture.
  finishPhoto(
    day = "",
    comparable = true,
    represent?: (mean: Float32Array, sample: Float32Array) => void,
  ) {
    const people = representatives(this.shots, represent);
    erase(this.shots);
    if (people.length) this.photos.push({ faces: people.sort(compareFaces), day, comparable });
    this.visits += people.length;
    return people.length;
  }

  get attendances() {
    return this.visits;
  }

  // Resolve the whole period once, after the scan. Every photo contributes
  // at most one match per group, just as every cut did in the first pass.
  summarize(days: ReadonlyMap<string, number>, options: MatchOptions = {}) {
    const groups: Group[] = [];
    const photos = [...this.photos].sort((a, b) => compareSets(a.faces, b.faces));
    // Tied, identical sets are interchangeable. Group indexes never reach the UI.
    try {
      const matches = photos.map(({ faces, day, comparable }) => {
        const { members, ambiguous } = assign(groups, faces, options);
        return { day, members, comparable: comparable && !ambiguous, ambiguous };
      });
      return participation(days, matches);
    } finally {
      for (const group of groups) group.mean.fill(0);
    }
  }

  get count() {
    const pending = representatives(this.shots).sort(compareFaces);
    if (pending.length) this.photos.push({ faces: pending, day: "", comparable: true });
    try {
      return this.summarize(new Map(this.photos.map((p) => [p.day, 1]))).unique;
    } finally {
      if (pending.length) this.photos.pop();
      erase([pending]);
    }
  }

  clear() {
    erase(this.shots);
    erase(this.photos.map((p) => p.faces));
    this.photos.length = 0;
    this.visits = 0;
  }
}

/** Never substitute a zero for an unknown headcount. The record count is
 * independent of the model, and remains exact when image bytes are gone. */
export function censusTotals(c: Census) {
  const records = c.total + c.unavailable + (c.copies ?? 0);
  const detected = records === 0 || c.appearances > 0;
  return {
    records,
    attendances: detected ? c.attendances : null,
    unique: detected ? c.unique : null,
    incomplete: c.unavailable + c.failed + c.empty + (c.unverified ?? 0) > 0,
  };
}
