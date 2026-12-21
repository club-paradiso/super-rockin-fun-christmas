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
}
export type ScanUpdate =
  | { phase: "running" | "complete"; census: Census }
  | { phase: "error"; reason: "access" | "load" | "scan" };

const distance = (a: Float32Array, b: Float32Array) => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i]! - b[i]!) ** 2;
  return Math.sqrt(sum);
};

/** Match against both a fixed anchor and the running mean to resist chains of weak matches.
 * One-to-one within a shot. Two people in the same shot can never swallow one another.
 */
export class UniqueCounter {
  private readonly groups: { anchor: Float32Array; mean: Float32Array; n: number }[] = [];

  private readonly inPhoto = new Set<number>();
  private visits = 0;

  get attendances() {
    return this.visits;
  }

  /** Forget the current photo's membership while retaining the scan-wide comparison. */
  finishPhoto() {
    const people = this.inPhoto.size;
    this.inPhoto.clear();
    return people;
  }

  get count() {
    return this.groups.length;
  }

  addShot(faces: readonly Float32Array[]) {
    const candidates = faces.map(() => [] as { j: number; d: number }[]);
    faces.forEach((face, i) => {
      if (face.length !== 128 || !face.every(Number.isFinite) || !face.some(Boolean))
        throw new Error("bad_descriptor");
      this.groups.forEach(({ anchor, mean }, j) => {
        const d = distance(mean, face);
        if (
          d <= PEOPLE_CONFIG.matching.meanDistance &&
          distance(anchor, face) <= PEOPLE_CONFIG.matching.anchorDistance
        )
          candidates[i]!.push({ j, d });
      });
    });
    // Greedy nearest-first can create a phantom person when one face has two
    // possible groups and another has only one. Allow reassignment along a
    // path of valid matches only. No group is reused within the same shot.
    for (const list of candidates) list.sort((a, b) => a.d - b.d);
    const owners = new Map<number, number>();
    const place = (i: number, tried: Set<number>): boolean => {
      for (const { j } of candidates[i]!) {
        if (tried.has(j) || owners.has(j)) continue;
        owners.set(j, i);
        return true;
      }
      for (const { j } of candidates[i]!) {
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
    const before = this.inPhoto.size;
    for (const [j, i] of owners) {
      this.inPhoto.add(j);
      const g = this.groups[j]!;
      g.n++;
      for (let k = 0; k < g.mean.length; k++)
        g.mean[k] = g.mean[k]! + (faces[i]![k]! - g.mean[k]!) / g.n;
    }
    faces.forEach((face, i) => {
      if (matched.has(i)) return;
      this.inPhoto.add(this.groups.length);
      this.groups.push({ anchor: face.slice(), mean: face.slice(), n: 1 });
    });
    this.visits += this.inPhoto.size - before;
  }

  clear() {
    for (const { anchor, mean } of this.groups) {
      anchor.fill(0);
      mean.fill(0);
    }
    this.groups.length = 0;
    this.inPhoto.clear();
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
    incomplete: c.unavailable + c.failed + c.empty > 0,
  };
}
