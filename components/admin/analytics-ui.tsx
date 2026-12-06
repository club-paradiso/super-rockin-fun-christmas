import Link from "next/link";
import { KIOSK_COPY } from "@/lib/kiosk/copy";
import { METRIC_BY_ID } from "@/lib/analytics/dictionary";
import type { Distribution, Rate } from "@/lib/analytics/stats";
import { MIN_SAMPLE } from "@/lib/analytics/stats";

/**
 * PROJECT INSIGHT building blocks for /admin/analytics. Server components: no chart library,
 * no script. A chart is CSS bars over the same numbers that sit in a table next to it (the table
 * is the accessible version), in the admin palette only (ink on paper; danger for problems).
 * "No data" is never drawn as 0: it is a dash with the reason.
 */

export const NA = "—";

export function fmtCount(n: number | null | undefined): string {
  return n === null || n === undefined ? NA : n.toLocaleString("ko-KR");
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  return v === null || v === undefined ? NA : `${(v * 100).toFixed(digits)}%`;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return NA;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)}초`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s - m * 60);
  if (m < 60) return rest ? `${m}분 ${rest}초` : `${m}분`;
  const h = Math.floor(m / 60);
  return `${h}시간 ${m - h * 60}분`;
}

export function fmtRate(r: Rate | null | undefined): string {
  if (!r || r.value === null) return "계산 불가";
  return `${fmtPct(r.value)} (${r.numerator}/${r.denominator})`;
}

export function rateCi(r: Rate | null | undefined): string | null {
  if (!r || r.low === null || r.high === null) return null;
  return `95% 구간 ${fmtPct(r.low, 0)}–${fmtPct(r.high, 0)}${r.denominator < MIN_SAMPLE ? " · 표본 부족" : ""}`;
}

/** The booth's own card name (lib/kiosk/copy.ts `name`), the same words a guest saw. */
export function cardLabel(id: string | null): string {
  if (!id) return "(없음)";
  if (id === "unknown") return "(옛 틀/알 수 없음)";
  return (KIOSK_COPY.ko.name as Record<string, string>)[id] ?? id;
}

export function lookLabel(id: string): string {
  return KIOSK_COPY.ko.select.looks[id] ?? id;
}

export function retouchLabel(id: string): string {
  return (KIOSK_COPY.ko.retouch.level as Record<string, string>)[id] ?? id;
}

export const OUTCOME_LABEL: Record<string, string> = {
  completed: "QR까지 완료",
  cancelled: "중간에 처음으로",
  abandoned: "자리 비움(자동 초기화)",
  inferred_abandoned: "이탈(추정: 신호 끊김)",
  active: "진행 중",
};

export const PHASE_LABEL: Record<string, string> = {
  pick: "틀 고르기",
  options: "틀 옵션",
  camera: "카메라 준비",
  "camera-error": "카메라 오류",
  countdown: "촬영 중",
  capturing: "촬영 중",
  rest: "촬영 중",
  select: "사진 고르기",
  consent: "미디어월 질문",
  delivery: "QR/전송",
  unknown: "알 수 없음",
};

export function Section({
  title,
  children,
  note,
  id,
}: {
  title: string;
  children: React.ReactNode;
  note?: React.ReactNode;
  id?: string;
}) {
  return (
    <section
      className="admin-card p-4"
      aria-labelledby={id}
      data-testid={id ? `section-${id}` : undefined}
    >
      <h2 className="admin-h2" id={id}>
        {title}
      </h2>
      {note && <p className="admin-help mt-1">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** A metric's definition from the dictionary, folded. */
export function Definition({ id }: { id: string }) {
  const m = METRIC_BY_ID.get(id);
  if (!m) return null;
  return (
    <details className="admin-help mt-1">
      <summary className="cursor-pointer underline decoration-ink/30 underline-offset-4">
        정의
      </summary>
      <dl className="mt-1 grid gap-0.5">
        <dd>{m.description}</dd>
        <dd>계산: {m.calculation}</dd>
        {m.numerator && <dd>분자: {m.numerator}</dd>}
        {m.denominator && <dd>분모: {m.denominator}</dd>}
        <dd>제외: {m.exclusions}</dd>
        <dd>없을 때: {m.missing}</dd>
        <dd>한계: {m.limitations}</dd>
      </dl>
    </details>
  );
}

export function Delta({
  now,
  before,
  kind,
}: {
  now: number | null;
  before: number | null;
  kind: string;
}) {
  if (now === null || before === null) return <span className="admin-help">비교 불가</span>;
  const diff = now - before;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "±";
  const abs = Math.abs(diff);
  const text =
    kind === "rate"
      ? `${sign}${(abs * 100).toFixed(1)}%p`
      : kind === "ms"
        ? `${sign}${fmtMs(abs)}`
        : `${sign}${abs.toLocaleString("ko-KR")}`;
  const pct =
    kind === "count" && before > 0 ? ` (${sign}${((abs / before) * 100).toFixed(0)}%)` : "";
  return (
    <span className="admin-help">
      이전 기간 대비 {text}
      {pct}
    </span>
  );
}

/** Horizontal bars; `max` defaults to the largest value. Values of null are drawn as a dash. */
export function Bars({
  rows,
  format = fmtCount,
  testId,
}: {
  rows: { label: string; value: number | null; sub?: string }[];
  format?: (v: number | null) => string;
  testId?: string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.value ?? 0));
  if (!rows.length) return <Empty />;
  return (
    <table className="w-full text-[15px]" data-testid={testId}>
      <tbody>
        {rows.map((r, i) => (
          <tr key={`${r.label}-${i}`} className="align-middle">
            <th scope="row" className="w-[38%] py-1 pr-2 text-left font-normal">
              {r.label}
              {r.sub && <span className="admin-help block">{r.sub}</span>}
            </th>
            <td className="py-1">
              <div className="flex items-center gap-2">
                <span
                  aria-hidden
                  className="block h-3 rounded-sm bg-ink/70"
                  style={{
                    width: r.value === null ? 0 : `${Math.max(1, (r.value / max) * 100) * 0.7}%`,
                  }}
                />
                <span className="shrink-0 tabular-nums font-semibold">{format(r.value)}</span>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Empty({ children }: { children?: React.ReactNode }) {
  return <p className="admin-help">{children ?? "이 기간에 기록이 없어요."}</p>;
}

export function DistTable({ rows }: { rows: { label: string; d: Distribution }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-[14px] tabular-nums">
        <thead className="text-left text-ink/75">
          <tr>
            <th className="py-1 pr-2 font-semibold">항목</th>
            <th className="px-1 font-semibold">n</th>
            <th className="px-1 font-semibold">평균</th>
            <th className="px-1 font-semibold">중앙값</th>
            <th className="px-1 font-semibold">P90</th>
            <th className="px-1 font-semibold">P95</th>
            <th className="px-1 font-semibold">P99</th>
            <th className="px-1 font-semibold">최대</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, d }) => (
            <tr key={label} className="border-t border-ink/10">
              <th scope="row" className="py-1 pr-2 text-left font-normal">
                {label}
              </th>
              <td className="px-1">{d.n}</td>
              <td className="px-1">{fmtMs(d.mean)}</td>
              <td className="px-1">{fmtMs(d.median)}</td>
              <td className="px-1">{d.n >= 10 ? fmtMs(d.p90) : NA}</td>
              <td className="px-1">{d.n >= 20 ? fmtMs(d.p95) : NA}</td>
              <td className="px-1">{d.n >= 100 ? fmtMs(d.p99) : NA}</td>
              <td className="px-1">{fmtMs(d.max)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="admin-help mt-1">
        P90은 n≥10, P95는 n≥20, P99는 n≥100일 때만 표시(그보다 적으면 한두 값이 결과를 정함).
      </p>
    </div>
  );
}

/** Weekday × hour, shaded by share of the busiest cell; the number is printed in every cell. */
export function Heatmap({ heat, hours }: { heat: number[][]; hours: number[] }) {
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  const max = Math.max(1, ...heat.flat());
  return (
    <div className="overflow-x-auto">
      <table className="text-[12px] tabular-nums" data-testid="heatmap">
        <caption className="admin-help mb-1 text-left">
          요일 × 시간대(KST), 저장된 사진 수. 진할수록 많음.
        </caption>
        <thead>
          <tr>
            <th />
            {hours.map((h) => (
              <th key={h} scope="col" className="px-1 font-normal text-ink/75">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {heat.map((row, d) => (
            <tr key={d}>
              <th scope="row" className="pr-1 font-normal">
                {days[d]}
              </th>
              {hours.map((h) => {
                const n = row[h]!;
                const a = n / max;
                return (
                  <td
                    key={h}
                    className="h-7 min-w-7 border border-paper text-center"
                    style={{
                      background: n
                        ? `color-mix(in srgb, var(--color-ink) ${Math.round(12 + a * 78)}%, transparent)`
                        : undefined,
                      color: a > 0.45 ? "var(--color-paper)" : undefined,
                    }}
                  >
                    {n || ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StatRow({
  label,
  value,
  sub,
  testId,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t border-ink/10 py-2 first:border-t-0">
      <span className="min-w-0">
        <span className="block text-[15px]">{label}</span>
        {sub && <span className="admin-help block">{sub}</span>}
      </span>
      <span className="shrink-0 text-[15px] font-semibold tabular-nums" data-testid={testId}>
        {value}
      </span>
    </div>
  );
}

export function SourceNotice({ sources }: { sources: Record<string, string> }) {
  const label: Record<string, string> = {
    photos: "사진 기록",
    audit: "감사 기록",
    events: "계측 이벤트",
    threads: "문의",
    kiosks: "키오스크",
  };
  const bad = Object.entries(sources).filter(([, v]) => v !== "ok");
  if (!bad.length) return null;
  return (
    <p
      className="admin-card border-alert/60 p-3 text-[15px]"
      role="status"
      data-testid="source-notice"
    >
      {bad.map(([k, v]) => (
        <span key={k} className="mr-3 inline-block">
          {label[k] ?? k}:{" "}
          <strong className={v === "failed" ? "text-danger" : "text-alert"}>
            {v === "failed"
              ? "읽기 실패(해당 수치 표시 안 함)"
              : v === "truncated"
                ? "일부만 집계(상한 도달)"
                : "계측 꺼짐"}
          </strong>
        </span>
      ))}
    </p>
  );
}

export function TabLink({
  href,
  current,
  children,
}: {
  href: string;
  current: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={`inline-flex min-h-10 shrink-0 items-center rounded-[10px] px-3 text-[15px] font-semibold whitespace-nowrap ${
        current ? "bg-paper text-ink ring-1 ring-ink/40" : "text-ink/75 active:bg-ink/10"
      }`}
    >
      {children}
    </Link>
  );
}
