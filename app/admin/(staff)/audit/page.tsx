import { formatTime, stateLabel } from "@/components/admin/labels";
import { listAudit } from "@/lib/ops/admin";
import { requireStaff } from "@/lib/staff-auth/page";

export const dynamic = "force-dynamic";

const ACTION: Record<string, string> = {
  approve: "승인",
  reject: "반려",
  hide: "숨김",
  unhide: "다시 보이기",
  reopen: "다시 검수",
  delete: "삭제",
  // D95: the AI's two entries. The actor is always "시스템"; a person's action is never these.
  ai_approve: "AI 자동 승인",
  ai_flag: "AI 주의 표시",
  retention_delete: "보관 기간 만료 삭제",
  guest_consent_yes: "방문객 미디어월 동의",
  guest_consent_direct: "방문객 동의 · 검수 없이 즉시 게시",
  guest_consent_no: "방문객 미디어월 거절",
  mobile_upload_consent: "휴대폰 사진 접수 (미디어월 동의)",
  hub_import: "허브로 가져감 (클라우드 사본 삭제)",
  hub_delete: "허브에서 삭제 (클라우드 사본 삭제)",
  rotate_token: "QR 다시 발급",
  rename_kiosk: "키오스크 이름 변경",
  revoke_kiosk: "키오스크 등록 해제",
  create_enrollment_code: "등록 코드 생성",
  use_enrollment_code: "등록 코드 사용",
  update_settings: "설정 변경",
  add_staff: "스태프 추가",
  deactivate_staff: "스태프 비활성화",
  activate_staff: "스태프 활성화",
  update_staff: "스태프 정보 변경",
};

/** Append-only history of every state-changing action (read-only views are not logged). */
export default async function AuditPage() {
  await requireStaff();
  const events = await listAudit({ limit: 200 });
  return (
    <div className="flex flex-col gap-4">
      <h1 className="admin-h1">기록</h1>
      <p className="text-base text-ink/75">최근 200건 · 수정·삭제할 수 없는 기록이에요.</p>
      <ol className="flex flex-col gap-2" data-testid="audit-list">
        {events.map((e) => (
          <li
            key={e.id}
            className="admin-card flex flex-wrap items-baseline gap-x-3 gap-y-1 p-3 text-base"
            data-testid="audit-item"
            data-action={e.action}
          >
            <span className="font-mono text-ink/75">{formatTime(e.occurredAt)}</span>
            <strong className="text-base">
              {ACTION[e.action] ?? e.action}
              {e.details?.wall_public === true && " (공개 미디어월 포함)"}
            </strong>
            <span className="text-ink/75">{e.actorLabel}</span>
            {e.fromState && e.toState && e.subjectType === "photo" && (
              <span>
                {stateLabel(e.fromState)} → {stateLabel(e.toState)}
              </span>
            )}
            <span className="font-mono text-sm text-ink/75">
              {e.subjectType}:{e.subjectId.slice(0, 8)}
            </span>
            {e.note && <span className="w-full text-ink/75">메모: {e.note}</span>}
          </li>
        ))}
      </ol>
    </div>
  );
}
