import { ANALYTICS_CONFIG } from "@/config/analytics";
import type { Facts } from "./model";
import { buildSessions, type SessionView } from "./metrics";
import { distribution, rate } from "./stats";
import { kstDay, kstHour, kstWeekday } from "./time";

/**
 * Data Explorer: a staff member picks a dataset, one or two dimensions and a metric from fixed
 * lists; the server computes it from Facts. No SQL, no free expression, nothing outside these
 * lists is accepted (`parseQuery` refuses it with a reason). Cells with fewer than
 * `smallCell` units are suppressed in exports (privacy) and marked in the page.
 */

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

type PhotoRow = Facts["photos"][number];

export const DATASETS = {
  photos: {
    label: "저장된 사진(기존 데이터, 행사 첫날부터)",
    dimensions: {
      day: { label: "날짜", of: (p: PhotoRow) => kstDay(p.createdAt) },
      hour: { label: "시간대", of: (p: PhotoRow) => String(kstHour(p.createdAt)).padStart(2, "0") },
      weekday: { label: "요일", of: (p: PhotoRow) => WEEKDAY[kstWeekday(p.createdAt)]! },
      kiosk: { label: "키오스크", of: (p: PhotoRow) => p.kioskId?.slice(0, 8) ?? "없음" },
      source: {
        label: "이용 경로",
        of: (p: PhotoRow) => (p.source === "booth" ? "현장 부스" : "휴대폰"),
      },
      card: { label: "틀", of: (p: PhotoRow) => p.card ?? "(휴대폰/기타)" },
      frame: { label: "틀 옵션", of: (p: PhotoRow) => p.frameId },
      status: { label: "검수 상태", of: (p: PhotoRow) => p.status },
      consent: {
        label: "게시 동의",
        of: (p: PhotoRow) => (p.wallConsent ? "동의" : "동의 안 함/미응답"),
      },
    },
    metrics: {
      count: { label: "사진 수" },
      consent_rate: { label: "게시 동의 비율" },
    },
  },
  sessions: {
    label: "부스 세션(계측 이후)",
    dimensions: {
      day: { label: "날짜", of: (s: SessionView) => kstDay(s.startedAt!) },
      hour: {
        label: "시간대",
        of: (s: SessionView) => String(kstHour(s.startedAt!)).padStart(2, "0"),
      },
      weekday: { label: "요일", of: (s: SessionView) => WEEKDAY[kstWeekday(s.startedAt!)]! },
      kiosk: { label: "키오스크", of: (s: SessionView) => s.kioskId?.slice(0, 8) ?? "없음" },
      card: { label: "틀", of: (s: SessionView) => s.card ?? "(틀 전 종료)" },
      look: { label: "색감", of: (s: SessionView) => s.look ?? "(사진 확정 전)" },
      retouch: { label: "피부 보정", of: (s: SessionView) => s.retouch ?? "(사진 확정 전)" },
      lang: { label: "언어", of: (s: SessionView) => s.lang ?? "?" },
      outcome: { label: "결과", of: (s: SessionView) => s.outcome },
    },
    metrics: {
      count: { label: "세션 수" },
      completion_rate: { label: "QR 표시 비율" },
      duration_median: { label: "이용 시간 중앙값(초)" },
      duration_p95: { label: "이용 시간 P95(초)" },
    },
  },
} as const;

export type DatasetId = keyof typeof DATASETS;

export interface ExplorerQuery {
  dataset: DatasetId;
  dims: string[];
  metric: string;
}

export function parseQuery(raw: {
  dataset?: string | null;
  dim?: string | null;
  dim2?: string | null;
  metric?: string | null;
}): ExplorerQuery | { error: string } {
  const dataset = raw.dataset ?? "photos";
  if (!(dataset in DATASETS)) return { error: "알 수 없는 데이터셋" };
  const ds = DATASETS[dataset as DatasetId];
  const dims = [raw.dim ?? "day", raw.dim2 ?? ""].filter(Boolean);
  for (const d of dims) if (!(d in ds.dimensions)) return { error: `허용되지 않은 기준: ${d}` };
  if (dims.length === 2 && dims[0] === dims[1]) return { error: "같은 기준을 두 번 고를 수 없음" };
  const metric = raw.metric ?? "count";
  if (!(metric in ds.metrics)) return { error: `허용되지 않은 지표: ${metric}` };
  return { dataset: dataset as DatasetId, dims, metric };
}

export interface ExplorerCell {
  keys: string[];
  /** Units in the cell (photos or sessions): the sample size. */
  n: number;
  value: number | null;
  low?: number | null;
  high?: number | null;
  small: boolean;
}

export const MAX_CELLS = 2_000;

export function runQuery(
  facts: Facts,
  q: ExplorerQuery,
): { cells: ExplorerCell[]; truncated: boolean } {
  const groups = new Map<string, { keys: string[]; items: unknown[] }>();
  const add = (keys: string[], item: unknown) => {
    const k = keys.join("\u0000");
    const g = groups.get(k) ?? { keys, items: [] };
    g.items.push(item);
    groups.set(k, g);
  };
  if (q.dataset === "photos") {
    const dims = DATASETS.photos.dimensions;
    for (const p of facts.photos)
      add(
        q.dims.map((d) => dims[d as keyof typeof dims].of(p)),
        p,
      );
  } else {
    const dims = DATASETS.sessions.dimensions;
    for (const s of buildSessions(facts))
      add(
        q.dims.map((d) => dims[d as keyof typeof dims].of(s)),
        s,
      );
  }
  const cells: ExplorerCell[] = [];
  for (const g of groups.values()) {
    const n = g.items.length;
    const small = n < ANALYTICS_CONFIG.smallCell;
    let value: number | null = n;
    let low: number | null | undefined;
    let high: number | null | undefined;
    if (q.metric === "consent_rate") {
      const r = rate((g.items as PhotoRow[]).filter((p) => p.wallConsent).length, n);
      ({ value, low, high } = r);
    } else if (q.metric === "completion_rate") {
      const r = rate((g.items as SessionView[]).filter((s) => s.completed).length, n);
      ({ value, low, high } = r);
    } else if (q.metric === "duration_median" || q.metric === "duration_p95") {
      const ds = (g.items as SessionView[])
        .filter((s) => s.completedAt)
        .map((s) => (Date.parse(s.completedAt!) - Date.parse(s.startedAt!)) / 1000)
        .filter((v) => v >= 0 && v <= 7200);
      const d = distribution(ds);
      value = q.metric === "duration_median" ? d.median : d.p95;
    }
    cells.push({ keys: g.keys, n, value, low, high, small });
  }
  cells.sort((a, b) => a.keys.join("|").localeCompare(b.keys.join("|")));
  return { cells: cells.slice(0, MAX_CELLS), truncated: cells.length > MAX_CELLS };
}
