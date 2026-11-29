import "server-only";
import { INQUIRY_CONFIG } from "@/config/inquiry";
import { kioskLabelMap, toStaffPhotoView, type StaffPhotoView } from "@/lib/ops/admin";
import { getPhotoService } from "@/lib/storage/server";
import { DAY_RE, slotWindow } from "./hours";
import type { Incident, Message, Thread } from "./types";

/** What the staff console gets. No token hash and no storage path ever leaves the server. */
export interface StaffThread extends Omit<Thread, "tokenHash"> {
  /** Still waiting for the first staff answer. */
  unanswered: boolean;
}

export interface StaffMessage {
  id: number;
  role: Message["role"];
  kind: Message["kind"];
  body: string;
  faqIds: string[];
  code: Message["code"];
  source: Message["source"];
  staffLabel: string | null;
  at: string;
}

export interface InquirySetup {
  telegram: "on" | "off" | "problem";
  telegramProblem: string | null;
  ai: "on" | "off" | "problem";
  aiProblem: string | null;
  aiName: string | null;
  aiFallbackProblem: string | null;
  /** The address Telegram must be told to call, or null without a public https origin. */
  webhookUrl: string | null;
}

export interface ConsoleData {
  threads: StaffThread[];
  incidents: Incident[];
  setup: InquirySetup;
}

export function toStaffThread(t: Thread): StaffThread {
  const { tokenHash: _tokenHash, ...rest } = t;
  void _tokenHash;
  return { ...rest, unanswered: t.status === "waiting" };
}

export function toStaffMessage(m: Message): StaffMessage {
  return {
    id: m.id,
    role: m.role,
    kind: m.kind,
    body: m.body,
    faqIds: m.faqIds,
    code: m.code,
    source: m.source,
    staffLabel: m.staffLabel,
    at: m.createdAt,
  };
}

/**
 * Photos taken in the hour block (or the whole day) a visitor named, for staff to look through.
 * Nothing is matched automatically and nothing is done to any photo here: staff recognise the
 * picture themselves and use the ordinary 숨기기 / 영구 삭제 buttons (lib/ops/moderation.ts).
 */
export async function deletionCandidates(
  date: string | null,
  slot: string | null,
): Promise<StaffPhotoView[]> {
  if (!date || !DAY_RE.test(date)) return [];
  const hour = slot && /^\d{1,2}$/.test(slot) ? Number(slot) : null;
  if (hour !== null && (hour < 0 || hour > 23)) return [];
  const window = slotWindow(date, hour);
  const [rows, labels] = await Promise.all([
    getPhotoService().list({
      since: window.since,
      before: window.before,
      limit: INQUIRY_CONFIG.candidateLimit,
    }),
    kioskLabelMap(),
  ]);
  return rows.map((r) => toStaffPhotoView(r, labels)).filter((p) => !p.deleted);
}
