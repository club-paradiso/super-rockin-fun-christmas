import { PEOPLE_CONFIG } from "@/config/people";
import type { Audit, Profile, Mistakes } from "@/lib/people/review";

const names = { standard: "기본", strict: "엄격", loose: "완화" };
const limits = {
  standard: PEOPLE_CONFIG.matching.primaryDistance,
  strict: PEOPLE_CONFIG.review.strictDistance,
  loose: PEOPLE_CONFIG.review.looseDistance,
};
const profiles: Profile[] = ["strict", "standard", "loose"];

function rate(n: number, total: number) {
  return total ? n + "/" + total + " (" + ((100 * n) / total).toFixed(1) + "%)" : "비교 쌍 없음";
}

function Errors({ title, scores }: { title: string; scores: Record<Profile, Mistakes> }) {
  return (
    <table className="w-full text-right text-sm tabular-nums">
      <caption className="pt-3 pb-1 text-left font-semibold">{title}</caption>
      <thead>
        <tr>
          <th className="text-left">기준</th>
          <th>다른 사람을 합침</th>
          <th>한 사람을 나눔</th>
        </tr>
      </thead>
      <tbody>
        {profiles.map((p) => {
          const m = scores[p];
          return (
            <tr key={p} className="border-t border-ink/15">
              <th scope="row" className="text-left py-2">
                {names[p]}
              </th>
              <td>{rate(m.merged, m.different)}</td>
              <td>{rate(m.split, m.same)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function CensusAudit({ audit }: { audit: Audit }) {
  const { counts, review, applied } = audit;
  const n = counts[applied];
  const values = Object.values(counts);
  const verified = review ? review.scores.standard.same + review.scores.standard.different : 0;
  const min = PEOPLE_CONFIG.review.minPerClassPerSplit;
  return (
    <section className="admin-card p-3 break-keep" data-testid="census-audit">
      <h4 className="font-semibold">판정 기준에 따른 순인원</h4>
      <dl className="grid grid-cols-3 divide-x divide-ink/15 text-center my-3">
        {(
          [
            ["최소", Math.min(...values)],
            ["대표", n],
            ["최대", Math.max(...values)],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm">{label}</dt>
            <dd className="text-lg tabular-nums font-bold">{value.toLocaleString("ko-KR")}명</dd>
          </div>
        ))}
      </dl>
      <p className="admin-help">
        사진 간 비교 기준 세 가지로 계산한 범위예요. 실제 인원은 범위를 벗어날 수 있어요. 대표값에는{" "}
        {names[applied]} 기준{verified > 0 ? "과 직접 확인한 판정" : ""}을 적용했어요.
      </p>
      {review && (
        <>
          <div className="mt-3 pt-3 border-t border-ink/15" data-testid="review-result">
            <h4 className="font-semibold">표본 검토 · {verified}쌍 확인</h4>
            {review.expired && (
              <p className="admin-help">입력 대기 시간이 지나 마지막 답변까지 반영했어요.</p>
            )}
            {review.offered === 0 ? (
              <p className="admin-help">서로 다른 사진에서 비교할 쌍을 찾지 못했어요.</p>
            ) : (
              <p className="admin-help">
                후보 {review.offered}쌍 · 건너뜀 {review.skipped}쌍 · 다시 열 수 없음{" "}
                {review.unavailable}쌍
              </p>
            )}
            {verified > 0 && (
              <>
                <p className="my-2 font-semibold tabular-nums">
                  검토 전 {audit.before}명 → 기준 적용 {review.tunedCount}명 → 직접 판정 반영 {n}명
                </p>
                <p className="admin-help">
                  기본 기준에서 다른 사람을 합친 경우{" "}
                  {rate(review.scores.standard.merged, review.scores.standard.different)} · 같은
                  사람을 나눈 경우 {rate(review.scores.standard.split, review.scores.standard.same)}
                </p>
                <p className="admin-help mt-2">
                  {!review.eligible
                    ? "표본이 부족해 기본 기준을 유지했어요."
                    : applied === "standard"
                      ? "검증 조건을 통과한 대안이 없어 기본 기준을 유지했어요."
                      : "두 표본에서 오류가 줄어 이번 집계에만 기준을 변경했어요."}{" "}
                  판정이 어려운 쌍을 포함해 골랐으므로 이 비율을 전체 사진에 적용할 수 없어요.
                </p>
              </>
            )}
          </div>
        </>
      )}
      <details className="text-sm mt-2">
        <summary className="font-semibold cursor-pointer py-1">기준별 결과와 검증 방법</summary>
        <p className="mt-2 tabular-nums">
          {profiles
            .map(
              (p) =>
                names[p] +
                " (" +
                limits[p].toFixed(2) +
                ") " +
                counts[p].toLocaleString("ko-KR") +
                "명",
            )
            .join(" · ")}
        </p>
        <p className="admin-help">
          숫자가 작으면 더 닮아야 같은 사람으로 봐요. 완화 기준에서는 후보가 비슷할 때 가장 가까운
          후보부터 비교해요. 한 사진 안의 컷을 비교하는 기준은 같아요.
        </p>
        {review && verified > 0 && (
          <>
            <Errors title="검토한 전체 표본 · 직접 보정 전" scores={review.scores} />
            <Errors title="기준 선택용 표본" scores={review.fit} />
            <Errors title="별도 검증용 표본" scores={review.check} />
            <p className="admin-help">
              분모는 직접 다른 사람 또는 같은 사람으로 답한 쌍의 수예요. 두 표본 각각에 같은 사람과
              다른 사람이 {min}쌍씩 이상 있어야 해요. 선택용 표본에서 고른 기준이 별도 검증에서도 두
              오류 중 하나 이상을 줄이고 다른 오류를 늘리지 않을 때만 적용해요.
            </p>
          </>
        )}
      </details>
    </section>
  );
}
