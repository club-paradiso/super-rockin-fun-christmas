import { ANALYTICS_CONFIG } from "@/config/analytics";
import { KIOSK_COPY } from "@/lib/kiosk/copy";
import type { AnalyticsReport } from "./report";
import { MIN_SAMPLE, type Comparison, type Rate } from "./stats";

/**
 * The plain-language layer of /admin/analytics: 「영역별 상태」 and 「한눈에 보기」. Fixed
 * sentence templates over numbers the report already computed (no AI, no new arithmetic
 * beyond formatting). A line whose sample is too small says so instead of judging, and a
 * sentence whose number is missing is left out, never written with a 0. Pure.
 */

export type Health = "good" | "warn" | "bad" | "unknown";

export interface HealthLine {
  id: string;
  area: string;
  status: Health;
  /** The number the judgement rests on, already formatted. */
  value: string;
  /** What the status means, in one sentence. */
  says: string;
  /** The rule, so nobody has to guess why it is yellow. */
  rule: string;
  view: string;
}

const pct = (v: number | null, d = 0) => (v === null ? "—" : `${(v * 100).toFixed(d)}%`);
const min = (ms: number) => `${Math.round(ms / 60_000)}분`;

function byRate(
  r: Rate | null | undefined,
  t: { good: number; warn: number },
): { status: Health; enough: boolean } {
  if (!r || r.value === null || r.denominator < MIN_SAMPLE)
    return { status: "unknown", enough: false };
  return {
    status: r.value >= t.good ? "good" : r.value >= t.warn ? "warn" : "bad",
    enough: true,
  };
}

