"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BrandWordmark } from "@/components/brand";
import { HELP_COPY } from "@/lib/inquiry/copy";
import type { InquiryLang } from "@/lib/inquiry/types";

/**
 * What the three 문의 screens share (/help, /help/faq, /help/chat): the language, the header and
 * where a conversation's key is kept.
 *
 * The conversation is kept by a random link token: in localStorage, and in the chat's address
 * after "#" (the part of an address a browser never sends to a server), so the same phone comes
 * back to the same chat. No name, phone or account is asked.
 */
export const TOKEN_KEY = "ss.help.token";
export const LANG_KEY = "ss.help.lang";
export const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;

export const HELP_PATHS = { home: "/help", faq: "/help/faq", chat: "/help/chat" } as const;

export const storage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null; // private mode, blocked storage: the page still works for this load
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

/** "#c=<token>" in the address, or null. */
export function tokenFromHash(): string | null {
  const m = window.location.hash.match(/^#c=([A-Za-z0-9_-]{32})$/);
  return m ? m[1]! : null;
}

/** The conversation this phone already has (its stored key), or null. */
export function storedToken(): string | null {
  const stored = storage.get(TOKEN_KEY);
  return stored && TOKEN_RE.test(stored) ? stored : null;
}

/**
 * Korean on the server; after the first paint the visitor's own choice, or English when the
 * phone is not set to Korean. `ready` is true once that has been decided.
 */
export function useHelpLang() {
  const [lang, setLangState] = useState<InquiryLang>("ko");
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // After the first paint (the server rendered Korean): the effect only schedules.
    const boot = window.setTimeout(() => {
      const saved = storage.get(LANG_KEY);
      setLangState(
        saved === "ko" || saved === "en"
          ? saved
          : navigator.language.toLowerCase().startsWith("ko")
            ? "ko"
            : "en",
      );
      setReady(true);
    }, 0);
    return () => window.clearTimeout(boot);
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
    return () => {
      document.documentElement.lang = "ko";
    };
  }, [lang]);

  const setLang = useCallback((next: InquiryLang) => {
    setLangState(next);
    storage.set(LANG_KEY, next);
  }, []);
  return { lang, ready, setLang };
}

/**
 * The page frame: header, the closed-hours line, then the screen. The first screen shows the
 * wordmark; the two inner screens show the way back and their own name instead.
 */
export function HelpFrame({
  view,
  lang,
  ready,
  onLang,
  staffed,
  title,
  children,
}: {
  view: "home" | "faq" | "chat";
  lang: InquiryLang;
  ready: boolean;
  onLang: (next: InquiryLang) => void;
  staffed: boolean;
  /** The inner screen's name, beside the way back. */
  title?: string;
  children: ReactNode;
}) {
  const copy = HELP_COPY[lang];
  const other: InquiryLang = lang === "ko" ? "en" : "ko";
  return (
    <main
      className="help-root"
      data-testid="help-root"
      data-view={view}
      data-lang={lang}
      data-ready={ready ? "true" : undefined}
    >
      <header className="help-header">
        {view === "home" ? (
          <div className="help-brand">
            <BrandWordmark />
            <span className="help-brand-sub">{copy.pageTitle}</span>
          </div>
        ) : (
          <div className="help-nav">
            <Link href={HELP_PATHS.home} className="help-back" data-testid="help-back">
              <span className="help-back-mark" aria-hidden>
                ‹
              </span>
              {copy.back}
            </Link>
            <h1 className="help-nav-title">{title}</h1>
          </div>
        )}
        {/* One button, named in the language it switches to: a guest who cannot read the page
            can still read their own language on it. */}
        <button
          type="button"
          className="help-lang-btn"
          lang={other}
          onClick={() => onLang(other)}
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
      {children}
    </main>
  );
}
