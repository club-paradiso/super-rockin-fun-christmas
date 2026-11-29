"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { HELP_COPY } from "@/lib/inquiry/copy";
import type { VisitorFaq } from "@/lib/inquiry/types";
import { HELP_PATHS, HelpFrame, useHelpLang } from "./shared";

/**
 * 자주 묻는 질문 (/help/faq). A button shows its stored answer at once, on the page: no request,
 * no model, nothing stored. The bar at the bottom is the way on when no entry helped: 문의하기.
 * `?open=<id>` opens one entry (the chat's "관련 안내" links come in that way).
 */
export function HelpFaq({ faqs, staffed }: { faqs: VisitorFaq[] | null; staffed: boolean }) {
  const { lang, ready, setLang } = useHelpLang();
  const [open, setOpen] = useState<string | null>(null);
  const copy = HELP_COPY[lang];

  useEffect(() => {
    const boot = window.setTimeout(() => {
      const wanted = new URLSearchParams(window.location.search).get("open");
      if (!wanted || !faqs?.some((f) => f.id === wanted)) return;
      setOpen(wanted);
      window.requestAnimationFrame(() =>
        document.getElementById(`help-faq-item-${wanted}`)?.scrollIntoView({ block: "start" }),
      );
    }, 0);
    return () => window.clearTimeout(boot);
  }, [faqs]);

  return (
    <HelpFrame
      view="faq"
      lang={lang}
      ready={ready}
      onLang={setLang}
      staffed={staffed}
      title={copy.faqTitle}
    >
      <div className="help-scroll">
        {faqs === null ? (
          <p className="help-system" data-testid="help-down">
            {copy.errors.busy}
          </p>
        ) : (
          <>
            <p className="help-lead">{copy.faqLead}</p>
            <ul className="help-faq-list">
              {faqs.map((f) => {
                const isOpen = open === f.id;
                const answer = f.answer[lang].trim() || f.answer.ko.trim();
                return (
                  <li key={f.id} id={`help-faq-item-${f.id}`} className="help-faq-item">
                    <button
                      type="button"
                      className="help-faq-btn"
                      aria-expanded={isOpen}
                      aria-controls={`help-faq-${f.id}`}
                      onClick={() => setOpen(isOpen ? null : f.id)}
                      data-testid={`help-faq-${f.id}`}
                    >
                      <span>{f.question[lang] || f.question.ko}</span>
                      <span className="help-faq-mark" aria-hidden>
                        {isOpen ? "−" : "+"}
                      </span>
                    </button>
                    {isOpen && (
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
          </>
        )}
      </div>
      <footer className="help-footer help-faq-bar">
        <p className="help-faq-bar-text">{copy.faqNotFound}</p>
        <Link
          href={HELP_PATHS.chat}
          className="help-btn help-btn-primary"
          data-testid="help-to-chat"
        >
          {copy.toAsk}
        </Link>
      </footer>
    </HelpFrame>
  );
}