export function healthLines(r: AnalyticsReport): HealthLine[] {
  const h = ANALYTICS_CONFIG.health;
  const lines: HealthLine[] = [];

  // 1. Booth flow: QR reached ÷ sessions that ended.
  const started = r.funnel[0];
  const qr = r.funnel.find((s) => s.id === "qr");
  const flow = qr?.overallRate ?? null;
  const f = byRate(flow, h.boothFlow);
  lines.push({
    id: "flow",
    area: "부스 이용 흐름",
    status: f.status,
    value:
      flow && flow.value !== null
        ? `${pct(flow.value)} (${flow.numerator}/${flow.denominator})`
        : "—",
    says: !f.enough
      ? `끝난 세션이 ${started?.sessions ?? 0}개라 아직 판단하기 일러요(${MIN_SAMPLE}개부터).`
      : f.status === "good"
        ? "시작한 손님 대부분이 QR까지 갔어요."
        : "중간에 그만두는 손님이 많아요. 「사용자 행동」에서 어느 화면인지 보세요.",
    rule: `QR까지 간 세션 ÷ 끝난 세션. 좋음 ≥ ${pct(h.boothFlow.good)}, 주의 ≥ ${pct(h.boothFlow.warn)}`,
    view: "journey",
  });

  // 2. Delivery: integrity first (any one is a problem), then QR success.
  const d = r.delivery;
  const integrity = d.integrityErrors + d.refused.session_mismatch;
  const qrRate = r.overview.find((k) => k.id === "qr_success_rate")?.rate ?? null;
  const q = byRate(qrRate, h.qrSuccess);
  lines.push({
    id: "delivery",
    area: "사진 전달(QR)",
    status: integrity > 0 ? "bad" : q.status,
    value:
      integrity > 0
        ? `무결성 문제 ${integrity}건`
        : qrRate && qrRate.value !== null
          ? `QR 성공 ${pct(qrRate.value, 1)}`
          : "—",
    says:
      integrity > 0
        ? "다른 사진이 섞일 뻔한 기록이 있어요. 손님에게 나가지는 않았지만 바로 확인하세요."
        : !q.enough
          ? "QR 기록이 아직 적어요. 무결성 문제는 0건이에요."
          : q.status === "good"
            ? "사진이 섞인 기록 없이 QR이 잘 나가고 있어요."
            : "QR이 안 나온 경우가 있어요. 「QR · 사진 전달」에서 원인을 보세요.",
    rule: `무결성 문제는 1건이라도 확인 필요. QR 성공 좋음 ≥ ${pct(h.qrSuccess.good)}, 주의 ≥ ${pct(h.qrSuccess.warn)}`,
    view: "delivery",
  });

  // 3. Media wall review wait.
  const wait = r.wall.reviewWait;
  const p90 = wait.n >= 10 ? wait.p90 : null;
  lines.push({
    id: "review",
    area: "미디어월 검수",
    status:
      p90 === null
        ? "unknown"
        : p90 <= h.reviewWaitP90Min.good * 60_000
          ? "good"
          : p90 <= h.reviewWaitP90Min.warn * 60_000
            ? "warn"
            : "bad",
    value: p90 === null ? "—" : `10장 중 9장이 ${min(p90)} 안에 결정`,
    says:
      p90 === null
        ? `결정이 난 사진이 ${wait.n}장이라 아직 판단하기 일러요(10장부터).`
        : p90 <= h.reviewWaitP90Min.good * 60_000
          ? "동의한 사진이 빨리 검수되고 있어요."
          : "검수를 기다리는 시간이 길어요. 담당자나 AI 검수 설정을 확인하세요.",
    rule: `동의 → 첫 결정 P90. 좋음 ≤ ${h.reviewWaitP90Min.good}분, 주의 ≤ ${h.reviewWaitP90Min.warn}분. 지금 대기 ${r.wall.pendingNow}장`,
    view: "wall",
  });

  // 4. Devices: the worst kiosk's uptime with an hour of operating time behind it.
  // A device that never once spoke during opening hours (a spare, a test this morning) is listed,
  // not judged: its 0% would say "the booth broke" when it was never meant to run.
  const silent = r.system.uptime.filter(
    (u) => u.uptime.denominator >= 60 && u.uptime.numerator === 0,
  );
  const ups = r.system.uptime.filter(
    (u) => u.uptime.value !== null && u.uptime.denominator >= 60 && u.uptime.numerator > 0,
  );
  const worst = [...ups].sort((a, b) => a.uptime.value! - b.uptime.value!)[0];
  lines.push({
    id: "devices",
    area: "키오스크 안정성",
    status: !worst
      ? "unknown"
      : worst.uptime.value! >= h.uptime.good
        ? "good"
        : worst.uptime.value! >= h.uptime.warn
          ? "warn"
          : "bad",
    value: worst ? `가장 낮은 기기 ${pct(worst.uptime.value, 0)}` : "—",
    says: !worst
      ? silent.length
        ? `운영 시간에 켜진 기기가 없어요(신호가 운영 시간 밖에만 있던 기기 ${silent.length}대). 행사 중이었다면 확인하세요.`
        : "운영 시간 중 신호 기록이 아직 1시간이 안 돼요."
      : worst.uptime.value! >= h.uptime.good
        ? `운영 시간 내내 키오스크가 연결돼 있었어요.${silent.length ? ` 운영 시간에 한 번도 켜지지 않은 기기 ${silent.length}대는 판정에서 뺐어요.` : ""}`
        : `「${worst.label}」가 운영 시간 중 끊긴 적이 있어요. 전원·와이파이를 확인하세요.${silent.length ? ` 운영 시간에 한 번도 켜지지 않은 기기 ${silent.length}대는 판정에서 뺐어요.` : ""}`,
    rule: `운영 시간 중 신호가 있던 분 ÷ 운영 분, 운영 시간에 한 번이라도 켜진 기기 중 가장 낮은 값. 좋음 ≥ ${pct(h.uptime.good)}, 주의 ≥ ${pct(h.uptime.warn)}(신호 간격 때문에 정상이어도 조금 낮게 나와요)`,
    view: "system",
  });

  // 5. Support: unanswered hand-offs.
  const s = r.support;
  lines.push({
    id: "support",
    area: "고객 문의",
    status: s.total === 0 ? "good" : s.unanswered > 0 ? "warn" : "good",
    value: `대화 ${s.total} · 답 없는 연결 ${s.unanswered}`,
    says:
      s.total === 0
        ? "이 기간에 문의가 없었어요."
        : s.unanswered > 0
          ? "상담사를 불렀는데 아직 답을 못 받은 손님이 있어요."
          : "상담사 연결에는 모두 답했어요.",
    rule: "상담사 연결 뒤 스태프 답이 없는 대화가 1건이라도 있으면 주의",
    view: "support",
  });

  // 6. Data: is the booth measurement complete enough to trust the behaviour numbers?
  const rc = r.quality.reconciliation;
  const cov = rc.boothPhotos >= MIN_SAMPLE ? rc.photosWithSession / rc.boothPhotos : null;
  lines.push({
    id: "data",
    area: "데이터 신뢰도",
    status:
      cov === null
        ? "unknown"
        : cov >= h.coverage.good
          ? "good"
          : cov >= h.coverage.warn
            ? "warn"
            : "bad",
    value: cov === null ? "—" : `부스 사진의 ${pct(cov)}에 행동 기록`,
    says:
      cov === null
        ? "행동 계측이 시작된 뒤 사진이 아직 적어요. 사진·검수 수치는 그대로 믿어도 돼요."
        : cov >= h.coverage.good
          ? "행동 수치(퍼널·단계 시간)를 믿어도 될 만큼 기록이 모였어요."
          : "행동 기록이 빠진 사진이 많아요. 행동 수치는 실제보다 적게 나와요.",
    rule: `「사진 확정」을 보고한 부스 사진 ÷ 계측 이후 부스 사진. 좋음 ≥ ${pct(h.coverage.good)}, 주의 ≥ ${pct(h.coverage.warn)}`,
    view: "quality",
  });
  return lines;
}

