import { intervalsOverlap, MIN_SAMPLE } from "./stats";
import { KIOSK_COPY } from "@/lib/kiosk/copy";
import { formatKst } from "./time";

const cardName = (id: string) => (KIOSK_COPY.ko.name as Record<string, string>)[id] ?? id;
import type { AnalyticsReport } from "./report";

/**
 * Rule-based insights (NOT an AI): each sentence is a fixed template over numbers the report
 * already computed, with its evidence and sample size. A rule says nothing when its sample is
 * below MIN_SAMPLE, and nothing about a difference whose 95 % intervals overlap. Pure.
 */

export interface Insight {
  id: string;
  severity: "critical" | "warning" | "info";
  title: string;
  body: string;
  evidence: string;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function insights(r: AnalyticsReport): Insight[] {
  const out: Insight[] = [];

  for (const a of r.anomalies.filter((x) => x.severity === "critical"))
    out.push({
      id: `anomaly:${a.code}`,
      severity: "critical",
      title: "무결성 확인 필요.",
      body: a.message,
      evidence: "이상 징후 규칙(1건부터)",
    });

  // Biggest funnel drop with enough sessions.
  const drops = r.funnel
    .slice(1)
    .filter((s) => s.stepRate && s.stepRate.value !== null && s.stepRate.denominator >= MIN_SAMPLE)
    .map((s) => ({ s, drop: 1 - s.stepRate!.value! }))
    .sort((a, b) => b.drop - a.drop);
  const top = drops[0];
  if (top && top.drop >= 0.1)
    out.push({
      id: "funnel:drop",
      severity: "warning",
      title: "가장 많이 빠지는 단계.",
      body: `「${top.s.label}」에 도달하지 못한 세션이 앞 단계의 ${pct(top.drop)}예요.`,
      evidence: `${top.s.stepRate!.numerator}/${top.s.stepRate!.denominator} 세션, 퍼널`,
    });

  // Card preference: the leader vs the runner-up, only if the intervals do not overlap.
  const cards = r.creative.cards.filter((c) => c.offered && c.selectionRate.value !== null);
  const sorted = [...cards].sort((a, b) => b.selectionRate.value! - a.selectionRate.value!);
  if (sorted.length >= 2 && r.creative.exposedSessions >= MIN_SAMPLE) {
    const [a, b] = sorted as [(typeof sorted)[0], (typeof sorted)[0]];
    const overlap = intervalsOverlap(a.selectionRate, b.selectionRate);
    out.push({
      id: "creative:leader",
      severity: "info",
      title: "가장 많이 고른 틀.",
      body:
        overlap === false
          ? `「${cardName(a.card)}」 선택률 ${pct(a.selectionRate.value!)}로 2위 「${cardName(b.card)}」(${pct(b.selectionRate.value!)})보다 높아요(95% 구간 겹치지 않음).${a.isDefault ? " 다만 미리 선택된 기본 틀이라 선호로만 읽으면 안 돼요." : ""}`
          : `「${cardName(a.card)}」와 「${cardName(b.card)}」의 선택률 차이는 95% 구간이 겹쳐 우연일 수 있어요.`,
      evidence: `틀 고르기를 본 세션 ${r.creative.exposedSessions}개`,
    });
  }

  // Wall consent rate.
  const consent = r.overview.find((k) => k.id === "wall_consent_rate");
  if (consent?.rate && consent.rate.value !== null && consent.rate.denominator >= MIN_SAMPLE)
    out.push({
      id: "wall:consent",
      severity: "info",
      title: "미디어월 게시 동의.",
      body: `질문에 답한 부스 사진의 ${pct(consent.rate.value)}가 「네」였어요.`,
      evidence: `${consent.rate.numerator}/${consent.rate.denominator}, 감사 기록`,
    });

  // Review wait.
  if (
    r.wall.reviewWait.n >= MIN_SAMPLE &&
    r.wall.reviewWait.p90 !== null &&
    r.wall.reviewWait.p90 > 10 * 60_000
  )
    out.push({
      id: "wall:wait",
      severity: "warning",
      title: "검수 대기가 길어요.",
      body: `동의 후 첫 결정까지 10장 중 1장은 ${Math.round(r.wall.reviewWait.p90 / 60_000)}분 넘게 걸렸어요.`,
      evidence: `P90, n=${r.wall.reviewWait.n}`,
    });

  // Peak quarter-hour.
  if (r.usage.peakQuarter && r.usage.peakQuarter.photos >= 5)
    out.push({
      id: "usage:peak",
      severity: "info",
      title: "가장 몰린 시간.",
      body: `${formatKst(r.usage.peakQuarter.startsAt)}부터 15분 동안 사진 ${r.usage.peakQuarter.photos}장.`,
      evidence: "사진 행의 생성 시각",
    });

  // Kiosk uptime below 90 % with enough operating minutes.
  for (const u of r.system.uptime)
    if (u.uptime.value !== null && u.uptime.denominator >= 60 && u.uptime.value < 0.9)
      out.push({
        id: `system:uptime:${u.kioskId}`,
        severity: "warning",
        title: `${u.label} 가동률이 낮아요.`,
        body: `운영 시간 중 신호가 있던 분이 ${pct(u.uptime.value)}예요.`,
        evidence: `${u.uptime.numerator}/${u.uptime.denominator}분`,
      });

  // Unanswered handoffs.
  if (r.support.unanswered > 0)
    out.push({
      id: "support:unanswered",
      severity: "warning",
      title: "답 없는 상담 연결.",
      body: `상담사 연결 뒤 스태프 답이 없는 대화가 ${r.support.unanswered}건 있어요.`,
      evidence: "문의 기록(시각·상태만)",
    });

  // Instrumentation coverage.
  const rc = r.quality.reconciliation;
  if (rc.boothPhotos >= MIN_SAMPLE && rc.photosWithSession / rc.boothPhotos < 0.9)
    out.push({
      id: "quality:coverage",
      severity: "warning",
      title: "계측 누락.",
      body: `계측 시작 이후 부스 사진 중 ${pct(1 - rc.photosWithSession / rc.boothPhotos)}는 부스 행동 기록이 없어요. 행동 수치가 실제보다 적을 수 있어요.`,
      evidence: `${rc.photosWithSession}/${rc.boothPhotos}`,
    });

  const order = { critical: 0, warning: 1, info: 2 } as const;
  return out.sort((a, b) => order[a.severity] - order[b.severity]);
}
