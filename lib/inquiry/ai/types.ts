import type { HandoffReason, InquiryLang, VisitorFaq } from "../types";

/** What the model is given. Nothing identifies the visitor: no id, no token, no address. */
export interface AiQuestion {
  lang: InquiryLang;
  /** Visible FAQ entries with an answer. The only facts the model may use. */
  faqs: VisitorFaq[];
  /** Earlier turns, oldest first. */
  history: { role: "visitor" | "bot"; text: string }[];
  text: string;
}

/**
 * What an adapter hands back: the model's raw text. Reading it (and distrusting it) is
 * lib/inquiry/ai/answer.ts, the same for every provider.
 */
export interface AiProvider {
  /** Stored nowhere; logged as a code: "cloudflare", "openai-compatible", "mock". */
  id: string;
  model: string;
  complete(question: AiQuestion, signal: AbortSignal): Promise<string>;
}

/** A model's answer after it has been checked against the FAQ it claims to rest on. */
export type AiOutcome =
  | { type: "answer"; text: string; faqIds: string[] }
  | { type: "greeting" }
  | { type: "out_of_scope" }
  | { type: "handoff"; reason: HandoffReason };

export type AiFailure =
  | "not_configured"
  | "daily_limit"
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "network"
  | "auth"
  | "bad_response";
