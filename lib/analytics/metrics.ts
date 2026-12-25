import { ANALYTICS_CONFIG } from "@/config/analytics";
import { PEOPLE_CONFIG } from "@/config/people";
import type { AnalyticsEvent } from "./events";
import { isLate } from "./events";
import type { Facts, PhotoFact } from "./model";
import { distribution, rate, type Distribution, type Rate } from "./stats";
import { daysIn, inRange, kstDay, kstDayStart, kstHour, kstWeekday, type Range } from "./time";

/**
 * Every PROJECT INSIGHT number, computed from Facts. Pure: no clock (Facts.generatedAt is "now"),
 * no I/O. Definitions: lib/analytics/dictionary.ts. Conventions: lib/analytics/stats.ts
 * (null = no data, never 0).
 */

const MAX_SESSION_MS = 2 * 3_600_000;
const ACTIVE_KIOSK_MS = 2 * 60_000;

// ── Sessions from booth events ────────────────────────────────────────────────────────────

export type SessionOutcome =
  "completed" | "cancelled" | "abandoned" | "inferred_abandoned" | "active";

export interface SessionView {
  session: string;
  kioskId: string | null;
  startedAt: string | null;
  lastAt: string;
  lang: string | null;
  card: string | null;
  frame: string | null;
  isDefaultCard: boolean | null;
  look: string | null;
  retouch: string | null;
  captureStarted: boolean;
  captureCompleted: boolean;
  selected: boolean;
  queued: boolean;
  completed: boolean;
  completedAt: string | null;
  cancelledPhase: string | null;
  abandonedPhase: string | null;
  cameraError: boolean;
  deliveryFailed: boolean;
  uploadRefused: boolean;
  outcome: SessionOutcome;
  /** Photo row with this session (server-confirmed store). */
  photoId: string | null;
  /** First time each step was observed on the booth (null when that event never arrived). */
  times: {
    frame: string | null;
    captureStarted: string | null;
    captureCompleted: string | null;
    selected: string | null;
  };
}

const earliest = (a: string | null, b: string) => (!a || b < a ? b : a);

export function buildSessions(facts: Facts): SessionView[] {
  const nowMs = Date.parse(facts.generatedAt);
  const map = new Map<string, SessionView>();
  const byPhotoSession = new Map(facts.photos.map((p) => [p.session, p.id]));
  for (const e of facts.events) {
    if (!e.session) continue;
    let s = map.get(e.session);
    if (!s) {
      s = {
        session: e.session,
        kioskId: e.kioskId,
        startedAt: null,
        lastAt: e.occurredAt,
        lang: null,
        card: null,
        frame: null,
        isDefaultCard: null,
        look: null,
        retouch: null,
        captureStarted: false,
        captureCompleted: false,
        selected: false,
        queued: false,
        completed: false,
        completedAt: null,
        cancelledPhase: null,
        abandonedPhase: null,
        cameraError: false,
        deliveryFailed: false,
        uploadRefused: false,
        outcome: "active",
        photoId: byPhotoSession.get(e.session) ?? null,
        times: { frame: null, captureStarted: null, captureCompleted: null, selected: null },
      };
      map.set(e.session, s);
    }
    if (e.occurredAt > s.lastAt) s.lastAt = e.occurredAt;
    const m = e.meta;
    switch (e.type) {
      case "session_started":
        if (!s.startedAt || e.occurredAt < s.startedAt) s.startedAt = e.occurredAt;
        s.lang = typeof m.lang === "string" ? m.lang : s.lang;
        break;
      case "frame_selected":
        // The last choice is the one that was shot.
        s.card = typeof m.card === "string" ? m.card : s.card;
        s.frame = typeof m.frame === "string" ? m.frame : s.frame;
        s.isDefaultCard = typeof m.isDefaultCard === "boolean" ? m.isDefaultCard : s.isDefaultCard;
        // The LAST frame choice is the one that was shot; its time ends the picking.
        if (!s.times.frame || e.occurredAt > s.times.frame) s.times.frame = e.occurredAt;
        break;
      case "capture_started":
        s.captureStarted = true;
        s.times.captureStarted = earliest(s.times.captureStarted, e.occurredAt);
        break;
      case "capture_completed":
        s.captureCompleted = true;
        s.times.captureCompleted = earliest(s.times.captureCompleted, e.occurredAt);
        break;
      case "photo_selection_completed":
        s.selected = true;
        s.times.selected = earliest(s.times.selected, e.occurredAt);
        s.look = typeof m.look === "string" ? m.look : s.look;
        s.retouch = typeof m.retouch === "string" ? m.retouch : s.retouch;
        break;
      case "upload_queued":
        s.queued = true;
        break;
      case "session_completed":
        s.completed = true;
        if (!s.completedAt || e.occurredAt < s.completedAt) s.completedAt = e.occurredAt;
        break;
      case "session_cancelled":
        s.cancelledPhase = typeof m.phase === "string" ? m.phase : "unknown";
        break;
      case "session_abandoned":
        s.abandonedPhase = typeof m.phase === "string" ? m.phase : "unknown";
        break;
      case "camera_error":
        s.cameraError = true;
        break;
      case "delivery_failed":
        s.deliveryFailed = true;
        break;
      case "upload_refused":
        s.uploadRefused = true;
        break;
    }
  }
  for (const s of map.values()) {
    // A later step proves the earlier ones (an event lost on the way must not make a session
    // look as if it skipped a step).
    if (s.completed || s.photoId) s.selected = true;
    if (s.selected) s.captureCompleted = true;
    if (s.captureCompleted) s.captureStarted = true;
    s.outcome = s.completed
      ? "completed"
      : s.cancelledPhase
        ? "cancelled"
        : s.abandonedPhase
          ? "abandoned"
          : nowMs - Date.parse(s.lastAt) > ANALYTICS_CONFIG.abandonAfterMs
            ? "inferred_abandoned"
            : "active";
  }
  return [...map.values()].filter((s) => s.startedAt !== null);
}

// ── Funnel ────────────────────────────────────────────────────────────────────────────────

