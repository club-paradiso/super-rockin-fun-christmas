/**
 * The arithmetic every analytics number goes through. Pure, no rounding until display.
 * Conventions (docs/ANALYTICS.md 「통계 계산」):
 *  - "no data" is null, never 0: a rate with a zero denominator is null ("계산 불가").
 *  - Percentiles are exact over the observed values (linear interpolation between closest
 *    ranks, the R-7 / Excel PERCENTILE.INC definition), always over the whole period's raw
 *    values, never averaged across days.
 *  - A proportion's interval is Wilson's score interval (95 %), which stays inside [0, 1] and
 *    behaves at small n, unlike the normal approximation.
 */

export function sum(values: readonly number[]): number {
  let s = 0;
  for (const v of values) s += v;
  return s;
}

export function mean(values: readonly number[]): number | null {
  return values.length ? sum(values) / values.length : null;
}

/** p in [0, 1]. Null for an empty sample. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length || !(p >= 0 && p <= 1)) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const h = (sorted.length - 1) * p;
  const lo = Math.floor(h);
  const hi = Math.ceil(h);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

export const median = (values: readonly number[]) => percentile(values, 0.5);

/** Sample standard deviation (n − 1). Null below two values. */
export function stddev(values: readonly number[]): number | null {
  if (values.length < 2) return null;
  const m = mean(values)!;
  let ss = 0;
  for (const v of values) ss += (v - m) ** 2;
  return Math.sqrt(ss / (values.length - 1));
}

export interface Rate {
  numerator: number;
  denominator: number;
  /** null when the denominator is 0. */
  value: number | null;
  /** Wilson 95 % interval; null when the denominator is 0. */
  low: number | null;
  high: number | null;
}

const Z95 = 1.959963984540054;

export function rate(numerator: number, denominator: number): Rate {
  if (denominator <= 0) return { numerator, denominator, value: null, low: null, high: null };
  const p = numerator / denominator;
  const n = denominator;
  const z2 = Z95 * Z95;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return {
    numerator,
    denominator,
    value: p,
    low: Math.max(0, centre - half),
    high: Math.min(1, centre + half),
  };
}

export interface Distribution {
  n: number;
  mean: number | null;
  median: number | null;
  p90: number | null;
  p95: number | null;
  p99: number | null;
  min: number | null;
  max: number | null;
  stddev: number | null;
}

export function distribution(values: readonly number[]): Distribution {
  return {
    n: values.length,
    mean: mean(values),
    median: median(values),
    p90: percentile(values, 0.9),
    p95: percentile(values, 0.95),
    p99: percentile(values, 0.99),
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    stddev: stddev(values),
  };
}

/**
 * Two proportions: do their Wilson intervals overlap? A conservative screen, not a test: the
 * page says "차이가 있다고 말하기 어려움" when they do, and never claims significance either way.
 */
export function intervalsOverlap(a: Rate, b: Rate): boolean | null {
  if (a.low === null || a.high === null || b.low === null || b.high === null) return null;
  return a.low <= b.high && b.low <= a.high;
}

/** Below this many observations a rate is shown with a 「표본 부족」 mark and no comparison. */
export const MIN_SAMPLE = 30;

/** Trailing moving average over `window` points (fewer at the start). Nulls are skipped. */
export function movingAverage(
  values: readonly (number | null)[],
  window: number,
): (number | null)[] {
  return values.map((_, i) => {
    const slice = values
      .slice(Math.max(0, i - window + 1), i + 1)
      .filter((v): v is number => v !== null);
    return slice.length ? sum(slice) / slice.length : null;
  });
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 via erf; |error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

export interface Comparison {
  /** now − before: percentage points for a rate, a ratio − 1 for a count rate. */
  diff: number;
  /** Two-sided p-value; null when the test does not apply (too few, or a zero side). */
  p: number | null;
  /** p < 0.05 AND both sides have enough observations. Never true on a small sample. */
  significant: boolean;
  /** Why no verdict was given. */
  reason: "ok" | "small_sample" | "no_data";
}

/**
 * Two independent proportions (this period vs the one before): pooled two-proportion z-test.
 * A verdict only when both denominators are at least MIN_SAMPLE and the pooled share is not
 * 0 or 1; otherwise the change is shown without a verdict.
 */
export function compareRates(now: Rate, before: Rate): Comparison {
  if (now.value === null || before.value === null)
    return { diff: 0, p: null, significant: false, reason: "no_data" };
  const diff = now.value - before.value;
  if (now.denominator < MIN_SAMPLE || before.denominator < MIN_SAMPLE)
    return { diff, p: null, significant: false, reason: "small_sample" };
  const pooled = (now.numerator + before.numerator) / (now.denominator + before.denominator);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / now.denominator + 1 / before.denominator));
  if (se === 0) return { diff, p: null, significant: false, reason: "small_sample" };
  const p = 2 * (1 - normalCdf(Math.abs(diff / se)));
  return { diff, p, significant: p < 0.05, reason: "ok" };
}

/**
 * Two Poisson counts over exposures (e.g. photos per operating hour this period vs before):
 * the log rate ratio with its normal approximation, SE = √(1/a + 1/b). A verdict only with at
 * least MIN_SAMPLE events on each side.
 */
export function compareCounts(
  now: { count: number; exposure: number },
  before: { count: number; exposure: number },
): Comparison {
  if (now.exposure <= 0 || before.exposure <= 0)
    return { diff: 0, p: null, significant: false, reason: "no_data" };
  const rn = now.count / now.exposure;
  const rb = before.count / before.exposure;
  // Nothing before: no ratio to speak of ("+24 against 0" is not "the same").
  if (rb === 0) return { diff: 0, p: null, significant: false, reason: "no_data" };
  const diff = rn / rb - 1;
  if (now.count < MIN_SAMPLE || before.count < MIN_SAMPLE)
    return { diff, p: null, significant: false, reason: "small_sample" };
  const z = Math.log(rn / rb) / Math.sqrt(1 / now.count + 1 / before.count);
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  return { diff, p, significant: p < 0.05, reason: "ok" };
}
