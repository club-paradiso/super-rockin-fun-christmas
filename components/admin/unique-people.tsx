"use client";

import { useEffect, useRef, useState } from "react";
import {
  CAPTURE_LABEL,
  CAPTURE_SOURCES,
  type CaptureSource,
  type CaptureReport,
} from "@/lib/analytics/captures";
import type { Participation } from "@/lib/people/captures";
import { PEOPLE_CONFIG } from "@/config/people";
import { CensusAudit } from "./census-audit";
import type { Reply } from "@/lib/people/review";
import { censusTotals, type ScanRange, type ScanUpdate } from "@/lib/people/unique";

const errors = {
  access: "관리자 로그인과 인원 집계 설정을 확인해 주세요.",
  load: "분석 모델을 불러오지 못했어요. 최신 Chrome이나 Edge에서 다시 시도해 주세요.",
  scan: "집계를 끝내지 못했어요. 연결을 확인한 뒤 처음부터 다시 시도해 주세요.",
};

type Props = {
  range: Exclude<ScanRange, { all: true }>;
  saved: number | null;
  selected: CaptureReport | null;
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
    <div className="flex min-w-0 flex-col gap-1 px-3 py-3">
      <dt className="text-sm font-semibold">{label}</dt>
      <dd className="text-2xl sm:text-3xl font-bold tabular-nums break-words" data-testid={id}>
        {value === null ? "—" : value.toLocaleString("ko-KR") + unit}
      </dd>
      <dd className="admin-help">{help}</dd>
    </div>
  );
}

