"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  DEFAULT_PRIORITY,
  PRIORITY_FIELDS,
  PRIORITY_LIMITS,
  type WallPriority,
  type WallPriorityField,
} from "@/lib/wall/priority";
import { SHOW_SECONDS } from "@/lib/wall/themes";
import { errorText, postJson } from "./api";

type Field = WallPriorityField | "showSeconds";

const LIMITS: Record<Field, { min: number; max: number; default: number; step: number }> = {
  ...PRIORITY_LIMITS,
  showSeconds: { ...SHOW_SECONDS, step: 1 },
};

/** Labels and one-line notes, in the order staff read them. */
const ROWS: { field: Field; label: string; unit: string; note: string }[] = [
  {
    field: "showSeconds",
    label: "사진 한 장이 떠 있는 시간",
    unit: "초",
    note: "짧으면 사진이 빨리 바뀌고, 길면 한 장을 오래 볼 수 있어요.",
  },
  {
    field: "newPhotoShows",
    label: "새 사진 우선 노출 횟수",
    unit: "번",
    note: "방금 올라간 사진은 이 횟수만큼 다른 사진보다 먼저 나와요. 0이면 우선 없음.",
  },
  {
    field: "todayRatio",
    label: "오늘 사진 비중",
    unit: "%",
    note: "나머지는 지난 날 사진이에요. 70이면 10장 중 약 7장이 오늘 찍은 사진이에요.",
  },
  {
    field: "minTodayCount",
    label: "오늘 사진 기준 장수",
    unit: "장",
    note: "오늘 사진이 이보다 적으면, 모자란 만큼 지난 사진으로 채워요(같은 사진만 계속 돌지 않게).",
  },
  {
    field: "halfLifeDays",
    label: "지난 사진 반감기",
    unit: "일",
    note: "지난 사진은 이 기간만큼 오래될 때마다 절반만 나와요. 0이면 날짜 상관없이 똑같이. 오래된 사진도 사라지지는 않아요.",
  },
  {
    field: "noRepeatWindow",
    label: "같은 사진 다시 나오기 전 간격",
    unit: "장",
    note: "한 번 나온 사진은 이 장수만큼 다른 사진이 나온 뒤에야 다시 나와요. 사진이 적으면 저절로 줄어요.",
  },
];

type Values = Record<Field, number>;

const DEFAULTS: Values = { ...DEFAULT_PRIORITY, showSeconds: SHOW_SECONDS.default };

/** Korean names of the stored fields, for the "could not read" box. */
const FIELD_NAMES: Record<WallPriorityField, string> = Object.fromEntries(
  ROWS.filter((r) => r.field !== "showSeconds").map((r) => [r.field, r.label]),
) as Record<WallPriorityField, string>;

function problemFor(field: Field, raw: string): string | null {
  const l = LIMITS[field];
  if (raw.trim() === "") return "숫자를 넣어 주세요.";
  const n = Number(raw);
  if (!Number.isFinite(n)) return "숫자를 넣어 주세요.";
  if (n < l.min || n > l.max) return `${l.min}부터 ${l.max}까지만 돼요.`;
  if (Math.abs(n / l.step - Math.round(n / l.step)) > 1e-9)
    return l.step === 1 ? "소수점 없이 넣어 주세요." : `${l.step} 단위로 넣어 주세요.`;
  return null;
}

/**
 * Which photo the media wall shows next, and how long (D125, lib/wall/priority.ts), in one
 * audited save. The walls take it up at their next poll, with no reload. Nothing here changes
 * which photos may be shown: hidden and deleted photos are off the wall whatever these say.
 */
