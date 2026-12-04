"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { MAX_AGE_DAYS, countPastMaxAge } from "@/lib/wall/max-age";
import { errorText, postJson } from "./api";

/** Shortcuts staff are most likely to want; any value in steps of 0.5 can be typed. */
const PRESETS = [1, 3, 7] as const;

function problemFor(raw: string): string | null {
  if (raw.trim() === "") return "숫자를 넣어 주세요.";
  const n = Number(raw);
  if (!Number.isFinite(n)) return "숫자를 넣어 주세요.";
  if (n <= 0 || n > MAX_AGE_DAYS.max) return `0보다 크고 ${MAX_AGE_DAYS.max} 이하만 돼요.`;
  if (Math.abs(n / MAX_AGE_DAYS.step - Math.round(n / MAX_AGE_DAYS.step)) > 1e-9)
    return `${MAX_AGE_DAYS.step}일 단위로 넣어 주세요(예: 1, 1.5, 2).`;
  return null;
}

/**
 * 「오래된 사진 내리기」 (D132, lib/wall/max-age.ts): photos taken more than N days ago are off
 * the media wall. One audited save; the walls follow at their next poll. Nothing is deleted:
 * turn it off (or raise N) and the photos come back.
 */
export function WallMaxAgeForm({
  maxAgeDays,
  ageBuckets,
}: {
  /** Saved value; 0 = off. */
  maxAgeDays: number;
  /** Wall photos by age in half-day steps (`ageBuckets`), counted when the page was drawn. */
  ageBuckets: number[];
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(maxAgeDays > 0);
  const [text, setText] = useState(String(maxAgeDays > 0 ? maxAgeDays : 3));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const error = enabled ? problemFor(text) : null;
  const days = enabled && !error ? Number(text) : 0;
  const dirty = days !== maxAgeDays;
  const total = ageBuckets.reduce((a, b) => a + b, 0);
  const hidden = countPastMaxAge(ageBuckets, days);

  async function save() {
    setBusy(true);
    setMessage(null);
    const res = await postJson("/api/admin/settings", { wallMaxAge: { days } });
    setBusy(false);
    setMessage(
      res.ok
        ? {
            ok: true,
            text:
              days > 0
                ? `저장했어요. 찍은 지 ${days}일 지난 사진은 미디어월에서 몇 초 안에 내려가요.`
                : "저장했어요. 이제 기간과 상관없이 모든 사진이 미디어월에 나올 수 있어요.",
          }
        : { ok: false, text: errorText(res.error) },
    );
    router.refresh();
  }

  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="wall-max-age">
      <div>
        <h2 className="admin-h2">오래된 사진 내리기</h2>
        <p className="mt-1 text-base text-ink/75">
          찍은 지 정한 기간이 지난 사진은 미디어월에 안 나와요. 사진을 지우는 게 아니에요: 손님의 QR
          사진, 검수 상태는 그대로이고, 끄거나 기간을 늘리면 다시 나와요.
        </p>
      </div>

      <label className="flex items-center gap-3 text-lg">
        <input
          type="checkbox"
          className="h-6 w-6"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          data-testid="wall-max-age-enabled"
        />
        오래된 사진 내리기 켜기
      </label>

      {enabled && (
        <div className="flex flex-col gap-2 rounded-2xl bg-backdrop p-3">
          <label className="flex flex-wrap items-center gap-2 text-lg">
            찍은 지
            <input
              type="number"
              inputMode="decimal"
              min={MAX_AGE_DAYS.step}
              max={MAX_AGE_DAYS.max}
              step={MAX_AGE_DAYS.step}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="admin-input w-24"
              aria-invalid={error ? true : undefined}
              aria-describedby="wall-max-age-note"
              data-testid="wall-max-age-days"
            />
            일 지난 사진은 내리기
          </label>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((d) => (
              <button
                key={d}
                type="button"
                className="admin-btn admin-btn-quiet"
                onClick={() => setText(String(d))}
                data-testid={`wall-max-age-preset-${d}`}
              >
                {d}일
              </button>
            ))}
          </div>
          <p id="wall-max-age-note" className="text-base text-ink/75">
            0.5일 단위(12시간), 최대 {MAX_AGE_DAYS.max}일. 1이면 지금부터 24시간 전보다 먼저 찍은
            사진이 내려가요(달력 날짜가 아니라 시간 기준).
          </p>
          {error && (
            <p className="text-base text-danger" data-testid="wall-max-age-error">
              {error}
            </p>
          )}
        </div>
      )}

      <p className="text-base" data-testid="wall-max-age-count">
        {days > 0
          ? `이 값이면 지금 미디어월에 걸 수 있는 사진 ${total}장 중 약 ${hidden}장이 내려가요.`
          : `지금은 미디어월에 걸 수 있는 사진 ${total}장이 모두 나올 수 있어요.`}
      </p>

      <div>
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          disabled={busy || !!error || !dirty}
          onClick={save}
          data-testid="wall-max-age-save"
        >
          {busy ? "저장 중…" : "저장"}
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="wall-max-age-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
