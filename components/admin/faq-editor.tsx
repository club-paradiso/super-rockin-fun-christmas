"use client";

import { useState } from "react";
import type { Faq } from "@/lib/inquiry/types";
import { errorText, postJson } from "./api";
import { ConfirmDialog } from "./confirm-dialog";

type Draft = {
  id: string | null;
  question: { ko: string; en: string };
  answer: { ko: string; en: string };
  hidden: boolean;
};

const blank: Draft = {
  id: null,
  question: { ko: "", en: "" },
  answer: { ko: "", en: "" },
  hidden: false,
};

/**
 * FAQ entries: add, change, hide, delete, reorder. Every action is one POST to /api/admin/faq,
 * which answers with the whole list as it now stands; the visitor page and the automatic
 * answers read the same store, so a saved change is live at once.
 */
export function FaqEditor({ initial }: { initial: Faq[] }) {
  const [faqs, setFaqs] = useState(initial);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [toDelete, setToDelete] = useState<Faq | null>(null);

  async function send(body: unknown): Promise<boolean> {
    setBusy(true);
    setError(null);
    setSaved(false);
    const res = await postJson<{ faqs: Faq[] }>("/api/admin/faq", body);
    setBusy(false);
    if (!res.ok) {
      setError(errorText(res.error));
      return false;
    }
    setFaqs(res.data.faqs);
    setSaved(true);
    return true;
  }

  const move = (index: number, by: -1 | 1) => {
    const ids = faqs.map((f) => f.id);
    const to = index + by;
    if (to < 0 || to >= ids.length) return;
    [ids[index], ids[to]] = [ids[to]!, ids[index]!];
    void send({ action: "order", ids });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="faq-editor">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          onClick={() => setDraft({ ...blank })}
          disabled={busy || draft !== null}
          data-testid="faq-add"
        >
          새 질문 추가
        </button>
        {saved && (
          <span
            className="text-sm font-semibold text-approve"
            role="status"
            data-testid="faq-saved"
          >
            저장했어요. 문의 화면에 바로 반영돼요.
          </span>
        )}
        {error && (
          <span className="text-sm font-semibold text-danger" role="alert">
            {error}
          </span>
        )}
      </div>

      {draft && draft.id === null && (
        <FaqForm
          draft={draft}
          busy={busy}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={async () => {
            if (await send({ action: "save", faq: draft })) setDraft(null);
          }}
        />
      )}

      <ol className="flex flex-col gap-2">
        {faqs.map((f, i) => (
          <li key={f.id} className="admin-card p-3" data-testid={`faq-row-${f.id}`}>
            {draft?.id === f.id ? (
              <FaqForm
                draft={draft}
                busy={busy}
                onChange={setDraft}
                onCancel={() => setDraft(null)}
                onSave={async () => {
                  if (await send({ action: "save", faq: draft })) setDraft(null);
                }}
                onDelete={() => setToDelete(f)}
              />
            ) : (
              <div className="flex items-start gap-3">
                <div className="flex shrink-0 flex-col gap-1">
                  <button
                    type="button"
                    className="admin-btn admin-btn-quiet min-h-9 px-2 text-sm"
                    onClick={() => move(i, -1)}
                    disabled={busy || i === 0}
                    aria-label={`${f.question.ko} 위로`}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    className="admin-btn admin-btn-quiet min-h-9 px-2 text-sm"
                    onClick={() => move(i, 1)}
                    disabled={busy || i === faqs.length - 1}
                    aria-label={`${f.question.ko} 아래로`}
                  >
                    ▼
                  </button>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-base font-bold">
                    {f.question.ko}
                    {f.hidden && <span className="admin-chip bg-ink/10 text-ink/75">숨김</span>}
                    {!f.answer.ko.trim() && (
                      <span className="admin-chip bg-alert text-button-text">
                        답 없음 · 스태프 문의로 안내
                      </span>
                    )}
                    {f.answer.ko.trim() && !f.answer.en.trim() && (
                      <span className="admin-chip bg-ink/10 text-alert">영어 답 없음</span>
                    )}
                  </p>
                  <p className="mt-1 line-clamp-2 text-sm whitespace-pre-line text-ink/75">
                    {f.answer.ko || "(비어 있음)"}
                  </p>
                </div>
                <button
                  type="button"
                  className="admin-btn admin-btn-quiet shrink-0"
                  onClick={() =>
                    setDraft({
                      id: f.id,
                      question: { ...f.question },
                      answer: { ...f.answer },
                      hidden: f.hidden,
                    })
                  }
                  disabled={busy || draft !== null}
                  data-testid={`faq-edit-${f.id}`}
                >
                  수정
                </button>
              </div>
            )}
          </li>
        ))}
      </ol>

      <ConfirmDialog
        open={toDelete !== null}
        title="이 질문을 지울까요?"
        confirmLabel="지우기"
        danger
        busy={busy}
        onCancel={() => setToDelete(null)}
        onConfirm={async () => {
          if (toDelete && (await send({ action: "delete", id: toDelete.id }))) setDraft(null);
          setToDelete(null);
        }}
      >
        “{toDelete?.question.ko}” 항목이 문의 화면에서 사라져요. 잠깐 감추려면 지우지 말고 ‘숨김’을
        켜세요.
      </ConfirmDialog>
    </div>
  );
}

