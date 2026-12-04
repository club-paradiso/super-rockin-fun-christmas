"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ENTRANCE_EFFECTS, ENTRANCE_INFO, type EntranceEffect } from "@/config/wall-entrance";
import type { StaffPhotoView } from "@/lib/ops/admin";
import type { ModerationAction } from "@/lib/ops/moderation";
import { errorText, postJson } from "./api";
import { ConfirmDialog } from "./confirm-dialog";
import { ACTION_LABEL, AI_LABEL, AI_TONE, STATUS_LABEL, STATUS_TONE, formatTime } from "./labels";
import { QrRecovery } from "./qr-recovery";

const ACTION_STYLE: Record<ModerationAction, string> = {
  approve: "admin-btn-approve",
  reject: "admin-btn-quiet",
  hide: "admin-btn-quiet",
  unhide: "admin-btn-approve",
  reopen: "admin-btn-quiet",
  delete: "admin-btn-danger",
};

/**
 * One photo with its allowed actions. Thumbnails come from the staff-only image proxy (small
 * review copy, never the full JPEG). Delete always goes through a confirmation dialog; hiding
 * from the wall asks first and can be undone for a few seconds (Figma A2, A3).
 */
const UNDO_HIDE_MS = 5_000;
/** After 「지금 띄우기」 the button rests this long, then the photo can be called up again. */
const SHOW_NOW_REST_MS = 8_000;

