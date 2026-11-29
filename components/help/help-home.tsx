"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { HELP_COPY } from "@/lib/inquiry/copy";
import { HELP_PATHS, HelpFrame, storedToken, tokenFromHash, useHelpLang } from "./shared";

/**
 * 문의, the first screen (/help): two ways in and nothing else (D129, a user decision,
 * 2026-11-29: "첫 화면에 FAQ 확인 - 문의하기 이렇게 메인 버튼을 이원화"). No question is asked and
 * nothing is stored here; 「상담사 연결」 is not on this screen at all: it is offered inside
 * 문의하기, after the chatbot has answered.
 */
export function HelpHome({ staffed }: { staffed: boolean }) {
  const { lang, ready, setLang } = useHelpLang();
  const [resume, setResume] = useState(false);
  const copy = HELP_COPY[lang];

  useEffect(() => {
    const boot = window.setTimeout(() => {
      // A chat link from before the screens were split (/help#c=…) still opens its chat.
      if (tokenFromHash()) {
        window.location.replace(`${HELP_PATHS.chat}${window.location.hash}`);
        return;
      }
      setResume(storedToken() !== null);
    }, 0);
    return () => window.clearTimeout(boot);
  }, []);

  return (
    <HelpFrame view="home" lang={lang} ready={ready} onLang={setLang} staffed={staffed}>
      <div className="help-scroll help-home">
        <h1 className="help-heading">{copy.home.heading}</h1>
        <p className="help-lead">{copy.home.lead}</p>
        <nav className="help-choices" aria-label={copy.pageTitle}>
          <Link
            href={HELP_PATHS.faq}
            className="help-choice help-choice-primary"
            data-testid="help-go-faq"
          >
            <span className="help-choice-text">
              <span className="help-choice-title">{copy.home.faqTitle}</span>
              <span className="help-choice-sub">{copy.home.faqSub}</span>
            </span>
            <span className="help-choice-mark" aria-hidden>
              ›
            </span>
          </Link>
          <Link
            href={HELP_PATHS.chat}
            className="help-choice help-choice-secondary"
            data-testid="help-go-chat"
            data-resume={resume ? "true" : undefined}
          >
            <span className="help-choice-text">
              <span className="help-choice-title">{copy.home.askTitle}</span>
              <span className="help-choice-sub">
                {resume ? copy.home.askResume : copy.home.askSub}
              </span>
            </span>
            <span className="help-choice-mark" aria-hidden>
              ›
            </span>
          </Link>
        </nav>
      </div>
      <footer className="help-footer help-footer-plain">
        <p className="help-privacy" data-testid="help-privacy">
          {copy.privacy}
        </p>
      </footer>
    </HelpFrame>
  );
}
