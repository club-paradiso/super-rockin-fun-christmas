import Link from "next/link";
import { PeopleRefresh } from "@/components/admin/people-refresh";
import { UniquePeople } from "@/components/admin/unique-people";
import { CAPTURE_SOURCES, CAPTURE_LABEL } from "@/lib/analytics/captures";
import { ANALYTICS_CONFIG } from "@/config/analytics";
import { DICTIONARY_VERSION, METRICS } from "@/lib/analytics/dictionary";
import { DATASETS, parseQuery, runQuery, type DatasetId } from "@/lib/analytics/explorer";
import { insights } from "@/lib/analytics/insights";
import { READING } from "@/lib/analytics/dictionary";
import { KPI_GROUPS, headline, healthLines } from "@/lib/analytics/summary";
import { parseRangeParams, readAnalytics, type Query } from "@/lib/analytics/read";
import { analyticsHealth } from "@/lib/analytics/server";
import { EVENT_SPECS, EVENT_TYPES } from "@/lib/analytics/taxonomy";
import { PRESETS, PRESET_LABEL, formatKst, kstDay } from "@/lib/analytics/time";
import type { AnalyticsReport } from "@/lib/analytics/report";
import { getPeopleCount, peopleCountEnabled } from "@/lib/people/server";
import { peopleStatus, type PeopleStatus } from "@/lib/people/status";
import { getBackend } from "@/lib/storage/server";
import { requireStaff } from "@/lib/staff-auth/page";
import { STATUS_LABEL } from "@/components/admin/labels";
import {
  Bars,
  CompareDelta,
  Definition,
  HealthBadge,
  HowToRead,
  Question,
  DistTable,
  Empty,
  Heatmap,
  NA,
  OUTCOME_LABEL,
  PHASE_LABEL,
  Section,
  SourceNotice,
  PeopleStatusCard,
  StatRow,
  TabLink,
  cardLabel,
  fmtCount,
  fmtMs,
  fmtPct,
  fmtRate,
  lookLabel,
  rateCi,
  retouchLabel,
} from "@/components/admin/analytics-ui";

export const dynamic = "force-dynamic";

const VIEWS = [
  ["overview", "종합 현황"],
  ["usage", "이용 현황"],
  ["capacity", "처리 능력"],
  ["journey", "사용자 행동"],
  ["creative", "프레임 · 디자인"],
  ["wall", "미디어월"],
  ["delivery", "QR · 사진 전달"],
  ["system", "시스템 성능"],
  ["support", "고객 문의"],
  ["insights", "인사이트"],
  ["explorer", "데이터 탐색"],
  ["report", "보고서"],
  ["quality", "데이터 품질"],
] as const;
type View = (typeof VIEWS)[number][0];

type Params = Record<string, string | string[] | undefined>;
const one = (p: Params, k: string) =>
  (Array.isArray(p[k]) ? p[k]![0] : (p[k] as string | undefined)) ?? null;