export function PhotoCard({
  photo,
  showRecovery = false,
  primaryOnly = false,
  selected,
  onSelect,
}: {
  photo: StaffPhotoView;
  showRecovery?: boolean;
  /** Moderation queue: just approve / reject, as big as possible. */
  primaryOnly?: boolean;
  /** 「게시 중」: the card can be ticked for taking several photos down at once. */
  selected?: boolean;
  onSelect?: (id: string) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<ModerationAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmHide, setConfirmHide] = useState(false);
  const [undoHide, setUndoHide] = useState(false);
  const [shownNow, setShownNow] = useState(false);
  // 「등장 효과」 (D133) for this one call; "" = the way this photo's template is set.
  const [showEffect, setShowEffect] = useState<EntranceEffect | "">("");

  useEffect(() => {
    if (!shownNow) return;
    const timer = setTimeout(() => setShownNow(false), SHOW_NOW_REST_MS);
    return () => clearTimeout(timer);
  }, [shownNow]);

  useEffect(() => {
    if (!undoHide) return;
    const timer = setTimeout(() => setUndoHide(false), UNDO_HIDE_MS);
    return () => clearTimeout(timer);
  }, [undoHide]);

  const actions = primaryOnly
    ? photo.actions.filter((a) => a === "approve" || a === "reject")
    : photo.actions;

  async function run(action: ModerationAction) {
    setBusy(action);
    setError(null);
    const res = await postJson(`/api/admin/photos/${photo.id}/moderate`, {
      action,
      ...(action === "delete" ? { confirm: "DELETE" } : {}),
    });
    setBusy(null);
    setConfirmDelete(false);
    setConfirmHide(false);
    if (!res.ok) setError(errorText(res.error));
    setUndoHide(res.ok && action === "hide");
    router.refresh();
  }

  function ask(action: ModerationAction) {
    if (action === "delete") setConfirmDelete(true);
    else if (action === "hide") setConfirmHide(true);
    else void run(action);
  }

  async function showNow() {
    setError(null);
    const res = await postJson(
      `/api/admin/photos/${photo.id}/show-now`,
      showEffect ? { effect: showEffect } : {},
    );
    if (res.ok) setShownNow(true);
    else setError(errorText(res.error));
  }

  return (
    <article
      className="admin-card flex flex-col overflow-hidden"
      data-testid="photo-card"
      data-photo-id={photo.id}
      data-status={photo.status}
      data-source={photo.source}
      data-selected={onSelect ? String(Boolean(selected)) : undefined}
    >
      <div className="relative flex h-72 items-center justify-center bg-backdrop">
        {onSelect && (
          // The whole picture is the target: easy to tick many in a row on a phone.
          <button
            type="button"
            role="checkbox"
            aria-checked={Boolean(selected)}
            aria-label={`${photo.sessionShort} 사진 선택`}
            onClick={() => onSelect(photo.id)}
            className={`absolute inset-0 z-10 flex items-start justify-start p-3 ${
              selected ? "ring-4 ring-inset ring-danger" : ""
            }`}
            data-testid="photo-select"
          >
            <span
              aria-hidden
              className={`flex size-10 items-center justify-center rounded-lg border-2 text-xl font-bold ${
                selected
                  ? "border-danger bg-danger text-button-text"
                  : "border-ink/60 bg-paper/90 text-transparent"
              }`}
            >
              ✓
            </span>
          </button>
        )}
        {photo.deleted ? (
          <p className="text-base text-ink/75">이미지 삭제됨</p>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element -- private staff-only proxy, no caching
          <img
            src={`/api/admin/photos/${photo.id}/image?variant=thumb`}
            alt={`${formatTime(photo.createdAt)} 촬영 사진`}
            loading="lazy"
            className="max-h-full w-auto"
          />
        )}
      </div>
      <div className="flex flex-1 flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`admin-chip ${STATUS_TONE[photo.status]}`} data-testid="photo-status">
            {STATUS_LABEL[photo.status]}
          </span>
          <span
            className={`admin-chip ${
              photo.source === "mobile" ? "bg-alert text-button-text" : "bg-ink/15"
            }`}
            data-testid="photo-source"
          >
            {photo.source === "mobile" ? "휴대폰 사진" : "현장 촬영"}
          </span>
          {photo.wallConsent && <span className="admin-chip bg-ink/15">미디어월 동의</span>}
          {photo.wallEligible && (
            <span className="admin-chip bg-approve/15 text-approve">미디어월 게시 가능</span>
          )}
          {photo.ai && (
            <span
              className={`admin-chip ${AI_TONE[photo.ai.status]}`}
              data-testid="photo-ai"
              data-ai={photo.ai.status}
            >
              {photo.ai.approvedByAi ? "AI가 승인" : AI_LABEL[photo.ai.status]}
            </span>
          )}
        </div>
        {/* What the AI named, in our own fixed words. A hint for the person deciding, not a fact. */}
        {photo.ai && photo.ai.notes.length > 0 && (
          <p
            className={`text-base ${photo.ai.status === "UNSAFE" ? "font-semibold text-danger" : "text-ink/75"}`}
            data-testid="photo-ai-notes"
          >
            {photo.ai.status === "UNSAFE" ? "AI가 본 것: " : ""}
            {photo.ai.notes.join(" · ")}
          </p>
        )}
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-base text-ink/75">
          <dt>{photo.source === "mobile" ? "접수" : "촬영"}</dt>
          <dd className="text-ink">{formatTime(photo.createdAt)}</dd>
          <dt>프레임</dt>
          <dd className="text-ink">{photo.frameLabel}</dd>
          <dt>키오스크</dt>
          <dd className="text-ink">{photo.kioskLabel ?? "—"}</dd>
          <dt>세션</dt>
          <dd className="font-mono text-ink">{photo.sessionShort}</dd>
          <dt>링크</dt>
          <dd className="text-ink">
            {photo.source === "mobile"
              ? "없음 (방문객 휴대폰 사진)"
              : photo.linkActive
                ? `유효 (${formatTime(photo.tokenExpiresAt)}까지)`
                : "만료/삭제"}
          </dd>
        </dl>
        {error && (
          <p role="alert" className="text-base text-danger">
            {error}
          </p>
        )}
        <div className="mt-auto flex flex-wrap gap-2">
          {actions.map((a) => (
            <button
              key={a}
              type="button"
              disabled={busy !== null}
              onClick={() => ask(a)}
              className={`admin-btn ${ACTION_STYLE[a]} flex-1`}
              data-testid={`action-${a}`}
            >
              {busy === a ? "…" : ACTION_LABEL[a]}
            </button>
          ))}
        </div>
        {photo.wallEligible && !primaryOnly && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-backdrop p-2">
            <label className="flex flex-1 items-center gap-2 text-base">
              <span className="shrink-0">등장 효과</span>
              <select
                className="admin-input min-w-0 flex-1"
                value={showEffect}
                onChange={(e) => setShowEffect(e.target.value as EntranceEffect | "")}
                data-testid="show-now-effect"
              >
                <option value="">틀 설정대로</option>
                {ENTRANCE_EFFECTS.map((effect) => (
                  <option key={effect} value={effect}>
                    {ENTRANCE_INFO[effect].label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy !== null || shownNow}
              onClick={showNow}
              className="admin-btn admin-btn-primary"
              data-testid="action-show-now"
            >
              {shownNow ? "곧 미디어월에 나와요" : "지금 띄우기"}
            </button>
          </div>
        )}
        {undoHide && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 rounded-lg bg-backdrop p-3"
            data-testid="undo-hide"
          >
            <span className="text-base">{photo.sessionShort} 사진을 숨겼어요.</span>
            <button
              type="button"
              className="admin-btn admin-btn-quiet min-h-12"
              disabled={busy !== null}
              onClick={() => run("unhide")}
            >
              되돌리기
            </button>
          </div>
        )}
        {showRecovery && photo.canShowQrAgain && <QrRecovery photoId={photo.id} />}
      </div>
      <ConfirmDialog
        open={confirmHide}
        title={`${photo.sessionShort} 사진을 미디어월에서 숨길까요?`}
        confirmLabel="숨기기"
        danger
        busy={busy === "hide"}
        onConfirm={() => run("hide")}
        onCancel={() => setConfirmHide(false)}
      >
        이 사진만 바로 빠지고, 다른 사진은 그대로 돌아가요.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmDelete}
        title="사진을 삭제할까요?"
        confirmLabel="영구 삭제"
        danger
        busy={busy === "delete"}
        onConfirm={() => run("delete")}
        onCancel={() => setConfirmDelete(false)}
      >
        {photo.source === "mobile"
          ? "이미지가 즉시 지워지고 미디어월에도 다시 나오지 않아요. 되돌릴 수 없어요."
          : "이미지가 즉시 지워지고, 방문객의 QR 링크도 더 이상 열리지 않아요. 되돌릴 수 없어요."}
      </ConfirmDialog>
    </article>
  );
}
