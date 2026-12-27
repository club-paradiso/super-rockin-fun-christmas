import { PEOPLE_CONFIG } from "@/config/people";
import type { UniqueCounter } from "./unique";

const profiles = ["standard", "strict", "loose"] as const;
export type Profile = (typeof profiles)[number];
type Results<T> = Record<Profile, T>;
export type ReviewFrame = {
  phase: "review";
  index: number;
  total: number;
  answered: number;
  unavailable: number;
};
export type Answer = "same" | "different" | "skip";
export type Reply = { index: number; answer: Answer | "back" | "finish" };
export type Mistakes = { same: number; split: number; different: number; merged: number };
export type Audit = {
  before: number;
  counts: Results<number>;
  applied: Profile;
  review?: {
    offered: number;
    skipped: number;
    unavailable: number;
    scores: Results<Mistakes>;
    fit: Results<Mistakes>;
    check: Results<Mistakes>;
    eligible: boolean;
    tunedCount: number;
    expired: boolean;
  };
};

// Only used in the dedicated worker. No photo id, box or comparison key is sent
// back through postMessage. Mark a full prepared cut, never build a face gallery.
export type Mark = {
  id: string;
  key: string | null;
  cut: number;
  x: number;
  y: number;
  w: number;
  h: number;
};
type Candidate = { later: Float32Array; earlier: Float32Array; uncertain: boolean };
export type Trial = {
  predicted: Results<boolean>;
  check: boolean;
  answer?: Answer;
};
type Pair = Trial & Candidate & { left: Mark; right: Mark };

function all<T>(fn: (p: Profile) => T): Results<T> {
  return { standard: fn("standard"), strict: fn("strict"), loose: fn("loose") };
}

function score(labels: readonly Trial[], profile: Profile): Mistakes {
  const out = { same: 0, split: 0, different: 0, merged: 0 };
  for (const l of labels) {
    if (l.answer === "same") {
      out.same++;
      if (!l.predicted[profile]) out.split++;
    } else if (l.answer === "different") {
      out.different++;
      if (l.predicted[profile]) out.merged++;
    }
  }
  return out;
}

// Choose on the fit set only. A separate, photo-disjoint check can veto but
// never select a runner-up. Neither error may increase on either split.
export function calibrate(labels: readonly Trial[]) {
  const scores = all((p) => score(labels, p));
  const fit = all((p) =>
    score(
      labels.filter((t) => !t.check),
      p,
    ),
  );
  const check = all((p) =>
    score(
      labels.filter((t) => t.check),
      p,
    ),
  );
  const min = PEOPLE_CONFIG.review.minPerClassPerSplit;
  const eligible = [fit.standard, check.standard].every((m) => m.same >= min && m.different >= min);
  const improves = (a: Mistakes, b: Mistakes) =>
    a.merged <= b.merged && a.split <= b.split && (a.merged < b.merged || a.split < b.split);
  const loss = (m: Mistakes) => m.merged / m.different + m.split / m.same;
  let applied: Profile = "standard";
  if (eligible) {
    const best = profiles
      .filter((p) => improves(fit[p], fit.standard))
      .sort((a, b) => loss(fit[a]) - loss(fit[b]))[0];
    if (best && improves(check[best], check.standard)) applied = best;
  }
  return { scores, fit, check, eligible, applied };
}

function shuffled<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

export class ReviewSamples {
  private marks = new WeakMap<Float32Array, Mark>();
  private candidates: Candidate[] = [];
  mark(face: Float32Array, mark: Mark) {
    this.marks.set(face, mark);
  }
  represent = (mean: Float32Array, sample: Float32Array) => {
    const m = this.marks.get(sample);
    if (m) this.marks.set(mean, m);
  };
  compare = (later: Float32Array, earlier: Float32Array, uncertain: boolean) => {
    this.candidates.push({ later, earlier, uncertain });
  };

  select(maps: Results<Map<Float32Array, number>>): Pair[] {
    const pools: Pair[][] = [[], [], []];
    for (const c of shuffled(this.candidates)) {
      const left = this.marks.get(c.earlier),
        right = this.marks.get(c.later);
      if (!left || !right || left.id === right.id) continue;
      const predicted = all((p) => maps[p].get(c.earlier) === maps[p].get(c.later));
      const disputed = c.uncertain || profiles.some((p) => predicted[p] !== predicted.standard);
      pools[disputed ? 0 : predicted.standard ? 1 : 2]!.push({
        ...c,
        left,
        right,
        predicted,
        check: false,
      });
    }
    this.candidates = [];
    this.marks = new WeakMap();
    // Alternate ambiguous/disputed, accepted and nearby rejected pairs. Do not
    // let a large regular group dominate, or reuse a photo across the splits.
    const used = new Set<string>();
    const selected: Pair[] = [];
    const limit = PEOPLE_CONFIG.review.maxPairs;
    while (selected.length < limit && pools.some((q) => q.length)) {
      for (const pool of pools) {
        while (pool.length && selected.length < limit) {
          const p = pool.pop()!;
          if (used.has(p.left.id) || used.has(p.right.id)) continue;
          used.add(p.left.id);
          used.add(p.right.id);
          selected.push(p);
          break;
        }
      }
    }
    return shuffled(selected).map((pair, i) => ({ ...pair, check: i % 2 === 1 }));
  }
}

export function prepareReview(
  counter: UniqueCounter,
  days: ReadonlyMap<string, number>,
  samples?: ReviewSamples,
) {
  const maps = all(() => new Map<Float32Array, number>());
  const original = all((profile) =>
    counter.summarize(days, {
      profile,
      assignments: samples ? maps[profile] : undefined,
      compare: profile === "standard" ? samples?.compare : undefined,
    }),
  );
  const pairs = samples?.select(maps) ?? [];
  for (const p of profiles) maps[p].clear();

  function finish(unavailable = 0, expired = false) {
    const { applied, ...metrics } = calibrate(pairs);
    const decisions = new Map<Float32Array, { earlier: Float32Array; same: boolean }>();
    for (const { later, earlier, answer } of pairs) {
      if (answer === "same" || answer === "different")
        decisions.set(later, { earlier, same: answer === "same" });
    }
    // Re-run the full assignment to keep repeat attendance, daily firsts,
    // ambiguity and exact party totals consistent with the corrected figure.
    const after = decisions.size
      ? all((profile) =>
          counter.summarize(days, {
            profile,
            decisions,
            assignments: new Map(),
          }),
        )
      : original;
    const audit: Audit = {
      before: original.standard.unique,
      counts: all((p) => after[p].unique),
      applied,
      ...(samples
        ? {
            review: {
              offered: pairs.length,
              skipped: pairs.filter((p) => p.answer === "skip").length,
              unavailable,
              expired,
              ...metrics,
              tunedCount: original[applied].unique,
            },
          }
        : {}),
    };
    return { ...after[applied], audit };
  }
  return { pairs, finish };
}
