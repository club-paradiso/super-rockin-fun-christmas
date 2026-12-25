import { ANALYTICS_CONFIG } from "@/config/analytics";
import { CAPTURE_SOURCES, CAPTURE_LABEL, type FileCounts } from "./captures";
import type { ExplorerCell } from "./explorer";
import type { AnalyticsReport } from "./report";

/**
 * Exports. Aggregates only (never an event row, a photo id, a session key or a kiosk uuid in
 * full), with the same small-cell rule as the explorer. CSV cells that a spreadsheet would read
 * as a formula (= + - @, tab, CR) are prefixed with an apostrophe (OWASP CSV injection).
 */

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value);
  if (typeof value !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  // BOM so Excel opens UTF-8 Korean correctly.
  return "﻿" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const pct = (v: number | null | undefined) =>
  v === null || v === undefined ? null : Math.round(v * 10_000) / 100;

/** The report's tables as one CSV (section, metric, value, n, note). */
export function reportCsv(r: AnalyticsReport): string {
  const rows: unknown[][] = [];
  rows.push([
    "meta",
    "range",
    `${r.range.from} ~ ${r.range.to} (half-open, UTC)`,
    "",
    `dictionary ${r.dictionaryVersion}`,
  ]);
  for (const k of r.overview) {
    const isRate = k.kind === "rate";
    rows.push([
      "overview",
      k.label,
      isRate ? pct(k.value) : k.value,
      k.rate ? `${k.rate.numerator}/${k.rate.denominator}` : "",
      [
        isRate ? "%" : k.kind === "ms" ? "ms (median)" : "",
        k.note ?? "",
        k.value === null ? "계산 불가" : "",
      ]
        .filter(Boolean)
        .join(" · "),
    ]);
  }
  for (const s of r.funnel)
    rows.push([
      "funnel",
      s.label,
      s.sessions,
      s.stepRate ? `${pct(s.stepRate.value)}% of previous` : "",
      s.evidence === "server" ? "server-confirmed" : "booth-observed",
    ]);
  for (const source of CAPTURE_SOURCES) {
    const count = r.captures && exportFiles(r.captures[source]);
    const label = CAPTURE_LABEL[source];
    if (!count) {
      rows.push(["captures", label, null, "", "사진 기록 누락 또는 조회 한도 초과"]);
      continue;
    }
    rows.push([
      "captures",
      label + " · 동일 파일 제외",
      count.files,
      count.records,
      "전체 저장 건수 대비",
    ]);
    rows.push(["captures", label + " · 중복 저장", count.copies, "", "동일한 완성 파일"]);
    rows.push([
      "captures",
      label + " · 파일 대조 불가",
      count.unverified,
      "",
      "각각 별도 건으로 포함",
    ]);
  }
  for (const d of r.usage.days)
    rows.push([
      "usage_day",
      d.day,
      d.photos,
      d.sessions ?? "",
      `booth ${d.boothPhotos} · mobile ${d.mobilePhotos}`,
    ]);
  for (const c of r.creative.cards)
    rows.push([
      "creative_card",
      c.card,
      c.photos,
      c.selections,
      `share ${pct(c.photoShare.value) ?? "—"}% · consent ${pct(c.consentRate.value) ?? "—"}%`,
    ]);
  for (const [look, n] of r.creative.looks) rows.push(["creative_look", look, suppress(n), "", ""]);
  rows.push(["wall", "consented", r.wall.consented, "", ""]);
  rows.push([
    "wall",
    "approved",
    r.wall.approved,
    "",
    `ai ${r.wall.approvedByAi} · staff ${r.wall.approvedByStaff} · direct ${r.wall.approvedDirect}`,
  ]);
  rows.push([
    "wall",
    "confirmed_on_wall",
    r.wall.confirmedPhotos ?? "",
    "",
    r.wall.confirmedPhotos === null ? "측정 불가" : "",
  ]);
  rows.push(["delivery", "integrity_errors", r.delivery.integrityErrors, "", ""]);
  rows.push(["delivery", "upload_session_mismatch", r.delivery.refused.session_mismatch, "", ""]);
  rows.push(["support", "threads", r.support.total, "", ""]);
  for (const a of r.anomalies) rows.push(["anomaly", a.code, a.severity, "", a.message]);
  return toCsv(["section", "metric", "value", "n_or_detail", "note"], rows);
}

/** Small counts become "<5" in exports. */
export function suppress(n: number): number | string {
  return n > 0 && n < ANALYTICS_CONFIG.smallCell ? `<${ANALYTICS_CONFIG.smallCell}` : n;
}

export function explorerCsv(dims: string[], metric: string, cells: ExplorerCell[]): string {
  return toCsv(
    [...dims, "n", metric, "ci95_low", "ci95_high"],
    cells.map((c) =>
      c.small
        ? [...c.keys, `<${ANALYTICS_CONFIG.smallCell}`, "", "", ""]
        : [...c.keys, c.n, c.value, c.low ?? "", c.high ?? ""],
    ),
  );
}

function exportFiles(count: FileCounts) {
  return {
    records: suppress(count.records),
    files: suppress(count.files),
    copies: suppress(count.copies),
    unverified: suppress(count.unverified),
  };
}

/** The JSON export: the report itself, minus anything per-kiosk beyond its label. */
export function reportJson(r: AnalyticsReport) {
  return {
    ...r,
    captures: r.captures
      ? {
          all: exportFiles(r.captures.all),
          booth: exportFiles(r.captures.booth),
          mobile: exportFiles(r.captures.mobile),
        }
      : null,
    system: {
      ...r.system,
      kiosksNow: r.system.kiosksNow.map((k) => ({
        label: k.label,
        online: k.online,
        revoked: k.revoked,
      })),
    },
  };
}