export function WallPriorityForm({
  showSeconds,
  priority,
  problems,
}: {
  showSeconds: number;
  priority: WallPriority;
  /** Stored fields that could not be read (each is running on its fallback). */
  problems: WallPriorityField[];
}) {
  const router = useRouter();
  const saved: Values = { ...priority, showSeconds };
  const [text, setText] = useState<Record<Field, string>>(
    () =>
      Object.fromEntries(ROWS.map((r) => [r.field, String(saved[r.field])])) as Record<
        Field,
        string
      >,
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const errors = Object.fromEntries(ROWS.map((r) => [r.field, problemFor(r.field, text[r.field])]));
  const invalid = ROWS.some((r) => errors[r.field]);
  const dirty = ROWS.some((r) => Number(text[r.field]) !== saved[r.field]) || problems.length > 0;

  async function save(next: Values) {
    setBusy(true);
    setMessage(null);
    const wallPriority = Object.fromEntries(PRIORITY_FIELDS.map((f) => [f, next[f]]));
    const res = await postJson("/api/admin/settings", {
      wallPace: { showSeconds: next.showSeconds },
      wallPriority,
    });
    setBusy(false);
    setMessage(
      res.ok
        ? { ok: true, text: "저장했어요. 미디어월은 새로고침 없이 다음 사진부터 따라와요." }
        : { ok: false, text: errorText(res.error) },
    );
    router.refresh();
  }

  function reset() {
    setText(
      Object.fromEntries(ROWS.map((r) => [r.field, String(DEFAULTS[r.field])])) as Record<
        Field,
        string
      >,
    );
    void save(DEFAULTS);
  }

  return (
    <section className="admin-card flex flex-col gap-4 p-4" data-testid="wall-priority">
      <div>
        <h2 className="text-2xl font-bold">미디어월 사진 순서</h2>
        <p className="mt-1 text-base text-ink/75">
          어떤 사진이 뜰 수 있는지는 바뀌지 않아요(숨김·삭제한 사진은 언제나 바로 내려가요). 어떤
          사진이 먼저, 얼마나 자주, 얼마나 오래 뜨는지만 정해요.
        </p>
      </div>

      {problems.length > 0 && (
        <div
          role="alert"
          className="rounded-2xl border-2 border-danger p-3 text-base text-danger"
          data-testid="wall-priority-problem"
        >
          저장된 설정 중 읽지 못한 값이 있어요: {problems.map((f) => FIELD_NAMES[f]).join(", ")}.
          지금은 마지막으로 정상이던 값(없으면 기본값)으로 돌아가고 있어요. 값을 확인하고 저장하면
          바로잡혀요.
        </div>
      )}

      {ROWS.map((r) => (
        <div key={r.field} className="flex flex-col gap-2 rounded-2xl bg-backdrop p-3">
          <label className="flex flex-wrap items-center gap-3 text-lg">
            {r.label}
            <span className="flex items-center gap-2">
              <input
                type="number"
                inputMode="decimal"
                min={LIMITS[r.field].min}
                max={LIMITS[r.field].max}
                step={LIMITS[r.field].step}
                value={text[r.field]}
                onChange={(e) => setText((t) => ({ ...t, [r.field]: e.target.value }))}
                className="admin-input w-28"
                aria-invalid={errors[r.field] ? true : undefined}
                aria-describedby={`wall-priority-${r.field}-note`}
                data-testid={`wall-priority-${r.field}`}
              />
              {r.unit}
            </span>
            <span className="text-base text-ink/75">
              (기본 {DEFAULTS[r.field]}
              {r.unit}, {LIMITS[r.field].min}~{LIMITS[r.field].max})
            </span>
          </label>
          <p id={`wall-priority-${r.field}-note`} className="text-base text-ink/75">
            {r.note}
          </p>
          {errors[r.field] && (
            <p className="text-base text-danger" data-testid={`wall-priority-${r.field}-error`}>
              {errors[r.field]}
            </p>
          )}
        </div>
      ))}

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          disabled={busy || invalid || !dirty}
          onClick={() =>
            void save(
              Object.fromEntries(ROWS.map((r) => [r.field, Number(text[r.field])])) as Values,
            )
          }
          data-testid="wall-priority-save"
        >
          {busy ? "저장 중…" : "순서 설정 저장"}
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          disabled={busy}
          onClick={reset}
          data-testid="wall-priority-reset"
        >
          기본값으로 되돌리기
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="wall-priority-message"
        >
          {message.text}
        </p>
      )}

      <details className="rounded-2xl bg-backdrop p-3 text-base" data-testid="wall-priority-help">
        <summary className="cursor-pointer text-lg font-bold">
          도움말: 언제 무엇을 바꾸나요?
        </summary>
        <div className="mt-2 flex flex-col gap-2 text-ink/85">
          <p>
            <b>순서.</b> ① 방금 올라간 사진이 먼저(새 사진 우선 노출 횟수만큼). ② 그다음은 오늘
            사진과 지난 사진을 정한 비중대로 섞어요. 오늘 사진끼리는 차례대로 돌고, 지난 사진은 최근
            것일수록 자주 나와요. ③ 방금 나온 사진은 정한 간격 안에 다시 안 나와요.
          </p>
          <p>
            <b>“오늘”</b>은 한국 시간 날짜예요. 자정이 지나면 어제 사진은 바로 지난 사진이 돼요.
          </p>
          <p>
            <b>손님이 많아 오늘 사진이 넘칠 때:</b> 오늘 사진 비중을 80~90%로 올리세요.{" "}
            <b>첫날이나 손님이 적은 날:</b> 그대로 두면 오늘 사진이 기준 장수보다 적은 동안 지난
            사진이 알아서 채워요. <b>같은 사진이 자꾸 보인다는 말이 나오면:</b> 다시 나오기 전
            간격을 늘리고, 한 장이 떠 있는 시간을 줄이세요. <b>옛날 사진이 너무 안 나오면:</b>{" "}
            반감기를 늘리세요(0이면 날짜 상관없이 똑같이).
          </p>
          <p>
            저장하면 미디어월은 새로고침 없이 다음 사진부터 따라와요. 현장에서 따로 할 일은 없어요.
            잘 모르겠으면 「기본값으로 되돌리기」를 누르면 돼요.
          </p>
        </div>
      </details>
    </section>
  );
}
