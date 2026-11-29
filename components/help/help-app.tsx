"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DELETION_SLOTS, INQUIRY_CONFIG, type DeletionSlot } from "@/config/inquiry";
import { BrandWordmark } from "@/components/brand";
import { HELP_COPY } from "@/lib/inquiry/copy";
import type { BlockReason } from "@/lib/inquiry/filter";
import type { VisitorState } from "@/lib/inquiry/service";
import type { InquiryLang, VisitorFaq, VisitorMessage, VisitorThread } from "@/lib/inquiry/types";

/**
 * 문의 채팅, the visitor's page (/help). One column, large type, buttons first: the readers
 * include elderly guests on their own phones.
 *
 *  - An FAQ button shows its stored answer at once, on the page. No request, no model.
 *  - A typed question is answered from the FAQ by the model, or a person is offered.
 *  - 「상담사 연결」 is on screen in every state.
 *
 * The conversation is kept by a random link token: in localStorage, and in the address after
 * "#" (the part of an address a browser never sends to a server), so the same phone comes back
 * to the same chat and the address itself is the 상담 링크. No name, phone or account is asked.
 */
const TOKEN_KEY = "ss.help.token";
const LANG_KEY = "ss.help.lang";
const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

const storage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null; // private mode, blocked storage: the chat still works for this page load
    }
  },
  set(key: string, value: string | null) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch {
      /* see get */
    }
  },
};

