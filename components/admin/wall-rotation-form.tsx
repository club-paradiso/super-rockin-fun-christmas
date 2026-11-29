"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  DEFAULT_WALL_ROTATION,
  WALL_ROTATION_KEYS,
  WALL_ROTATION_RANGES,
  type WallRotation,
} from "@/lib/wall/rotation-settings";
import { SHOW_SECONDS } from "@/lib/wall/themes";
import { errorText, postJson } from "./api";

/** Korean label, unit and one line of what it does, for each field (the user's rules). */
const FIELDS: Record<keyof WallRotation, { label: string; unit: string; help: string }> = {
  todayRatio: {
    label: "오늘 사진 비중",
    unit: "%",
    help: "오늘 찍은 사진이 나오는 비율. 나머지는 이전 날짜 사진이에요.",
  },
  minTodayCount: {
    label: "오늘 사진 기준 장수",
    unit: "장",
    help: "오늘 사진이 이보다 적으면 모자란 만큼 이전 사진으로 채워요.",
  },
  newPhotoGuaranteedShows: {
    label: "새 사진 보장 횟수",
    unit: "회",
    help: "방금 게시된 사진은 이만큼 뜰 때까지 맨 앞에 서요.",
  },
  noRepeatWindow: {
    label: "같은 사진 다시 안 나오는 간격",
    unit: "장",
    help: "한 번 뜬 사진은 다른 사진이 이만큼 뜬 뒤에야 다시 나와요. 사진이 적으면 저절로 줄어요.",
  },
  recencyHalfLifeDays: {
    label: "이전 사진 반감기",
    unit: "일",
    help: "이 날짜만큼 오래된 사진은 절반만 나와요. 최근 사진일수록 자주 나와요.",
  },
  renotifyMinutes: {
    label: "검수 재알림 대기 시간",
    unit: "분",
    help: "확인이 필요한 사진을 아무도 처리하지 않으면 이 시간 뒤에 텔레그램으로 다시 알려요.",
  },
};

type Draft = Record<keyof WallRotation, string> & { showSeconds: string };

const toDraft = (r: WallRotation, showSeconds: number): Draft => ({
  ...(Object.fromEntries(WALL_ROTATION_KEYS.map((k) => [k, String(r[k])])) as Record<
    keyof WallRotation,
    string
  >),
  showSeconds: String(showSeconds),
});

/** Null when the draft is a valid setting; otherwise the field name and what is allowed. */
function check(draft: Draft): { value: WallRotation; showSeconds: number } | { error: string } {
  const value = {} as WallRotation;
  for (const key of WALL_ROTATION_KEYS) {
    const r = WALL_ROTATION_RANGES[key];
    const n = Number(draft[key].trim());
    const steps = (n - r.min) / r.step;
    if (
      draft[key].trim() === "" ||
      !Number.isFinite(n) ||
      n < r.min ||
      n > r.max ||
      Math.abs(steps - Math.round(steps)) > 1e-9
    )
      return {
        error: `「${FIELDS[key].label}」은 ${r.min}~${r.max}${FIELDS[key].unit}${r.step < 1 ? ` (${r.step} 단위)` : " (정수)"}로 적어 주세요.`,
      };
    value[key] = n;
  }
  const s = Number(draft.showSeconds.trim());
  if (!Number.isInteger(s) || s < SHOW_SECONDS.min || s > SHOW_SECONDS.max)
    return {
      error: `「사진 1장 노출 시간」은 ${SHOW_SECONDS.min}~${SHOW_SECONDS.max}초 (정수)로 적어 주세요.`,
    };
  return { value, showSeconds: s };
}

/**
 * 미디어월 송출 순서 (lib/wall/priority.ts): the wall's priority rules, the time a photo stays
 * up, and the review-alert pace. One audited save; the wall follows with its next feed, without
 * a reload. Nothing here can put a photo on the wall that moderation and consent did not allow.
 */
