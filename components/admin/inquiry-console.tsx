"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DELETION_SLOTS, INQUIRY_CONFIG } from "@/config/inquiry";
import type { ConsoleData, StaffMessage, StaffThread } from "@/lib/inquiry/admin";
import { HELP_COPY, REASON_KO, SLOT_KO } from "@/lib/inquiry/copy";
import type { ThreadStatus } from "@/lib/inquiry/types";
import type { StaffPhotoView } from "@/lib/ops/admin";
import { errorText, postJson } from "./api";
import { ConfirmDialog } from "./confirm-dialog";
import { ago, formatTime } from "./labels";
import { PhotoCard } from "./photo-card";

const STATUS_KO: Record<ThreadStatus, string> = {
  waiting: "대기",
  active: "상담 중",
  open: "자동 안내",
  closed: "종료",
};
const STATUS_TONE: Record<ThreadStatus, string> = {
  waiting: "bg-alert text-button-text",
  active: "bg-approve text-button-text",
  open: "bg-ink/10 text-ink/75",
  closed: "bg-ink/10 text-ink/75",
};
const INCIDENT_KO = { ai_error: "자동 답변 실패", telegram_error: "텔레그램 알림 실패" } as const;

/**
 * Ask now and then every `ms` while the page is in front. The first call is a timer too, so the
 * effect itself only subscribes.
 */
