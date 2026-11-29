import type { ReviewAlertOverview } from "@/lib/notify/review-alerts";
import { formatTime } from "./labels";
import { alertProblemText } from "./review-alert-text";
import { ReviewAlertMinutes } from "./review-alert-minutes";
import { ReviewAlertTest } from "./review-alert-test";

/**
 * 검수 알림 (텔레그램): on or off, the last message that went out, the last failure. A failure
 * newer than the last success is shown as an error, never folded into "정상".
 */
export function ReviewAlertStatus({
  status,
  renotifyMinutes,
  editable = false,
}: {
  status: ReviewAlertOverview;
  renotifyMinutes: number;
  /** 설정 page: the wait can be changed here. */
  editable?: boolean;
}) {
  const failing =
    !!status.lastFailureAt &&
    (!status.lastSuccessAt || status.lastFailureAt > status.lastSuccessAt);
  const problems = [
    status.problem && alertProblemText(status.problem),
    failing && status.lastFailureCode && alertProblemText(status.lastFailureCode),
    status.storageProblem && alertProblemText(status.storageProblem),
  ].filter(Boolean) as string[];
  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="review-alerts">
      <div>
        <h2 className="text-2xl font-bold">검수 알림 (텔레그램)</h2>
        <p className="mt-1 text-base text-ink/75">
          사람 확인이 필요한 사진이 생기면 서버가 바로 텔레그램 방에 사진과 바로가기를 보내요.
          아무도 처리하지 않으면 {renotifyMinutes}분마다 다시 알려요. 이 화면을 열어 둘 필요는
          없어요.
        </p>
      </div>
      <p
        className={`text-lg font-bold ${problems.length ? "text-danger" : ""}`}
        data-testid="review-alerts-state"
      >
        {!status.configured ? "꺼짐" : problems.length ? "문제 있음" : "켜짐"}
      </p>
      {problems.map((text) => (
        <p
          key={text}
          role="alert"
          className="text-base text-danger"
          data-testid="review-alerts-problem"
        >
          {text}
        </p>
      ))}
      <p className="text-base text-ink/75">
        마지막으로 보낸 알림: {formatTime(status.lastSuccessAt)}
        {status.lastFailureAt ? ` · 마지막 실패: ${formatTime(status.lastFailureAt)}` : ""}
      </p>
      {status.configured && <ReviewAlertTest />}
      {editable && <ReviewAlertMinutes minutes={renotifyMinutes} />}
    </section>
  );
}
