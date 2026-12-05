"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { AiOverview } from "@/lib/ops/admin";
import type { EventSettings, ModerationMode } from "@/lib/storage/types";
import { REASON_LABEL_KO } from "@/config/moderation";
import { errorText, postJson } from "./api";
import { ConfirmDialog } from "./confirm-dialog";
import { ago, formatTime } from "./labels";

/**
 * Who approves photos for the wall, and how the automatic check is doing (D95).
 *
 * Three modes: AI review, manual review, and explicitly enabled direct posting for new booth
 * consents. Turning on AI asks about external processing; direct posting asks about no pre-review. Everything shown is measured here; the usage figure is our own count, labelled as an
 * estimate of the provider's quota, never as its balance.
 */
export function AiReviewPanel({
  ai,
  settings,
  compact = false,
}: {
  ai: AiOverview;
  settings: Pick<
    EventSettings,
    "pauseSubmissions" | "pauseWall" | "showHoldingScreen" | "moderationMode"
  >;
  compact?: boolean;
}) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const busy = saving || refreshing;
  const [confirming, setConfirming] = useState<"auto" | "direct" | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function set(mode: ModerationMode) {
    setSaving(true);
    setMessage(null);
    const res = await postJson<{ settings?: { moderationMode?: string } }>("/api/admin/settings", {
      moderationMode: mode,
    });
    let confirmed = res.ok && res.data?.settings?.moderationMode === mode;
    let failure = res.ok ? "변경 여부를 확인할 수 없어요." : errorText(res.error);
    if (!confirmed && (res.ok || (!res.ok && (res.status === 0 || res.status >= 500)))) {
      // A disconnected browser can lose a response after the setting was committed.
      try {
        const read = await fetch("/api/admin/settings", {
          credentials: "same-origin",
          cache: "no-store",
        });
        const data = read.ok
          ? ((await read.json()) as { settings?: { moderationMode?: string } })
          : null;
        confirmed = data?.settings?.moderationMode === mode;
        failure = "변경 여부를 확인할 수 없어요. 연결을 확인한 뒤 다시 시도해 주세요.";
        if (data?.settings?.moderationMode && !confirmed)
          failure = "설정이 변경되지 않았어요. 다시 시도해 주세요.";
      } catch {
        failure = "변경 여부를 확인할 수 없어요. 연결을 확인한 뒤 다시 시도해 주세요.";
      }
    }
    setSaving(false);
    setConfirming(null);
    setMessage({
      ok: confirmed,
      text: confirmed
        ? mode === "auto"
          ? "자동 확인을 켰어요. 지금부터 미디어월에 동의한 사진을 AI가 먼저 봐요."
          : mode === "direct"
            ? "AI 검수를 껐어요. 새 현장 사진은 동의하면 검수 없이 바로 게시돼요."
            : "수동 검수로 바꿨어요. 새 게시 신청은 사람이 확인해요."
        : failure,
    });
    if (confirmed) startTransition(() => router.refresh());
  }

  const auto = settings.moderationMode === "auto";
  const direct = settings.moderationMode === "direct";
  const active = auto && ai.configured;
  const blackout = settings.pauseWall || settings.showHoldingScreen;
  const usedUp = ai.usage.requests >= ai.dailyLimit && ai.dailyLimit > 0;
  const nearLimit = !usedUp && ai.dailyLimit > 0 && ai.usage.requests >= ai.dailyLimit * 0.8;
  const failing =
    ai.usage.lastFailureAt !== null &&
    (ai.usage.lastSuccessAt === null || ai.usage.lastFailureAt > ai.usage.lastSuccessAt);
  const waiting = ai.pending.QUEUED;
  const forPeople = Object.entries(ai.pending)
    .filter(([status]) => status !== "QUEUED")
    .reduce((n, [, count]) => n + count, 0);

  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="ai-review-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 className="admin-h2">AI 자동 검수</h2>
        <p className="flex items-center gap-1.5 text-sm font-semibold" data-testid="ai-mode">
          <span
            aria-hidden
            className={`size-2 shrink-0 rounded-full ${active ? "bg-approve" : "bg-ink/40"}`}
          />
          {direct ? "검수 없이 즉시 게시" : active ? "자동 확인 (AI) + 사람" : "사람이 모두 확인"}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-backdrop p-3">
        <div>
          <p className="text-lg font-bold" data-testid="ai-switch-state">
            {auto
              ? ai.configured
                ? "켜짐"
                : "켜짐 · 서비스 확인 불가"
              : direct
                ? "꺼짐 · 즉시 게시"
                : "꺼짐 · 수동 검수"}
          </p>
          <p className="text-sm text-ink/75">
            {auto
              ? "안전한 사진 자동 승인"
              : direct
                ? "새 현장 사진은 동의 즉시 게시"
                : "스태프 직접 승인"}
          </p>
        </div>
        <button
          type="button"
          className={`admin-btn ${auto ? "admin-btn-quiet" : "admin-btn-primary"}`}
          disabled={busy || (!auto && !ai.configured)}
          onClick={() => setConfirming(auto ? "direct" : "auto")}
          data-testid="ai-mode-toggle"
        >
          {busy ? "변경 중…" : auto ? "AI 끄기 · 즉시 게시" : "AI 검수 켜기"}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {!direct && !auto && (
          <button
            type="button"
            className="admin-btn admin-btn-quiet"
            disabled={busy}
            onClick={() => setConfirming("direct")}
            data-testid="direct-mode-toggle"
          >
            즉시 게시로 전환
          </button>
        )}
        {(auto || direct) && (
          <button
            type="button"
            className="admin-btn admin-btn-quiet"
            disabled={busy}
            onClick={() => void set("manual")}
            data-testid="manual-mode-toggle"
          >
            수동 검수로 전환
          </button>
        )}
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="ai-mode-message"
        >
          {message.text}
        </p>
      )}

      {/* The one line a volunteer reads first: what is happening to photos right now. */}
      <ul className="flex flex-col gap-1 text-base" data-testid="operating-mode">
        {blackout && (
          <li className="font-semibold text-danger">
            미디어월에서 사진을 모두 내린 상태예요 (긴급 제어가 켜져 있어요).
          </li>
        )}
        {settings.pauseSubmissions && (
          <li className="font-semibold text-danger">새 게시 신청을 받지 않는 중이에요.</li>
        )}
        <li>
          {direct
            ? "새 현장 사진은 동의하면 사전 검수 없이 게시돼요. 기존 대기 사진과 휴대폰 업로드는 사람이 확인해요."
            : active
              ? "AI가 문제없다고 본 사진만 바로 승인돼요. 나머지는 검수 대기로 와요."
              : "모든 사진이 검수 대기로 오고, 스태프가 승인해야 미디어월에 나와요."}
        </li>
      </ul>

      {!ai.configured ? (
        <p className="admin-help" data-testid="ai-not-configured">
          AI 서비스 설정 또는 상태를 확인할 수 없어요.
          {ai.problem && (
            <>
              <br />
              <span className="text-danger">설정 오류 (기술 담당에게 전달): {ai.problem}</span>
            </>
          )}
        </p>
      ) : compact ? null : (
        <>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-base">
            <dt className="text-ink/75">AI 서비스</dt>
            <dd data-testid="ai-health">
              {ai.pausedUntil ? (
                <span className="text-danger">
                  응답이 없어 잠시 쉬는 중 ({formatTime(ai.pausedUntil)}까지). 사진은 검수 대기로
                  와요.
                </span>
              ) : failing ? (
                <span className="text-danger">
                  마지막 확인이 실패했어요 ({ago(ai.usage.lastFailureAt)}
                  {ai.usage.lastFailureReason
                    ? ` · ${REASON_LABEL_KO[ai.usage.lastFailureReason] ?? "오류"}`
                    : ""}
                  )
                </span>
              ) : ai.usage.lastSuccessAt ? (
                <>정상 · 마지막 확인 {ago(ai.usage.lastSuccessAt)}</>
              ) : (
                "오늘 아직 확인한 사진이 없어요"
              )}
            </dd>
            <dt className="text-ink/75">오늘 사용량</dt>
            <dd className={usedUp || nearLimit ? "text-danger" : undefined} data-testid="ai-usage">
              {ai.usage.requests} / {ai.dailyLimit}회 (이 서버가 센 추정치)
              {usedUp &&
                (ai.fallback
                  ? " · 한도를 다 써서 남은 사진은 보조 AI가 확인해요"
                  : " · 한도를 다 써서 남은 사진은 사람이 확인해요")}
              {nearLimit && " · 한도에 가까워요"}
            </dd>
            <dt className="text-ink/75">보조 AI</dt>
            <dd data-testid="ai-fallback">
              {ai.fallback ? (
                ai.primaryOffUntil ? (
                  <>
                    사용 중 · 기본 AI가 사용량 제한에 걸려 {formatTime(ai.primaryOffUntil)}까지 보조
                    AI가 확인해요
                  </>
                ) : usedUp ? (
                  "사용 중 · 오늘 기본 AI 한도를 다 써서 보조 AI가 확인해요"
                ) : (
                  "대기 중 · 기본 AI 한도가 다 차거나 사용량 제한에 걸리면 넘겨받아요"
                )
              ) : (
                "없음 · 기본 AI가 막히면 사람이 확인해요"
              )}
              {ai.fallbackProblem && (
                <>
                  <br />
                  <span className="text-danger" data-testid="ai-fallback-problem">
                    보조 AI 설정 오류 (기술 담당에게 전달): {ai.fallbackProblem}
                  </span>
                </>
              )}
            </dd>
            <dt className="text-ink/75">오늘 결과</dt>
            <dd>
              자동 승인 {ai.usage.approved} · 주의 표시 {ai.usage.flagged} · 실패 {ai.usage.failed}
            </dd>
            <dt className="text-ink/75">지금 대기</dt>
            <dd data-testid="ai-pending">
              AI 확인 중 {waiting} · 사람 확인 필요 {forPeople}
            </dd>
          </dl>
          <p className="admin-help">
            {ai.provider} · {ai.model}
            {ai.fallback && (
              <>
                {" "}
                → 보조 {ai.fallback.provider} · {ai.fallback.model}
                {ai.fallback.sequential ? " (한 컷씩)" : ""}
              </>
            )}
          </p>
        </>
      )}
      <ConfirmDialog
        open={confirming !== null}
        title={confirming === "direct" ? "AI 검수를 끄고 즉시 게시할까요?" : "자동 확인을 켤까요?"}
        confirmLabel={confirming === "direct" ? "즉시 게시로 전환" : "켜기"}
        busy={busy}
        onConfirm={() => confirming && void set(confirming)}
        onCancel={() => setConfirming(null)}
      >
        {confirming === "direct" ? (
          <p>
            새 현장 촬영 사진은 미디어월 동의 즉시 AI와 사람의 사전 검수 없이 게시돼요. 기존 보류
            사진과 휴대폰 업로드는 그대로 검수 대기에 남아요. 운영자가 화면을 지켜보고 부적절한
            사진을 바로 숨겨 주세요.
          </p>
        ) : (
          <>
            <p>켜면 미디어월에 동의한 사진의 작은 사본이 외부 AI 서비스로 전송돼요.</p>
            <p className="mt-2">
              AI는 틀릴 수 있어요. 켠 뒤에도 미디어월을 지켜보고, 이상한 사진은 바로 숨겨 주세요.
            </p>
          </>
        )}
      </ConfirmDialog>
    </section>
  );
}