function usePolling(fn: () => void, ms: number, on = true) {
  useEffect(() => {
    if (!on) return;
    const first = window.setTimeout(fn, 0);
    const timer = window.setInterval(() => {
      if (!document.hidden) fn();
    }, ms);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [fn, ms, on]);
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    if (res.status === 401) window.location.replace("/admin/login");
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * The staff console for 문의 채팅. Left: every conversation, the ones waiting for a person
 * first. Right: the open conversation, where an answer typed here reaches the visitor exactly as
 * one sent from Telegram does (the same conversation, the same "STUDIO SHALOM 스태프").
 */
export function InquiryConsole({ initialThread }: { initialThread: string | null }) {
  const [data, setData] = useState<ConsoleData | null>(null);
  const [selected, setSelected] = useState<string | null>(initialThread);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = useCallback(async () => {
    const next = await getJson<ConsoleData>("/api/admin/inquiries");
    setLoadFailed(next === null);
    if (next) setData(next);
  }, []);

  usePolling(load, INQUIRY_CONFIG.staffPollMs);

  const waiting = data?.threads.filter((t) => t.status === "waiting").length ?? 0;
  const current = data?.threads.find((t) => t.id === selected) ?? null;

  return (
    <div className="flex flex-col gap-4" data-testid="inquiry-console">
      {data && <SetupCard data={data} />}
      {loadFailed && (
        <p className="admin-card border-danger p-3 text-sm font-semibold text-danger" role="alert">
          문의 목록을 불러오지 못했어요. 잠시 뒤 자동으로 다시 시도해요.
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
        <section
          className={`admin-card overflow-hidden ${selected ? "hidden lg:block" : ""}`}
          aria-label="상담 목록"
        >
          <h2 className="admin-h2 border-b border-ink/15 px-4 py-3">
            상담 목록
            {waiting > 0 && (
              <span
                className="admin-chip ml-2 bg-alert text-button-text"
                data-testid="waiting-count"
              >
                대기 {waiting}
              </span>
            )}
          </h2>
          {data && data.threads.length === 0 && (
            <p className="admin-help p-4">아직 들어온 문의가 없어요.</p>
          )}
          <ul className="max-h-[70vh] divide-y divide-ink/10 overflow-y-auto">
            {data?.threads.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  className={`flex w-full flex-col gap-1 px-4 py-3 text-left active:bg-ink/10 ${
                    t.id === selected ? "bg-ink/10" : ""
                  }`}
                  onClick={() => setSelected(t.id)}
                  aria-current={t.id === selected ? "true" : undefined}
                  data-testid={`thread-${t.number}`}
                >
                  <span className="flex items-center gap-2 text-base font-bold">
                    #{t.number}
                    <span className={`admin-chip ${STATUS_TONE[t.status]}`}>
                      {STATUS_KO[t.status]}
                    </span>
                    {t.lang === "en" && <span className="admin-chip bg-ink/10 text-ink">EN</span>}
                  </span>
                  <span className="text-sm text-ink/75">
                    {t.reason ? REASON_KO[t.reason] : "자동 안내만"} · {ago(t.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {selected ? (
          <ThreadView
            key={selected}
            id={selected}
            summary={current}
            onBack={() => setSelected(null)}
            onChanged={load}
          />
        ) : (
          <section className="admin-card hidden items-center justify-center p-10 lg:flex">
            <p className="admin-help">왼쪽에서 상담을 고르세요.</p>
          </section>
        )}
      </div>
    </div>
  );
}

function SetupCard({ data }: { data: ConsoleData }) {
  const { setup, incidents } = data;
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function telegram(action: "status" | "register" | "test") {
    setBusy(action);
    setResult(null);
    const res = await postJson<{
      registered?: boolean;
      url?: string;
      pending?: number;
      lastError?: string | null;
      sent?: boolean;
    }>("/api/admin/inquiries/telegram", { action });
    setBusy(null);
    if (!res.ok) {
      setResult({ ok: false, text: errorText(res.error) });
      return;
    }
    const d = res.data;
    setResult(
      d.sent
        ? { ok: true, text: "테스트 알림을 보냈어요. 텔레그램 채팅방을 확인하세요." }
        : d.registered
          ? {
              ok: !d.lastError,
              text: `웹훅 등록됨 · 대기 ${d.pending ?? 0}건${d.lastError ? ` · 최근 오류: ${d.lastError}` : ""}`,
            }
          : {
              ok: false,
              text: d.url
                ? `웹훅이 다른 주소로 등록돼 있어요: ${d.url}`
                : "웹훅이 아직 등록되지 않았어요. ‘웹훅 등록’을 누르세요.",
            },
    );
  }

  const tone = (state: "on" | "off" | "problem") =>
    state === "on" ? "bg-approve text-button-text" : "bg-alert text-button-text";
  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="inquiry-setup">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[15px]">
        <span className="flex items-center gap-2">
          <span className={`admin-chip ${tone(setup.telegram)}`}>
            텔레그램{" "}
            {setup.telegram === "on" ? "연결됨" : setup.telegram === "off" ? "미설정" : "설정 오류"}
          </span>
          <span className={`admin-chip ${tone(setup.ai)}`} data-testid="inquiry-ai-state">
            자동 답변 {setup.ai === "on" ? "켜짐" : setup.ai === "off" ? "꺼짐" : "설정 오류"}
          </span>
          {setup.aiName && <span className="text-sm text-ink/75">{setup.aiName}</span>}
        </span>
        {setup.telegram === "on" && (
          <span className="flex flex-wrap gap-2">
            {(
              [
                ["status", "웹훅 상태"],
                ["register", "웹훅 등록"],
                ["test", "테스트 알림"],
              ] as const
            ).map(([action, label]) => (
              <button
                key={action}
                type="button"
                className="admin-btn admin-btn-quiet min-h-10 text-sm"
                onClick={() => telegram(action)}
                disabled={busy !== null}
                data-testid={`telegram-${action}`}
              >
                {busy === action ? "확인 중…" : label}
              </button>
            ))}
          </span>
        )}
      </div>
      {result && (
        <p
          className={`text-sm font-semibold ${result.ok ? "text-approve" : "text-danger"}`}
          role="status"
          data-testid="telegram-result"
        >
          {result.text}
        </p>
      )}
      {setup.telegram === "off" && (
        <p className="admin-help">
          텔레그램이 설정되지 않아 알림이 가지 않아요. 상담은 이 화면에서만 확인할 수 있어요.
          (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, TELEGRAM_WEBHOOK_SECRET)
        </p>
      )}
      {setup.ai === "off" && (
        <p className="admin-help">
          자동 답변이 꺼져 있어요. 방문자는 FAQ 버튼과 상담사 연결만 쓸 수 있어요.
          (HELP_AI_PROVIDER)
        </p>
      )}
      {[setup.telegramProblem, setup.aiProblem, setup.aiFallbackProblem]
        .filter((p): p is string => !!p)
        .map((p) => (
          <p key={p} className="text-sm font-semibold text-danger" role="alert">
            설정 오류: {p}
          </p>
        ))}
      {incidents.length > 0 && (
        <div
          className="rounded-[10px] border border-danger p-3 text-sm text-danger"
          role="alert"
          data-testid="inquiry-incidents"
        >
          <p className="font-bold">최근 24시간 오류 {incidents.length}건</p>
          <ul className="mt-1 flex flex-col gap-0.5">
            {incidents.slice(0, 5).map((i) => (
              <li key={i.id}>
                {formatTime(i.at)} · {INCIDENT_KO[i.kind]} ({i.code})
              </li>
            ))}
          </ul>
          <p className="mt-1 text-ink/75">
            자동 답변이 실패하면 방문자에게 “지금은 자동 답변이 어려워요”가 보이고 FAQ와 상담사
            연결로 안내돼요.
          </p>
        </div>
      )}
    </section>
  );
}

function ThreadView({
  id,
  summary,
  onBack,
  onChanged,
}: {
  id: string;
  summary: StaffThread | null;
  onBack: () => void;
  onChanged: () => void;
}) {
  const [thread, setThread] = useState<StaffThread | null>(summary);
  const [messages, setMessages] = useState<StaffMessage[]>([]);
  const [missing, setMissing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const lastId = useRef(0);
  const end = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await getJson<{ thread: StaffThread; messages: StaffMessage[] }>(
      `/api/admin/inquiries/${id}?after=${lastId.current}`,
    );
    if (!res) {
      if (lastId.current === 0) setMissing(true);
      return;
    }
    setMissing(false);
    setThread(res.thread);
    if (res.messages.length === 0) return;
    setMessages((prev) => {
      const seen = new Set(prev.map((m) => m.id));
      const merged = [...prev, ...res.messages.filter((m) => !seen.has(m.id))];
      lastId.current = merged.reduce((max, m) => Math.max(max, m.id), 0);
      return merged;
    });
  }, [id]);

  usePolling(load, INQUIRY_CONFIG.staffPollMs);

  const count = messages.length;
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [count]);

  async function act(action: "reply" | "note" | "close") {
    setBusy(true);
    setError(null);
    const res = await postJson(`/api/admin/inquiries/${id}`, { action, text: draft });
    setBusy(false);
    setConfirmClose(false);
    if (!res.ok) {
      setError(errorText(res.error));
      return;
    }
    if (action !== "close") setDraft("");
    await load();
    onChanged();
  }

  if (missing)
    return (
      <section className="admin-card p-6">
        <button type="button" className="admin-btn admin-btn-quiet lg:hidden" onClick={onBack}>
          ← 목록
        </button>
        <p className="admin-help mt-3">
          이 상담을 찾을 수 없어요. 보관 기간이 지나 지워졌을 수 있어요.
        </p>
      </section>
    );

  const closed = thread?.status === "closed";
  return (
    <section className="admin-card flex min-w-0 flex-col" data-testid="inquiry-thread">
      <header className="flex flex-wrap items-center gap-2 border-b border-ink/15 px-4 py-3">
        <button
          type="button"
          className="admin-btn admin-btn-quiet min-h-10 lg:hidden"
          onClick={onBack}
        >
          ← 목록
        </button>
        <h2 className="admin-h2">상담 #{thread?.number ?? "…"}</h2>
        {thread && (
          <>
            <span
              className={`admin-chip ${STATUS_TONE[thread.status]}`}
              data-testid="thread-status"
            >
              {STATUS_KO[thread.status]}
            </span>
            <span className="text-sm text-ink/75">
              {thread.reason ? REASON_KO[thread.reason] : "자동 안내만"} ·{" "}
              {thread.lang === "ko" ? "한국어" : "English"} · 시작 {formatTime(thread.createdAt)}
            </span>
          </>
        )}
      </header>

      <ol
        className="flex max-h-[52vh] min-h-40 flex-col gap-3 overflow-y-auto px-4 py-4"
        data-testid="thread-log"
      >
        {messages.map((m) => (
          <MessageRow key={m.id} threadId={id} m={m} />
        ))}
        <div ref={end} />
      </ol>

      {thread && (thread.reason === "photo_delete" || thread.deletion) && (
        <DeletionPanel thread={thread} />
      )}

      <footer className="flex flex-col gap-2 border-t border-ink/15 p-4">
        {closed ? (
          <p className="admin-help">끝난 상담이에요. 메모는 계속 남길 수 있어요.</p>
        ) : (
          <p className="admin-help">
            방문자에게는 <strong>STUDIO SHALOM 스태프</strong>로 보여요. 이름·연락처는 묻지 마세요.
          </p>
        )}
        <label className="sr-only" htmlFor="inquiry-reply">
          답변 또는 메모
        </label>
        <textarea
          id="inquiry-reply"
          className="admin-input py-2.5 leading-relaxed"
          rows={3}
          maxLength={1500}
          value={draft}
          placeholder={closed ? "메모 (방문자에게 안 보임)" : "방문자에게 보낼 답변, 또는 메모"}
          onChange={(e) => setDraft(e.target.value)}
          data-testid="inquiry-reply"
        />
        {error && (
          <p className="text-sm font-semibold text-danger" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {!closed && (
            <button
              type="button"
              className="admin-btn admin-btn-primary"
              onClick={() => act("reply")}
              disabled={busy || !draft.trim()}
              data-testid="inquiry-send"
            >
              방문자에게 보내기
            </button>
          )}
          <button
            type="button"
            className="admin-btn admin-btn-quiet"
            onClick={() => act("note")}
            disabled={busy || !draft.trim()}
            data-testid="inquiry-note"
          >
            메모로 저장
          </button>
          {!closed && (
            <button
              type="button"
              className="admin-btn admin-btn-quiet ml-auto text-danger"
              onClick={() => setConfirmClose(true)}
              disabled={busy}
              data-testid="inquiry-close"
            >
              상담 종료
            </button>
          )}
        </div>
      </footer>

      <ConfirmDialog
        open={confirmClose}
        title="상담을 종료할까요?"
        confirmLabel="종료"
        danger
        busy={busy}
        onCancel={() => setConfirmClose(false)}
        onConfirm={() => act("close")}
      >
        방문자 화면에 “상담이 끝났어요”가 보이고, 이 상담에는 더 답할 수 없어요.
      </ConfirmDialog>
    </section>
  );
}

function MessageRow({ threadId, m }: { threadId: string; m: StaffMessage }) {
  const who =
    m.role === "visitor"
      ? "방문자"
      : m.role === "bot"
        ? "자동 안내"
        : m.role === "staff"
          ? `스태프${m.staffLabel ? ` · ${m.staffLabel}` : ""}`
          : m.role === "note"
            ? `메모${m.staffLabel ? ` · ${m.staffLabel}` : ""} · 방문자에게 안 보임`
            : "안내";
  const text = m.code ? HELP_COPY.ko.system[m.code] : m.body;
  const tone =
    m.role === "visitor"
      ? "border-ink/30 bg-backdrop/50"
      : m.role === "staff"
        ? "border-2 border-ink bg-paper"
        : m.role === "note"
          ? "border-dashed border-alert bg-paper text-alert"
          : "border-ink/15 bg-paper text-ink/80";
  return (
    <li className="flex flex-col gap-1" data-role={m.role} data-testid={`msg-${m.role}`}>
      <span className="text-[13px] font-semibold text-ink/75">
        {who} · {formatTime(m.at)}
      </span>
      {m.kind === "image" ? (
        <a
          href={`/api/admin/inquiries/${threadId}/attachment/${m.id}`}
          target="_blank"
          rel="noreferrer"
          className="block w-fit"
        >
          {/* A visitor's screenshot from the private bucket, through the staff-only route. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/admin/inquiries/${threadId}/attachment/${m.id}`}
            alt="방문자가 보낸 캡처"
            className="max-h-72 rounded-[10px] border border-ink/20"
          />
        </a>
      ) : (
        <p
          className={`w-fit max-w-full rounded-[10px] border px-3 py-2 text-base whitespace-pre-line ${tone}`}
        >
          {text}
        </p>
      )}
    </li>
  );
}

/**
 * A request to remove a photo. The visitor's day, hour and note; photos taken in that hour for
 * staff to look through; and the ordinary 숨기기 / 삭제 buttons on each (PhotoCard). Nothing
 * is matched or removed automatically: a person recognises the photo and presses the button.
 */
function DeletionPanel({ thread }: { thread: StaffThread }) {
  const d = thread.deletion;
  const [date, setDate] = useState(d?.date ?? "");
  const [slot, setSlot] = useState<string>(d?.slot && d.slot !== "unknown" ? d.slot : "");
  const [photos, setPhotos] = useState<StaffPhotoView[] | null>(null);
  const [open, setOpen] = useState(false);
  const [given, setGiven] = useState(d?.at ?? null);

  // The visitor's answer arrives after the panel is first shown: take it once.
  if (d && d.at !== given) {
    setGiven(d.at);
    setDate(d.date ?? "");
    setSlot(d.slot !== "unknown" ? d.slot : "");
  }

  const load = useCallback(async () => {
    if (!date) return;
    const q = new URLSearchParams({ date, ...(slot ? { slot } : { slot: "all" }) });
    const res = await getJson<{ photos: StaffPhotoView[] }>(
      `/api/admin/inquiries/${thread.id}/candidates?${q}`,
    );
    setPhotos(res?.photos ?? []);
  }, [thread.id, date, slot]);

  // A card's own button changes the photo; the list is read again to show the new state.
  usePolling(load, 5_000, open);

  return (
    <div
      className="flex flex-col gap-3 border-t border-ink/15 bg-backdrop/40 p-4"
      data-testid="deletion-panel"
    >
      <h3 className="admin-h2">사진 삭제 요청</h3>
      <p className="text-[15px]" data-testid="deletion-info">
        {d ? (
          <>
            방문자가 알려 준 정보: <strong>{d.date ?? "날짜 모름"}</strong> ·{" "}
            <strong>{SLOT_KO[d.slot]}</strong>
            {d.note ? ` · “${d.note}”` : ""}
          </>
        ) : (
          "방문자가 아직 날짜와 시간을 보내지 않았어요."
        )}
      </p>
      <p className="admin-help">
        처리 순서: ① 아래에서 그 시간대 사진을 열고 ② 방문자가 보낸 캡처·설명과 같은 사진인지 직접
        확인한 뒤 ③ 그 사진의 ‘숨기기’(미디어월에서만 내림) 또는 ‘삭제’(되돌릴 수 없음)를 누르고 ④
        방문자에게 처리했다고 답하세요. 자동으로 지워지는 사진은 없어요.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm text-ink/75">
          날짜
          <input
            type="date"
            className="admin-input"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            data-testid="candidate-date"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-ink/75">
          시간대
          <select
            className="admin-input"
            value={slot}
            onChange={(e) => setSlot(e.target.value)}
            data-testid="candidate-slot"
          >
            <option value="">하루 전체</option>
            {DELETION_SLOTS.filter((s) => s !== "unknown").map((s) => (
              <option key={s} value={s}>
                {SLOT_KO[s]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          onClick={() => {
            setOpen(true);
            void load();
          }}
          disabled={!date}
          data-testid="candidate-load"
        >
          이 시간대 사진 보기
        </button>
      </div>
      {open && photos && (
        <>
          <p className="text-sm font-semibold" data-testid="candidate-count">
            {photos.length === 0
              ? "이 서버에는 그 시간대 사진이 없어요. 현장 허브(노트북)의 관리자 화면 ‘사진’에서도 확인하세요."
              : `후보 ${photos.length}장 (최대 ${INQUIRY_CONFIG.candidateLimit}장)`}
          </p>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {photos.map((p) => (
              <PhotoCard key={p.id} photo={p} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