export function WallRotationForm({
  rotation,
  problem,
  showSeconds,
  halfLifeMinutes,
}: {
  rotation: WallRotation;
  /** The stored value was damaged: defaults are in use until staff save. */
  problem: string | null;
  showSeconds: number;
  /** Kept as stored (the older half-life, D92); this form does not change it. */
  halfLifeMinutes: number;
}) {
  const router = useRouter();
  const saved = toDraft(rotation, showSeconds);
  const [draft, setDraft] = useState<Draft>(saved);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = (Object.keys(draft) as (keyof Draft)[]).some((k) => draft[k] !== saved[k]);
  const checked = check(draft);

  async function save(next: { value: WallRotation; showSeconds: number }) {
    setBusy(true);
    setMessage(null);
    const res = await postJson("/api/admin/settings", {
      wallRotation: next.value,
      wallPace: { showSeconds: next.showSeconds, halfLifeMinutes },
    });
    setBusy(false);
    setMessage(
      res.ok
        ? { ok: true, text: "저장했어요. 미디어월은 새로고침 없이 다음 사진부터 따라와요." }
        : { ok: false, text: `저장하지 못했어요: ${errorText(res.error)}` },
    );
    router.refresh();
  }

  function reset() {
    const next = { value: { ...DEFAULT_WALL_ROTATION }, showSeconds: SHOW_SECONDS.default };
    setDraft(toDraft(next.value, next.showSeconds));
    void save(next);
  }

  const field = (key: keyof Draft, label: string, unit: string, help: string, def: number) => {
    const r = key === "showSeconds" ? { ...SHOW_SECONDS, step: 1 } : WALL_ROTATION_RANGES[key];
    return (
      <div key={key} className="flex flex-col gap-1 rounded-2xl bg-backdrop p-3">
        <label className="flex flex-wrap items-center gap-3 text-lg">
          {label}
          <span className="flex items-center gap-2">
            <input
              type="number"
              inputMode="decimal"
              min={r.min}
              max={r.max}
              step={r.step}
              value={draft[key]}
              onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              className="admin-input w-28"
              data-testid={`wall-rotation-${key}`}
            />
            {unit}
          </span>
        </label>
        <p className="text-base text-ink/75">
          {help} (기본 {def}
          {unit}, {r.min}~{r.max})
        </p>
      </div>
    );
  };

  return (
    <section className="admin-card flex flex-col gap-4 p-4" data-testid="wall-rotation">
      <div>
        <h2 className="text-2xl font-bold">미디어월 송출 순서</h2>
        <p className="mt-1 text-base text-ink/75">
          새 사진 → 오늘 사진 → 이전 사진 순으로 골라요. 숨김·삭제·검수 대기 사진은 어떤 값으로도
          나오지 않아요.
        </p>
      </div>
      {problem && (
        <p
          role="alert"
          className="text-base font-bold text-danger"
          data-testid="wall-rotation-problem"
        >
          저장된 설정을 읽지 못해 기본값으로 돌고 있어요. 값을 확인하고 한 번 저장해 주세요.
        </p>
      )}
      {field(
        "showSeconds",
        "사진 1장 노출 시간",
        "초",
        "사진 한 장이 떠 있는 시간이에요.",
        SHOW_SECONDS.default,
      )}
      {WALL_ROTATION_KEYS.map((key) =>
        field(
          key,
          FIELDS[key].label,
          FIELDS[key].unit,
          FIELDS[key].help,
          DEFAULT_WALL_ROTATION[key],
        ),
      )}
      <details className="rounded-2xl bg-backdrop p-3 text-base" data-testid="wall-rotation-help">
        <summary className="cursor-pointer text-lg font-semibold">도움말: 언제 바꾸나요?</summary>
        <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5">
          <li>
            평소에는 기본값 그대로 두세요. 저장하면 미디어월은 새로고침 없이 다음 사진부터 바뀌어요.
          </li>
          <li>
            오늘 사진만 계속 보여 주고 싶으면 「오늘 사진 비중」을 올리세요 (100%면 이전 사진은 오늘
            사진이 없을 때만).
          </li>
          <li>
            같은 사진이 너무 자주 보이면 「같은 사진 다시 안 나오는 간격」을 늘리세요. 사진이 그보다
            적으면 저절로 줄어요.
          </li>
          <li>
            방금 찍은 손님이 자기 사진을 더 오래 기다리지 않게 하려면 「새 사진 보장 횟수」를
            늘리세요.
          </li>
          <li>
            텔레그램 알림이 너무 자주 오면 「검수 재알림 대기 시간」을 늘리세요. 사진을
            승인·반려하면 그 사진의 알림은 멈춰요.
          </li>
          <li>
            알림이 안 오면 아래 「검수 알림 (텔레그램)」 칸의 빨간 글씨를 보고, 「테스트 알림
            보내기」를 눌러 보세요.
          </li>
        </ul>
      </details>
      {"error" in checked && dirty && (
        <p role="alert" className="text-base text-danger" data-testid="wall-rotation-invalid">
          {checked.error}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          disabled={busy || !dirty || "error" in checked}
          onClick={() => "value" in checked && void save(checked)}
          data-testid="wall-rotation-save"
        >
          {busy ? "저장 중…" : "송출 순서 저장"}
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          disabled={busy}
          onClick={reset}
          data-testid="wall-rotation-reset"
        >
          기본값으로 되돌리기
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="wall-rotation-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