export interface FunnelStep {
  id: string;
  label: string;
  sessions: number;
  /** From the previous step; null for the first or when the previous is 0. */
  stepRate: Rate | null;
  /** From the first step. */
  overallRate: Rate;
  /** Median ms from the previous step's reach, where both times are known. */
  evidence: "booth" | "server";
}

export function funnel(sessions: SessionView[], facts: Facts): FunnelStep[] {
  const opened = new Set(
    facts.events.filter((e) => e.type === "photo_page_opened" && e.photoId).map((e) => e.photoId!),
  );
  const served = new Set(
    facts.events.filter((e) => e.type === "image_served" && e.photoId).map((e) => e.photoId!),
  );
  // Active sessions are left out: they have not had the chance to finish.
  const cohort = sessions.filter((s) => s.outcome !== "active");
  const steps: {
    id: string;
    label: string;
    reached: (s: SessionView) => boolean;
    evidence: "booth" | "server";
  }[] = [
    { id: "started", label: "이용 시작", reached: () => true, evidence: "booth" },
    {
      id: "frame",
      label: "틀 확정",
      reached: (s) => s.card !== null || s.captureStarted,
      evidence: "booth",
    },
    {
      id: "capture_started",
      label: "촬영 시작",
      reached: (s) => s.captureStarted,
      evidence: "booth",
    },
    {
      id: "capture_completed",
      label: "촬영 완료",
      reached: (s) => s.captureCompleted,
      evidence: "booth",
    },
    { id: "selected", label: "사진 확정", reached: (s) => s.selected, evidence: "booth" },
    {
      id: "stored",
      label: "사진 저장(서버 확인)",
      reached: (s) => s.photoId !== null,
      evidence: "server",
    },
    { id: "qr", label: "QR 표시", reached: (s) => s.completed, evidence: "booth" },
    {
      id: "page",
      label: "사진 페이지 열람",
      reached: (s) => !!s.photoId && opened.has(s.photoId),
      evidence: "server",
    },
    {
      id: "image",
      label: "사진 파일 응답",
      reached: (s) => !!s.photoId && served.has(s.photoId),
      evidence: "server",
    },
  ];
  // Monotone by construction: a session counts for a step if it reached it or any later step.
  const reachedFrom = (s: SessionView, i: number) => steps.slice(i).some((st) => st.reached(s));
  const counts = steps.map((_, i) => cohort.filter((s) => reachedFrom(s, i)).length);
  return steps.map((st, i) => ({
    id: st.id,
    label: st.label,
    sessions: counts[i]!,
    stepRate: i === 0 ? null : rate(counts[i]!, counts[i - 1]!),
    overallRate: rate(counts[i]!, counts[0]!),
    evidence: st.evidence,
  }));
}

// ── Overview ──────────────────────────────────────────────────────────────────────────────

export interface Kpi {
  id: string;
  label: string;
  kind: "count" | "rate" | "ms";
  /** null = not measurable for this range (the reason is in `note`). */
  value: number | null;
  rate?: Rate;
  dist?: Distribution;
  note?: string;
}

export interface Coverage {
  /** First booth journey event in the range (instrumentation reached a booth). */
  boothEventsFrom: string | null;
  /** First server event in the range. */
  serverEventsFrom: string | null;
  /** Booth photo rows in the range whose session has booth events / all booth photo rows after boothEventsFrom. */
  boothPhotosWithEvents: number;
  boothPhotosSinceCoverage: number;
}

export function coverage(facts: Facts, sessions: SessionView[]): Coverage {
  let boothFrom: string | null = null;
  let serverFrom: string | null = null;
  for (const e of facts.events) {
    if (e.source === "booth" && e.type !== "perf_sample") {
      if (!boothFrom || e.occurredAt < boothFrom) boothFrom = e.occurredAt;
    } else if (e.source === "server") {
      if (!serverFrom || e.occurredAt < serverFrom) serverFrom = e.occurredAt;
    }
  }
  const withEvents = new Set(sessions.map((s) => s.session));
  const since = boothFrom
    ? facts.photos.filter((p) => p.source === "booth" && p.createdAt >= boothFrom!)
    : [];
  return {
    boothEventsFrom: boothFrom,
    serverEventsFrom: serverFrom,
    boothPhotosWithEvents: since.filter((p) => withEvents.has(p.session)).length,
    boothPhotosSinceCoverage: since.length,
  };
}

const APPROVALS = new Set(["approve", "ai_approve", "guest_consent_direct", "unhide"]);
const CONSENT_ANSWERS = new Set(["guest_consent_yes", "guest_consent_no", "guest_consent_direct"]);

function everApproved(facts: Facts): Set<string> {
  const ids = new Set<string>();
  for (const m of facts.moderation)
    if (APPROVALS.has(m.action) && m.toState === "APPROVED") ids.add(m.photoId);
  if (facts.sources.audit !== "ok")
    for (const p of facts.photos)
      if (p.status === "APPROVED" || p.status === "HIDDEN") ids.add(p.id);
  return ids;
}

function confirmedOnWall(facts: Facts): Set<string> | null {
  const ids = new Set<string>();
  for (const e of facts.events)
    if (e.type === "wall_display_confirmed" && e.photoId) ids.add(e.photoId);
  if (facts.exposures) {
    const inRangeIds = new Set(facts.photos.map((p) => p.id));
    for (const x of facts.exposures)
      if (inRangeIds.has(x.photoId) && x.shownCount > 0) ids.add(x.photoId);
  }
  const anyReporter =
    facts.events.some((e) => e.type === "wall_display_confirmed") || !!facts.exposures;
  return anyReporter ? ids : null;
}

