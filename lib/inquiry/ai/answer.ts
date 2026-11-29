import { INQUIRY_CONFIG } from "@/config/inquiry";
import type { HandoffReason } from "../types";
import type { AiOutcome, AiQuestion } from "./types";

/**
 * Reading a model's answer, and not believing it. The model may only do four things; anything
 * else, and anything it cannot back with an FAQ entry, becomes "out_of_scope" (the visitor is
 * offered a person). Null = the text was not the JSON object we asked for (a provider fault).
 *
 * The checks that make "FAQ 범위 안에서만" a property of the server, not a hope about the model:
 *  - an answer must name FAQ entries that exist, are visible and have an answer;
 *  - every number in the reply (a time, a date, a count, a price) must appear in those entries;
 *  - the reply's wording must be those entries' wording (at least 70 % of it): a restatement
 *    passes, a new claim does not, with or without a number in it;
 *  - no link, e-mail address or phone number unless those entries contain it;
 *  - not longer than `aiReplyMaxChars`.
 * A reply that fails a check is not shown: the visitor gets the entries' own text instead, which
 * staff wrote. The worst a wrong model can do is show the wrong FAQ entry.
 */

const REASONS: HandoffReason[] = ["photo_delete", "privacy", "complaint", "incident"];

/** The first {...} in the text: models wrap JSON in prose or code fences however they are asked. */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** Runs of digits, with full-width digits folded. "6시부터 9시" → ["6", "9"]. */
export function numbersIn(text: string): string[] {
  return text.normalize("NFKC").match(/\d+/g) ?? [];
}

/** Pairs of neighbouring Hangul letters: how Korean wording is compared without a dictionary. */
function hangulPairs(text: string): string[] {
  const out: string[] = [];
  for (const run of text.match(/[가-힣]+/g) ?? [])
    for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
  return out;
}

const latinWords = (text: string) =>
  (text.toLowerCase().match(/[a-z]{3,}/g) ?? []).map((w) => w.replace(/(?:es|s)$/, ""));

/**
 * How much of the reply's wording is the source's own wording, 0 to 1. A reply that restates an
 * FAQ entry shares nearly all of it; one that tells the visitor something else ("주차는 무료예요")
 * shares almost none, numbers or no numbers.
 */
export function wordingShared(reply: string, source: string): number {
  const pairs = new Set(hangulPairs(source));
  const words = new Set(latinWords(source));
  const mine = [
    ...hangulPairs(reply).map((p) => pairs.has(p)),
    ...latinWords(reply).map((w) => words.has(w)),
  ];
  return mine.length === 0 ? 1 : mine.filter(Boolean).length / mine.length;
}

/** Below this share of the entry's own wording, a reply is not shown. */
export const MIN_SHARED_WORDING = 0.7;

const LINKISH = /https?:\/\/|www\.|[\w.+-]+@[\w-]+\.[\w.]+|\b\d{2,4}[-.\s]\d{3,4}[-.\s]\d{4}\b/i;

/** Whether `reply` says nothing countable or reachable that `source` does not. */
export function isGrounded(reply: string, source: string): boolean {
  const allowed = new Set(numbersIn(source));
  // List numbering ("1.", "2)") is the model's own layout, not a fact.
  const body = reply.replace(/(^|\n)\s*\d{1,2}[.)]\s/g, "$1");
  if (!numbersIn(body).every((n) => allowed.has(n))) return false;
  if (LINKISH.test(reply) && !source.includes(reply.match(LINKISH)![0])) return false;
  return wordingShared(reply, source) >= MIN_SHARED_WORDING;
}

export function readAnswer(raw: string, q: AiQuestion): AiOutcome | null {
  const json = extractJson(raw);
  if (!json || typeof json !== "object" || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;

  if (o.type === "greeting") return { type: "greeting" };
  if (o.type === "out_of_scope") return { type: "out_of_scope" };
  if (o.type === "handoff") {
    const reason = REASONS.includes(o.reason as HandoffReason)
      ? (o.reason as HandoffReason)
      : "out_of_scope";
    return { type: "handoff", reason };
  }
  if (o.type !== "answer") return null;

  const known = new Map(q.faqs.map((f) => [f.id, f]));
  const ids = [
    ...new Set(
      (Array.isArray(o.faq_ids) ? o.faq_ids : []).filter(
        (id): id is string => typeof id === "string" && known.has(id),
      ),
    ),
  ].slice(0, 3);
  // An answer that rests on nothing we wrote is not an answer.
  if (ids.length === 0) return { type: "out_of_scope" };

  const entries = ids.map((id) => known.get(id)!);
  const verbatim = entries.map((f) => f.answer[q.lang]).join("\n\n");
  const source = entries
    .map((f) => `${f.question.ko}\n${f.answer.ko}\n${f.question.en}\n${f.answer.en}`)
    .join("\n");
  const reply = typeof o.reply === "string" ? o.reply.trim() : "";
  const usable =
    reply.length > 0 &&
    [...reply].length <= INQUIRY_CONFIG.aiReplyMaxChars &&
    isGrounded(reply, source);
  return { type: "answer", text: usable ? reply : verbatim, faqIds: ids };
}
