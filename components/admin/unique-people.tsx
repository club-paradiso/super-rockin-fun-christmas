"use client";

import { useEffect, useRef, useState } from "react";
import type { ScanRange, ScanUpdate } from "@/lib/people/unique";

const errors = {
  access: "관리자 로그인과 인원 집계 설정을 확인해 주세요.",
  load: "분석 모델을 불러오지 못했어요. 최신 Chrome이나 Edge에서 다시 시도해 주세요.",
  scan: "집계를 끝내지 못했어요. 연결을 확인한 뒤 처음부터 다시 시도해 주세요.",
};

export function UniquePeople({ range }: { range: Exclude<ScanRange, { all: true }> }) {
  const worker = useRef<Worker | null>(null);
  const [all, setAll] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<ScanUpdate | { phase: "preparing" | "cancelled" } | null>(
    null,
  );
  const busy = status?.phase === "preparing" || status?.phase === "running";
  const counts = status?.phase === "running" || status?.phase === "complete" ? status.census : null;
  const finished = status?.phase === "complete";

  useEffect(() => {
    function stop() {
      if (!worker.current) return;
      worker.current.terminate();
      worker.current = null;
      setStatus({ phase: "cancelled" });
    }
    window.addEventListener("pagehide", stop);
    return () => {
      window.removeEventListener("pagehide", stop);
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);

  function run() {
    if (!confirmed || worker.current) return;
    setConfirmed(false);
    setStatus({ phase: "preparing" });
    try {
      const w = new Worker("/people-scan/worker.js");
      worker.current = w;
      const update = (next: ScanUpdate) => {
        if (worker.current !== w) return;
        if (next.phase !== "running") {
          w.terminate();
          worker.current = null;
        }
        setStatus(next);
      };
      w.onmessage = (e: MessageEvent<ScanUpdate>) => update(e.data);
      w.onerror = () => update({ phase: "error", reason: "load" });
      w.postMessage(all ? { all: true } : { from: range.from, to: range.to });
    } catch {
      worker.current?.terminate();
      worker.current = null;
      setStatus({ phase: "error", reason: "load" });
    }
  }

  return (
    <div
      className="mb-5 flex flex-col gap-3 border-b border-ink/20 pb-5"
      data-testid="unique-people"
    >
      <h3 className="admin-h2">
        중복 제외 촬영 인원 <span className="admin-help font-normal">(추정)</span>
      </h3>
      <p className="admin-help">
        부스·휴대폰 사진의 모든 컷에서 같은 사람은 한 번만 세요. 가려진 얼굴이나 닮은 얼굴은 잘못 셀
        수 있어요.
      </p>
      <fieldset className="flex flex-wrap gap-x-5 gap-y-2 text-sm" disabled={busy}>
        <legend className="sr-only">분석 범위</legend>
        {[false, true].map((value) => (
          <label className="flex gap-2 items-center" key={String(value)}>
            <input
              type="radio"
              name="unique-scope"
              checked={all === value}
              onChange={() => {
                setAll(value);
                setConfirmed(false);
                setStatus(null);
              }}
            />
            {value ? "보관 사진 전체" : "선택 기간"}
          </label>
        ))}
      </fieldset>
      <div role="status" aria-atomic="true">
        {status?.phase === "preparing" && <p>분석할 사진을 확인하고 있어요…</p>}
        {status?.phase === "error" && <p className="text-danger">{errors[status.reason]}</p>}
        {status?.phase === "cancelled" && <p>집계를 중단하고 비교값을 지웠어요.</p>}
        {counts && (
          <>
            {finished ? (
              <div className="flex flex-wrap items-baseline gap-3">
                <strong className="text-3xl font-bold tabular-nums" data-testid="unique-result">
                  {counts.shots ? counts.unique.toLocaleString("ko-KR") + "명" : "집계 불가"}
                </strong>
                <span className="admin-help">
                  {!counts.shots
                    ? "분석한 컷이 없어요"
                    : counts.failed || counts.unavailable
                      ? "분석 가능한 범위만 집계"
                      : "분석 완료"}
                </span>
              </div>
            ) : (
              <>
                <p>
                  {counts.checked + counts.failed === 0 ? "분석 모델 준비 중" : "사진 분석 중"} ·{" "}
                  {counts.checked + counts.failed} / {counts.total}장
                </p>
                <progress
                  className="w-full accent-current"
                  max={counts.total}
                  value={counts.checked + counts.failed}
                />
                <p className="admin-help">완료할 때까지 이 화면을 열어 두세요.</p>
              </>
            )}
            <p className="admin-help">
              분석 완료 {counts.checked}장 / 보관 {counts.total}장 · 확인한 컷 {counts.shots}개 ·
              얼굴 검출 {counts.appearances}회
            </p>
            <p className="admin-help">
              삭제·만료 {counts.unavailable}장 · 일부 또는 전체 분석 실패 {counts.failed}장 · 얼굴
              미검출 {counts.empty}장
            </p>
          </>
        )}
      </div>
      {!busy && (
        <label className="flex items-start gap-2 text-sm leading-relaxed print:hidden">
          <input
            type="checkbox"
            className="mt-0.5 size-5 shrink-0"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {all ? "보관 사진 전체" : "선택 기간의 모든 사진"}에 나온 분들이 중복 집계를 위한 얼굴
          비교에 동의했음을 확인했어요.
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        {busy ? (
          <button
            type="button"
            className="admin-btn admin-btn-quiet"
            onClick={() => {
              worker.current?.terminate();
              worker.current = null;
              setStatus({ phase: "cancelled" });
            }}
          >
            집계 중단
          </button>
        ) : (
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            disabled={!confirmed}
            onClick={run}
          >
            {finished ? "다시 집계하기" : "중복 제외 집계 시작"}
          </button>
        )}
        <span className="admin-help">얼굴 비교값은 이 기기에서만 사용하고 집계 후 지워요.</span>
      </div>
    </div>
  );
}