export function overview(facts: Facts, sessions: SessionView[]): Kpi[] {
  const steps = funnel(sessions, facts);
  const byId = new Map(steps.map((s) => [s.id, s]));
  const eventsKnown = sessions.length > 0;
  const noEvents =
    facts.sources.events === "disabled"
      ? "계측 꺼짐(ANALYTICS=off)"
      : "이 기간에 부스 계측 기록 없음";
  const booth = facts.photos.filter((p) => p.source === "booth");
  const cov = coverage(facts, sessions);
  const serverFrom = cov.serverEventsFrom;
  const boothAfterServer = serverFrom ? booth.filter((p) => p.createdAt >= serverFrom) : [];
  const opened = new Set(
    facts.events.filter((e) => e.type === "photo_page_opened").map((e) => e.photoId),
  );
  const served = new Set(
    facts.events.filter((e) => e.type === "image_served").map((e) => e.photoId),
  );
  const answered = new Set(
    facts.moderation.filter((m) => CONSENT_ANSWERS.has(m.action)).map((m) => m.photoId),
  );
  const boothAnswered = booth.filter((p) => answered.has(p.id));
  const approved = everApproved(facts);
  const onWall = confirmedOnWall(facts);
  const durations = sessions
    .filter((s) => s.completedAt && s.startedAt)
    .map((s) => Date.parse(s.completedAt!) - Date.parse(s.startedAt!))
    .filter((ms) => ms >= 0 && ms <= MAX_SESSION_MS);
  const errored = sessions.filter(
    (s) => s.cameraError || s.deliveryFailed || s.uploadRefused,
  ).length;
  const nowMs = Date.parse(facts.generatedAt);
  const activeKiosks = facts.kiosks.filter(
    (k) => !k.revoked && k.heartbeatAt && nowMs - Date.parse(k.heartbeatAt) <= ACTIVE_KIOSK_MS,
  ).length;
  const ev = <T>(v: T): T | null => (eventsKnown ? v : null);
  const captureRate = byId.get("capture_started")!.sessions
    ? rate(byId.get("capture_completed")!.sessions, byId.get("capture_started")!.sessions)
    : rate(0, 0);
  const qrRate = rate(byId.get("qr")!.sessions, byId.get("selected")!.sessions);
  const pageRate = rate(
    boothAfterServer.filter((p) => opened.has(p.id)).length,
    boothAfterServer.length,
  );
  const consentRate = rate(boothAnswered.filter((p) => p.wallConsent).length, boothAnswered.length);
  const errorRate = rate(errored, sessions.length);
  const ppl = people(facts);
  return [
    {
      id: "sessions_started",
      label: "시작 세션",
      kind: "count",
      value: ev(sessions.length),
      note: eventsKnown ? undefined : noEvents,
    },
    {
      id: "sessions_completed",
      label: "완료 세션(QR 표시)",
      kind: "count",
      value: ev(sessions.filter((s) => s.completed).length),
      note: eventsKnown ? undefined : noEvents,
    },
    {
      id: "capture_completion_rate",
      label: "촬영 완료율",
      kind: "rate",
      value: ev(captureRate.value),
      rate: captureRate,
      note: eventsKnown ? undefined : noEvents,
    },
    {
      id: "photos_stored",
      label: "완성 사진 수",
      kind: "count",
      value: facts.sources.photos === "failed" ? null : facts.photos.length,
      note:
        facts.sources.photos === "failed"
          ? "사진 기록을 읽지 못함"
          : `부스 ${booth.length} · 휴대폰 ${facts.photos.length - booth.length}`,
    },
    {
      id: "people_total",
      label: "촬영 인원(추정)",
      kind: "count",
      value: ppl.total,
      note: !ppl.known
        ? "계측 기록을 읽지 못함"
        : ppl.total === null
          ? facts.photos.length
            ? "아직 분석한 사진 없음(서버가 차례로 분석 중)"
            : undefined
          : `사진 ${ppl.countedPhotos}/${ppl.photos}장 분석 · 같은 사람이 두 번 찍으면 2명`,
    },
    {
      id: "qr_success_rate",
      label: "QR 발급 성공률",
      kind: "rate",
      value: ev(qrRate.value),
      rate: qrRate,
      note: eventsKnown ? undefined : noEvents,
    },
    {
      id: "page_open_rate",
      label: "QR 사진 페이지 열람률",
      kind: "rate",
      value: pageRate.value,
      rate: pageRate,
      note: serverFrom ? undefined : "서버 계측 기록 없음",
    },
    {
      id: "image_served_photos",
      label: "사진 파일 응답 완료 사진",
      kind: "count",
      value: serverFrom ? facts.photos.filter((p) => served.has(p.id)).length : null,
      note: serverFrom ? "기기에 저장됐는지는 알 수 없음" : "서버 계측 기록 없음",
    },
    {
      id: "wall_consent_rate",
      label: "미디어월 게시 동의율",
      kind: "rate",
      value: consentRate.value,
      rate: consentRate,
      note: facts.sources.audit === "failed" ? "감사 기록을 읽지 못함" : undefined,
    },
    {
      id: "wall_approved",
      label: "미디어월 승인 사진",
      kind: "count",
      value: approved.size,
      note: facts.sources.audit === "ok" ? undefined : "감사 기록 대신 현재 상태 기준",
    },
    {
      id: "wall_confirmed",
      label: "송출 확인 사진",
      kind: "count",
      value: onWall ? onWall.size : null,
      note: onWall
        ? "등록 화면의 보고만. 공개 주소 화면(현장 LED)은 보고하지 않음"
        : "보고하는 미디어월 화면 없음(측정 불가)",
    },
    {
      id: "session_error_rate",
      label: "세션 오류율",
      kind: "rate",
      value: ev(errorRate.value),
      rate: errorRate,
      note: eventsKnown ? undefined : noEvents,
    },
    {
      id: "session_duration",
      label: "이용 시간",
      kind: "ms",
      value: durations.length ? distribution(durations).median : null,
      dist: distribution(durations),
      note: durations.length ? undefined : noEvents,
    },
    {
      id: "kiosks_active",
      label: "운영 중 키오스크(지금)",
      kind: "count",
      value: facts.sources.kiosks === "failed" ? null : activeKiosks,
    },
  ];
}

// ── Usage ─────────────────────────────────────────────────────────────────────────────────

export interface DayRow {
  day: string;
  photos: number;
  boothPhotos: number;
  mobilePhotos: number;
  sessions: number | null;
  cumulativePhotos: number;
  /** Trailing 3-day mean of photos. */
  photosMa3: number;
}

