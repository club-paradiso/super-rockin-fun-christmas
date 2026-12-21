"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { errorText, postJson } from "./api";

interface RunAnswer {
  counted: number;
  skipped: number;
  modelError: string | null;
  more: boolean;
}

/** Calls in a row at most (each about 35 s): a whole event's backlog, then it stops by itself. */
const MAX_CALLS = 120;

/**
 * 「지금 분석」 (2026-12-21, a user request: "내가 버튼 누르면 분석 가능하게"): counts the photos
 * waiting now, call after call while some are left, says how many as it goes, and refreshes the
 * page's numbers at the end. 「멈추기」 stops after the call in progress. It only counts.
 */
export function PeopleCountButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const stop = useRef(false);

  async function run() {
    setBusy(true);
    stop.current = false;
    let counted = 0;
    let skipped = 0;
    setMessage({ ok: true, text: "분석 중… 사진 몇 장씩 차례로 세요." });
    for (let i = 0; i < MAX_CALLS; i++) {
      const res = await postJson<RunAnswer>("/api/admin/people-count", {});
      if (!res.ok) {
        setMessage({ ok: false, text: `분석하지 못했어요: ${errorText(res.error)}` });
        break;
      }
      counted += res.data.counted;
      skipped += res.data.skipped;
      if (res.data.modelError) {
        setMessage({
          ok: false,
          text: `얼굴 모델을 불러오지 못했어요 (${res.data.modelError}). 지금까지 ${counted}장 분석.`,
        });
        break;
      }
      const tail = skipped ? `, 못 센 사진 ${skipped}장(1시간 뒤 다시 시도)` : "";
      if (!res.data.more) {
        setMessage({ ok: true, text: `끝났어요. 이번에 ${counted}장 분석${tail}.` });
        break;
      }
      if (stop.current) {
        setMessage({
          ok: true,
          text: `멈췄어요. 이번에 ${counted}장 분석${tail}. 남은 사진이 있어요.`,
        });
        break;
      }
      setMessage({ ok: true, text: `분석 중… 지금까지 ${counted}장${tail}.` });
    }
    setBusy(false);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-1 pt-1">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="admin-btn admin-btn-primary self-start"
          disabled={busy}
          onClick={() => void run()}
          data-testid="people-count-run"
        >
          {busy ? "분석 중…" : "지금 분석"}
        </button>
        {busy && (
          <button
            type="button"
            className="admin-btn admin-btn-quiet self-start"
            onClick={() => (stop.current = true)}
            data-testid="people-count-stop"
          >
            멈추기
          </button>
        )}
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="people-count-message"
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
