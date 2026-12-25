import { DEFAULT_CARD_ID, OFFERED_CARDS } from "@/config/frames/v2";
import type { Facts } from "./model";
import {
  anomalies,
  buildSessions,
  coverage,
  creative,
  delivery,
  funnel,
  overview,
  people,
  quality,
  support,
  system,
  usage,
  wall,
  type Kpi,
} from "./metrics";
import { DICTIONARY_VERSION } from "./dictionary";
import { dayProfile, engagement, stepTimes, throughput, wallConversion } from "./advanced";
import { compareCounts, compareRates, type Comparison } from "./stats";

/** Everything one analytics read shows, computed once from Facts. Pure. */
export function computeReport(facts: Facts, previous: Facts | null) {
  const sessions = buildSessions(facts);
  const prevSessions = previous ? buildSessions(previous) : null;
  const kpis = overview(facts, sessions);
  const prevKpis = previous && prevSessions ? overview(previous, prevSessions) : null;
  const prevById = new Map((prevKpis ?? []).map((k) => [k.id, k]));
  const tp = throughput(facts, sessions);
  const prevTp = previous && prevSessions ? throughput(previous, prevSessions) : null;
  const w = wall(facts);
  const exposure = (f: Facts, t: { operatingMinutes: number }) =>
    t.operatingMinutes || Math.max(1, (Date.parse(f.range.to) - Date.parse(f.range.from)) / 60_000);
  const compare = (k: Kpi): Comparison | null => {
    const before = prevById.get(k.id);
    if (!before || !previous || !prevTp || k.id === "kiosks_active") return null;
    if (k.kind === "rate" && k.rate && before.rate) return compareRates(k.rate, before.rate);
    if (k.kind === "count" && k.value !== null && before.value !== null)
      return compareCounts(
        { count: k.value, exposure: exposure(facts, tp) },
        { count: before.value, exposure: exposure(previous, prevTp) },
      );
    return null;
  };
  return {
    dictionaryVersion: DICTIONARY_VERSION,
    range: facts.range,
    previousRange: previous?.range ?? null,
    generatedAt: facts.generatedAt,
    sources: facts.sources,
    analyticsEnabled: facts.analyticsEnabled,
    coverage: coverage(facts, sessions),
    overview: kpis.map((k) => ({
      ...k,
      previous: compareValue(k, prevById.get(k.id)),
      comparison: compare(k),
    })),
    funnel: funnel(sessions, facts),
    usage: usage(facts, sessions),
    captures: facts.sources.photos === "ok" ? (facts.captures ?? null) : null,
    people: people(facts),
    creative: creative(
      facts,
      sessions,
      OFFERED_CARDS.map((c) => c.id),
      DEFAULT_CARD_ID,
    ),
    wall: w,
    delivery: delivery(facts, sessions),
    system: system(facts),
    support: support(facts),
    quality: quality(facts, sessions),
    anomalies: anomalies(facts, sessions),
    advanced: {
      throughput: tp,
      steps: stepTimes(sessions),
      engagement: engagement(facts),
      profile: dayProfile(facts),
      wallConversion: wallConversion(w),
    },
    previousPhotosPerHour: prevTp?.photosPerHour ?? null,
  };
}

export type AnalyticsReport = ReturnType<typeof computeReport>;

/** The comparison value, only when both sides are measurable ("kiosks now" has none). */
function compareValue(now: Kpi, before: Kpi | undefined): number | null {
  if (!before || now.id === "kiosks_active") return null;
  return before.value;
}