function FaqForm({
  draft,
  busy,
  onChange,
  onSave,
  onCancel,
  onDelete,
}: {
  draft: Draft;
  busy: boolean;
  onChange: (d: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  const field = (
    label: string,
    value: string,
    set: (v: string) => void,
    opts: { rows?: number; max: number; testId: string; lang?: string },
  ) => (
    <label className="flex flex-col gap-1 text-sm font-semibold text-ink/75">
      {label}
      {opts.rows ? (
        <textarea
          className="admin-input py-2.5 leading-relaxed"
          rows={opts.rows}
          maxLength={opts.max}
          value={value}
          lang={opts.lang}
          onChange={(e) => set(e.target.value)}
          data-testid={opts.testId}
        />
      ) : (
        <input
          className="admin-input"
          maxLength={opts.max}
          value={value}
          lang={opts.lang}
          onChange={(e) => set(e.target.value)}
          data-testid={opts.testId}
        />
      )}
    </label>
  );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSave();
      }}
      data-testid="faq-form"
    >
      <div className="grid gap-3 md:grid-cols-2">
        {field(
          "질문 (한국어)",
          draft.question.ko,
          (ko) => onChange({ ...draft, question: { ...draft.question, ko } }),
          { max: 120, testId: "faq-q-ko" },
        )}
        {field(
          "Question (English)",
          draft.question.en,
          (en) => onChange({ ...draft, question: { ...draft.question, en } }),
          { max: 160, testId: "faq-q-en", lang: "en" },
        )}
        {field(
          "답 (한국어) · 비우면 “스태프에게 문의”",
          draft.answer.ko,
          (ko) => onChange({ ...draft, answer: { ...draft.answer, ko } }),
          { rows: 6, max: 1200, testId: "faq-a-ko" },
        )}
        {field(
          "Answer (English)",
          draft.answer.en,
          (en) => onChange({ ...draft, answer: { ...draft.answer, en } }),
          { rows: 6, max: 1600, testId: "faq-a-en", lang: "en" },
        )}
      </div>
      <label className="flex min-h-11 items-center gap-2.5 text-base">
        <input
          type="checkbox"
          className="h-5 w-5 accent-button"
          checked={draft.hidden}
          onChange={(e) => onChange({ ...draft, hidden: e.target.checked })}
          data-testid="faq-hidden"
        />
        숨김 (문의 화면과 자동 답변에서 빼기)
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="admin-btn admin-btn-primary"
          disabled={busy}
          data-testid="faq-save"
        >
          저장
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          onClick={onCancel}
          disabled={busy}
        >
          취소
        </button>
        {onDelete && (
          <button
            type="button"
            className="admin-btn admin-btn-quiet ml-auto text-danger"
            onClick={onDelete}
            disabled={busy}
            data-testid="faq-delete"
          >
            지우기
          </button>
        )}
      </div>
    </form>
  );
}