function hrefWith(q: Query, view: View, extra: Record<string, string> = {}) {
  const sp = new URLSearchParams({ view, range: q.preset, ...extra });
  if (q.preset === "custom") {
    if (q.from) sp.set("from", q.from);
    if (q.to) sp.set("to", q.to);
  }
  return `/admin/analytics?${sp.toString()}`;
}

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireStaff();
  const params = await searchParams;
  const viewParam = one(params, "view");
  const view: View = VIEWS.some(([v]) => v === viewParam) ? (viewParam as View) : "overview";
  const q = parseRangeParams(params);
  let data: Awaited<ReturnType<typeof readAnalytics>> | null = null;
  let rangeError: string | null = null;
  try {
    data = await readAnalytics(q);
  } catch (err) {
    if (err instanceof RangeError)
      rangeError = "기간을 다시 골라 주세요(직접 지정은 시작일 ≤ 종료일, 최대 120일).";
    else throw err;
  }
  const today = kstDay(new Date());
  return (
    <div className="analytics-root flex flex-col gap-4" data-testid="analytics">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="admin-h1">통계 분석</h1>
        <span className="admin-help">지표 사전 {DICTIONARY_VERSION} · 시간은 모두 KST</span>
      </div>
      <nav
        aria-label="통계 메뉴"
        className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 sm:flex-wrap print:hidden"
      >
        {VIEWS.map(([v, label]) => (
          <TabLink key={v} href={hrefWith(q, v)} current={v === view}>
            {label}
          </TabLink>
        ))}
      </nav>
      <form
        method="get"
        className="admin-card flex flex-wrap items-end gap-2 p-3 print:hidden"
        aria-label="기간"
      >
        <input type="hidden" name="view" value={view} />
        <label className="flex flex-col gap-1 text-sm">
          기간
          <select
            name="range"
            defaultValue={q.preset}
            className="admin-input"
            data-testid="range-select"
          >
            {PRESETS.map((p) => (
              <option key={p} value={p}>
                {PRESET_LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          시작일(직접 지정)
          <input type="date" name="from" defaultValue={q.from ?? today} className="admin-input" />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          종료일
          <input type="date" name="to" defaultValue={q.to ?? today} className="admin-input" />
        </label>
        <button type="submit" className="admin-btn admin-btn-quiet">
          적용
        </button>
        {data && (
          <span className="admin-help ml-auto">
            {data.range.label}
            {data.range.partial && " (진행 중: 지금까지)"} · 갱신{" "}
            {formatKst(data.report.generatedAt)}
          </span>
        )}
      </form>
      {rangeError && <p className="text-danger">{rangeError}</p>}
      {data && !data.report.analyticsEnabled && (
        <p className="admin-card p-3 text-[15px]" role="status">
          계측이 꺼져 있어요(ANALYTICS=off). 새 이벤트를 모으지 않아요. 기존 사진·감사·문의 기록으로
          계산하는 수치는 그대로 보여요.
        </p>
      )}
      {data && <SourceNotice sources={data.report.sources} />}
      {data && (
        <Body
          view={view}
          q={q}
          report={data.report}
          params={params}
          data={data}
          ps={peopleStatusOf(data.report)}
        />
      )}
    </div>
  );
}

/** 「촬영 인원」 집계 상태 (D150): the report's stored counts plus what this process saw. */
function peopleStatusOf(r: AnalyticsReport): PeopleStatus {
  const enabled = peopleCountEnabled();
  const p = r.people;
  return peopleStatus({
    enabled,
    known: p.known,
    photos: p.photos,
    pending: p.pending,
    oldestPendingAt: p.oldestPendingAt,
    lastCountedAt: p.lastCountedAt,
    now: r.generatedAt,
    process: enabled ? getPeopleCount().processStatus() : null,
  });
}

function Body({
  view,
  q,
  report: r,
  params,
  data,
  ps,
}: {
  view: View;
  q: Query;
  report: AnalyticsReport;
  params: Params;
  data: Awaited<ReturnType<typeof readAnalytics>>;
  ps: PeopleStatus;
}) {
  switch (view) {
    case "overview":
      return <Overview r={r} q={q} ps={ps} />;
    case "usage":
      return <Usage r={r} ps={ps} />;
    case "capacity":
      return <Capacity r={r} />;
    case "journey":
      return <Journey r={r} />;
    case "creative":
      return <Creative r={r} />;
    case "wall":
      return <Wall r={r} />;
    case "delivery":
      return <Delivery r={r} />;
    case "system":
      return <System r={r} />;
    case "support":
      return <Support r={r} />;
    case "insights":
      return <Insights r={r} />;
    case "explorer":
      return <Explorer q={q} params={params} data={data} />;
    case "report":
      return <Report r={r} q={q} />;
    case "quality":
      return <Quality r={r} />;
  }
}

function CoverageLine({ r }: { r: AnalyticsReport }) {
  const c = r.coverage;
  return (
    <p className="admin-help" data-testid="coverage">
      부스 행동 계측:{" "}
      {c.boothEventsFrom
        ? `${formatKst(c.boothEventsFrom)}부터`
        : "이 기간에 없음(계측 전이거나 꺼짐)"}{" "}
      · 서버 계측: {c.serverEventsFrom ? `${formatKst(c.serverEventsFrom)}부터` : "없음"}.
      사진·검수·문의 수치는 기존 기록으로 행사 첫날부터 계산해요. 촬영 세션은 방문객 수가
      아니에요(한 세션에 여러 명).
    </p>
  );
}

function Anomalies({ r }: { r: AnalyticsReport }) {
  if (!r.anomalies.length) return null;
  return (
    <section className="admin-card p-4" data-testid="anomalies" aria-label="이상 징후">
      <h2 className="admin-h2">확인 필요</h2>
      <ul className="mt-2 flex flex-col gap-1 text-[15px]">
        {r.anomalies.map((a) => (
          <li key={a.code + a.message}>
            <strong className={a.severity === "critical" ? "text-danger" : "text-alert"}>
              {a.severity === "critical" ? "긴급" : "주의"}
            </strong>{" "}
            {a.message}
            {a.at && <span className="admin-help"> · {formatKst(a.at)}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Overview({ r, q, ps }: { r: AnalyticsReport; q: Query; ps: PeopleStatus }) {
  const sentences = headline(r);
  const health = healthLines(r);
  const kpi = new Map(r.overview.map((k) => [k.id, k]));
  return (
    <>
      <Anomalies r={r} />
      <PeopleStatusCard
        status={ps}
        counted={r.people.countedPhotos}
        photos={r.people.photos}
        href={`${hrefWith(q, "usage")}#people`}
      />
      <HowToRead />
      <Section
        title="한눈에 보기"
        id="headline"
        note="이 기간을 문장으로 요약했어요. 정해진 문장 틀에 숫자만 넣은 것(AI 아님)이고, 숫자가 없거나 적으면 그 문장은 빼요."
      >
        {sentences.length === 0 ? (
          <Empty>이 기간에는 요약할 만큼 기록이 없어요.</Empty>
        ) : (
          <ul className="flex flex-col gap-2 text-[16px] leading-relaxed" data-testid="headline">
            {sentences.map((x) => (
              <li key={x.id} className="flex gap-2">
                <span aria-hidden>•</span>
                <span>
                  {x.text}{" "}
                  {x.view !== "overview" && (
                    <Link href={hrefWith(q, x.view as View)} className="admin-help underline">
                      자세히
                    </Link>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section
        title="영역별 상태"
        id="health"
        note="운영자가 정한 목표치에 비춘 판정이에요(사실이 아니라 기준). 기록이 적으면 「판단 보류」."
      >
        <ul className="flex flex-col" data-testid="health">
          {health.map((h) => (
            <li
              key={h.id}
              className="flex flex-col gap-1 border-t border-ink/10 py-3 first:border-t-0 sm:flex-row sm:items-start sm:gap-3"
              data-testid={`health-${h.id}`}
            >
              <HealthBadge status={h.status} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong className="text-[16px]">{h.area}</strong>
                  <span className="text-[15px] font-semibold tabular-nums">{h.value}</span>
                </div>
                <p className="text-[15px]">{h.says}</p>
                <details className="admin-help">
                  <summary className="cursor-pointer">판정 기준</summary>
                  {h.rule}
                </details>
              </div>
              <Link
                href={hrefWith(q, h.view as View)}
                className="admin-help shrink-0 underline sm:self-center"
              >
                자세히
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      <CoverageLine r={r} />
      <div className="flex flex-col gap-4" data-testid="kpis">
        {KPI_GROUPS.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h2 className="admin-h2">{g.title}</h2>
            <p className="admin-help">{g.question}</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {g.ids.map((id) => {
                const k = kpi.get(id);
                if (!k) return null;
                const reading = READING[k.id];
                return (
                  <div key={k.id} className="admin-card p-4" data-testid={`kpi-${k.id}`}>
                    <span className="admin-help block">{k.label}</span>
                    <span
                      className="mt-1 block text-[30px] leading-none font-bold tabular-nums"
                      data-testid={`kpi-value-${k.id}`}
                    >
                      {k.value === null
                        ? "계산 불가"
                        : k.kind === "rate"
                          ? fmtPct(k.value)
                          : k.kind === "ms"
                            ? fmtMs(k.value)
                            : fmtCount(k.value)}
                    </span>
                    {reading && <span className="mt-1 block text-[14px]">{reading.plain}</span>}
                    {k.kind === "ms" && k.dist && k.dist.n > 0 && (
                      <span className="admin-help block">
                        중앙값 · 평균 {fmtMs(k.dist.mean)} · P95{" "}
                        {k.dist.n >= 20 ? fmtMs(k.dist.p95) : "표본 부족"} · n={k.dist.n}
                      </span>
                    )}
                    {k.rate && k.value !== null && (
                      <span className="admin-help block">
                        {k.rate.numerator}/{k.rate.denominator} · {rateCi(k.rate)}
                      </span>
                    )}
                    {k.note && <span className="admin-help block">{k.note}</span>}
                    {k.id !== "kiosks_active" && (
                      <CompareDelta
                        now={k.value}
                        before={k.previous}
                        kind={k.kind}
                        comparison={k.comparison}
                        better={reading?.better ?? null}
                      />
                    )}
                    <Definition id={k.id} />
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <Section
        title="일별 완성 사진"
        note={
          <Link href={hrefWith(q, "usage")} className="underline">
            이용 현황에서 자세히
          </Link>
        }
      >
        <Bars
          rows={r.usage.days.map((d) => ({
            label: d.day.slice(5),
            value: d.photos,
            sub: d.sessions === null ? undefined : `세션 ${d.sessions}`,
          }))}
          testId="daily-bars"
        />
      </Section>
    </>
  );
}

function Capacity({ r }: { r: AnalyticsReport }) {
  const t = r.advanced.throughput;
  const steps = r.advanced.steps;
  return (
    <>
      <Question>
        부스가 얼마나 빨리 돌았고, 붐빌 때 감당할 만했나? 시간은 어느 단계에서 쓰이나?
      </Question>
      <Section
        title="처리량"
        id="throughput"
        note="운영 시간 = 주최 측 운영 시간(18:00–21:00, 일요일 휴무) 중 지나간 분. 사진이 하나도 없는 날은 평균에서 빼요."
      >
        <StatRow
          label="운영 1시간당 부스 사진"
          value={t.photosPerHour === null ? "계산 불가" : `${t.photosPerHour.toFixed(1)}장`}
          sub={`사진 있는 운영일 ${t.activeDays}일 · 운영 시간 안 ${t.boothInHours}장${
            r.previousPhotosPerHour !== null
              ? ` · 이전 같은 기간 ${r.previousPhotosPerHour.toFixed(1)}장`
              : ""
          }`}
          testId="photos-per-hour"
        />
        <StatRow
          label="운영 시간 밖에 찍힌 부스 사진"
          value={fmtCount(t.boothOutsideHours)}
          sub="리허설·연장 운영·시험 촬영일 수 있어요. 처리량에서는 빠져요."
        />
        <StatRow
          label="가장 붐빈 한 시간"
          value={t.peakHour ? `${t.peakHour.photos}장` : NA}
          sub={
            t.peakHour
              ? `${t.peakHour.day} ${t.peakHour.hour}시 · 그 시간에 찍은 기기 ${t.peakHour.kiosks}대`
              : undefined
          }
        />
        <Definition id="photos_per_hour" />
      </Section>
      <Section
        title="한 번 이용 시간과 처리 한계(추정)"
        id="cycle"
        note="추정치예요. 손님이 끊임없이 이어진다고 가정하고 계산한 값이라 대기 줄을 잰 것이 아니에요."
      >
        <StatRow
          label="한 번 이용(시작 → QR) 중앙값"
          value={fmtMs(t.cycleMedianMs)}
          sub={t.cycleMedianMs === null ? "완료 세션 10개부터 계산" : undefined}
        />
        <StatRow
          label="기기 1대가 1시간에 처리할 수 있는 세션(추정)"
          value={
            t.capacityPerKioskHour === null ? "계산 불가" : `${t.capacityPerKioskHour.toFixed(1)}회`
          }
          sub="60분 ÷ 한 번 이용 중앙값"
        />
        <StatRow
          label="가장 붐빈 시간의 가동률(추정)"
          value={t.peakLoad === null ? "계산 불가" : fmtPct(t.peakLoad, 0)}
          sub={
            t.peakLoad === null
              ? undefined
              : t.peakLoad >= 0.8
                ? "한계에 가까웠어요. 그 시간에는 줄이 생겼을 가능성이 커요."
                : t.peakLoad >= 0.5
                  ? "꽤 바빴지만 여유가 있었어요."
                  : "여유가 많았어요."
          }
          testId="peak-load"
        />
        <Definition id="peak_load" />
      </Section>
      <Section title="기기별 처리량" id="per-kiosk" note="운영 시간 안의 부스 사진만">
        <Bars
          rows={t.perKiosk.map((k) => ({
            label:
              r.system.uptime.find((u) => u.kioskId === k.kioskId)?.label ?? k.kioskId.slice(0, 8),
            value: k.photosPerHour,
            sub: `${k.inHours}장`,
          }))}
          format={(v) => (v === null ? NA : `${v.toFixed(1)}장/시간`)}
        />
      </Section>
      <Section
        title="단계별 걸린 시간"
        id="steps"
        note="부스 계측이 있는 세션만. 30분이 넘는 값은 자리를 비운 것으로 보고 뺐어요. 비중 = 그 단계 중앙값 ÷ 단계 중앙값 합."
      >
        {steps.every((x) => x.dist.n === 0) ? (
          <Empty>단계 시간을 잴 세션이 아직 없어요.</Empty>
        ) : (
          <>
            <Bars
              rows={steps.map((x) => ({
                label: x.label,
                value: x.dist.median,
                sub: x.share === null ? undefined : `전체의 ${fmtPct(x.share, 0)} · n=${x.dist.n}`,
              }))}
              format={fmtMs}
              testId="step-times"
            />
            <DistTable rows={steps.map((x) => ({ label: x.label, d: x.dist }))} />
          </>
        )}
        <Definition id="step_time" />
      </Section>
    </>
  );
}

function Usage({ r, ps }: { r: AnalyticsReport; ps: PeopleStatus }) {
  const u = r.usage;
  const hours = Array.from({ length: 24 }, (_, h) => h).filter(
    (h) => u.byHour[h]! > 0 || (h >= 17 && h <= 21),
  );
  const p = r.advanced.profile;
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  return (
    <>
      <Question>언제, 얼마나 많이 찍었나? 평소 하루는 어떤 모양인가?</Question>
      <CoverageLine r={r} />
      <People r={r} ps={ps} />
      <Section
        title="보통의 하루"
        id="profile"
        note={`사진이 있던 날(${p.activeDays}일)만 평균. 문을 닫은 날을 0으로 넣어 평균을 깎지 않아요.`}
      >
        <StatRow
          label="가장 많았던 날 · 가장 적었던 날"
          value={`${p.busiest ? `${p.busiest.day.slice(5)} ${p.busiest.photos}장` : NA} · ${
            p.quietest ? `${p.quietest.day.slice(5)} ${p.quietest.photos}장` : NA
          }`}
        />
        <StatRow
          label="날마다 들쭉날쭉한 정도(변동계수)"
          value={p.dailyVariation === null ? "계산 불가(3일부터)" : fmtPct(p.dailyVariation, 0)}
          sub="표준편차 ÷ 평균. 30% 아래면 고른 편, 60% 넘으면 날마다 차이가 큼."
        />
        <Definition id="daily_variation" />
        <h3 className="mt-3 text-[15px] font-semibold">요일별 하루 평균</h3>
        <Bars
          rows={p.byWeekday.map((v, i) => ({
            label: `${days[i]}요일`,
            value: v,
            sub: p.weekdayDays[i] ? `${p.weekdayDays[i]}일 평균` : "기록 없음",
          }))}
          format={(v) => (v === null ? NA : `${v.toFixed(1)}장`)}
        />
        <h3 className="mt-3 text-[15px] font-semibold">시간대별 하루 평균</h3>
        <Bars
          rows={p.byHour
            .map((v, h) => ({ label: `${h}시`, value: v, h }))
            .filter((x) => x.value > 0 || (x.h >= 17 && x.h <= 21))
            .map(({ label, value }) => ({ label, value }))}
          format={(v) => (v === null ? NA : `${v.toFixed(1)}장`)}
          testId="hour-profile"
        />
      </Section>
      <Section
        title="일별 이용량"
        id="days"
        note="사진: 기존 기록 · 세션: 부스 계측 이후만(그 전은 —) · 3일 이동평균은 사진 기준"
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-[14px] tabular-nums">
            <thead className="text-left text-ink/75">
              <tr>
                <th className="py-1">날짜</th>
                <th>사진</th>
                <th>부스</th>
                <th>휴대폰</th>
                <th>세션</th>
                <th>3일 평균</th>
                <th>누적</th>
              </tr>
            </thead>
            <tbody>
              {u.days.map((d) => (
                <tr key={d.day} className="border-t border-ink/10">
                  <td className="py-1">{d.day}</td>
                  <td>{d.photos}</td>
                  <td>{d.boothPhotos}</td>
                  <td>{d.mobilePhotos}</td>
                  <td>{d.sessions ?? NA}</td>
                  <td>{d.photosMa3.toFixed(1)}</td>
                  <td>{d.cumulativePhotos}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="시간대별 히트맵" id="heat">
        <Heatmap heat={u.heat} hours={hours} />
        <p className="admin-help mt-2">
          가장 몰린 15분:{" "}
          {u.peakQuarter
            ? `${formatKst(u.peakQuarter.startsAt)}부터 사진 ${u.peakQuarter.photos}장`
            : NA}
          . 이용량이지 대기 시간이 아니에요(대기 줄은 측정하지 않음).
        </p>
      </Section>
      <Section title="기기별" id="kiosk">
        <Bars
          rows={u.byKiosk.map((k) => ({
            label: k.label,
            value: k.photos,
            sub: `세션 ${k.sessions}`,
          }))}
        />
      </Section>
      <Section
        title="세션 결과"
        id="outcomes"
        note="진행 중 = 마지막 신호 15분 이내이고 끝나지 않은 세션(이탈로 세지 않음)"
      >
        <Bars
          rows={Object.entries(u.outcomes).map(([k, v]) => ({
            label: OUTCOME_LABEL[k] ?? k,
            value: v,
          }))}
        />
        {u.cancelPhases.length > 0 && (
          <>
            <h3 className="mt-3 text-[15px] font-semibold">중간에 끝난 화면</h3>
            <Bars
              rows={u.cancelPhases.map(([p, n]) => ({ label: PHASE_LABEL[p] ?? p, value: n }))}
            />
          </>
        )}
      </Section>
      <Section title="이용 시간(시작 → QR)" id="duration">
        <DistTable rows={[{ label: "완료 세션", d: u.duration }]} />
        <Bars
          rows={u.durationHistogram
            .filter((b) => b.n > 0)
            .map((b) => ({
              label:
                b.to === null ? `${b.from / 60000}분 이상` : `${b.from / 60000}–${b.to / 60000}분`,
              value: b.n,
            }))}
        />
      </Section>
    </>
  );
}

function FileCountsTable({ r }: { r: AnalyticsReport }) {
  return (
    <div className="mb-5 border-b border-ink/20 pb-4" data-testid="file-counts">
      <h3 className="admin-h2">선택 기간 · 파일 중복 대조</h3>
      {r.captures ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-sm tabular-nums text-right min-w-[360px]">
              <thead className="text-ink/75">
                <tr>
                  <th className="text-left py-2">출처</th>
                  <th>저장</th>
                  <th>중복</th>
                  <th>중복 제외</th>
                  <th>대조 불가</th>
                </tr>
              </thead>
              <tbody>
                {CAPTURE_SOURCES.map((source) => {
                  const c = r.captures![source];
                  return (
                    <tr key={source} className="border-t border-ink/10">
                      <th scope="row" className="text-left py-2 font-normal">
                        {CAPTURE_LABEL[source]}
                      </th>
                      <td>{fmtCount(c.records)}</td>
                      <td>{fmtCount(c.copies)}</td>
                      <td className="font-bold">{fmtCount(c.files)}</td>
                      <td>{fmtCount(c.unverified)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="admin-help">
            같은 파일을 여러 번 저장하면 한 건으로 세요. 두 출처에 같은 파일이 있으면 전체에서는 한
            번만 세요. 저장 당시 대조값이 없는 파일은 건별로 포함해요. 관리자가 직접 집계할 때는
            원본을 읽어 중복을 더 찾을 수 있어요.
          </p>
        </>
      ) : (
        <p className="admin-help">
          선택 기간의 전체 기록을 읽지 못해 파일 중복 건수를 표시할 수 없어요.
        </p>
      )}
    </div>
  );
}

/** 「촬영 인원」 (D150): what the server counted in the stored photos. */
async function People({ r, ps }: { r: AnalyticsReport; ps: PeopleStatus }) {
  // A saved photo is unique per session. Ask for a count only, never scan
  // all image data on page load. A failed source must not read as zero.
  const saved =
    ps.level === "off"
      ? null
      : await getBackend()
          .photos.countCreatedBetween(new Date(0).toISOString(), new Date().toISOString())
          .catch(() => null);
  const p = r.people;
  const days = p.days.filter((d) => d.photos > 0);
  return (
    <Section
      title="촬영 인원(추정)"
      id="people"
      note="현장 촬영만 보려면 ‘부스만’을 고르세요. 휴대폰 업로드에는 부스 밖에서 찍은 사진도 있어요."
    >
      <div data-testid="people">
        {ps.level !== "off" && (
          <UniquePeople
            key={r.range.from + "|" + r.range.to}
            range={r.range}
            saved={saved}
            selected={r.captures}
          />
        )}
        <FileCountsTable r={r} />
        <h3 className="admin-h2">선택 기간 · 자동 분석 참고값</h3>
        <p className="admin-help mb-3">
          사진마다 얼굴이 가장 많이 나온 컷의 인원을 더해요. 이 참고값에는 중복 저장과 재촬영이 모두
          포함돼요.
        </p>
        <PeopleStatusCard status={ps} counted={p.countedPhotos} photos={p.photos} />
        {ps.level === "working" && <PeopleRefresh counted={p.countedPhotos} />}
        {!p.known ? (
          <p className="admin-help">계측 기록을 읽지 못해 인원을 보여 줄 수 없어요.</p>
        ) : (
          <>
            <StatRow
              label="사진별 인원 합계"
              value={p.total === null ? "계산 불가" : `${fmtCount(p.total)}명`}
              sub={`부스 ${p.booth === null ? NA : `${fmtCount(p.booth)}명`} · 휴대폰 ${
                p.mobile === null ? NA : `${fmtCount(p.mobile)}명`
              }`}
              testId="people-total"
            />
            <Definition id="people_total" />
            <StatRow
              label="사진당 인원"
              value={p.perPhoto === null ? "계산 불가" : `${p.perPhoto.toFixed(2)}명`}
              sub={
                p.zeroPhotos ? `얼굴을 못 찾은 사진 ${p.zeroPhotos}장 포함(0명으로 셈)` : undefined
              }
            />
            <Definition id="people_per_photo" />
            <StatRow
              label="분석한 사진"
              value={fmtRate(p.coverage)}
              sub={
                [
                  p.coverage.value !== null && p.coverage.value < 1
                    ? "분석 전·분석 불가 사진만큼 실제 인원보다 적게 나와요. 새 사진은 몇 분 안에 분석돼요."
                    : null,
                  p.lostPhotos
                    ? `분석 전에 삭제·만료된 사진 ${p.lostPhotos}장은 셀 수 없어 비율에서 뺐어요.`
                    : null,
                  p.tooOld
                    ? `분석 범위(최근 60일)보다 오래된 사진 ${p.tooOld}장은 세지 않아요.`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              testId="people-coverage"
            />
            <Definition id="people_coverage" />
            <h3 className="mt-3 text-[15px] font-semibold">사진 한 장에 찍힌 인원</h3>
            <Bars
              rows={p.histogram.map((h) => ({
                label: `${h.people}명${h.orMore ? " 이상" : ""}`,
                value: p.countedPhotos ? h.photos : null,
              }))}
              format={(v) => (v === null ? NA : `${fmtCount(v)}장`)}
              testId="people-histogram"
            />
            {days.length > 1 && (
              <>
                <h3 className="mt-3 text-[15px] font-semibold">날짜별 인원</h3>
                <Bars
                  rows={days.map((d) => ({
                    label: d.day.slice(5),
                    value: d.people,
                    sub: `사진 ${d.countedPhotos}/${d.photos}장 분석`,
                  }))}
                  format={(v) => (v === null ? "분석 전" : `${fmtCount(v)}명`)}
                />
              </>
            )}
          </>
        )}
      </div>
    </Section>
  );
}

function Journey({ r }: { r: AnalyticsReport }) {
  const steps = r.funnel;
  const first = steps[0]?.sessions ?? 0;
  const worst = steps
    .slice(1)
    .filter((s) => s.stepRate && s.stepRate.value !== null && s.stepRate.denominator >= 10)
    .sort((a, b) => a.stepRate!.value! - b.stepRate!.value!)[0];
  return (
    <>
      <Question>시작한 손님이 어느 화면에서 그만두나?</Question>
      <CoverageLine r={r} />
      <Section
        title="부스 퍼널"
        id="funnel"
        note="코호트: 이 기간에 시작한 부스 세션(진행 중 제외). 뒤 단계에 도달한 세션은 앞 단계도 거친 것으로 셈(이벤트 유실로 단계가 빠져 보이지 않게). 휴대폰 업로드는 다른 여정이라 제외."
      >
        {first === 0 ? (
          <Empty>이 기간에 부스 계측 세션이 없어요.</Empty>
        ) : (
          <ol className="flex flex-col gap-2" data-testid="funnel">
            {steps.map((s) => (
              <li key={s.id}>
                <div className="flex items-baseline justify-between gap-3 text-[15px]">
                  <span>
                    {s.label}
                    <span className="admin-help">
                      {" "}
                      · {s.evidence === "server" ? "서버 확인" : "부스 관측"}
                    </span>
                  </span>
                  <span className="tabular-nums font-semibold">
                    {s.sessions}{" "}
                    <span className="admin-help font-normal">({fmtPct(s.overallRate.value)})</span>
                  </span>
                </div>
                <div aria-hidden className="mt-1 h-3 rounded-sm bg-ink/10">
                  <div
                    className="h-3 rounded-sm bg-ink/70"
                    style={{ width: `${(s.sessions / first) * 100}%` }}
                  />
                </div>
                {s.stepRate && (
                  <span className="admin-help">
                    앞 단계에서 {fmtRate(s.stepRate)} · 이탈{" "}
                    {s.stepRate.value === null ? NA : fmtPct(1 - s.stepRate.value)}
                    {rateCi(s.stepRate) ? ` · ${rateCi(s.stepRate)}` : ""}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        {worst && (
          <p className="mt-3 text-[15px]">
            가장 많이 빠지는 곳: <strong>{worst.label}</strong> 직전 (
            {fmtPct(1 - worst.stepRate!.value!)} 이탈, n={worst.stepRate!.denominator}).
          </p>
        )}
        <p className="admin-help mt-2">
          「사진 파일 응답」은 서버가 파일을 넘긴 것까지예요. 손님 휴대폰에 저장됐는지는 알 수
          없어요(아이폰은 공유 시트로 저장).
        </p>
      </Section>
      <Section
        title="단계별 걸린 시간(중앙값)"
        id="journey-steps"
        note="어디서 그만두는지(위)와 어디서 오래 머무는지(여기)는 다른 질문이에요. 자세한 분포는 「처리 능력」."
      >
        <Bars
          rows={r.advanced.steps.map((x) => ({
            label: x.label,
            value: x.dist.median,
            sub: x.dist.n ? `n=${x.dist.n}` : "기록 없음",
          }))}
          format={fmtMs}
        />
      </Section>
    </>
  );
}

function Creative({ r }: { r: AnalyticsReport }) {
  const c = r.creative;
  return (
    <>
      <Question>어떤 틀·색감·보정을 골랐나? (미리 선택된 값의 영향 주의)</Question>
      <Section
        title="틀별 성과"
        id="cards"
        note={`선택률 = 그 틀로 확정한 세션 ÷ 틀 고르기 화면을 본 세션(${c.exposedSessions}개, 계측 이후). 모든 세션이 제공 중인 틀을 다 봤다고 가정. 「필름」은 미리 선택돼 있고 맨 앞이라 유리해요(기본값 편향): 선택 수를 순수한 선호로 읽지 마세요.`}
      >
        <div className="overflow-x-auto">
          <table
            className="w-full min-w-[640px] text-[14px] tabular-nums"
            data-testid="cards-table"
          >
            <thead className="text-left text-ink/75">
              <tr>
                <th className="py-1">틀</th>
                <th>사진(전체 기간)</th>
                <th>비중</th>
                <th>선택률(계측 이후)</th>
                <th>QR까지 완료</th>
                <th>게시 동의율</th>
              </tr>
            </thead>
            <tbody>
              {c.cards.map((x) => (
                <tr key={x.card} className="border-t border-ink/10 align-top">
                  <th scope="row" className="py-1 pr-2 text-left font-normal">
                    {cardLabel(x.card)}
                    <span className="admin-help block">
                      {x.isDefault ? "기본 선택 · " : ""}
                      {x.offered ? "제공 중" : "지금은 제공 안 함"}
                    </span>
                  </th>
                  <td>{x.photos}</td>
                  <td>{fmtPct(x.photoShare.value)}</td>
                  <td>
                    {fmtRate(x.selectionRate)}
                    <span className="admin-help block">{rateCi(x.selectionRate)}</span>
                  </td>
                  <td>{fmtRate(x.completionRate)}</td>
                  <td>
                    {fmtRate(x.consentRate)}
                    <span className="admin-help block">{rateCi(x.consentRate)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="admin-help mt-2">
          두 틀의 95% 구간이 겹치면 차이가 있다고 말하기 어려워요. 여러 틀을 한꺼번에 비교하면
          우연히 차이가 나 보일 가능성이 커져요.
        </p>
      </Section>
      <Section title="틀 옵션(색·문구·테마)" id="frames" note="저장된 부스 사진 기준">
        <Bars rows={c.frames.slice(0, 30).map(([f, n]) => ({ label: f, value: n }))} />
      </Section>
      <Section
        title="색감"
        id="looks"
        note="사진 확정 세션 기준(계측 이후). 「원본」이 기본값이라 유리해요."
      >
        {c.looks.length ? (
          <Bars rows={c.looks.map(([l, n]) => ({ label: lookLabel(l), value: n }))} />
        ) : (
          <Empty />
        )}
      </Section>
      <Section title="피부 보정" id="retouch" note="기능이 꺼진 부스는 모두 「끄기」로 남아요.">
        {c.retouch.length ? (
          <Bars rows={c.retouch.map(([l, n]) => ({ label: retouchLabel(l), value: n }))} />
        ) : (
          <Empty />
        )}
      </Section>
      <Section title="틀 × 색감" id="matrix">
        {c.cardLook.length ? (
          <div className="overflow-x-auto">
            <table className="text-[14px] tabular-nums">
              <thead>
                <tr>
                  <th />
                  {[...new Set(c.cardLook.flatMap((x) => Object.keys(x.looks)))].map((l) => (
                    <th key={l} className="px-2 font-normal text-ink/75">
                      {lookLabel(l)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {c.cardLook.map((row) => (
                  <tr key={row.card} className="border-t border-ink/10">
                    <th scope="row" className="pr-2 text-left font-normal">
                      {cardLabel(row.card)}
                    </th>
                    {[...new Set(c.cardLook.flatMap((x) => Object.keys(x.looks)))].map((l) => (
                      <td key={l} className="px-2 text-center">
                        {row.looks[l] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty />
        )}
      </Section>
      <Section title="언어" id="langs">
        {c.langs.length ? (
          <Bars
            rows={c.langs.map(([l, n]) => ({
              label: { ko: "한국어", en: "English", zh: "中文" }[l] ?? l,
              value: n,
            }))}
          />
        ) : (
          <Empty />
        )}
        <p className="admin-help mt-2">세션을 시작할 때의 언어예요(첫 화면에서 바꾼 경우).</p>
      </Section>
      <p className="admin-help">
        가상 배경(MILK · OCEAN ROOM 등)은 지금 부스에 없는 기능이라 수치가 없어요. 기능이 생기면
        이벤트를 추가해야 해요(docs/ANALYTICS.md).
      </p>
    </>
  );
}

function Wall({ r }: { r: AnalyticsReport }) {
  const w = r.wall;
  const c = r.advanced.wallConversion;
  return (
    <>
      <Question>동의한 사진이 얼마나 빨리, 얼마나 많이 미디어월에 올라갔나?</Question>
      <Section
        title="단계 사이 전환율"
        id="wall-conversion"
        note="동의 → 승인 → 화면 송출 확인. 각 단계는 앞 단계에 대한 비율이에요."
      >
        <StatRow
          label="동의한 사진 중 승인된 비율"
          value={fmtRate(c.approvalRate)}
          sub={rateCi(c.approvalRate)}
          testId="wall-approval-rate"
        />
        <StatRow
          label="승인된 사진 중 송출이 확인된 비율"
          value={c.displayRate === null ? "측정 불가" : fmtRate(c.displayRate)}
          sub="등록된 화면이 보고한 것만. 공개 주소(현장 LED 포함)는 보고하지 않아 실제보다 낮아요."
        />
        <StatRow
          label="승인 중 AI가 한 비율"
          value={fmtRate(c.aiShare)}
          sub="AI는 승인만 할 수 있고 나머지는 사람이 해요."
        />
        <Definition id="wall_approval_rate" />
      </Section>
      <Section
        title="게시 단계(서로 다른 수치)"
        id="wall-steps"
        note="동의 ≠ 승인 ≠ 송출. 기간 안에 찍힌 사진 기준."
      >
        <StatRow
          label="1. 게시 동의"
          value={fmtCount(w.consented)}
          sub={`공개 주소까지 동의 ${w.publicConsent}`}
        />
        <StatRow
          label="2. 게시 승인(한 번이라도)"
          value={fmtCount(w.approved)}
          sub={`AI 승인 ${w.approvedByAi} · 사람 승인 ${w.approvedByStaff} · 즉시 게시 ${w.approvedDirect}`}
          testId="wall-approved"
        />
        <StatRow label="3. 지금 검수 대기" value={fmtCount(w.pendingNow)} />
        <StatRow
          label="4. 송출 확인(등록 화면 보고)"
          value={w.confirmedPhotos === null ? "측정 불가" : fmtCount(w.confirmedPhotos)}
          sub="공개 주소로 띄운 화면(현장 LED 포함)은 아무것도 보고하지 않아요(D86). 그래서 이 수는 실제보다 적을 수 있어요."
        />
        <StatRow
          label="거절 · 숨김 · 삭제(감사 기록)"
          value={`${w.rejected} · ${w.hidden} · ${w.deleted}`}
        />
        <StatRow label="「지금 띄우기」 사용" value={fmtCount(w.showNow)} />
      </Section>
      <Section title="현재 상태 분포" id="wall-status">
        <Bars
          rows={Object.entries(w.statusNow).map(([s, n]) => ({
            label: STATUS_LABEL[s as keyof typeof STATUS_LABEL] ?? s,
            value: n,
          }))}
        />
      </Section>
      <Section
        title="AI 검수"
        id="wall-ai"
        note="AI는 승인만 할 수 있어요. 실패·보류는 사람에게 넘어가요(D95)."
      >
        <StatRow label="AI에 보낸 사진" value={fmtCount(w.ai.sent)} />
        <Bars rows={Object.entries(w.ai.byStatus).map(([s, n]) => ({ label: s, value: n }))} />
        <StatRow
          label="AI 확인 실패율"
          value={fmtRate(w.ai.failureRate)}
          sub={rateCi(w.ai.failureRate)}
        />
        <DistTable rows={[{ label: "AI 응답 시간", d: w.ai.latency }]} />
      </Section>
      <Section title="시간" id="wall-time">
        <DistTable
          rows={[
            { label: "동의 → 첫 결정", d: w.reviewWait },
            { label: "승인 → 첫 송출 확인", d: w.approvalToFirstShow },
          ]}
        />
        <Definition id="review_wait" />
      </Section>
      <Section title="노출 편중" id="wall-skew">
        <StatRow
          label="사진당 송출 확인 횟수(중앙값)"
          value={w.confirmationsPerPhoto.n ? String(w.confirmationsPerPhoto.median) : NA}
        />
        <StatRow
          label="가장 많이 나온 10% 사진이 차지한 비중"
          value={w.topDecileShare === null ? "표본 부족" : fmtPct(w.topDecileShare)}
          sub="고르게 돌면 10% 근처. 크게 높으면 일부 사진만 반복된 것."
        />
      </Section>
    </>
  );
}

function Delivery({ r }: { r: AnalyticsReport }) {
  const d = r.delivery;
  const e = r.advanced.engagement;
  return (
    <>
      <Question>사진이 섞이지 않고 정확히 전달됐나? 손님이 받아 갔나?</Question>
      <Section
        title="손님이 사진을 받아 갔나"
        id="engagement"
        note={
          e.measuredFrom
            ? `서버 계측이 시작된 ${formatKst(e.measuredFrom)} 이후 부스 사진 ${e.cohort}장 기준.`
            : "서버 계측 기록이 없어 계산할 수 없어요."
        }
      >
        <StatRow
          label="손님이 사진 페이지를 연 비율"
          value={fmtRate(e.opened)}
          sub={rateCi(e.opened)}
          testId="opened-rate"
        />
        <StatRow
          label="부스 앞에서(10분 안에) 연 비율"
          value={fmtRate(e.openedOnSite)}
          sub="QR을 바로 찍었다는 뜻. 나머지는 나중에 열었거나 열지 않았어요."
        />
        <StatRow
          label="1시간 뒤에 다시 연 비율(연 사진 중)"
          value={fmtRate(e.revisited)}
          sub="집에 가서 다시 본 사진. 기념품으로 남았다는 신호예요."
        />
        <StatRow
          label="다운로드 링크로 받아 간 비율(연 사진 중)"
          value={fmtRate(e.downloaded)}
          sub="아이폰 공유 시트 저장은 서버에서 보이지 않아 실제보다 낮아요."
        />
        <DistTable rows={[{ label: "촬영 → 처음 열람", d: e.timeToFirstOpen }]} />
        <StatRow
          label="연 사진 1장당 열람 횟수(중앙값)"
          value={e.opensPerPhoto.median === null ? NA : `${e.opensPerPhoto.median}회`}
        />
        <Definition id="photo_opened_rate" />
      </Section>
      <Section
        title="무결성(다른 사람 사진 노출 방지)"
        id="integrity"
        note="0이어야 하는 수치. 1건이라도 있으면 맨 위 「확인 필요」에 바로 떠요."
      >
        <StatRow
          label="저장본 해시 불일치로 응답 차단"
          value={fmtCount(d.integrityErrors)}
          testId="integrity-errors"
        />
        <StatRow
          label="한 세션에 다른 사진 업로드 거절(409)"
          value={fmtCount(d.refused.session_mismatch)}
        />
        <StatRow
          label="QR 표시됐는데 사진 행 없음"
          value={fmtCount(d.qrWithoutPhoto)}
          sub="허브-클라우드 구성에서는 허브 쪽 행이라 0이 아닐 수 있음"
        />
        <StatRow
          label="SHA-256이 기록된 사진 비율"
          value={fmtRate(d.hashedShare)}
          sub="2026-12-05 이전 사진은 기록 없음(소급 계산 안 함)"
        />
      </Section>
      <Section title="저장 · 업로드" id="upload">
        <StatRow label="저장된 사진" value={fmtCount(d.stored)} sub={`부스 ${d.storedBooth}`} />
        <StatRow label="태블릿 대기열로 넘어간 세션" value={fmtCount(d.queuedSessions)} />
        <StatRow label="QR 실패 화면" value={fmtCount(d.deliveryFailedSessions)} />
        <StatRow label="이미 닫힌 세션 재전송 거절" value={fmtCount(d.refused.session_closed)} />
        <StatRow label="저장소 오류로 실패(502)" value={fmtCount(d.refused.storage_failed)} />
        <DistTable
          rows={[
            { label: "업로드 → 서버 응답", d: d.uploadMs },
            { label: "QR 그리기", d: d.qrMs },
            { label: "사진 확정 → QR 준비", d: d.finishMs },
          ]}
        />
      </Section>
      <Section title="손님 쪽" id="guest">
        <StatRow label="QR 표시 세션" value={fmtCount(d.qrShown)} />
        <StatRow
          label="사진 페이지 열람(횟수 · 고유 사진)"
          value={`${fmtCount(d.pageOpens)} · ${fmtCount(d.pageOpenPhotos)}`}
        />
        <StatRow
          label="사진 파일 응답(횟수 · 고유 사진)"
          value={`${fmtCount(d.imageServed)} · ${fmtCount(d.imageServedPhotos)}`}
          sub="페이지에 보이는 이미지도 포함"
        />
        <StatRow
          label="다운로드 링크 응답(횟수 · 고유 사진)"
          value={`${fmtCount(d.downloadServed)} · ${fmtCount(d.downloadServedPhotos)}`}
          sub="안드로이드·다운로드 버튼. 아이폰 공유 시트 저장은 서버에서 보이지 않아요."
        />
        <StatRow label="열 수 없는 링크 접근(만료·삭제)" value={fmtCount(d.unavailableLinks)} />
        <StatRow label="직원의 QR 다시 발급" value={fmtCount(d.qrReissued)} />
      </Section>
    </>
  );
}

function System({ r }: { r: AnalyticsReport }) {
  const s = r.system;
  return (
    <>
      <Question>기기와 서버가 안정적으로 돌았나?</Question>
      <Section
        title="키오스크 가동률"
        id="uptime"
        note="운영 시간(18:00–21:00, 일요일 제외) 중 생존 신호가 있었던 분 ÷ 지난 운영 분. 신호 간격 45초라 정상이어도 조금 낮게 나와요."
      >
        {s.uptime.length ? (
          <Bars
            rows={s.uptime.map((u) => ({
              label: u.label,
              value: u.uptime.value,
              sub: `${u.uptime.numerator}/${u.uptime.denominator}분 · 최대 대기열 ${u.maxQueueDepth}`,
            }))}
            format={(v) => fmtPct(v)}
          />
        ) : (
          <Empty>이 기간에 생존 신호 기록이 없어요(계측 전).</Empty>
        )}
      </Section>
      <Section title="지금 상태" id="kiosks-now">
        {s.kiosksNow
          .filter((k) => !k.revoked)
          .map((k) => (
            <StatRow
              key={k.id}
              label={k.label}
              value={k.online ? "온라인" : "응답 없음"}
              sub={`마지막 신호 ${formatKst(k.heartbeatAt)} · 대기열 ${k.queueDepth ?? NA} · 카메라 ${k.cameraState ?? NA}`}
            />
          ))}
      </Section>
      <Section
        title="처리 시간(태블릿 속도 기록)"
        id="perf"
        note="iPad mini 4 경로(legacy)와 일반 경로를 나눠요. 기간 전체 원값의 백분위수(일별 평균 아님)."
      >
        {s.perf.length ? (
          <DistTable
            rows={s.perf.flatMap((p) => [
              ...(p.modern.n ? [{ label: `${p.code} · 일반`, d: p.modern }] : []),
              ...(p.legacy.n ? [{ label: `${p.code} · iPad mini 4`, d: p.legacy }] : []),
            ])}
          />
        ) : (
          <Empty>속도 표본이 없어요(계측 전).</Empty>
        )}
      </Section>
      <Section title="카메라 오류" id="camera">
        {s.cameraErrors.length ? (
          <Bars rows={s.cameraErrors.map(([k, n]) => ({ label: k, value: n }))} />
        ) : (
          <Empty>없음</Empty>
        )}
      </Section>
      <p className="admin-help">
        API 응답 시간·서버 오류율은 이 화면에 없어요: 서버 로그(Vercel)에 있고 여기로 복제하지
        않았어요(docs/ANALYTICS.md 「측정 불가·미구현」).
      </p>
    </>
  );
}

function Support({ r }: { r: AnalyticsReport }) {
  const s = r.support;
  const reason: Record<string, string> = {
    button: "직접 상담 요청",
    out_of_scope: "FAQ 밖 질문",
    photo_delete: "사진 삭제",
    privacy: "개인정보",
    complaint: "불만",
    incident: "고장·분실·부상",
  };
  return (
    <>
      <Question>손님 문의에 제때 답했나?</Question>
      <Section
        title="문의 현황"
        id="support"
        note="대화 내용은 읽지 않아요. 시각·상태·연결 사유만."
      >
        <StatRow label="대화 수" value={fmtCount(s.total)} />
        <StatRow label="상담사 연결 비율" value={fmtRate(s.handoffRate)} />
        <StatRow label="종료 비율" value={fmtRate(s.resolvedRate)} sub={`미종료 ${s.unresolved}`} />
        <StatRow label="스태프 답 없는 연결" value={fmtCount(s.unanswered)} />
        <StatRow label="사진 삭제 요청" value={fmtCount(s.deletionRequests)} />
        <DistTable
          rows={[
            { label: "연결 → 첫 스태프 답변", d: s.firstResponse },
            { label: "대화 시작 → 종료", d: s.resolution },
          ]}
        />
      </Section>
      <Section title="연결 사유" id="reasons">
        {s.byReason.length ? (
          <Bars rows={s.byReason.map(([k, n]) => ({ label: reason[k] ?? k, value: n }))} />
        ) : (
          <Empty />
        )}
      </Section>
      <Section title="시간대" id="support-hours">
        <Bars
          rows={s.byHour.map((n, h) => ({ label: `${h}시`, value: n })).filter((x) => x.value > 0)}
        />
      </Section>
      <p className="admin-help">
        FAQ 조회 수는 측정하지 않아요: FAQ 답은 서버 요청 없이 화면에서 열려요(D129).
      </p>
    </>
  );
}

function Insights({ r }: { r: AnalyticsReport }) {
  const list = insights(r);
  return (
    <>
      <p className="admin-help">
        규칙 기반 요약이에요(AI가 아님). 모든 문장은 아래 수치에서 바로 계산했고 표본 수를 함께
        적어요. 자연어 질문(AI 분석)은 아직 구현하지 않았어요: 사유는 docs/ANALYTICS.md 「AI
        인사이트」.
      </p>
      <Section title="자동 요약" id="insights">
        {list.length ? (
          <ul className="flex flex-col gap-2 text-[15px]" data-testid="insight-list">
            {list.map((i) => (
              <li key={i.id}>
                <strong>{i.title}</strong> {i.body}
                <span className="admin-help block">근거: {i.evidence}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty>말할 만큼 데이터가 쌓이지 않았어요.</Empty>
        )}
      </Section>
    </>
  );
}

function Explorer({
  q,
  params,
  data,
}: {
  q: Query;
  params: Params;
  data: Awaited<ReturnType<typeof readAnalytics>>;
}) {
  const parsed = parseQuery({
    dataset: one(params, "dataset"),
    dim: one(params, "dim"),
    dim2: one(params, "dim2"),
    metric: one(params, "metric"),
  });
  const ds = "error" in parsed ? "photos" : parsed.dataset;
  const spec = DATASETS[ds as DatasetId];
  const result = "error" in parsed ? null : runQuery(data.facts, parsed);
  const exportHref = (() => {
    const sp = new URLSearchParams();
    for (const k of ["range", "from", "to", "dataset", "dim", "dim2", "metric"]) {
      const v = one(params, k);
      if (v) sp.set(k, v);
    }
    sp.set("format", "csv");
    return `/api/admin/analytics/explorer?${sp.toString()}`;
  })();
  return (
    <>
      <form
        method="get"
        className="admin-card flex flex-wrap items-end gap-2 p-3"
        aria-label="탐색 조건"
      >
        <input type="hidden" name="view" value="explorer" />
        <input type="hidden" name="range" value={q.preset} />
        {q.from && <input type="hidden" name="from" value={q.from} />}
        {q.to && <input type="hidden" name="to" value={q.to} />}
        <label className="flex flex-col gap-1 text-sm">
          데이터
          <select name="dataset" defaultValue={ds} className="admin-input">
            {Object.entries(DATASETS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          기준
          <select
            name="dim"
            defaultValue={"error" in parsed ? "day" : parsed.dims[0]}
            className="admin-input"
          >
            {Object.entries(spec.dimensions).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          두 번째 기준
          <select
            name="dim2"
            defaultValue={"error" in parsed ? "" : (parsed.dims[1] ?? "")}
            className="admin-input"
          >
            <option value="">없음</option>
            {Object.entries(spec.dimensions).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          지표
          <select
            name="metric"
            defaultValue={"error" in parsed ? "count" : parsed.metric}
            className="admin-input"
          >
            {Object.entries(spec.metrics).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="admin-btn admin-btn-quiet">
          보기
        </button>
      </form>
      <p className="admin-help">
        데이터를 바꾸면 「보기」를 한 번 눌러 기준 목록을 새로 받으세요. 정해진 목록 밖의 조건이나
        SQL은 받지 않아요.
      </p>
      {"error" in parsed ? (
        <p className="text-danger">{parsed.error}</p>
      ) : (
        <Section
          title="결과"
          id="explorer"
          note={
            <a href={exportHref} className="underline">
              CSV로 받기
            </a>
          }
        >
          {result!.cells.length ? (
            <div className="overflow-x-auto">
              <table
                className="w-full min-w-[420px] text-[14px] tabular-nums"
                data-testid="explorer-table"
              >
                <thead className="text-left text-ink/75">
                  <tr>
                    {parsed.dims.map((d) => (
                      <th key={d} className="py-1">
                        {(spec.dimensions as Record<string, { label: string }>)[d]!.label}
                      </th>
                    ))}
                    <th>n</th>
                    <th>
                      {(spec.metrics as Record<string, { label: string }>)[parsed.metric]!.label}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {result!.cells.map((c) => (
                    <tr key={c.keys.join("|")} className="border-t border-ink/10">
                      {c.keys.map((k, i) => (
                        <td key={i} className="py-1 pr-2">
                          {parsed.dims[i] === "card"
                            ? cardLabel(k)
                            : parsed.dims[i] === "look"
                              ? lookLabel(k)
                              : k}
                        </td>
                      ))}
                      <td>
                        {c.n}
                        {c.small && <span className="admin-help"> (적음)</span>}
                      </td>
                      <td>
                        {c.value === null
                          ? NA
                          : parsed.metric.endsWith("rate")
                            ? `${fmtPct(c.value)}${c.low != null ? ` (${fmtPct(c.low, 0)}–${fmtPct(c.high, 0)})` : ""}`
                            : parsed.metric.startsWith("duration")
                              ? `${Math.round(c.value)}초`
                              : fmtCount(c.value)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {result!.truncated && (
                <p className="admin-help">칸이 너무 많아 앞의 2,000칸만 보여요.</p>
              )}
            </div>
          ) : (
            <Empty />
          )}
        </Section>
      )}
    </>
  );
}

function Report({ r, q }: { r: AnalyticsReport; q: Query }) {
  const sp = new URLSearchParams({ range: q.preset });
  if (q.from) sp.set("from", q.from);
  if (q.to) sp.set("to", q.to);
  const k = new Map(r.overview.map((x) => [x.id, x]));
  const kv = (id: string) => {
    const x = k.get(id);
    if (!x || x.value === null) return "계산 불가 / 데이터 부족";
    return x.kind === "rate"
      ? `${fmtPct(x.value)} (${x.rate?.numerator}/${x.rate?.denominator})`
      : x.kind === "ms"
        ? fmtMs(x.value)
        : fmtCount(x.value);
  };
  const list = insights(r);
  return (
    <article className="analytics-report flex flex-col gap-4" data-testid="report">
      <div className="flex flex-wrap gap-2 print:hidden">
        <a
          className="admin-btn admin-btn-quiet"
          href={`/api/admin/analytics/export?format=csv&${sp}`}
        >
          CSV 받기
        </a>
        <a
          className="admin-btn admin-btn-quiet"
          href={`/api/admin/analytics/export?format=json&${sp}`}
        >
          JSON 받기
        </a>
        <span className="admin-help self-center">
          PDF: 브라우저의 인쇄 → 「PDF로 저장」(이 화면은 인쇄용으로 정리돼요). 엑셀은 CSV를 열면
          돼요(.xlsx 직접 생성은 미구현).
        </span>
      </div>
      <Section title="1. 요약" id="r-summary">
        <p className="text-[15px]">
          {kstDay(r.range.from)} ~ {kstDay(Date.parse(r.range.to) - 1)} (KST) STUDIO SHALOM 운영
          결과. 완성 사진 {kv("photos_stored")}, 미디어월 동의율 {kv("wall_consent_rate")}, 승인{" "}
          {kv("wall_approved")}. 부스 행동 계측이 있는 구간의 완료 세션 {kv("sessions_completed")}.
        </p>
        <ul className="mt-2 flex flex-col gap-1 text-[15px]">
          {list.slice(0, 5).map((i) => (
            <li key={i.id}>
              • {i.title} {i.body}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="2. 운영 기간 · 데이터 범위" id="r-range">
        <CoverageLine r={r} />
        <p className="admin-help">
          행사 기간(주최측): {ANALYTICS_CONFIG.event.start} ~ {ANALYTICS_CONFIG.event.end},
          18:00–21:00(일요일 제외).
        </p>
      </Section>
      <Section title="3. 주요 지표" id="r-kpi">
        <FileCountsTable r={r} />
        <p className="admin-help mb-2 print:hidden">
          일행별 순촬영과 순인원은{" "}
          <Link className="underline" href={hrefWith(q, "usage") + "#people"}>
            이용 현황에서 직접 집계
          </Link>
          할 수 있어요.
        </p>
        {r.overview.map((x) => (
          <StatRow key={x.id} label={x.label} value={kv(x.id)} sub={x.note} />
        ))}
      </Section>
      <Section title="4. 시간대별 이용량" id="r-usage">
        <Heatmap
          heat={r.usage.heat}
          hours={Array.from({ length: 24 }, (_, h) => h).filter((h) => r.usage.byHour[h]! > 0)}
        />
      </Section>
      <Section title="5. 사용자 행동" id="r-funnel">
        {r.funnel.map((s) => (
          <StatRow
            key={s.id}
            label={s.label}
            value={`${s.sessions}`}
            sub={s.stepRate ? `앞 단계에서 ${fmtRate(s.stepRate)}` : undefined}
          />
        ))}
      </Section>
      <Section title="6. 키오스크별" id="r-kiosk">
        {r.usage.byKiosk.map((x) => (
          <StatRow
            key={x.kioskId}
            label={x.label}
            value={`사진 ${x.photos}`}
            sub={`세션 ${x.sessions}`}
          />
        ))}
      </Section>
      <Section title="7. 디자인 선호" id="r-creative" note="기본값 편향 주의(필름이 미리 선택됨).">
        {r.creative.cards.slice(0, 8).map((x) => (
          <StatRow
            key={x.card}
            label={cardLabel(x.card)}
            value={`${x.photos}장 (${fmtPct(x.photoShare.value)})`}
          />
        ))}
      </Section>
      <Section title="8. 미디어월 참여" id="r-wall">
        <StatRow
          label="동의 → 승인 → 송출 확인"
          value={`${r.wall.consented} → ${r.wall.approved} → ${r.wall.confirmedPhotos ?? "측정 불가"}`}
        />
      </Section>
      <Section title="9. QR · 사진 전달" id="r-delivery">
        <StatRow
          label="무결성 오류 · 세션 불일치 거절"
          value={`${r.delivery.integrityErrors} · ${r.delivery.refused.session_mismatch}`}
        />
        <StatRow label="사진 페이지 열람 고유 사진" value={fmtCount(r.delivery.pageOpenPhotos)} />
      </Section>
      <Section title="10. 시스템 안정성" id="r-system">
        {r.system.uptime.length ? (
          r.system.uptime.map((u) => (
            <StatRow key={u.kioskId} label={u.label} value={fmtRate(u.uptime)} />
          ))
        ) : (
          <Empty>가동률 기록 없음(계측 전)</Empty>
        )}
      </Section>
      <Section title="11. 고객 문의" id="r-support">
        <StatRow
          label="대화 · 상담 연결 · 미종료"
          value={`${r.support.total} · ${r.support.handoffRate.numerator} · ${r.support.unresolved}`}
        />
        <StatRow label="첫 응답 중앙값" value={fmtMs(r.support.firstResponse.median)} />
      </Section>
      <Section title="12. 주요 장애 · 확인 필요" id="r-anomalies">
        {r.anomalies.length ? (
          r.anomalies.map((a) => (
            <StatRow
              key={a.code + a.message}
              label={a.severity === "critical" ? "긴급" : "주의"}
              value=""
              sub={a.message}
            />
          ))
        ) : (
          <Empty>감지된 항목 없음</Empty>
        )}
      </Section>
      <Section title="13. 차기 행사 제안" id="r-next">
        <p className="admin-help">
          수치에서 자동으로 뽑은 제안은 「인사이트」의 문장들이에요. 장비·인력 규모 추정은 대기 줄을
          측정하지 않아 하지 않았어요(추정치를 사실처럼 보이지 않게).
        </p>
      </Section>
      <Section title="14. 통계적 한계" id="r-limits">
        <ul className="admin-help flex list-disc flex-col gap-1 pl-5">
          <li>세션 ≠ 방문객. 한 세션에 여러 명이 찍을 수 있어요.</li>
          <li>부스 행동 수치는 계측 배포 이후만 있어요. 그 전은 0이 아니라 「계측 전」.</li>
          <li>공개 주소 미디어월(현장 LED)은 송출을 보고하지 않아요.</li>
          <li>다운로드 응답 ≠ 기기 저장.</li>
          <li>
            비율은 Wilson 95% 구간과 함께, 표본 30 미만은 「표본 부족」. 상관은 인과가 아니에요.
          </li>
        </ul>
      </Section>
      <Section title="15. 지표 정의" id="r-defs">
        <dl className="flex flex-col gap-2 text-[14px]">
          {METRICS.map((m) => (
            <div key={m.id}>
              <dt className="font-semibold">{m.name}</dt>
              <dd className="admin-help">
                {m.calculation}. {m.limitations}
              </dd>
            </div>
          ))}
        </dl>
      </Section>
    </article>
  );
}

function Quality({ r }: { r: AnalyticsReport }) {
  const qd = r.quality;
  const h = analyticsHealth();
  return (
    <>
      <Section title="수집 상태" id="dq-state">
        <StatRow label="계측" value={qd.enabled ? "켜짐" : "꺼짐(ANALYTICS=off)"} />
        <StatRow
          label="이벤트 저장소"
          value={qd.storeName}
          sub={
            qd.store
              ? `전체 ${fmtCount(qd.store.rows)}건 · 마지막 수신 ${formatKst(qd.store.lastReceivedAt)}`
              : "요약을 읽지 못함"
          }
        />
        <StatRow label="이 기간 이벤트" value={fmtCount(qd.events)} />
        <StatRow
          label="이 서버 프로세스: 저장 · 중복 · 저장 실패"
          value={`${h.accepted} · ${h.duplicates} · ${h.writeFailures}`}
          sub={`${formatKst(h.startedAt)} 시작 이후. ${h.lastWriteError ? `마지막 실패: ${h.lastWriteError}` : ""} (서버리스에서는 인스턴스마다 따로 셈)`}
        />
        <StatRow
          label="거절된 부스 이벤트(이유별)"
          value={Object.values(h.rejected)
            .reduce((a, b) => a + (b ?? 0), 0)
            .toString()}
          sub={
            Object.entries(h.rejected)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ") || "없음"
          }
        />
      </Section>
      <Section title="시간" id="dq-time">
        <StatRow
          label="늦게 도착한 이벤트(10분 이상)"
          value={fmtRate(qd.lateRate)}
          sub="오프라인 대기열에서 나중에 보낸 것. 정상일 수 있어요."
        />
        <StatRow label="순서가 뒤집힌 이벤트" value={fmtCount(qd.outOfOrder)} />
        <StatRow
          label="태블릿 시계 차이(절댓값)"
          value={qd.skew.n ? `중앙값 ${fmtMs(qd.skew.median)} · 최대 ${fmtMs(qd.skew.max)}` : NA}
          sub="이벤트 시각은 보정하지 않고 저장해요."
        />
      </Section>
      <Section
        title="대조(reconciliation)"
        id="dq-recon"
        note="기준: 사진 행(서버에 실제로 있는 것). 부스 계측 시작 이후 부스 사진만."
      >
        <StatRow label="부스 사진" value={fmtCount(qd.reconciliation.boothPhotos)} />
        <StatRow
          label="그중 부스가 「사진 확정」을 보고한 것"
          value={fmtCount(qd.reconciliation.photosWithSession)}
        />
        <StatRow
          label="보고 없는 사진(이벤트 유실·옛 화면)"
          value={fmtCount(qd.reconciliation.photosWithoutSession)}
        />
        <StatRow
          label="완료 보고됐는데 사진 행 없음"
          value={fmtCount(qd.reconciliation.sessionsWithoutPhoto)}
          sub="0이어야 함(허브-클라우드 구성 제외)"
        />
        <StatRow
          label="계측 커버리지"
          value={fmtPct(
            qd.reconciliation.boothPhotos
              ? qd.reconciliation.photosWithSession / qd.reconciliation.boothPhotos
              : null,
          )}
        />
      </Section>
      <Section title="데이터 원본" id="dq-sources">
        {Object.entries(qd.sources).map(([k, v]) => (
          <StatRow key={k} label={k} value={v} />
        ))}
      </Section>
      <Section title="이벤트 종류 · 스키마 버전" id="dq-types">
        <Bars rows={qd.byType.map(([t, n]) => ({ label: t, value: n }))} />
        <p className="admin-help mt-2">
          스키마 버전: {qd.versions.map(([v, n]) => `v${v} ${n}건`).join(" · ") || NA}
        </p>
      </Section>
      <Section title="이벤트 사전" id="dq-taxonomy" note="실제로 보내는 이벤트만 있어요.">
        <ul className="flex flex-col gap-1 text-[14px]">
          {EVENT_TYPES.map((t) => (
            <li key={t}>
              <code>{t}</code> · {EVENT_SPECS[t].label} ·{" "}
              {EVENT_SPECS[t].source === "booth" ? "부스 관측" : "서버 확인"}
              <span className="admin-help block">{EVENT_SPECS[t].when}</span>
            </li>
          ))}
        </ul>
      </Section>
    </>
  );
}
