import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DICTIONARY_VERSION, METRICS } from "@/lib/analytics/dictionary";
import { EVENT_TYPES } from "@/lib/analytics/taxonomy";
import { computeReport } from "@/lib/analytics/report";
import type { Facts } from "@/lib/analytics/model";

const doc = readFileSync(path.join(process.cwd(), "docs/ANALYTICS.md"), "utf8");

describe("metric dictionary and docs stay in step", () => {
  it("every metric and event is in docs/ANALYTICS.md, with the dictionary version", () => {
    expect(doc).toContain(DICTIONARY_VERSION);
    for (const m of METRICS) expect(doc, m.id).toContain(`\`${m.id}\``);
    for (const t of EVENT_TYPES) expect(doc, t).toContain(`\`${t}\``);
  });
  it("every KPI on the overview has a dictionary entry", () => {
    const empty: Facts = {
      range: { from: "2026-12-05T15:00:00.000Z", to: "2026-12-06T15:00:00.000Z" },
      generatedAt: "2026-12-06T10:00:00.000Z",
      analyticsEnabled: true,
      storeName: "memory",
      photos: [],
      moderation: [],
      events: [],
      threads: [],
      kiosks: [],
      exposures: null,
      store: null,
      sources: { photos: "ok", audit: "ok", events: "ok", threads: "ok", kiosks: "ok" },
    };
    const ids = new Set(METRICS.map((m) => m.id));
    for (const k of computeReport(empty, null).overview) expect(ids.has(k.id), k.id).toBe(true);
  });
  it("metric ids are unique", () => {
    expect(new Set(METRICS.map((m) => m.id)).size).toBe(METRICS.length);
  });
});
