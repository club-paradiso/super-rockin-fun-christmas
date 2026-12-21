import { lastSlot, nextSlot, scheduleLabel, slotLabel } from "./schedule";
import type { PeopleProcessStatus, SkipReason } from "./service";

/**
 * 「촬영 인원」 at a glance for /admin/analytics (D150): is the counting keeping up? Pure; built
 * from what the analytics report already holds (stored counts, photos waiting) plus what this
 * server process saw (model load, skipped photos). Never claims more than those say.
 */

export type PeopleStatusLevel =
  "ok" | "working" | "waiting" | "stuck" | "off" | "empty" | "unknown";

export interface PeopleStatusInput {
  enabled: boolean;
  known: boolean;
  photos: number;
  pending: number;
  oldestPendingAt: string | null;
  lastCountedAt: string | null;
  now: string;
  process: PeopleProcessStatus | null;
}

export interface PeopleStatus {
  level: PeopleStatusLevel;
  headline: string;
  /** Plain lines under the headline: what to look at, what to do. */
  lines: string[];
}

export const SKIP_LABEL: Record<SkipReason, string> = {
  no_image: "이미지가 없음",
  integrity: "저장된 사진이 기록과 다름",
  frame: "틀을 알 수 없음",
  no_shot: "컷이 없음",
  error: "분석 오류",
  timeout: "시간 초과",
};

const MODEL_LABEL: Record<string, string> = {
  model_missing: "모델 파일이 서버에 없음",
  model_hash: "모델 파일이 바뀜(SHA-256 불일치)",
  model_load: "모델을 불러오지 못함",
};

/** A count stored this recently means a run is going on now. */
export const RUNNING_WITHIN_MS = 10 * 60_000;
/**
 * A scheduled run starts within this long of its time (Vercel Hobby: somewhere in that hour)
 * and drains in a few minutes more. Past it, photos from before the slot with no count stored
 * since then mean the scheduled run did not happen.
 */
export const SLOT_GRACE_MS = 90 * 60_000;

function ago(fromIso: string, nowIso: string): string {
  const min = Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(fromIso)) / 60_000));
  if (min < 1) return "방금";
  if (min < 60) return `${min}분 전`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h}시간 전`;
  return `${Math.floor(h / 24)}일 전`;
}

export function peopleStatus(i: PeopleStatusInput): PeopleStatus {
  const last = i.lastCountedAt ? `마지막 분석: ${ago(i.lastCountedAt, i.now)}` : null;
  const proc: string[] = [];
  if (i.process?.modelError)
    proc.push(
      `이 서버: ${MODEL_LABEL[i.process.modelError] ?? i.process.modelError} (${i.process.modelError})`,
    );
  const skipped = Object.entries(i.process?.skipped ?? {}).filter(([, n]) => (n ?? 0) > 0);
  if (skipped.length)
    proc.push(
      `이 서버에서 못 센 사진: ${skipped
        .map(([r, n]) => `${SKIP_LABEL[r as SkipReason] ?? r} ${n}장`)
        .join(", ")} (1시간 뒤 다시 시도)`,
    );

  if (!i.enabled)
    return {
      level: "off",
      headline: "꺼져 있어요",
      lines: ["서버 설정 PEOPLE_COUNT=off 또는 ANALYTICS=off 상태라 사진을 분석하지 않아요."],
    };
  if (!i.known)
    return {
      level: "unknown",
      headline: "확인할 수 없어요",
      lines: ["계측 기록을 읽지 못했어요. 잠시 뒤 새로고침해 보세요."],
    };
  if (i.photos === 0)
    return {
      level: "empty",
      headline: "이 기간에는 사진이 없어요",
      lines: [`사진은 매일 ${scheduleLabel()}에 자동으로 분석돼요.`],
    };
  if (i.pending === 0)
    return {
      level: "ok",
      headline: "정상 · 모든 사진 분석 완료",
      lines: [last, ...proc].filter((l): l is string => !!l),
    };
  const now = Date.parse(i.now);
  const next = `다음 자동 분석: ${slotLabel(nextSlot(now), now)} (매일 ${scheduleLabel()})`;
  const button = "지금 바로 세려면 「지금 분석」을 누르세요.";
  const lastAt = i.lastCountedAt ? Date.parse(i.lastCountedAt) : null;
  if (lastAt !== null && now - lastAt < RUNNING_WITHIN_MS && !i.process?.modelError)
    return {
      level: "working",
      headline: `분석 중 · ${i.pending}장 대기`,
      lines: [last, "이 화면은 1분마다 진행 상황을 다시 읽어요.", ...proc].filter(
        (l): l is string => !!l,
      ),
    };
  const slot = lastSlot(now);
  const missed =
    now - slot > SLOT_GRACE_MS &&
    i.oldestPendingAt !== null &&
    Date.parse(i.oldestPendingAt) < slot &&
    (lastAt === null || lastAt < slot);
  if (missed || i.process?.modelError)
    return {
      level: "stuck",
      headline: `멈춘 것 같아요 · ${i.pending}장 대기`,
      lines: [
        last ?? "아직 분석된 사진이 없어요.",
        `가장 오래 기다린 사진: ${ago(i.oldestPendingAt ?? i.now, i.now)} 촬영`,
        ...proc,
        i.process?.modelError
          ? "이 서버가 얼굴 모델을 불러오지 못해요. 배포가 끝났는지 확인하고 「지금 분석」을 다시 눌러 보세요."
          : `${slotLabel(slot, now)} 자동 분석이 돌지 않은 것 같아요. 「지금 분석」을 눌러 보고, 그래도 안 되면 서버 로그에서 people_count를 찾아 주세요.`,
      ],
    };
  return {
    level: "waiting",
    headline: `${i.pending}장 대기`,
    lines: [last, next, button, ...proc].filter((l): l is string => !!l),
  };
}
