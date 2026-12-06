import "server-only";
import { loadFacts } from "./facts";
import type { Facts } from "./model";
import { computeReport, type AnalyticsReport } from "./report";
import { PRESETS, previousRange, resolveRange, type Preset, type ResolvedRange } from "./time";

/**
 * The one way pages, the API and exports read analytics, so they cannot disagree: search
 * parameters → range → Facts → report. A short cache keeps a page with several requests (or a
 * few staff phones on the same view) from re-reading the database each time.
 */

export interface Query {
  preset: Preset;
  from?: string | null;
  to?: string | null;
}

export function parseRangeParams(
  params: URLSearchParams | Record<string, string | string[] | undefined>,
): Query {
  const get = (k: string) => {
    if (params instanceof URLSearchParams) return params.get(k);
    const v = params[k];
    return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
  };
  const p = get("range");
  const preset = (PRESETS as readonly string[]).includes(p ?? "") ? (p as Preset) : "today";
  return { preset, from: get("from"), to: get("to") };
}

const TTL_MS = 15_000;
const cache = new Map<
  string,
  { at: number; value: Promise<{ range: ResolvedRange; report: AnalyticsReport; facts: Facts }> }
>();

export function readAnalytics(q: Query, now = new Date()) {
  const range = resolveRange(q.preset, now, { from: q.from, to: q.to }); // throws RangeError
  const key = `${range.from.toISOString()}|${range.to.toISOString()}`;
  const hit = cache.get(key);
  if (hit && now.getTime() - hit.at < TTL_MS) return hit.value;
  const value = (async () => {
    const prev = previousRange(range, now);
    const [facts, previous] = await Promise.all([loadFacts(range, now), loadFacts(prev, now)]);
    return { range, facts, report: computeReport(facts, previous) };
  })();
  cache.set(key, { at: now.getTime(), value });
  value.catch(() => cache.delete(key));
  if (cache.size > 50) cache.delete(cache.keys().next().value!);
  return value;
}
