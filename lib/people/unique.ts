import { PEOPLE_CONFIG } from "@/config/people";

/** One worker, one selected period. Never serialize the matching state or expose per-person IDs. */
export type ScanRange = { from: string; to: string } | { all: true };
export interface Census {
  /** Saved records at the cutoff = total (available) + unavailable. */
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
  /** Photos with a face, the same people shooting again counted once. */
  captures: number;
}
export type ScanUpdate =
  | { phase: "running" | "complete"; census: Census }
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

/** Puts every face of one shot (or photo) in a group. Returns each face's group index. */
function assign(groups: Group[], faces: Float32Array[], across: boolean): number[] {
  const { primaryDistance, anchorDistance, separationRatio } = PEOPLE_CONFIG.matching;
  const limit = faces.length === 1 ? primaryDistance : PEOPLE_CONFIG.matching.fallbackDistance;
  const candidates = faces.map(() => [] as { j: number; d: number }[]);
  faces.forEach((face, i) => {
    groups.forEach(({ mean, samples }, j) => {
      const d = distance(mean, face, limit);
      if (d > limit) return;
      // A single intermediate observation cannot bridge two distant faces.
      if (samples.every((s) => distance(s, face, anchorDistance) <= anchorDistance))
        candidates[i]!.push({ j, d });
    });
  });
  // Greedy nearest-first can create a phantom person when one face has two
  // possible groups and another has only one. Allow reassignment along a
  // path of valid matches only. No group is reused within the same shot.
  for (const list of candidates) {
    list.sort((a, b) => a.d - b.d);
    const [first, second] = list;
    if (across && first && second && first.d > separationRatio * second.d) {
      // No clear best candidate. Do not force a match to increase coverage.
      list.length = 0;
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
  const placed = new Array<number>(faces.length);
  for (const [j, i] of owners) {
    placed[i] = j;
    const { mean, samples } = groups[j]!;
    const face = faces[i]!;
    samples.push(face);
    for (let k = 0; k < mean.length; k++) {
      mean[k] = mean[k]! + (face[k]! - mean[k]!) / samples.length;
    }
  }
  faces.forEach((face, i) => {
    if (matched.has(i)) return;
    placed[i] = groups.length;
    groups.push({ mean: face.slice(), samples: [face] });
  });
  return placed;
}

function representatives(sets: Float32Array[][], across = false) {
  const groups: Group[] = [];
  for (const faces of sets) faces.sort(compareFaces);
  const members = sets.sort(compareSets).map((faces) => assign(groups, faces, across));
  return { means: groups.map((g) => g.mean), members };
}

/**
 * How many captures are left when the same people shooting again count once. Photos are linked
 * when they share more than `sameGroupShare` of their people, and every linked set is one
 * capture, so the order of the photos cannot change the answer. Each entry is one photo's
 * group indices (no index twice); a photo with nobody in it is not a capture here.
 */
export function distinctCaptures(photos: readonly (readonly number[])[]) {
  const seen = photos.filter((p) => p.length > 0);
  const parent = seen.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const byPerson = new Map<number, number[]>();
  let left = seen.length;
  seen.forEach((people, i) => {
    const shared = new Map<number, number>();
    for (const person of people) {
      const earlier = byPerson.get(person) ?? [];
      for (const k of earlier) shared.set(k, (shared.get(k) ?? 0) + 1);
      byPerson.set(person, [...earlier, i]);
    }
    for (const [k, both] of shared) {
      const either = people.length + seen[k]!.length - both;
      if (both / either <= PEOPLE_CONFIG.matching.sameGroupShare) continue;
      const a = root(i),
        b = root(k);
      if (a === b) continue;
      parent[a] = b;
      left--;
    }
  });
  return left;
}

function erase(sets: Float32Array[][]) {
  for (const faces of sets) for (const face of faces) face.fill(0);
  sets.length = 0;
}

export class UniqueCounter {
  private readonly shots: Float32Array[][] = [];
  private readonly photos: Float32Array[][] = [];
  private visits = 0;

  addShot(faces: readonly Float32Array[]) {
    for (const face of faces) {
      if (face.length !== 128 || !face.every(Number.isFinite) || !face.some(Boolean))
        throw new Error("bad_descriptor");
    }
    if (faces.length) this.shots.push(faces.map((face) => face.slice()));
  }

  // No earlier photo can change how many people attended this capture.
  finishPhoto() {
    const people = representatives(this.shots).means;
    erase(this.shots);
    if (people.length) this.photos.push(people);
    this.visits += people.length;
    return people.length;
  }

  get attendances() {
    return this.visits;
  }

  // Resolve the whole period once, after the scan. Every photo contributes
  // at most one match per group, just as every cut did in the first pass.
  resolve() {
    const pending = representatives(this.shots).means;
    const { means, members } = representatives([...this.photos, pending], true);
    const totals = { unique: means.length, captures: distinctCaptures(members) };
    erase([pending, means]);
    return totals;
  }

  get count() {
    return this.resolve().unique;
  }

  clear() {
    erase(this.shots);
    erase(this.photos);
    this.visits = 0;
  }
}

/** Never substitute a zero for an unknown headcount. The record count is
 * independent of the model, and remains exact when image bytes are gone. */
export function censusTotals(c: Census) {
  const records = c.total + c.unavailable;
  const detected = records === 0 || c.appearances > 0;
  return {
    records,
    attendances: detected ? c.attendances : null,
    unique: detected ? c.unique : null,
    captures: detected ? c.captures : null,
    incomplete: c.unavailable + c.failed + c.empty > 0,
  };
}
