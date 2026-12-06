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
  quality,
  support,
  system,
  usage,
  wall,
  type Kpi,
} from "./metrics";
import { DICTIONARY_VERSION } from "./dictionary";

/** Everything one analytics read shows, computed once from Facts. Pure. */
export function computeReport(facts: Facts, previous: Facts | null) {
  const sessions = buildSessions(facts);
  const prevSessions = previous ? buildSessions(previous) : null;
  const kpis = overview(facts, sessions);
  const prevKpis = previous && prevSessions ? overview(previous, prevSessions) : null;
  const prevById = new Map((prevKpis ?? []).map((k) => [k.id, k]));
  return {
    dictionaryVersion: DICTIONARY_VERSION,
    range: facts.range,
    previousRange: previous?.range ?? null,
    generatedAt: facts.generatedAt,
    sources: facts.sources,
    analyticsEnabled: facts.analyticsEnabled,
    coverage: coverage(facts, sessions),
    overview: kpis.map((k) => ({ ...k, previous: compareValue(k, prevById.get(k.id)) })),
    funnel: funnel(sessions, facts),
    usage: usage(facts, sessions),
    creative: creative(
      facts,
      sessions,
      OFFERED_CARDS.map((c) => c.id),
      DEFAULT_CARD_ID,
    ),
    wall: wall(facts),
    delivery: delivery(facts, sessions),
    system: system(facts),
    support: support(facts),
    quality: quality(facts, sessions),
    anomalies: anomalies(facts, sessions),
  };
}

export type AnalyticsReport = ReturnType<typeof computeReport>;

/** The comparison value, only when both sides are measurable ("kiosks now" has none). */
function compareValue(now: Kpi, before: Kpi | undefined): number | null {
  if (!before || now.id === "kiosks_active") return null;
  return before.value;
}
