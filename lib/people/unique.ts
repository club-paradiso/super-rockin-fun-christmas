import { PEOPLE_CONFIG } from "@/config/people";

/** One worker, one selected period. Never serialize the matching state or expose per-person IDs. */
export type ScanRange = { from: string; to: string } | { all: true };
export interface Census {
  total: number;
  unavailable: number;
  checked: number;
  failed: number;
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

  get count() {
    return this.groups.length;
  }

  addShot(faces: readonly Float32Array[]) {
    const pairs: { i: number; j: number; d: number }[] = [];
    faces.forEach((face, i) => {
      if (face.length !== 128 || !face.every(Number.isFinite) || !face.some(Boolean))
        throw new Error("bad_descriptor");
      this.groups.forEach(({ anchor, mean }, j) => {
        const d = distance(mean, face);
        if (
          d <= PEOPLE_CONFIG.matching.meanDistance &&
          distance(anchor, face) <= PEOPLE_CONFIG.matching.anchorDistance
        )
          pairs.push({ i, j, d });
      });
    });
    const matched = new Set<number>();
    const used = new Set<number>();
    for (const { i, j } of pairs.sort((a, b) => a.d - b.d)) {
      if (matched.has(i) || used.has(j)) continue;
      const g = this.groups[j]!;
      g.n++;
      for (let k = 0; k < g.mean.length; k++)
        g.mean[k] = g.mean[k]! + (faces[i]![k]! - g.mean[k]!) / g.n;
      matched.add(i);
      used.add(j);
    }
    faces.forEach((face, i) => {
      if (!matched.has(i)) this.groups.push({ anchor: face.slice(), mean: face.slice(), n: 1 });
    });
  }

  clear() {
    for (const { anchor, mean } of this.groups) {
      anchor.fill(0);
      mean.fill(0);
    }
    this.groups.length = 0;
  }
}
