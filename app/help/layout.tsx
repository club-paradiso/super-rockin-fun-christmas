import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./help.css";

export const metadata: Metadata = {
  title: "문의 · STUDIO SHALOM",
  description: "STUDIO SHALOM 포토부스와 미디어월 문의",
  robots: { index: false, follow: false },
  // The conversation token is after "#" and is never sent anywhere; this keeps the address itself
  // out of other sites' logs too.
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ddbda1",
  // Android Chrome: the keyboard shrinks the page, so the question box stays above it.
  interactiveWidget: "resizes-content",
};

/** 문의 (/help, /help/faq, /help/chat): one stylesheet and one set of page settings for all three. */
export default function HelpLayout({ children }: { children: ReactNode }) {
  return children;
}