// ── 한눈에 보기 ────────────────────────────────────────────────────────────────────────────

export interface Sentence {
  id: string;
  text: string;
  view: string;
}

const cardName = (id: string) => (KIOSK_COPY.ko.name as Record<string, string>)[id] ?? id;

/** "이전 같은 기간보다 12% 많아요(우연으로 보기 어려운 차이)" or nothing. */
export function changePhrase(c: Comparison | null | undefined, kind: "count" | "rate"): string {
  if (!c || c.reason === "no_data") return "";
  const size =
    kind === "rate"
      ? `${Math.abs(c.diff * 100).toFixed(1)}%p`
      : `${Math.abs(c.diff * 100).toFixed(0)}%`;
  const dir =
    c.diff > 0 ? (kind === "rate" ? "높아요" : "많아요") : kind === "rate" ? "낮아요" : "적어요";
  if (Math.abs(c.diff) < 0.005) return " 이전 같은 기간과 거의 같아요.";
  const verdict =
    c.reason === "small_sample"
      ? "표본이 작아 우연일 수 있어요"
      : c.significant
        ? "우연으로 보기 어려운 차이"
        : "우연일 수 있는 차이";
  return ` 이전 같은 기간보다 ${size} ${dir}(${verdict}).`;
}

export function headline(r: AnalyticsReport): Sentence[] {
  const out: Sentence[] = [];
  const kpi = new Map(r.overview.map((k) => [k.id, k]));
  const a = r.advanced;

  const photos = kpi.get("photos_stored");
  if (photos && photos.value !== null) {
    const booth = r.delivery.storedBooth;
    const perDay =
      a.profile.activeDays > 0
        ? ` 사진이 있던 날(${a.profile.activeDays}일) 하루 평균 ${(photos.value / a.profile.activeDays).toFixed(1)}장.`
        : "";
    out.push({
      id: "photos",
      text: `완성 사진 ${photos.value.toLocaleString("ko-KR")}장(부스 ${booth} · 휴대폰 ${photos.value - booth}).${perDay}${changePhrase(photos.comparison, "count")}`,
      view: "usage",
    });
  }

  if (a.throughput.photosPerHour !== null)
    out.push({
      id: "pace",
      text: `운영 시간 1시간에 부스 사진 평균 ${a.throughput.photosPerHour.toFixed(1)}장.${
        a.throughput.boothOutsideHours > 0
          ? ` 운영 시간 밖에 찍힌 사진도 ${a.throughput.boothOutsideHours}장 있어요.`
          : ""
      }`,
      view: "capacity",
    });

  const busyHour = a.profile.activeDays
    ? a.profile.byHour.reduce((best, v, h, arr) => (v > arr[best]! ? h : best), 0)
    : null;
  if (busyHour !== null && a.profile.byHour[busyHour]! > 0)
    out.push({
      id: "busy",
      text: `보통 ${busyHour}시대에 가장 많이 찍어요(사진 있는 날 평균 ${a.profile.byHour[busyHour]!.toFixed(1)}장).${
        a.throughput.peakHour
          ? ` 가장 붐빈 한 시간은 ${a.throughput.peakHour.day.slice(5)} ${a.throughput.peakHour.hour}시(${a.throughput.peakHour.photos}장).`
          : ""
      }`,
      view: "usage",
    });

  const qr = r.funnel.find((s) => s.id === "qr");
  if (qr && qr.overallRate.value !== null && qr.overallRate.denominator >= 10) {
    const drops = r.funnel
      .slice(1)
      .filter((s) => s.stepRate && s.stepRate.value !== null && s.stepRate.denominator >= 10)
      .sort((x, y) => x.stepRate!.value! - y.stepRate!.value!);
    const worst = drops[0] && drops[0].stepRate!.value! < 0.95 ? drops[0] : null;
    out.push({
      id: "flow",
      text: `부스를 시작한 세션의 ${pct(qr.overallRate.value)}가 QR까지 갔어요.${
        worst
          ? ` 가장 많이 빠지는 곳은 「${worst.label}」 직전(${pct(1 - worst.stepRate!.value!)}).`
          : ""
      }`,
      view: "journey",
    });
  }

  const steps = a.steps.filter((s) => s.dist.median !== null && s.dist.n >= 10);
  if (a.throughput.cycleMedianMs !== null) {
    const longest = [...steps].sort((x, y) => (y.share ?? 0) - (x.share ?? 0))[0];
    out.push({
      id: "cycle",
      text: `한 번 이용에 보통 ${(a.throughput.cycleMedianMs / 60_000).toFixed(1)}분.${
        longest ? ` 가장 오래 걸리는 단계는 「${longest.label}」(${pct(longest.share)}).` : ""
      }`,
      view: "capacity",
    });
  }

  const e = a.engagement;
  if (e.opened.value !== null && e.cohort >= 10)
    out.push({
      id: "opened",
      text: `QR 사진의 ${pct(e.opened.value)}를 손님이 휴대폰으로 열었어요${
        e.openedOnSite.value !== null ? `(부스 앞에서 10분 안에 ${pct(e.openedOnSite.value)})` : ""
      }.${e.revisited.value !== null && e.revisited.denominator >= 10 ? ` 연 사진의 ${pct(e.revisited.value)}는 1시간 뒤에 다시 열렸어요.` : ""}`,
      view: "delivery",
    });

  const consent = kpi.get("wall_consent_rate");
  if (consent?.rate && consent.rate.value !== null && consent.rate.denominator >= 10) {
    const appr = a.wallConversion.approvalRate;
    out.push({
      id: "wall",
      text: `미디어월 질문에 ${pct(consent.rate.value)}가 「네」.${
        appr.value !== null ? ` 동의한 사진의 ${pct(appr.value)}가 승인됐어요.` : ""
      }${changePhrase(consent.comparison, "rate")}`,
      view: "wall",
    });
  }

  const cards = r.creative.cards.filter((c) => c.offered && c.photos > 0);
  const total = cards.reduce((x, c) => x + c.photos, 0);
  if (cards[0] && total >= 10)
    out.push({
      id: "card",
      text: `가장 많이 쓴 틀은 「${cardName(cards[0].card)}」(${pct(cards[0].photos / total)}).${
        cards[0].isDefault ? " 미리 선택된 틀이라 선호로만 읽으면 안 돼요." : ""
      }`,
      view: "creative",
    });

  if (r.anomalies.some((x) => x.severity === "critical"))
    out.unshift({
      id: "critical",
      text: "긴급 확인이 필요한 기록이 있어요. 맨 위 「확인 필요」를 먼저 보세요.",
      view: "overview",
    });
  return out;
}

// ── KPI groups on the overview ────────────────────────────────────────────────────────────

export const KPI_GROUPS: { title: string; question: string; ids: string[] }[] = [
  {
    title: "얼마나 이용했나",
    question: "몇 번 쓰였고, 사진이 몇 장 나왔고, 몇 명이 찍혔나",
    ids: ["sessions_started", "photos_stored", "people_total", "session_duration", "kiosks_active"],
  },
  {
    title: "끝까지 잘 갔나",
    question: "시작한 손님이 막힘 없이 QR까지 갔나",
    ids: ["sessions_completed", "capture_completion_rate", "qr_success_rate", "session_error_rate"],
  },
  {
    title: "손님이 사진을 받아 갔나",
    question: "QR을 찍고 사진을 열어 봤나",
    ids: ["page_open_rate", "image_served_photos"],
  },
  {
    title: "미디어월",
    question: "동의 → 승인 → 화면에 띄움, 세 단계는 서로 다른 수",
    ids: ["wall_consent_rate", "wall_approved", "wall_confirmed"],
  },
];
