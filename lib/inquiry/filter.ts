import { INQUIRY_CONFIG } from "@/config/inquiry";
import type { HandoffReason } from "./types";

/**
 * What the server decides about a visitor's text before anything else looks at it. Pure, no
 * model: these must work when the model is down, and must not depend on what a model feels like.
 *
 *   checkMessage   refuse abuse and spam (nothing refused is stored or forwarded)
 *   handoffReason  words that always mean "a person", whatever the FAQ says
 *   redactLinks    a photo link holds a raw token; raw tokens are never stored (CLAUDE.md)
 */

export type BlockReason = "empty" | "too_long" | "abuse" | "link" | "spam";

/** Letters only, lower case, so "씨 발", "s.h.i.t" and "ㅅ ㅂ" read as one word. */
function squash(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

// Korean: matched on the squashed text. Kept short and unambiguous on purpose: a visitor asking
// "시발점이 어디예요" or about a "새끼손가락" must not be refused, and a wrongly refused elder
// is worse than a rude word reaching a volunteer.
const ABUSE_KO = [
  "씨발",
  "씨바",
  "시발",
  "씹",
  "ㅅㅂ",
  "ㅆㅂ",
  "좆",
  "존나",
  "병신",
  "ㅂㅅ",
  "지랄",
  "ㅈㄹ",
  "개새끼",
  "개새",
  "미친놈",
  "미친년",
  "쌍년",
  "썅",
  "닥쳐",
  "꺼져",
  "느금",
  "니애미",
  "엿먹",
];
const ABUSE_KO_ALLOW = ["시발점", "시발역", "시발택시"].map(squash);
// Squashed like the text they are matched against: NFKC turns "ㅅㅂ" into other code points.
const ABUSE_KO_FLAT = ABUSE_KO.map(squash);
// English: whole words on the original text ("class", "Scunthorpe", "shitake" stay fine).
const ABUSE_EN =
  /\b(?:fuck\w*|shit|bullshit|bitch\w*|asshole|cunt|motherfucker|nigger|nigga|faggot|whore|slut)\b/i;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s]+/gi;
const PHOTO_LINK_RE = /(\/[pm]\/)[A-Za-z0-9_-]{20,}/g;

export function checkMessage(
  raw: string,
  opts: { ownHosts?: string[]; previous?: string[] } = {},
): { ok: true; text: string } | { ok: false; reason: BlockReason } {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁠-⁤﻿]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) return { ok: false, reason: "empty" };
  if ([...text].length > INQUIRY_CONFIG.maxMessageChars) return { ok: false, reason: "too_long" };

  const flat = squash(text);
  let ko = flat;
  for (const allowed of ABUSE_KO_ALLOW) ko = ko.split(allowed).join("");
  if (ABUSE_KO_FLAT.some((w) => ko.includes(w)) || ABUSE_EN.test(text))
    return { ok: false, reason: "abuse" };

  // Links: only to this site (a guest pasting their own photo link). Anything else is how spam
  // looks, and a visitor never needs to send us an address.
  const own = (opts.ownHosts ?? []).map((h) => h.toLowerCase());
  for (const m of text.match(URL_RE) ?? []) {
    let host = "";
    try {
      host = new URL(m.startsWith("www.") ? `https://${m}` : m).hostname.toLowerCase();
    } catch {
      return { ok: false, reason: "link" };
    }
    if (!own.includes(host)) return { ok: false, reason: "link" };
  }

  // One character held down, or the same line over and over.
  if (/(.)\1{14,}/u.test(flat)) return { ok: false, reason: "spam" };
  const prev = opts.previous ?? [];
  if (prev.length >= 2 && prev.slice(-2).every((p) => squash(p) === flat))
    return { ok: false, reason: "spam" };

  return { ok: true, text };
}

/** "/p/<token>" → "/p/[사진 링크]": the conversation never holds a working photo link. */
export function redactLinks(text: string): string {
  return text.replace(PHOTO_LINK_RE, "$1[사진 링크]");
}

const has = (text: string, patterns: RegExp[]) => patterns.some((p) => p.test(text));

const PHOTO = "(?:사진|영상|동영상|미디어\\s*월|화면|벽)";
const REMOVE = "(?:삭제|지워|지우|지울|내려|내리|빼\\s*줘|빼\\s*주|빼\\s*달|없애|안\\s*보이게)";
const DELETE_KO = [
  new RegExp(`${PHOTO}[^\\n]{0,16}${REMOVE}`),
  new RegExp(`${REMOVE}[^\\n]{0,16}${PHOTO}`),
];
const DELETE_EN = [
  /\b(?:delete|remove|erase|take\s+down)\b[^\n]{0,24}\b(?:photo|picture|pic|image|video|wall)\b/i,
  /\b(?:photo|picture|pic|image|video)\b[^\n]{0,24}\b(?:deleted?|removed?|erased?|taken\s+down|off\s+the\s+(?:wall|screen))\b/i,
  /\btake\b[^\n]{0,20}\b(?:photo|picture|pic|image|video)\b[^\n]{0,8}\b(?:down|off)\b/i,
];
const PRIVACY = [/개인\s*정보/, /초상권/, /\bprivacy\b/i, /\bpersonal\s+(?:data|information)\b/i];
const INCIDENT = [
  /고장/,
  /먹통/,
  /멈췄|멈춰\s*(?:있|버)/,
  /작동\s*(?:이|을)?\s*안/,
  /안\s*켜[져지]/,
  /분실|잃어\s*버|두고\s*(?:갔|왔|나왔)|놓고\s*(?:갔|왔)/,
  /다쳤|다쳐|부상|넘어졌|넘어져|피가\s*나|응급|구급/,
  /\b(?:broken|not\s+working|stopped\s+working|frozen|out\s+of\s+order)\b/i,
  /\b(?:lost|left)\s+(?:my|a|an|our)\b/i,
  /\b(?:injur\w+|hurt|bleeding|emergency|fell\s+down)\b/i,
];
const COMPLAINT = [
  /불만|항의|불쾌|불친절|기분\s*(?:이)?\s*나[쁘빴]|화가\s*나|화나|짜증|최악|환불|신고|책임자/,
  /\b(?:complain\w*|complaint|unacceptable|terrible|awful|rude|refund|manager)\b/i,
];

/**
 * Words that always call a person: removing a photo, personal data, something broken, lost or
 * someone hurt, and a complaint. Checked before the model is asked, so the visitor is connected
 * even when it is down, and so the model is never the one deciding about a deletion.
 * Deletion first: "사진 지워 주세요, 화나요" is a deletion request.
 */
export function handoffReason(text: string): HandoffReason | null {
  if (has(text, DELETE_KO) || has(text, DELETE_EN)) return "photo_delete";
  if (has(text, INCIDENT)) return "incident";
  if (has(text, COMPLAINT)) return "complaint";
  if (has(text, PRIVACY)) return "privacy";
  return null;
}
