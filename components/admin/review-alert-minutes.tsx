"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { REVIEW_ALERT_MINUTES } from "@/config/notify";
import { errorText, postJson } from "./api";

/** 「검수 재알림 대기 시간」: one audited number; the next sweep uses it. */
export function ReviewAlertMinutes({ minutes }: { minutes: number }) {
  const router = useRouter();
  const [draft, setDraft] = useState(String(minutes));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const n = Number(draft.trim());
  const valid =
    draft.trim() !== "" &&
    Number.isInteger(n) &&
    n >= REVIEW_ALERT_MINUTES.min &&
    n <= REVIEW_ALERT_MINUTES.max;

  async function save(value: number) {
    setBusy(true);
    setMessage(null);
    const res = await postJson("/api/admin/settings", { reviewAlertMinutes: value });
    setBusy(false);
    setMessage(
      res.ok
        ? { ok: true, text: "저장했어요. 다음 재알림부터 이 간격으로 보내요." }
        : { ok: false, text: `저장하지 못했어요: ${errorText(res.error)}` },
    );
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2 rounded-2xl bg-backdrop p-3">
      <label className="flex flex-wrap items-center gap-3 text-lg">
        검수 재알림 대기 시간
        <span className="flex items-center gap-2">
          <input
            type="number"
            inputMode="numeric"
            min={REVIEW_ALERT_MINUTES.min}
            max={REVIEW_ALERT_MINUTES.max}
            step={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            className="admin-input w-24"
            data-testid="review-alert-minutes"
          />
          분
        </span>
      </label>
      <p className="text-base text-ink/75">
        확인이 필요한 사진을 아무도 처리하지 않으면 이 시간마다 다시 알려요 (기본{" "}
        {REVIEW_ALERT_MINUTES.default}분, {REVIEW_ALERT_MINUTES.min}~{REVIEW_ALERT_MINUTES.max}분,
        한 사진에 최대 12번).
      </p>
      {!valid && (
        <p
          role="alert"
          className="text-base text-danger"
          data-testid="review-alert-minutes-invalid"
        >
          {REVIEW_ALERT_MINUTES.min}~{REVIEW_ALERT_MINUTES.max} 사이의 정수로 적어 주세요.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          disabled={busy || !valid || n === minutes}
          onClick={() => void save(n)}
          data-testid="review-alert-minutes-save"
        >
          {busy ? "저장 중…" : "저장"}
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          disabled={busy}
          onClick={() => {
            setDraft(String(REVIEW_ALERT_MINUTES.default));
            void save(REVIEW_ALERT_MINUTES.default);
          }}
          data-testid="review-alert-minutes-reset"
        >
          기본값으로 되돌리기
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="review-alert-minutes-message"
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