export function usage(facts: Facts, sessions: SessionView[]) {
  const range: Range = { from: new Date(facts.range.from), to: new Date(facts.range.to) };
  const days = daysIn(range);
  const firstEventDay = sessions.length
    ? kstDay(
        sessions.reduce((a, s) => (s.startedAt! < a ? s.startedAt! : a), sessions[0]!.startedAt!),
      )
    : null;
  let cum = 0;
  const rows: DayRow[] = days.map((day) => {
    const ps = facts.photos.filter((p) => kstDay(p.createdAt) === day);
    cum += ps.length;
    return {
      day,
      photos: ps.length,
      boothPhotos: ps.filter((p) => p.source === "booth").length,
      mobilePhotos: ps.filter((p) => p.source === "mobile").length,
      sessions:
        firstEventDay && day >= firstEventDay
          ? sessions.filter((s) => kstDay(s.startedAt!) === day).length
          : null,
      cumulativePhotos: cum,
      photosMa3: 0,
    };
  });
  rows.forEach((r, i) => {
    const w = rows.slice(Math.max(0, i - 2), i + 1);
    r.photosMa3 = w.reduce((a, x) => a + x.photos, 0) / w.length;
  });
  // weekday (0=Sun) × hour heat map of stored photos (the longest-running measurement).
  const heat: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
  const byHour = Array(24).fill(0) as number[];
  for (const p of facts.photos) {
    heat[kstWeekday(p.createdAt)]![kstHour(p.createdAt)]!++;
    byHour[kstHour(p.createdAt)]!++;
  }
  // Busiest 15-minute window: photos stored per quarter hour.
  const quarters = new Map<string, number>();
  for (const p of facts.photos) {
    const t = Math.floor(Date.parse(p.createdAt) / 900_000) * 900_000;
    const k = new Date(t).toISOString();
    quarters.set(k, (quarters.get(k) ?? 0) + 1);
  }
  const peak =
    [...quarters.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? null;
  const byKiosk = new Map<string, { photos: number; sessions: number }>();
  for (const p of facts.photos) {
    const k = p.kioskId ?? (p.source === "mobile" ? "mobile" : "none");
    const row = byKiosk.get(k) ?? { photos: 0, sessions: 0 };
    row.photos++;
    byKiosk.set(k, row);
  }
  for (const s of sessions) {
    const k = s.kioskId ?? "none";
    const row = byKiosk.get(k) ?? { photos: 0, sessions: 0 };
    row.sessions++;
    byKiosk.set(k, row);
  }
  const outcomes: Record<SessionOutcome, number> = {
    completed: 0,
    cancelled: 0,
    abandoned: 0,
    inferred_abandoned: 0,
    active: 0,
  };
  for (const s of sessions) outcomes[s.outcome]++;
  const cancelPhases = new Map<string, number>();
  for (const s of sessions) {
    const ph = s.cancelledPhase ?? s.abandonedPhase;
    if (ph && !s.completed) cancelPhases.set(ph, (cancelPhases.get(ph) ?? 0) + 1);
  }
  const durations = sessions
    .filter((s) => s.completedAt)
    .map((s) => Date.parse(s.completedAt!) - Date.parse(s.startedAt!))
    .filter((ms) => ms >= 0 && ms <= MAX_SESSION_MS);
  return {
    days: rows,
    heat,
    byHour,
    peakQuarter: peak ? { startsAt: peak[0], photos: peak[1] } : null,
    byKiosk: [...byKiosk.entries()].map(([kioskId, v]) => ({
      kioskId,
      label:
        facts.kiosks.find((k) => k.id === kioskId)?.label ??
        (kioskId === "mobile"
          ? "휴대폰 업로드"
          : kioskId === "none"
            ? "키오스크 없음"
            : kioskId.slice(0, 8)),
      ...v,
    })),
    outcomes,
    cancelPhases: [...cancelPhases.entries()].sort((a, b) => b[1] - a[1]),
    duration: distribution(durations),
    durationHistogram: histogram(durations, 60_000, 15),
  };
}

/** Counts per bucket of `width` (the last bucket takes everything above). */
export function histogram(values: number[], width: number, buckets: number) {
  const out = Array(buckets).fill(0) as number[];
  for (const v of values) out[Math.min(buckets - 1, Math.max(0, Math.floor(v / width)))]!++;
  return out.map((n, i) => ({
    from: i * width,
    to: i === buckets - 1 ? null : (i + 1) * width,
    n,
  }));
}

// ── Creative ──────────────────────────────────────────────────────────────────────────────

export function creative(
  facts: Facts,
  sessions: SessionView[],
  offeredCards: readonly string[],
  defaultCard: string,
) {
  const booth = facts.photos.filter((p) => p.source === "booth");
  const exposed = sessions.length; // every session that reached the picker saw every offered card
  const cards = new Set<string>([...offeredCards, ...booth.map((p) => p.card ?? "unknown")]);
  const cardRows = [...cards].map((card) => {
    const photos = booth.filter((p) => (p.card ?? "unknown") === card);
    const chosen = sessions.filter((s) => s.card === card);
    const consented = photos.filter((p) => p.wallConsent).length;
    return {
      card,
      offered: offeredCards.includes(card),
      isDefault: card === defaultCard,
      photos: photos.length,
      photoShare: rate(photos.length, booth.length),
      /** Sessions that confirmed it ÷ sessions that saw the picker (event era only). */
      selections: chosen.length,
      selectionRate: rate(chosen.length, exposed),
      consentRate: rate(consented, photos.length),
      completionRate: rate(chosen.filter((s) => s.completed).length, chosen.length),
    };
  });
  cardRows.sort((a, b) => b.photos - a.photos || a.card.localeCompare(b.card));
  const frames = new Map<string, number>();
  for (const p of booth) frames.set(p.frameId, (frames.get(p.frameId) ?? 0) + 1);
  const count = (pick: (s: SessionView) => string | null) => {
    const m = new Map<string, number>();
    for (const s of sessions) {
      const k = pick(s);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  // Card × look among sessions that chose both (event era).
  const matrix = new Map<string, Map<string, number>>();
  for (const s of sessions) {
    if (!s.card || !s.look) continue;
    const row = matrix.get(s.card) ?? new Map<string, number>();
    row.set(s.look, (row.get(s.look) ?? 0) + 1);
    matrix.set(s.card, row);
  }
  return {
    exposedSessions: exposed,
    cards: cardRows,
    frames: [...frames.entries()].sort((a, b) => b[1] - a[1]),
    looks: count((s) => (s.selected ? s.look : null)),
    retouch: count((s) => (s.selected ? s.retouch : null)),
    langs: count((s) => s.lang),
    defaultCardShare: rate(
      sessions.filter((s) => s.isDefaultCard === true).length,
      sessions.filter((s) => s.isDefaultCard !== null).length,
    ),
    cardLook: [...matrix.entries()].map(([card, row]) => ({
      card,
      looks: Object.fromEntries(row),
    })),
  };
}

// ── Media wall ────────────────────────────────────────────────────────────────────────────

export function wall(facts: Facts) {
  const byPhoto = new Map<string, typeof facts.moderation>();
  for (const m of facts.moderation) {
    const list = byPhoto.get(m.photoId) ?? [];
    list.push(m);
    byPhoto.set(m.photoId, list);
  }
  const consented = facts.photos.filter(
    (p) =>
      p.wallConsent ||
      byPhoto
        .get(p.id)
        ?.some(
          (m) =>
            m.action === "guest_consent_yes" ||
            m.action === "guest_consent_direct" ||
            m.action === "mobile_upload_consent",
        ),
  );
  const approved = everApproved(facts);
  const actions = (a: string) => facts.moderation.filter((m) => m.action === a).length;
  const waits: number[] = [];
  const toFirstShow: number[] = [];
  const firstShown = new Map<string, string>();
  for (const e of facts.events)
    if (
      e.type === "wall_display_confirmed" &&
      e.photoId &&
      (!firstShown.has(e.photoId) || e.occurredAt < firstShown.get(e.photoId)!)
    )
      firstShown.set(e.photoId, e.occurredAt);
  if (facts.exposures)
    for (const x of facts.exposures)
      if (!firstShown.has(x.photoId)) firstShown.set(x.photoId, x.firstShownAt);
  for (const [photoId, list] of byPhoto) {
    list.sort((a, b) => a.at.localeCompare(b.at));
    const consent = list.find(
      (m) => m.action === "guest_consent_yes" || m.action === "mobile_upload_consent",
    );
    const decision = list.find(
      (m) =>
        ["approve", "reject", "ai_approve", "delete"].includes(m.action) &&
        (!consent || m.at >= consent.at),
    );
    if (consent && decision) waits.push(Date.parse(decision.at) - Date.parse(consent.at));
    const appr = list.find((m) => APPROVALS.has(m.action) && m.toState === "APPROVED");
    const shown = firstShown.get(photoId);
    if (appr && shown && shown >= appr.at)
      toFirstShow.push(Date.parse(shown) - Date.parse(appr.at));
  }
  const ai = facts.photos.filter((p) => p.ai);
  const aiDone = ai.filter((p) => p.ai!.status !== "QUEUED" && p.ai!.status !== "NONE");
  const aiLatency = ai
    .map((p) => p.ai!.latencyMs)
    .filter((v): v is number => typeof v === "number" && v >= 0);
  const confirms = new Map<string, number>();
  for (const e of facts.events)
    if (e.type === "wall_display_confirmed" && e.photoId)
      confirms.set(e.photoId, (confirms.get(e.photoId) ?? 0) + 1);
  const pendingNow = facts.photos.filter((p) => p.status === "PENDING").length;
  const onWall = confirmedOnWall(facts);
  const counts = [...confirms.values()];
  return {
    consented: consented.length,
    publicConsent: facts.photos.filter((p) => p.wallPublic).length,
    approved: approved.size,
    approvedByAi: new Set(
      facts.moderation.filter((m) => m.action === "ai_approve").map((m) => m.photoId),
    ).size,
    approvedByStaff: new Set(
      facts.moderation.filter((m) => m.action === "approve").map((m) => m.photoId),
    ).size,
    approvedDirect: new Set(
      facts.moderation.filter((m) => m.action === "guest_consent_direct").map((m) => m.photoId),
    ).size,
    rejected: actions("reject"),
    hidden: actions("hide"),
    deleted: actions("delete"),
    showNow: actions("wall_show_now"),
    pendingNow,
    statusNow: Object.fromEntries(
      ["NONE", "PENDING", "APPROVED", "REJECTED", "HIDDEN", "DELETED"].map((s) => [
        s,
        facts.photos.filter((p) => p.status === s).length,
      ]),
    ),
    ai: {
      sent: ai.length,
      byStatus: Object.fromEntries(
        ["QUEUED", "SAFE", "UNSAFE", "UNCERTAIN", "FAILED", "SKIPPED"].map((s) => [
          s,
          ai.filter((p) => p.ai!.status === s).length,
        ]),
      ),
      failureRate: rate(ai.filter((p) => p.ai!.status === "FAILED").length, aiDone.length),
      latency: distribution(aiLatency),
    },
    reviewWait: distribution(waits),
    approvalToFirstShow: distribution(toFirstShow),
    confirmedPhotos: onWall ? onWall.size : null,
    confirmationsPerPhoto: distribution(counts),
    /** Share of confirmations taken by the most-shown 10 % of photos: a skew screen. */
    topDecileShare: counts.length >= 10 ? topShare(counts, 0.1) : null,
  };
}

function topShare(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => b - a);
  const k = Math.max(1, Math.round(sorted.length * fraction));
  const total = sorted.reduce((a, b) => a + b, 0);
  return total ? sorted.slice(0, k).reduce((a, b) => a + b, 0) / total : 0;
}

// ── Delivery ──────────────────────────────────────────────────────────────────────────────

export function delivery(facts: Facts, sessions: SessionView[]) {
  const count = (type: string, pred: (e: AnalyticsEvent) => boolean = () => true) =>
    facts.events.filter((e) => e.type === type && pred(e)).length;
  const unique = (type: string, pred: (e: AnalyticsEvent) => boolean = () => true) =>
    new Set(
      facts.events.filter((e) => e.type === type && pred(e) && e.photoId).map((e) => e.photoId),
    ).size;
  const refused = (reason: string) => count("upload_refused", (e) => e.meta.reason === reason);
  const perf = (code: string) =>
    distribution(
      facts.events
        .filter((e) => e.type === "perf_sample" && e.meta.code === code)
        .map((e) => Number(e.meta.ms)),
    );
  return {
    stored: facts.photos.length,
    storedBooth: facts.photos.filter((p) => p.source === "booth").length,
    hashedShare: rate(facts.photos.filter((p) => p.hashed).length, facts.photos.length),
    queuedSessions: sessions.filter((s) => s.queued).length,
    deliveryFailedSessions: sessions.filter((s) => s.deliveryFailed).length,
    qrShown: sessions.filter((s) => s.completed).length,
    pageOpens: count("photo_page_opened"),
    pageOpenPhotos: unique("photo_page_opened"),
    imageServed: count("image_served"),
    imageServedPhotos: unique("image_served"),
    downloadServed: count("image_served", (e) => e.meta.mode === "download"),
    downloadServedPhotos: unique("image_served", (e) => e.meta.mode === "download"),
    unavailableLinks: count("guest_link_unavailable"),
    refused: {
      session_mismatch: refused("session_mismatch"),
      session_closed: refused("session_closed"),
      storage_failed: refused("storage_failed"),
    },
    integrityErrors: count("integrity_error"),
    qrReissued: facts.moderation.filter((m) => m.action === "rotate_token").length,
    /** QR shown on a booth whose session never got a photo row: must be 0. */
    qrWithoutPhoto: sessions.filter((s) => s.completed && !s.photoId).length,
    uploadMs: perf("upload"),
    qrMs: perf("qr"),
    finishMs: perf("finish"),
  };
}

// ── System ────────────────────────────────────────────────────────────────────────────────

/** Minutes of the organiser's opening hours inside [from, min(to, now)). */
export function operatingMinutes(range: Range, nowMs: number): Set<number> {
  const out = new Set<number>();
  const op = ANALYTICS_CONFIG.operating;
  const [sh, sm] = op.start.split(":").map(Number) as [number, number];
  const [eh, em] = op.end.split(":").map(Number) as [number, number];
  const end = Math.min(range.to.getTime(), nowMs);
  for (const day of daysIn(range)) {
    const start = kstDayStart(day).getTime();
    if (op.closedWeekdays.includes(kstWeekday(start))) continue;
    for (let t = start + (sh * 60 + sm) * 60_000; t < start + (eh * 60 + em) * 60_000; t += 60_000)
      if (t >= range.from.getTime() && t < end) out.add(t / 60_000);
  }
  return out;
}

export function system(facts: Facts) {
  const nowMs = Date.parse(facts.generatedAt);
  const range: Range = { from: new Date(facts.range.from), to: new Date(facts.range.to) };
  const op = operatingMinutes(range, nowMs);
  const beats = new Map<string, Set<number>>();
  const maxQueue = new Map<string, number>();
  for (const e of facts.events) {
    if (e.type !== "kiosk_heartbeat" || !e.kioskId) continue;
    const set = beats.get(e.kioskId) ?? new Set<number>();
    set.add(Math.floor(Date.parse(e.occurredAt) / 60_000));
    beats.set(e.kioskId, set);
    maxQueue.set(e.kioskId, Math.max(maxQueue.get(e.kioskId) ?? 0, Number(e.meta.queueDepth ?? 0)));
  }
  const uptime = [...beats.entries()].map(([kioskId, mins]) => {
    let up = 0;
    for (const m of op) if (mins.has(m)) up++;
    return {
      kioskId,
      label: facts.kiosks.find((k) => k.id === kioskId)?.label ?? kioskId.slice(0, 8),
      minutesWithBeat: mins.size,
      operatingMinutes: op.size,
      uptime: rate(up, op.size),
      maxQueueDepth: maxQueue.get(kioskId) ?? 0,
    };
  });
  const codes = new Map<string, { legacy: number[]; modern: number[] }>();
  for (const e of facts.events) {
    if (e.type !== "perf_sample" || typeof e.meta.code !== "string") continue;
    const c = codes.get(e.meta.code) ?? { legacy: [], modern: [] };
    (e.meta.profile === "legacy" ? c.legacy : c.modern).push(Number(e.meta.ms));
    codes.set(e.meta.code, c);
  }
  const cameraErrors = new Map<string, number>();
  for (const e of facts.events)
    if (e.type === "camera_error")
      cameraErrors.set(
        String(e.meta.kind ?? "unknown"),
        (cameraErrors.get(String(e.meta.kind ?? "unknown")) ?? 0) + 1,
      );
  return {
    uptime,
    perf: [...codes.entries()].map(([code, v]) => ({
      code,
      legacy: distribution(v.legacy),
      modern: distribution(v.modern),
    })),
    cameraErrors: [...cameraErrors.entries()],
    kiosksNow: facts.kiosks.map((k) => ({
      ...k,
      online: !k.revoked && !!k.heartbeatAt && nowMs - Date.parse(k.heartbeatAt) <= ACTIVE_KIOSK_MS,
    })),
  };
}

// ── Support ───────────────────────────────────────────────────────────────────────────────

export function support(facts: Facts) {
  const t = facts.threads;
  const handed = t.filter((x) => x.handoffAt);
  const firstResponse = handed
    .filter((x) => x.firstStaffAt)
    .map((x) => Date.parse(x.firstStaffAt!) - Date.parse(x.handoffAt!))
    .filter((ms) => ms >= 0);
  const resolution = t
    .filter((x) => x.closedAt)
    .map((x) => Date.parse(x.closedAt!) - Date.parse(x.createdAt))
    .filter((ms) => ms >= 0);
  const by = (pick: (x: (typeof t)[number]) => string | null) => {
    const m = new Map<string, number>();
    for (const x of t) {
      const k = pick(x);
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const byHour = Array(24).fill(0) as number[];
  for (const x of t) byHour[kstHour(x.createdAt)]!++;
  return {
    total: t.length,
    byStatus: by((x) => x.status),
    byReason: by((x) => x.reason),
    handoffRate: rate(handed.length, t.length),
    resolvedRate: rate(t.filter((x) => x.status === "closed").length, t.length),
    unresolved: t.filter((x) => x.status !== "closed").length,
    deletionRequests: t.filter((x) => x.deletionRequested).length,
    firstResponse: distribution(firstResponse),
    unanswered: handed.filter((x) => !x.firstStaffAt).length,
    resolution: distribution(resolution),
    byHour,
  };
}

// ── Data quality ──────────────────────────────────────────────────────────────────────────

export function quality(facts: Facts, sessions: SessionView[]) {
  const e = facts.events;
  const late = e.filter(isLate).length;
  const skews = e.filter((x) => x.skewMs !== null).map((x) => Math.abs(x.skewMs!));
  const versions = new Map<number, number>();
  for (const x of e) versions.set(x.v, (versions.get(x.v) ?? 0) + 1);
  // Order: within one booth page, a higher seq must not have an earlier time.
  let outOfOrder = 0;
  const lastByKiosk = new Map<string, { seq: number; at: string }>();
  for (const x of [...e]
    .filter((x) => x.seq !== null)
    .sort(
      (a, b) =>
        (a.kioskId ?? "").localeCompare(b.kioskId ?? "") ||
        a.receivedAt.localeCompare(b.receivedAt) ||
        a.seq! - b.seq!,
    )) {
    const prev = lastByKiosk.get(x.kioskId ?? "");
    if (prev && x.seq! > prev.seq && x.occurredAt < prev.at) outOfOrder++;
    lastByKiosk.set(x.kioskId ?? "", { seq: x.seq!, at: x.occurredAt });
  }
  const cov = coverage(facts, sessions);
  // Reconciliation: booth photo rows (source of truth) against sessions the booth reported.
  const reported = new Set(sessions.filter((s) => s.selected).map((s) => s.session));
  const boothSince = cov.boothEventsFrom
    ? facts.photos.filter((p) => p.source === "booth" && p.createdAt >= cov.boothEventsFrom!)
    : [];
  const photoSessions = new Set(boothSince.map((p) => p.session));
  const types = new Map<string, number>();
  for (const x of e) types.set(x.type, (types.get(x.type) ?? 0) + 1);
  return {
    sources: facts.sources,
    store: facts.store,
    storeName: facts.storeName,
    enabled: facts.analyticsEnabled,
    events: e.length,
    byType: [...types.entries()].sort((a, b) => b[1] - a[1]),
    late,
    lateRate: rate(late, e.length),
    outOfOrder,
    skew: distribution(skews),
    versions: [...versions.entries()],
    coverage: cov,
    reconciliation: {
      boothPhotos: boothSince.length,
      photosWithSession: boothSince.filter((p) => reported.has(p.session)).length,
      /** Stored photos the booth never reported (events lost, or a booth on an old build). */
      photosWithoutSession: boothSince.filter((p) => !reported.has(p.session)).length,
      /** Sessions the booth says it finished whose photo row does not exist: should be 0. */
      sessionsWithoutPhoto: sessions.filter(
        (s) => s.completed && !photoSessions.has(s.session) && !s.photoId,
      ).length,
    },
  };
}

// ── Anomalies ─────────────────────────────────────────────────────────────────────────────

export interface Anomaly {
  severity: "critical" | "warning";
  code: string;
  message: string;
  at: string | null;
}

/**
 * Integrity problems are raised at the FIRST occurrence (no sample size). Statistical warnings
 * need a minimum sample and compare against the rest of the range.
 */
export function anomalies(facts: Facts, sessions: SessionView[]): Anomaly[] {
  const out: Anomaly[] = [];
  const first = (type: string, pred: (e: AnalyticsEvent) => boolean = () => true) =>
    facts.events
      .filter((e) => e.type === type && pred(e))
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const integrity = first("integrity_error");
  if (integrity.length)
    out.push({
      severity: "critical",
      code: "guest_image_mismatch",
      message: `저장본이 행의 해시와 다른 사진 응답 차단 ${integrity.length}건. 손님에게는 보내지 않았음. 즉시 확인 필요.`,
      at: integrity[0]!.occurredAt,
    });
  const mismatch = first("upload_refused", (e) => e.meta.reason === "session_mismatch");
  if (mismatch.length)
    out.push({
      severity: "critical",
      code: "upload_session_mismatch",
      message: `한 세션에 다른 사진이 올라온 업로드 거절 ${mismatch.length}건.`,
      at: mismatch[0]!.occurredAt,
    });
  const qrNoPhoto = sessions.filter((s) => s.completed && !s.photoId);
  if (qrNoPhoto.length && facts.sources.photos === "ok")
    out.push({
      severity: "critical",
      code: "qr_without_photo",
      message: `QR이 표시됐는데 서버에 그 세션의 사진 행이 없는 세션 ${qrNoPhoto.length}건(허브-클라우드 구성에서는 사진 행이 허브에 있을 수 있음).`,
      at: null,
    });
  const storage = first("upload_refused", (e) => e.meta.reason === "storage_failed");
  if (storage.length >= 3)
    out.push({
      severity: "warning",
      code: "storage_failures",
      message: `저장 실패로 거절된 업로드 ${storage.length}건.`,
      at: storage[0]!.occurredAt,
    });
  // Camera errors: an hour with ≥ 3 errors and more than 3× the range's hourly mean.
  const hours = new Map<string, number>();
  for (const e of first("camera_error")) {
    const h = e.occurredAt.slice(0, 13);
    hours.set(h, (hours.get(h) ?? 0) + 1);
  }
  if (hours.size) {
    const meanPerHour =
      [...hours.values()].reduce((a, b) => a + b, 0) /
      Math.max(
        1,
        daysIn({ from: new Date(facts.range.from), to: new Date(facts.range.to) }).length * 3,
      );
    for (const [h, n] of hours)
      if (n >= 3 && n > 3 * meanPerHour)
        out.push({
          severity: "warning",
          code: "camera_error_spike",
          message: `${kstDay(h + ":00:00Z")} ${kstHour(h + ":00:00Z")}시 카메라 오류 ${n}건(평소 시간당 ${meanPerHour.toFixed(1)}건).`,
          at: h + ":00:00.000Z",
        });
  }
  // Kiosks silent now while their photos came in the last hour.
  const nowMs = Date.parse(facts.generatedAt);
  for (const k of facts.kiosks) {
    if (k.revoked || !k.heartbeatAt) continue;
    const silentMs = nowMs - Date.parse(k.heartbeatAt);
    const recent = facts.photos.some(
      (p) => p.kioskId === k.id && nowMs - Date.parse(p.createdAt) < 3_600_000,
    );
    if (silentMs > 5 * 60_000 && recent)
      out.push({
        severity: "warning",
        code: "kiosk_silent",
        message: `「${k.label}」가 ${Math.round(silentMs / 60_000)}분째 신호가 없음(1시간 안에 사진이 있었음).`,
        at: k.heartbeatAt,
      });
  }
  // Analytics itself: booth events stopped while photos keep arriving.
  const lastBooth = facts.events
    .filter((e) => e.source === "booth")
    .reduce<string | null>((a, e) => (!a || e.receivedAt > a ? e.receivedAt : a), null);
  const photosSince = lastBooth
    ? facts.photos.filter((p) => p.source === "booth" && p.createdAt > lastBooth).length
    : 0;
  if (lastBooth && photosSince >= 5)
    out.push({
      severity: "warning",
      code: "analytics_stalled",
      message: `부스 이벤트가 ${lastBooth.slice(11, 16)}Z 이후 끊겼는데 사진은 ${photosSince}장 더 들어옴.`,
      at: lastBooth,
    });
  return out;
}

// ── Whole report ──────────────────────────────────────────────────────────────────────────

export function inFacts(at: string, facts: Facts) {
  return inRange(at, { from: new Date(facts.range.from), to: new Date(facts.range.to) });
}

export type PhotoFactList = PhotoFact[];

// ── 촬영 인원 (D150) ─────────────────────────────────────────────────────────────────────────

/** Buckets of the people-per-photo histogram; the last takes everything above. */
export const PEOPLE_BUCKETS = [0, 1, 2, 3, 4, 5, 6] as const;

export interface PeopleDay {
  day: string;
  photos: number;
  countedPhotos: number;
  /** null while no photo of that day has a count. */
  people: number | null;
}

/**
 * The people the server counted in the stored photos (photo_people_counted, one per photo, at
 * the photo's own time). A total of appearances, not of visitors: someone who took two photos
 * counts twice, and the count is a face detector's (backs, masks and covered faces are missed).
 * Photos without a count (not looked at yet, or not readable) are reported as such, never as 0.
 */
export function people(facts: Facts) {
  const byPhoto = new Map<string, number>();
  let lastCountedAt: string | null = null;
  for (const e of facts.events) {
    if (e.type !== "photo_people_counted" || !e.photoId) continue;
    const n = e.meta.people;
    if (typeof n === "number" && Number.isInteger(n) && n >= 0) byPhoto.set(e.photoId, n);
    if (!lastCountedAt || e.receivedAt > lastCountedAt) lastCountedAt = e.receivedAt;
  }
  const photoIds = new Set(facts.photos.map((p) => p.id));
  // A photo deleted before it was counted can never be counted (its image is gone): it is left
  // out of the share and reported on its own, so the share can reach 100 %.
  const lost = facts.photos.filter(
    (p) => (p.status === "DELETED" || p.unavailableForCount) && !byPhoto.has(p.id),
  );
  const lostIds = new Set(lost.map((p) => p.id));
  const countable = facts.photos.filter((p) => !lostIds.has(p.id));
  const counted = facts.photos.filter((p) => byPhoto.has(p.id));
  const sum = (ps: PhotoFact[]) => ps.reduce((a, p) => a + byPhoto.get(p.id)!, 0);
  const booth = counted.filter((p) => p.source === "booth");
  const mobile = counted.filter((p) => p.source === "mobile");
  // A count whose photo row is no longer listed (a row from another range never lands here: the
  // event has the photo's own time) still happened.
  const orphans = [...byPhoto.entries()].filter(([id]) => !photoIds.has(id));
  const total = sum(counted) + orphans.reduce((a, [, n]) => a + n, 0);
  const countedN = counted.length + orphans.length;
  const values = [...counted.map((p) => byPhoto.get(p.id)!), ...orphans.map(([, n]) => n)];
  const histogram = PEOPLE_BUCKETS.map((b, i) => ({
    people: b,
    orMore: i === PEOPLE_BUCKETS.length - 1,
    photos: values.filter((v) => (i === PEOPLE_BUCKETS.length - 1 ? v >= b : v === b)).length,
  }));
  const range: Range = { from: new Date(facts.range.from), to: new Date(facts.range.to) };
  const days: PeopleDay[] = daysIn(range).map((day) => {
    const ps = countable.filter((p) => kstDay(p.createdAt) === day);
    const c = ps.filter((p) => byPhoto.has(p.id));
    return { day, photos: ps.length, countedPhotos: c.length, people: c.length ? sum(c) : null };
  });
  // Waiting for a count: the counter looks back `lookbackDays`; older photos are never looked at.
  const oldest = Date.parse(facts.generatedAt) - PEOPLE_CONFIG.sweep.lookbackDays * 86_400_000;
  const uncounted = countable.filter((p) => !byPhoto.has(p.id));
  const tooOld = uncounted.filter((p) => Date.parse(p.createdAt) < oldest);
  const pending = uncounted.filter((p) => Date.parse(p.createdAt) >= oldest);
  const oldestPendingAt = pending.reduce<string | null>(
    (a, p) => (a === null || p.createdAt < a ? p.createdAt : a),
    null,
  );
  const known = facts.sources.events === "ok" && facts.sources.photos === "ok";
  return {
    /** False when the complete inputs could not be read: every figure below is then unknown. */
    known,
    /** When the server last stored a count for a photo of this range (its clock). */
    lastCountedAt,
    /** Photos the counter will still look at. */
    pending: pending.length,
    /** The photo time of the oldest of them. */
    oldestPendingAt,
    /** Older than the counter's look-back: never counted. */
    tooOld: tooOld.length,
    total: known && countedN ? total : null,
    booth: known && booth.length ? sum(booth) : null,
    mobile: known && mobile.length ? sum(mobile) : null,
    countedPhotos: countedN,
    /** Photos that are counted or can still be: every photo but `lostPhotos`. */
    photos: countable.length,
    /** Deleted before they were counted: never counted, not in `photos` or `coverage`. */
    lostPhotos: lost.length,
    coverage: rate(counted.length, countable.length),
    perPhoto: known && countedN ? total / countedN : null,
    zeroPhotos: values.filter((v) => v === 0).length,
    histogram,
    days,
  };
}