function tokenFromHash(): string | null {
  const m = window.location.hash.match(/^#c=([A-Za-z0-9_-]{32})$/);
  return m ? m[1]! : null;
}

function showTokenInAddress(token: string | null) {
  const url = new URL(window.location.href);
  url.hash = token ? `c=${token}` : "";
  window.history.replaceState(null, "", url);
}

type ApiError = { error: string; reason?: BlockReason };

async function call(
  token: string | null,
  init: { method: "GET" } | { method: "POST"; body: unknown },
  query = "",
): Promise<
  | { ok: true; data: { token?: string | null; state: VisitorState } }
  | { ok: false; error: ApiError }
> {
  try {
    const res = await fetch(`/api/help/thread${query}`, {
      method: init.method,
      cache: "no-store",
      headers: {
        ...(token ? { "x-help-token": token } : {}),
        ...(init.method === "POST" ? { "content-type": "application/json" } : {}),
      },
      body: init.method === "POST" ? JSON.stringify(init.body) : undefined,
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!res.ok || !json)
      return { ok: false, error: (json as ApiError | null) ?? { error: "network" } };
    // GET answers with the state itself; POST wraps it with the new token.
    return {
      ok: true,
      data: init.method === "GET" ? { state: json as unknown as VisitorState } : (json as never),
    };
  } catch {
    return { ok: false, error: { error: "network" } };
  }
}

/** A phone photo can be 10 MB: shrink it in the page before it is sent. */
async function shrinkImage(file: File, longEdge: number): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("decode"));
      el.src = url;
    });
    const scale = Math.min(1, longEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode"))), "image/jpeg", 0.85),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

function todayInSeoul(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: INQUIRY_CONFIG.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function HelpApp({ initial }: { initial: VisitorState | null }) {
  const [lang, setLang] = useState<InquiryLang>("ko");
  const [faqs, setFaqs] = useState<VisitorFaq[]>(initial?.faqs ?? []);
  const [staffed, setStaffed] = useState(initial?.staffed ?? true);
  const [thread, setThread] = useState<VisitorThread | null>(null);
  const [messages, setMessages] = useState<VisitorMessage[]>([]);
  const [openFaq, setOpenFaq] = useState<string | null>(null);
  const [faqShown, setFaqShown] = useState(true);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [down, setDown] = useState(initial === null);
  const [ready, setReady] = useState(false);

  const token = useRef<string | null>(null);
  const lastId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);
  const copy = HELP_COPY[lang];
  const other: InquiryLang = lang === "ko" ? "en" : "ko";

  /** Take in a server answer: new messages are appended once, in id order. */
  const absorb = useCallback((state: VisitorState, opts: { reset?: boolean } = {}) => {
    setDown(false);
    if (state.faqs) setFaqs(state.faqs);
    setStaffed(state.staffed);
    setThread(state.thread);
    setMessages((prev) => {
      const base = opts.reset ? [] : prev;
      const seen = new Set(base.map((m) => m.id));
      const merged = [...base, ...state.messages.filter((m) => !seen.has(m.id))];
      lastId.current = merged.reduce((max, m) => Math.max(max, m.id), 0);
      return merged;
    });
  }, []);

  const failed = useCallback(
    (error: ApiError) => {
      const c = HELP_COPY[lang];
      if (error.error === "blocked" && error.reason) setNotice(c.blocked[error.reason]);
      else if (error.error === "rate") setNotice(c.errors.rate);
      else if (error.error === "too_many") setNotice(c.errors.tooMany);
      else if (error.error === "image") setNotice(c.errors.image);
      else if (error.error === "closed") {
        setNotice(c.errors.closed);
        setThread((t) => (t ? { ...t, status: "closed" } : t));
      } else if (error.error === "unknown_thread") {
        // The conversation is gone (deleted after its time): start clean.
        token.current = null;
        storage.set(TOKEN_KEY, null);
        showTokenInAddress(null);
        lastId.current = 0;
        setThread(null);
        setMessages([]);
        setNotice(c.errors.closed);
      } else setNotice(c.errors.network);
    },
    [lang],
  );

  // First load: language, and the conversation this phone (or this link) already has.
  useEffect(() => {
    // After the first paint (the server rendered Korean): the effect only schedules.
    const boot = window.setTimeout(restore, 0);
    return () => window.clearTimeout(boot);
    function restore() {
      const saved = storage.get(LANG_KEY);
      const wanted: InquiryLang =
        saved === "ko" || saved === "en"
          ? saved
          : navigator.language.toLowerCase().startsWith("ko")
            ? "ko"
            : "en";
      setLang(wanted);
      setReady(true);
      const fromLink = tokenFromHash();
      const stored = storage.get(TOKEN_KEY);
      const t = fromLink ?? (stored && TOKEN_RE.test(stored) ? stored : null);
      if (!t) return;
      token.current = t;
      storage.set(TOKEN_KEY, t);
      showTokenInAddress(t);
      void call(t, { method: "GET" }).then((r) => {
        if (!r.ok) return;
        if (!r.data.state.thread) {
          token.current = null;
          storage.set(TOKEN_KEY, null);
          showTokenInAddress(null);
          return;
        }
        absorb(r.data.state, { reset: true });
        setFaqShown(false);
      });
    }
  }, [absorb]);

  useEffect(() => {
    document.documentElement.lang = lang;
    return () => {
      document.documentElement.lang = "ko";
    };
  }, [lang]);

  // New messages: asked for while the page is in front. Faster once a person is involved.
  const status = thread?.status ?? null;
  useEffect(() => {
    if (!status || status === "closed") return;
    const every = status === "open" ? INQUIRY_CONFIG.pollMs.open : INQUIRY_CONFIG.pollMs.handoff;
    let stopped = false;
    const tick = async () => {
      if (stopped || document.hidden || !token.current) return;
      const r = await call(token.current, { method: "GET" }, `?after=${lastId.current}`);
      if (stopped) return;
      if (r.ok) absorb(r.data.state);
      else if (r.error.error !== "network" && r.error.error !== "rate") failed(r.error);
    };
    const timer = window.setInterval(tick, every);
    const onShow = () => void tick();
    document.addEventListener("visibilitychange", onShow);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [status, absorb, failed]);

  const count = messages.length;
  useEffect(() => {
    if (count > 0) logEnd.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [count, thread?.status]);

  const act = useCallback(
    async (body: Record<string, unknown>): Promise<boolean> => {
      if (busy) return false;
      setBusy(true);
      setNotice(null);
      const r = await call(token.current, {
        method: "POST",
        body: { ...body, lang, after: lastId.current },
      });
      setBusy(false);
      if (!r.ok) {
        failed(r.error);
        return false;
      }
      if (r.data.token) {
        token.current = r.data.token;
        storage.set(TOKEN_KEY, r.data.token);
        showTokenInAddress(r.data.token);
      }
      absorb(r.data.state);
      return true;
    },
    [busy, lang, absorb, failed],
  );

  const startOver = useCallback(() => {
    token.current = null;
    storage.set(TOKEN_KEY, null);
    showTokenInAddress(null);
    lastId.current = 0;
    setThread(null);
    setMessages([]);
    setNotice(null);
    setFaqShown(true);
  }, []);

  const send = async () => {
    const text = draft.trim();
    if (!text) {
      setNotice(copy.blocked.empty);
      return;
    }
    if (thread?.status === "closed") startOver();
    setFaqShown(false);
    if (await act({ action: "message", text })) setDraft("");
  };

  const callStaff = async () => {
    if (thread?.status === "closed") startOver();
    setFaqShown(false);
    await act({ action: "staff" });
  };

  const chooseLang = (next: InquiryLang) => {
    setLang(next);
    storage.set(LANG_KEY, next);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      /* no clipboard: the address bar still holds the link */
    }
  };

  const handedOff = status === "waiting" || status === "active";
  const closed = status === "closed";
  const faqById = new Map(faqs.map((f) => [f.id, f]));
  const showFaqList = faqShown || messages.length === 0;

  return (
    <main
      className="help-root"
      data-testid="help-root"
      data-lang={lang}
      data-ready={ready ? "true" : undefined}
    >
      <header className="help-header">
        <div className="help-brand">
          <BrandWordmark className="text-[22px]" />
          <span className="help-brand-sub">{copy.pageTitle}</span>
        </div>
        {/* One button, named in the language it switches to: a guest who cannot read the page
            can still read their own language on it. */}
        <button
          type="button"
          className="help-lang-btn"
          lang={other}
          onClick={() => chooseLang(other)}
          data-testid={`help-lang-${other}`}
        >
          {HELP_COPY[other].langName}
        </button>
      </header>

      {!staffed && (
        <p className="help-banner" role="status" data-testid="help-off-hours">
          {copy.offHours}
        </p>
      )}

      {thread && (
        <p
          className="help-status"
          data-status={thread.status}
          role="status"
          data-testid="help-status"
        >
          <span className="help-status-dot" aria-hidden />
          <span>
            {thread.status === "open" ? copy.bot : copy.status[thread.status]}
            <span className="help-status-number"> · {copy.number(thread.number)}</span>
          </span>
        </p>
      )}

      <div className="help-scroll">
        {down ? (
          <p className="help-system" data-testid="help-down">
            {copy.errors.busy}
          </p>
        ) : showFaqList ? (
          <section aria-labelledby="help-faq-title" className="help-faq">
            {messages.length === 0 && (
              <>
                <h1 className="help-heading">{copy.heading}</h1>
                <p className="help-lead">{copy.lead}</p>
              </>
            )}
            <h2 id="help-faq-title" className="help-faq-title">
              {copy.faqTitle}
            </h2>
            <ul className="help-faq-list">
              {faqs.map((f) => {
                const open = openFaq === f.id;
                const answer = f.answer[lang].trim() || f.answer.ko.trim();
                return (
                  <li key={f.id}>
                    <button
                      type="button"
                      className="help-faq-btn"
                      aria-expanded={open}
                      aria-controls={`help-faq-${f.id}`}
                      onClick={() => setOpenFaq(open ? null : f.id)}
                      data-testid={`help-faq-${f.id}`}
                    >
                      <span>{f.question[lang] || f.question.ko}</span>
                      <span className="help-faq-mark" aria-hidden>
                        {open ? "−" : "+"}
                      </span>
                    </button>
                    {open && (
                      <div
                        id={`help-faq-${f.id}`}
                        className="help-faq-answer"
                        data-testid="help-faq-answer"
                        data-empty={answer ? undefined : "true"}
                      >
                        {answer || copy.askStaff}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ) : (
          <button
            type="button"
            className="help-link"
            onClick={() => setFaqShown(true)}
            data-testid="help-faq-more"
          >
            {copy.faqMore}
          </button>
        )}

        {messages.length > 0 && showFaqList && (
          <button type="button" className="help-link" onClick={() => setFaqShown(false)}>
            {copy.faqLess}
          </button>
        )}

        <ol className="help-log" role="log" aria-live="polite" data-testid="help-log">
          {messages.map((m) => {
            if (m.role === "system")
              return (
                <li key={m.id} className="help-system" data-code={m.code ?? undefined}>
                  {m.code ? copy.system[m.code] : m.body}
                </li>
              );
            const who =
              m.role === "visitor" ? copy.you : m.role === "staff" ? copy.staff : copy.bot;
            const text =
              m.kind === "image" ? copy.imageSent : m.code ? copy.system[m.code] : m.body;
            return (
              <li
                key={m.id}
                className="help-msg"
                data-role={m.role}
                data-code={m.code ?? undefined}
              >
                <span className="help-msg-who">{who}</span>
                <div className="help-bubble">{text}</div>
                {m.role === "bot" && m.faqIds.some((id) => faqById.has(id)) && (
                  <div className="help-related">
                    <span>{copy.related}</span>
                    {m.faqIds
                      .filter((id) => faqById.has(id))
                      .map((id) => (
                        <button
                          key={id}
                          type="button"
                          className="help-chip"
                          onClick={() => {
                            setFaqShown(true);
                            setOpenFaq(id);
                            document.getElementById("help-faq-title")?.scrollIntoView();
                          }}
                        >
                          {faqById.get(id)!.question[lang] || faqById.get(id)!.question.ko}
                        </button>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        {thread && thread.reason === "photo_delete" && !closed && (
          <DeletionForm
            lang={lang}
            sent={thread.deletionSent}
            busy={busy}
            onSubmit={(d) => act({ action: "deletion", ...d })}
            onAttach={async (file) => {
              setNotice(null);
              try {
                const blob = await shrinkImage(file, INQUIRY_CONFIG.attachment.longEdge);
                const res = await fetch(`/api/help/attachment?after=${lastId.current}`, {
                  method: "POST",
                  headers: { "x-help-token": token.current ?? "", "content-type": "image/jpeg" },
                  body: blob,
                });
                const json = (await res.json().catch(() => null)) as
                  ({ state?: VisitorState } & ApiError) | null;
                if (!res.ok || !json?.state) {
                  failed(json ?? { error: "network" });
                  return false;
                }
                absorb(json.state);
                return true;
              } catch {
                failed({ error: "image" });
                return false;
              }
            }}
          />
        )}

        {thread && !closed && (
          <p className="help-link-hint">
            {copy.linkHint}{" "}
            <button
              type="button"
              className="help-inline"
              onClick={copyLink}
              data-testid="help-copy-link"
            >
              {copied ? copy.copied : copy.copyLink}
            </button>
          </p>
        )}
        {/* On a short screen the privacy line sits here, at the end of the page, so the bar
            below leaves room to read (app/help/help.css). */}
        <p className="help-privacy help-privacy-inline">{copy.privacy}</p>
        <div ref={logEnd} />
      </div>

      <footer className="help-footer">
        {notice && (
          <p className="help-notice" role="alert" data-testid="help-notice">
            {notice}
          </p>
        )}
        <button
          type="button"
          className="help-btn help-btn-secondary"
          onClick={callStaff}
          disabled={busy || handedOff}
          data-testid="help-staff"
        >
          {handedOff ? copy.handoffDone : copy.handoff}
        </button>
        {closed ? (
          <button
            type="button"
            className="help-btn help-btn-primary"
            onClick={startOver}
            data-testid="help-new"
          >
            {copy.newChat}
          </button>
        ) : (
          <form
            className="help-compose"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <label className="sr-only" htmlFor="help-input">
              {copy.inputLabel}
            </label>
            <textarea
              id="help-input"
              className="help-input"
              rows={1}
              value={draft}
              maxLength={INQUIRY_CONFIG.maxMessageChars}
              placeholder={copy.inputPlaceholder}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
              data-testid="help-input"
            />
            <button
              type="submit"
              className="help-btn help-btn-primary help-send"
              disabled={busy}
              data-testid="help-send"
            >
              {busy ? copy.sending : copy.send}
            </button>
          </form>
        )}
        <p className="help-privacy help-privacy-bar" data-testid="help-privacy">
          {copy.privacy}
        </p>
      </footer>
    </main>
  );
}

function DeletionForm({
  lang,
  sent,
  busy,
  onSubmit,
  onAttach,
}: {
  lang: InquiryLang;
  sent: boolean;
  busy: boolean;
  onSubmit: (d: { date: string | null; slot: DeletionSlot; note: string }) => Promise<boolean>;
  onAttach: (file: File) => Promise<boolean>;
}) {
  const c = HELP_COPY[lang].deletion;
  const [date, setDate] = useState(() => {
    const today = todayInSeoul();
    const { start, end } = INQUIRY_CONFIG.event;
    return today < start ? start : today > end ? end : today;
  });
  const [unknownDate, setUnknownDate] = useState(false);
  const [slot, setSlot] = useState<DeletionSlot>("unknown");
  const [note, setNote] = useState("");
  const [attached, setAttached] = useState(0);
  const [uploading, setUploading] = useState(false);

  if (sent)
    return (
      <p className="help-system" data-testid="help-deletion-sent">
        {c.sent}
      </p>
    );
  return (
    <form
      className="help-card"
      data-testid="help-deletion"
      onSubmit={(e) => {
        e.preventDefault();
        void onSubmit({ date: unknownDate ? null : date, slot, note });
      }}
    >
      <h2 className="help-card-title">{c.title}</h2>
      <p className="help-card-lead">{c.lead}</p>

      <label className="help-field">
        <span>{c.date}</span>
        <input
          type="date"
          className="help-input"
          value={date}
          min={INQUIRY_CONFIG.event.start}
          max={INQUIRY_CONFIG.event.end}
          disabled={unknownDate}
          onChange={(e) => setDate(e.target.value)}
          data-testid="help-deletion-date"
        />
      </label>
      <label className="help-check">
        <input
          type="checkbox"
          checked={unknownDate}
          onChange={(e) => setUnknownDate(e.target.checked)}
        />
        <span>{c.dateUnknown}</span>
      </label>

      <fieldset className="help-field">
        <legend>{c.slot}</legend>
        <div className="help-slots">
          {DELETION_SLOTS.map((s) => (
            <button
              key={s}
              type="button"
              className="help-slot"
              aria-pressed={slot === s}
              onClick={() => setSlot(s)}
              data-testid={`help-slot-${s}`}
            >
              {c.slots[s]}
            </button>
          ))}
        </div>
      </fieldset>

      <label className="help-field">
        <span>{c.note}</span>
        <textarea
          className="help-input"
          rows={2}
          maxLength={300}
          value={note}
          placeholder={c.notePlaceholder}
          onChange={(e) => setNote(e.target.value)}
        />
      </label>

      <label className="help-field">
        <span>{attached > 0 ? `${c.attached} (${attached})` : c.attach}</span>
        <input
          type="file"
          accept="image/*"
          className="help-file"
          disabled={uploading || attached >= INQUIRY_CONFIG.limits.attachments}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setUploading(true);
            if (await onAttach(file)) setAttached((n) => n + 1);
            setUploading(false);
          }}
          data-testid="help-deletion-file"
        />
      </label>

      <button
        type="submit"
        className="help-btn help-btn-secondary"
        disabled={busy || uploading}
        data-testid="help-deletion-submit"
      >
        {c.submit}
      </button>
    </form>
  );
}
