"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { DELETION_SLOTS, INQUIRY_CONFIG, type DeletionSlot } from "@/config/inquiry";
import { HELP_COPY } from "@/lib/inquiry/copy";
import type { BlockReason } from "@/lib/inquiry/filter";
import type { VisitorState } from "@/lib/inquiry/service";
import type { InquiryLang, VisitorMessage, VisitorThread } from "@/lib/inquiry/types";
import {
  HELP_PATHS,
  HelpFrame,
  TOKEN_KEY,
  storage,
  storedToken,
  tokenFromHash,
  useHelpLang,
} from "./shared";

/**
 * 문의하기 (/help/chat): the chatbot first, a person only when that did not solve it (D129, a
 * user decision, 2026-11-29).
 *
 *  - A typed question is answered from the FAQ by the model (lib/inquiry/service.ts).
 *  - 「상담사 연결」 is offered under the conversation once the chatbot has answered, never before
 *    the first question. The server decides (`thread.canCallStaff`); this page only shows it.
 *  - Some words call a person at once (a photo to take down, something broken, a complaint):
 *    that is the server's rule too, and nothing here changes it.
 *
 * One column, large type: the readers include elderly guests on their own phones.
 */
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

/**
 * The keyboard: Android Chrome shrinks the page for it (the viewport asks for that); iOS Safari
 * slides the page up instead and would hide the field's own bar. Where the browser reports the
 * visible height, the page takes exactly that height while the keyboard is up.
 */
function useVisibleHeight() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const apply = () => {
      const covered = window.innerHeight - vv.height > 120;
      if (covered) {
        root.style.setProperty("--help-vh", `${Math.round(vv.height)}px`);
        window.scrollTo(0, 0);
      } else root.style.removeProperty("--help-vh");
    };
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    return () => {
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      root.style.removeProperty("--help-vh");
    };
  }, []);
}

export function HelpChat({ initial }: { initial: VisitorState | null }) {
  const { lang, ready, setLang } = useHelpLang();
  const [staffed, setStaffed] = useState(initial?.staffed ?? true);
  const [thread, setThread] = useState<VisitorThread | null>(null);
  const [messages, setMessages] = useState<VisitorMessage[]>([]);
  const [draft, setDraft] = useState("");
  /** The question just sent, shown at once while the answer is on its way. */
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const down = initial === null;

  const token = useRef<string | null>(null);
  const lastId = useRef(0);
  const logEnd = useRef<HTMLDivElement>(null);
  const copy = HELP_COPY[lang];
  const faqs = initial?.faqs ?? [];
  useVisibleHeight();

  /** Take in a server answer: new messages are appended once, in id order. */
  const absorb = useCallback((state: VisitorState, opts: { reset?: boolean } = {}) => {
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

  const forget = useCallback(() => {
    token.current = null;
    storage.set(TOKEN_KEY, null);
    showTokenInAddress(null);
    lastId.current = 0;
    setThread(null);
    setMessages([]);
  }, []);

  const failed = useCallback(
    (error: ApiError) => {
      const c = HELP_COPY[lang];
      if (error.error === "blocked" && error.reason) setNotice(c.blocked[error.reason]);
      else if (error.error === "rate") setNotice(c.errors.rate);
      else if (error.error === "too_many") setNotice(c.errors.tooMany);
      else if (error.error === "image") setNotice(c.errors.image);
      else if (error.error === "ask_first") setNotice(c.errors.askFirst);
      else if (error.error === "closed") {
        setNotice(c.errors.closed);
        setThread((t) => (t ? { ...t, status: "closed", canCallStaff: false } : t));
      } else if (error.error === "unknown_thread") {
        // The conversation is gone (deleted after its time): start clean.
        forget();
        setNotice(c.errors.closed);
      } else setNotice(c.errors.network);
    },
    [lang, forget],
  );

  // First load: the conversation this phone (or this link) already has.
  useEffect(() => {
    const boot = window.setTimeout(() => {
      const t = tokenFromHash() ?? storedToken();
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
      });
    }, 0);
    return () => window.clearTimeout(boot);
  }, [absorb]);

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
  const waitingForAnswer = busy && pending !== null;
  useEffect(() => {
    if (count > 0 || waitingForAnswer)
      logEnd.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [count, waitingForAnswer, thread?.status]);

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
    forget();
    setNotice(null);
  }, [forget]);

  const send = async () => {
    const text = draft.trim();
    if (!text) {
      setNotice(copy.blocked.empty);
      return;
    }
    if (busy) return;
    if (thread?.status === "closed") startOver();
    setPending(text);
    setDraft("");
    const sent = await act({ action: "message", text });
    setPending(null);
    // Not sent (refused, no connection): the words go back in the box, nothing is lost.
    if (!sent) setDraft(text);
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

  return (
    <HelpFrame
      view="chat"
      lang={lang}
      ready={ready}
      onLang={setLang}
      staffed={staffed}
      title={copy.chatTitle}
    >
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
        {down && (
          <p className="help-system" data-testid="help-down">
            {copy.errors.busy}
          </p>
        )}
        {messages.length === 0 && (
          <div className="help-intro" data-testid="help-intro">
            <div className="help-msg" data-role="bot">
              <span className="help-msg-who">{copy.bot}</span>
              <div className="help-bubble">{copy.chatIntro}</div>
            </div>
            <Link href={HELP_PATHS.faq} className="help-chip" data-testid="help-intro-faq">
              {copy.chatIntroFaq}
            </Link>
          </div>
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
                        <Link key={id} href={`${HELP_PATHS.faq}?open=${id}`} className="help-chip">
                          {faqById.get(id)!.question[lang] || faqById.get(id)!.question.ko}
                        </Link>
                      ))}
                  </div>
                )}
              </li>
            );
          })}
          {waitingForAnswer && (
            <li className="help-msg" data-role="visitor" data-pending="true">
              <span className="help-msg-who">{copy.you}</span>
              <div className="help-bubble">{pending}</div>
            </li>
          )}
          {waitingForAnswer && !handedOff && (
            <li className="help-msg" data-role="typing" data-testid="help-typing">
              <span className="help-msg-who">{copy.bot}</span>
              <div className="help-bubble help-typing">
                {copy.thinking}
                <span className="help-dots" aria-hidden>
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            </li>
          )}
        </ol>

        {/* The chatbot has answered and it was not enough: now, and only now, a person. */}
        {thread?.canCallStaff && !busy && (
          <div className="help-offer" data-testid="help-offer">
            <p className="help-offer-text">{copy.unresolved}</p>
            <button
              type="button"
              className="help-btn help-btn-secondary"
              onClick={() => void act({ action: "staff" })}
              data-testid="help-staff"
            >
              {copy.handoff}
            </button>
          </div>
        )}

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
        <p className="help-privacy help-privacy-chat" data-testid="help-privacy">
          {copy.privacy}
        </p>
        <div ref={logEnd} />
      </div>

      <footer className="help-footer">
        {notice && (
          <p className="help-notice" role="alert" data-testid="help-notice">
            {notice}
          </p>
        )}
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
              enterKeyHint="send"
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
      </footer>
    </HelpFrame>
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
