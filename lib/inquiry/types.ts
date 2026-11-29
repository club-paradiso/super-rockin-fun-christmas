import type { DeletionSlot } from "@/config/inquiry";

/** 문의 채팅 data. Nothing here names a visitor: no name, phone, e-mail, account or address. */

export type InquiryLang = "ko" | "en";
export const INQUIRY_LANGS: readonly InquiryLang[] = ["ko", "en"];

/** One FAQ entry. An empty answer means "not known yet": the page says to ask staff. */
export interface Faq {
  /** Stable slug, e.g. "hours". Letters, digits and dashes. */
  id: string;
  /** Position in the list (ascending). */
  sort: number;
  /** Hidden entries are shown to nobody and are not given to the model. */
  hidden: boolean;
  question: Record<InquiryLang, string>;
  answer: Record<InquiryLang, string>;
  updatedAt: string;
  /** Staff id of the last editor, or "seed" for the built-in text. Never shown to visitors. */
  updatedBy: string;
}

/**
 * open     FAQ and automatic answers only
 * waiting  handed to staff, nobody has answered yet
 * active   a staff member has answered
 * closed   ended by staff (or by retention); the visitor may start a new one
 */
export const THREAD_STATES = ["open", "waiting", "active", "closed"] as const;
export type ThreadStatus = (typeof THREAD_STATES)[number];

/** Why a person was called. Codes only; shown to staff in Korean (lib/inquiry/copy.ts). */
export const HANDOFF_REASONS = [
  "button",
  "out_of_scope",
  "photo_delete",
  "privacy",
  "complaint",
  "incident",
] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

/** What the visitor told us to find the photo. No face, no name: a day, an hour, a note. */
export interface DeletionRequest {
  /** YYYY-MM-DD (Asia/Seoul), or null when the visitor did not know. */
  date: string | null;
  slot: DeletionSlot;
  note: string;
  at: string;
}

export interface Thread {
  id: string;
  /** 상담 번호: small, sequential, safe to say out loud. */
  number: number;
  /** sha256 of the visitor's link token. The raw token is never stored. */
  tokenHash: string;
  lang: InquiryLang;
  status: ThreadStatus;
  reason: HandoffReason | null;
  /** FAQ-outside questions in a row. */
  misses: number;
  deletion: DeletionRequest | null;
  createdAt: string;
  updatedAt: string;
  lastVisitorAt: string | null;
  handoffAt: string | null;
  firstStaffAt: string | null;
  remindedAt: string | null;
  closedAt: string | null;
}

/**
 * visitor  typed by the visitor (or an FAQ button they pressed)
 * bot      automatic: an FAQ answer or the model's answer
 * staff    a person; visitors see it as "STUDIO SHALOM 스태프", never a name
 * system   a status line, rendered from `code` in the visitor's language
 * note     staff-only memo; never sent to the visitor
 */
export const MESSAGE_ROLES = ["visitor", "bot", "staff", "system", "note"] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

export type MessageKind = "text" | "image";

/**
 * Fixed lines a visitor can be shown, rendered from the code in the visitor's language. With
 * role "system" it is a status line; with role "bot" it is the automatic helper speaking.
 */
export const SYSTEM_CODES = [
  "handoff",
  "handoff_delete",
  "checking",
  "closed",
  "ai_down",
  "out_of_scope",
  "greeting",
  "deletion_received",
] as const;
export type SystemCode = (typeof SYSTEM_CODES)[number];

export interface Message {
  /** Increasing within the store; the poll cursor. */
  id: number;
  threadId: string;
  role: MessageRole;
  kind: MessageKind;
  body: string;
  /** The FAQ entries an automatic answer rests on. */
  faqIds: string[];
  /** A fixed line (see SYSTEM_CODES); the body is then empty. */
  code: SystemCode | null;
  /** kind "image" only: where the re-encoded screenshot is. Server-only. */
  attachmentPath: string | null;
  /** Where it came from. Server-only. */
  source: "web" | "faq" | "ai" | "telegram" | "admin" | "system";
  /** Staff label for the console ("텔레그램", a staff display name). Never sent to visitors. */
  staffLabel: string | null;
  /** Dedupe key for deliveries that may repeat (a Telegram update id). */
  externalId: string | null;
  createdAt: string;
}

export interface NewMessage {
  threadId: string;
  role: MessageRole;
  kind?: MessageKind;
  body?: string;
  faqIds?: string[];
  code?: SystemCode | null;
  attachmentPath?: string | null;
  source: Message["source"];
  staffLabel?: string | null;
  externalId?: string | null;
  nowIso: string;
}

/** Things staff must see that belong to no single message: a failed model, a failed alert. */
export const INCIDENT_KINDS = ["ai_error", "telegram_error"] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];

export interface Incident {
  id: number;
  kind: IncidentKind;
  /** A short code: "timeout", "rate_limited", "HTTP 403". Never a provider's text. */
  code: string;
  threadId: string | null;
  at: string;
}

/** What the visitor's browser gets. No ids of staff, no paths, no notes, no token hash. */
export interface VisitorMessage {
  id: number;
  role: Exclude<MessageRole, "note">;
  kind: MessageKind;
  body: string;
  faqIds: string[];
  code: SystemCode | null;
  at: string;
}

export interface VisitorThread {
  number: number;
  status: ThreadStatus;
  reason: HandoffReason | null;
  /** The visitor has sent the day/hour of the photo. */
  deletionSent: boolean;
  /** 「상담사 연결」 may be offered: the chatbot has answered and nobody was called yet (D129). */
  canCallStaff: boolean;
}

export interface VisitorFaq {
  id: string;
  question: Record<InquiryLang, string>;
  answer: Record<InquiryLang, string>;
}

export const FAQ_ID = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
