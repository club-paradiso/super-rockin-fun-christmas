"use client";

import { useState } from "react";
import { errorText, postJson } from "./api";
import { alertProblemText } from "./review-alert-text";

/** 「테스트 알림 보내기」: one text message to the review chat, and how long it took. */
export function ReviewAlertTest() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  async function send() {
    setBusy(true);
    setMessage(null);
    const res = await postJson<{ ms: number }>("/api/admin/telegram/test", {});
    setBusy(false);
    setMessage(
      res.ok
        ? { ok: true, text: `보냈어요 (${res.data.ms}ms). 텔레그램 방을 확인해 주세요.` }
        : {
            ok: false,
            text: `보내지 못했어요: ${alertProblemText(res.error) || errorText(res.error)}`,
          },
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        className="admin-btn admin-btn-quiet self-start"
        disabled={busy}
        onClick={() => void send()}
        data-testid="review-alerts-test"
      >
        {busy ? "보내는 중…" : "테스트 알림 보내기"}
      </button>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="review-alerts-test-message"
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
