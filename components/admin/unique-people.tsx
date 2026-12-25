"use client";

import { useEffect, useRef, useState } from "react";
import { censusTotals, type ScanRange, type ScanUpdate } from "@/lib/people/unique";

const errors = {
  access: "관리자 로그인과 인원 집계 설정을 확인해 주세요.",
  load: "분석 모델을 불러오지 못했어요. 최신 Chrome이나 Edge에서 다시 시도해 주세요.",
  scan: "집계를 끝내지 못했어요. 연결을 확인한 뒤 처음부터 다시 시도해 주세요.",
};

type Props = {
  range: Exclude<ScanRange, { all: true }>;
  saved: number | null;
  selected: number | null;
};

function Metric({
  label,
  value,
  unit,
  id,
  help,
}: {
  label: string;
  value: number | null;
  unit: string;
  id?: string;
  help: string;
}) {
  return (
    <div className="flex flex-col gap-1 border-b border-ink/20 px-3 py-4 sm:odd:border-r">
      <dt className="text-sm font-semibold">{label}</dt>
      <dd className="text-3xl font-bold tabular-nums break-words" data-testid={id}>
        {value === null ? "—" : value.toLocaleString("ko-KR") + unit}
      </dd>
      <dd className="admin-help">{help}</dd>
    </div>
  );
}

function kst(t: number) {
  return new Date(t + 9 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
}

export function UniquePeople({ range, saved, selected }: Props) {
  const worker = useRef<Worker | null>(null);
  const [all, setAll] = useState(true);
  const [status, setStatus] = useState<ScanUpdate | { phase: "preparing" | "cancelled" } | null>(
    null,
  );
  const busy = status?.phase === "preparing" || status?.phase === "running";
  const counts = status?.phase === "running" || status?.phase === "complete" ? status.census : null;
  const finished = status?.phase === "complete";
  const totals = counts ? censusTotals(counts) : null;
  const records = totals ? totals.records : all ? saved : selected;
  const scope = all
    ? "전체 기간"
    : kst(Date.parse(range.from)).slice(0, 10) + " ~ " + kst(Date.parse(range.to) - 1).slice(0, 10);
  const done = counts ? counts.checked + counts.failed : 0;
  let progressLabel = "분석 모델 준비 중";
  if (done === counts?.total) progressLabel = "사진 간 중복 확인 중";
  else if (done) progressLabel = "사진 분석 중";
  const pending = busy ? "집계 중" : finished ? "집계 불가" : "집계 전";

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
    if (worker.current) return;
    setStatus({ phase: "preparing" });
    try {
      const w = new Worker("/people-scan/worker.js?census=5");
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
      <h3 className="admin-h2">누적 촬영 통계</h3>
      <fieldset className="flex flex-wrap gap-x-5 gap-y-2 text-sm" disabled={busy}>
        <legend className="sr-only">분석 범위</legend>
        {[true, false].map((value) => (
          <label className="flex gap-2 items-center" key={String(value)}>
            <input
              type="radio"
              name="unique-scope"
              checked={all === value}
              onChange={() => {
                setAll(value);
                setStatus(null);
              }}
            />
            {value ? "보관 사진 전체" : "선택 기간"}
          </label>
        ))}
      </fieldset>
      <p className="admin-help" data-testid="census-scope">
        {scope}
        {counts && " · " + kst(counts.snapshot) + " KST 집계 시작"}
      </p>
      <dl className="grid grid-cols-1 border-t border-ink/20 sm:grid-cols-2">
        <Metric
          id="census-records"
          label="누적 촬영 건수"
          value={records}
          unit="건"
          help={records === null ? "기록 조회 필요" : "완성 사진 1장당 1건 · 삭제·만료 기록 포함"}
        />
        <Metric
          id="census-captures"
          label="중복 제외 촬영 건수 (추정)"
          value={finished ? (totals?.captures ?? null) : null}
          unit="건"
          help={
            finished && totals?.captures != null
              ? "같은 사람들이 다시 찍은 건 1건 · 얼굴이 확인된 사진만"
              : pending
          }
        />
        <Metric
          id="census-attendances"
          label="누적 인원 (추정)"
          value={finished ? (totals?.attendances ?? null) : null}
          unit="명"
          help={
            finished && totals?.attendances != null
              ? "한 장 안에서는 한 번, 다시 찍으면 추가"
              : pending
          }
        />
        <Metric
          id={finished ? "unique-result" : undefined}
          label="중복 제외 인원 (추정)"
          value={finished ? (totals?.unique ?? null) : null}
          unit="명"
          help={finished && totals?.unique != null ? "전체 집계 범위에서 한 사람당 한 번" : pending}
        />
      </dl>
      <p className="admin-help">
        한 장의 모든 컷에서 같은 사람은 한 번만 세요. 여러 장에 나온 사람은 누적 인원에만 다시
        더해요. 가려진 얼굴이나 닮은 얼굴은 잘못 셀 수 있어요.
      </p>
      <div className="break-keep" role="status" aria-atomic="true">
        {status?.phase === "preparing" && <p>분석할 사진을 확인하고 있어요…</p>}
        {status?.phase === "error" && <p className="text-danger">{errors[status.reason]}</p>}
        {status?.phase === "cancelled" && <p>집계를 중단하고 비교값을 지웠어요.</p>}
        {counts && (
          <>
            {finished ? (
              <p className="font-semibold" data-testid="census-summary">
                {records === 0
                  ? "해당 기간에 저장된 촬영 기록이 없어요."
                  : totals?.unique == null
                    ? "인원 집계 불가 · 확인된 얼굴이 없어요."
                    : totals?.incomplete
                      ? "일부 집계 · 인원에는 확인된 얼굴만 포함했어요."
                      : "모든 사진 분석 완료"}
              </p>
            ) : (
              <>
                <p>
                  {progressLabel} · {done} / {counts.total}장
                </p>
                <progress
                  className="w-full accent-current"
                  max={Math.max(1, counts.total)}
                  value={done}
                />
                <p className="admin-help">완료할 때까지 이 화면을 열어 두세요.</p>
              </>
            )}
            <p className="admin-help">
              전체 컷 분석 {counts.checked}장 / 보관 {counts.total}장 · 확인한 컷 {counts.shots}개 ·{" "}
              <span className="inline-block">얼굴 검출 {counts.appearances}회</span>
            </p>
            <p className="admin-help">
              삭제·만료 {counts.unavailable}장 · 분석 실패 {counts.failed}장
              {counts.partial > 0 && " (일부 반영 " + counts.partial + "장)"} ·{" "}
              <span className="inline-block">얼굴 미검출 {counts.empty}장</span>
            </p>
          </>
        )}
      </div>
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
          <button type="button" className="admin-btn admin-btn-primary" onClick={run}>
            {finished ? "다시 집계하기" : "촬영 인원 집계 시작"}
          </button>
        )}
        <span className="admin-help">얼굴 비교값은 이 기기에서만 사용하고 집계 후 지워요.</span>
      </div>
    </div>
  );
}