function kst(t: number) {
  return new Date(t + 9 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");
}

function pct(n: number, total: number) {
  return total ? ((100 * n) / total).toFixed(1) + "%" : "—";
}

function DailyResults({ result }: { result: Participation }) {
  if (!result.days.length) return null;
  return (
    <details className="border-y border-ink/15 py-3">
      <summary className="cursor-pointer text-sm font-semibold">
        날짜별 순인원과 순촬영 · {result.days.length}일
      </summary>
      <p className="admin-help my-2">
        하루에 한 번씩 센 값과 이 기간에 처음 등장한 수를 나눴어요. 합계를 낼 때는 ‘첫 등장’만
        더하세요. 같은 파일은 가장 먼저 저장한 날에 한 번만 포함해요.
      </p>
      <div className="overflow-x-auto">
        <table
          className="w-full min-w-[640px] text-right text-sm tabular-nums"
          data-testid="census-days"
        >
          <caption className="sr-only">한국 시간 기준 일별 집계. 인원과 일행 수는 추정치</caption>
          <thead className="text-ink/75">
            <tr>
              <th className="text-left">날짜</th>
              <th>사진</th>
              <th>연인원</th>
              <th>순인원</th>
              <th>첫 등장 인원</th>
              <th>비교 가능</th>
              <th>순촬영</th>
              <th>첫 등장 일행</th>
            </tr>
          </thead>
          <tbody>
            {result.days.map((d) => (
              <tr key={d.day} className="border-t border-ink/10">
                <th className="text-left py-2 font-normal" scope="row">
                  {d.day}
                </th>
                <td>{d.files}</td>
                <td>{d.identified ? d.attendances : "—"}</td>
                <td className="font-bold">{d.unique ?? "—"}</td>
                <td>{d.firstPeople ?? "—"}</td>
                <td>{d.comparable}</td>
                <td className="font-bold">{d.groups ?? "—"}</td>
                <td>{d.firstGroups ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function UniquePeople({ range, saved, selected }: Props) {
  const worker = useRef<Worker | null>(null);
  const display = useRef<HTMLDivElement>(null);
  const [manual, setManual] = useState(false);
  const [waiting, setWaiting] = useState(false);
  // Honor the date picker unless staff explicitly ask to include the full archive.
  const [all, setAll] = useState(false);
  const [source, setSource] = useState<CaptureSource>("all");
  const [status, setStatus] = useState<ScanUpdate | { phase: "preparing" | "cancelled" } | null>(
    null,
  );
  const question = status?.phase === "review" ? status : null;
  const busy = status?.phase === "preparing" || status?.phase === "running" || !!question;
  const counts = status?.phase === "complete" ? status.census : null;
  const result = status?.phase === "complete" ? status.breakdown : null;
  const progress = status?.phase === "running" ? status : null;
  const snapshot = counts?.snapshot ?? progress?.snapshot;
  const totals = counts ? censusTotals(counts) : null;
  const preview = all ? null : selected?.[source];
  const records =
    totals?.records ??
    progress?.records ??
    (all && source === "all" ? saved : (preview?.records ?? null));
  const files = counts ? counts.total + counts.unavailable : (preview?.files ?? null);
  const scope = all
    ? "전체 기간"
    : kst(Date.parse(range.from)).slice(0, 10) + " ~ " + kst(Date.parse(range.to) - 1).slice(0, 10);
  const pending = busy ? "집계 중" : counts ? "집계 불가" : "집계 전";

  useEffect(() => {
    const host = display.current;
    function stop() {
      if (!worker.current) return;
      worker.current.terminate();
      worker.current = null;
      host?.replaceChildren();
      setStatus({ phase: "cancelled" });
    }
    function hide() {
      if (document.hidden && host?.firstChild) stop();
    }
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", stop);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", stop);
      host?.replaceChildren();
      worker.current?.terminate();
      worker.current = null;
    };
  }, []);

  function answer(value: Reply["answer"]) {
    if (!question || waiting || !worker.current) return;
    setWaiting(true);
    worker.current.postMessage({ index: question.index, answer: value } satisfies Reply);
  }

  function run() {
    if (worker.current) return;
    setStatus({ phase: "preparing" });
    try {
      const w = new Worker("/people-scan/worker.js?census=7");
      worker.current = w;
      const update = (next: ScanUpdate) => {
        if (worker.current !== w) return;
        if (next.phase !== "running" && next.phase !== "review") {
          display.current?.replaceChildren();
          w.terminate();
          worker.current = null;
        }
        setWaiting(false);
        setStatus(next);
      };
      w.onmessage = (e: MessageEvent<ScanUpdate>) => update(e.data);
      w.onerror = () => update({ phase: "error", reason: "load" });
      const request = { ...(all ? { all: true } : range), source };
      if (manual) {
        const view = document.createElement("canvas");
        view.className = "mx-auto block w-full max-w-3xl bg-black";
        view.setAttribute("aria-label", "비교할 두 사진에 노란색 테두리를 표시했어요.");
        const canvas = view.transferControlToOffscreen();
        display.current!.replaceChildren(view);
        w.postMessage({ ...request, canvas }, [canvas]);
      } else w.postMessage(request);
    } catch {
      display.current?.replaceChildren();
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
      <h3 className="admin-h2">중복 제외 집계</h3>
      <div className="flex flex-wrap gap-x-8 gap-y-2">
        <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm" disabled={busy}>
          <legend className="sr-only">분석 범위</legend>
          {[false, true].map((value) => (
            <label className="flex gap-2 items-center min-h-9" key={String(value)}>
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
        <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm" disabled={busy}>
          <legend className="sr-only">사진 출처</legend>
          {CAPTURE_SOURCES.map((value) => (
            <label key={value} className="flex gap-2 items-center min-h-9">
              <input
                type="radio"
                name="unique-source"
                checked={source === value}
                onChange={() => {
                  setSource(value);
                  setStatus(null);
                }}
              />
              {CAPTURE_LABEL[value]}
            </label>
          ))}
        </fieldset>
      </div>
      <p className="admin-help" data-testid="census-scope">
        {scope} · {source === "all" ? "부스와 휴대폰" : CAPTURE_LABEL[source]}
        {snapshot != null && " · " + kst(snapshot) + " KST 기준"}
      </p>
      <dl className="grid grid-cols-2 rounded-xl bg-ink/5 divide-x divide-ink/10">
        <Metric
          id={result ? "unique-result" : undefined}
          label="순인원 (추정)"
          value={totals?.unique ?? null}
          unit="명"
          help={totals?.unique != null ? "한 사람당 한 번" : pending}
        />
        <Metric
          id="census-groups"
          label="순촬영 (추정)"
          value={result?.groups ?? null}
          unit="건"
          help={result?.groups != null ? "같은 일행은 한 번" : pending}
        />
      </dl>
      <p className="admin-help">
        한 장의 모든 컷에서 한 사람을 한 번만 세요. 혼자 찍어도 한 일행이고, 한 명이라도 바뀌면 다른
        일행으로 세요. 얼굴이 가려지거나 서로 닮으면 오차가 생길 수 있어요.
      </p>
      {!busy && (
        <div className="print:hidden">
          <label className="flex items-center gap-2 text-sm font-semibold min-h-10">
            <input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} />
            집계 후 사진을 보며 중복 판정 검토
          </label>
          {manual && (
            <p className="admin-help">
              다른 사진에 나온 두 사람을 최대 {PEOPLE_CONFIG.review.maxPairs}쌍까지 비교해요. 답변은
              이번 집계에만 반영돼요. 화면을 가리면 취소되며, 검토 중 2분 동안 답변이 없으면
              그때까지의 결과로 마쳐요.
            </p>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 print:hidden">
        {busy ? (
          <button
            type="button"
            className="admin-btn admin-btn-quiet"
            onClick={() => {
              display.current?.replaceChildren();
              worker.current?.terminate();
              worker.current = null;
              setStatus({ phase: "cancelled" });
            }}
          >
            집계 중단
          </button>
        ) : (
          <button type="button" className="admin-btn admin-btn-primary" onClick={run}>
            {counts ? "다시 집계하기" : "촬영 인원 집계 시작"}
          </button>
        )}
        <span className="admin-help">얼굴 비교값은 이 기기에서만 사용하고 집계 후 지워요.</span>
      </div>
      <section
        className={question ? "admin-card p-3 print:hidden" : "hidden"}
        data-testid="review-panel"
      >
        <p role="status" className="admin-help">
          {question &&
            (waiting
              ? "다음 결과를 준비하고 있어요…"
              : "표본 " +
                (question.index + 1) +
                " / " +
                question.total +
                " · 확인 " +
                question.answered +
                "쌍")}
        </p>
        <h4 className="font-semibold my-2">노란 테두리 안의 두 사람은 같은 사람인가요?</h4>
        <div ref={display} className={waiting ? "invisible" : ""} />
        {question && (
          <fieldset disabled={waiting} className="grid grid-cols-2 gap-2 mt-3">
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={() => answer("same")}
            >
              같은 사람
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={() => answer("different")}
            >
              다른 사람
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-quiet"
              disabled={!question.index}
              onClick={() => answer("back")}
            >
              이전 쌍
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-quiet"
              onClick={() => answer("skip")}
            >
              잘 모르겠어요
            </button>
            <button
              type="button"
              className="admin-btn admin-btn-quiet col-span-2"
              onClick={() => answer("finish")}
            >
              여기까지 반영하고 마치기
            </button>
          </fieldset>
        )}
      </section>
      <div className="break-keep" role="status" aria-atomic="true">
        {status?.phase === "preparing" && <p>분석할 사진을 확인하고 있어요…</p>}
        {status?.phase === "error" && <p className="text-danger">{errors[status.reason]}</p>}
        {status?.phase === "cancelled" && <p>집계를 중단하고 비교값을 지웠어요.</p>}
        {progress && (
          <>
            <p>
              {progress.done === progress.records
                ? "사진 간 중복 확인 중"
                : progress.done
                  ? "사진 분석 중"
                  : "분석 모델 준비 중"}{" "}
              · {progress.done} / {progress.records}건
            </p>
            <progress
              className="w-full accent-current"
              max={Math.max(1, progress.records)}
              value={progress.done}
            />
            <p className="admin-help">완료할 때까지 이 화면을 열어 두세요.</p>
          </>
        )}
        {counts && result && totals && files !== null && (
          <>
            <p className="font-semibold" data-testid="census-summary">
              {records === 0
                ? "해당 기간에 저장된 촬영 기록이 없어요."
                : totals.unique === null
                  ? "인원 집계 불가 · 확인된 얼굴이 없어요."
                  : totals.incomplete || result.comparable < files
                    ? "일부 집계 · 확인된 인원과 비교 가능한 일행만 반영했어요."
                    : "모든 사진 분석 완료"}
            </p>
            {files > 0 && (
              <p className="admin-help">
                얼굴을 한 명 이상 찾은 사진 {result.identified}/{files}건 (
                {pct(result.identified, files)}) · 일행 비교 {result.comparable}/{files}건 (
                {pct(result.comparable, files)}). 사진 처리 비율이며 인원 판정의 정확도를 뜻하지
                않아요.
              </p>
            )}
          </>
        )}
      </div>
      {status?.phase === "complete" && totals?.unique != null && totals.unique > 0 && (
        <CensusAudit audit={status.audit} />
      )}
      <dl className="grid grid-cols-2 border-y border-ink/15 sm:grid-cols-3">
        <Metric
          id="census-records"
          label="저장 기록"
          value={records}
          unit="건"
          help="삭제·만료 기록 포함"
        />
        <Metric
          id="census-files"
          label="동일 파일 제외"
          value={busy ? null : files}
          unit="건"
          help={
            files === null || busy
              ? pending
              : "중복 저장 " + (counts?.copies ?? preview?.copies ?? 0) + "건 제외"
          }
        />
        <Metric
          id="census-attendances"
          label="연인원 (추정)"
          value={totals?.attendances ?? null}
          unit="명"
          help={totals?.attendances != null ? "서로 다른 사진별 인원 합" : pending}
        />
        {result && (
          <>
            <Metric
              id="census-retakes"
              label="같은 일행 재촬영"
              value={result.retakes}
              unit="건"
              help={
                result.retakes !== null && result.comparable
                  ? "비교한 사진의 " + pct(result.retakes, result.comparable)
                  : "첫 촬영 이후 횟수"
              }
            />
            <Metric
              id="census-returning"
              label="여러 번 찍은 사람"
              value={result.returningPeople}
              unit="명"
              help="두 장 이상에 나온 사람"
            />
            <Metric
              id="census-repeats"
              label="중복 참여"
              value={result.repeatAttendances}
              unit="회"
              help="연인원에서 순인원을 뺀 값"
            />
          </>
        )}
      </dl>
      {counts && result && files !== null && (
        <>
          {files > result.comparable && (
            <p className="admin-help">
              {files - result.comparable}건은 일행을 비교할 수 없었어요. 모든 컷에서 얼굴을 찾고
              처리한 사진만 비교하며, 같은 사람인지 구별하기 어려운 사진({result.ambiguous}건)도
              제외해요. 제외한 건을 재촬영으로 세지 않아요.
            </p>
          )}
          {!!counts.unverified && (
            <p className="admin-help">
              파일을 대조하지 못한 {counts.unverified}건은 각각 별도로 셌어요.
            </p>
          )}
          {result.overlapGroups !== null && result.comparable > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-semibold">
                참고 · 일행의 과반이 겹치는 사진을 묶으면{" "}
                <span data-testid="census-captures">
                  {result.overlapGroups.toLocaleString("ko-KR")}건
                </span>
              </summary>
              <p className="admin-help mt-2">
                두 사진에 나온 전체 인원의 절반을 초과해 공통으로 등장하면 한 묶음으로 봐요. 예를
                들어 두 명이 찍고 한 명이 합류하면 위의 순촬영은 2건, 이 기준은 1건이에요. 여러
                사진이 연달아 연결되면 다른 일행까지 합쳐질 수 있어요. 순인원과 재촬영 계산에는 이
                값을 쓰지 않아요.
              </p>
            </details>
          )}
          <DailyResults result={result} />
          <p className="admin-help">
            삭제·만료 {counts.unavailable}장 · 분석 실패 {counts.failed}장
            {counts.partial > 0 && " (일부 반영 " + counts.partial + "장)"} · 얼굴 미검출{" "}
            {counts.empty}장
            <br />
            중복 파일 제외 후 전체 컷 분석 {counts.checked}장 · 확인한 컷 {counts.shots}개 · 얼굴
            검출 {counts.appearances}회
          </p>
        </>
      )}
      {!counts && !busy && !!preview?.unverified && (
        <p className="admin-help">
          저장 기록만으로 대조할 수 없는 {preview.unverified}건은 집계 시 원본을 다시 확인해요.
        </p>
      )}
    </div>
  );
}
