import { NOTIFY_CONFIG } from "@/config/notify";
import { CATEGORY_LABEL_KO, REASON_LABEL_KO, type ModerationCategory } from "@/config/moderation";
import type { PhotoRow, StorageBackend } from "@/lib/storage/types";
import type { AlertMessage, SendResult, TelegramTarget } from "./telegram";

/**
 * Review alerts (2026-11-29, a user request): the moment a photo needs a person — the AI flagged
 * it, could not tell, could not be asked, or the event reviews by hand — the staff chat gets it,
 * from the server, with a preview, when it was taken and links into /admin (which needs a login).
 * Nobody has to keep a browser open for it. Until someone handles it, it is announced again
 * after `renotifyMinutes` (staff setting), at most `maxReminders` times.
 *
 * One path for everything: `notify(photoId)` right after the AI's answer (or a YES that no AI
 * will look at), and `sweep()` from requests that happen all the time during an event, which
 * catches what the fast path missed and sends the reminders. `ReviewAlertRepository.claim` lets
 * exactly one sender take a photo at a time, across server instances.
 *
 * Sending can never change a photo. It only reads; a failure is a code on /admin, never silence.
 */
export type AlertSender = (target: TelegramTarget, message: AlertMessage) => Promise<SendResult>;

type LogFields = Record<string, string | number | boolean | null | undefined>;

export interface ReviewAlertOptions {
  /** Null = alerts are off; `problem` says why (shown on /admin). */
  target: TelegramTarget | null;
  problem: string | null;
  send: AlertSender;
  /** Where the /admin links point. Null = no links (the message says to open /admin). */
  baseUrl: URL | null;
  /** The staff preview (small JPEG). Null when there is none: the alert goes as text. */
  preview: (photoId: string) => Promise<Uint8Array | null>;
  timeZone: string;
  now?: () => Date;
  log?: (event: string, fields: LogFields, level?: "info" | "warn" | "error") => void;
}

export type AlertOutcome =
  "sent" | "failed" | "not_needed" | "not_due" | "taken" | "off" | "storage_error";

/** What /admin shows. Codes and times. */
export interface ReviewAlertOverview {
  configured: boolean;
  /** Why alerts are off (`not_configured`, `missing_token`, …), or null. */
  problem: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  lastFailureCode: string | null;
  /** The alert record could not be read or written (this instance, last attempt). */
  storageProblem: string | null;
}

/** A photo waits for a person: pending, the guest said yes, not deleted, and no AI is on it. */
export function waitsForPerson(row: PhotoRow): boolean {
  return (
    row.moderationStatus === "PENDING" &&
    row.wallConsent &&
    !row.deletedAt &&
    row.ai?.status !== "QUEUED"
  );
}

export class ReviewAlertService {
  private sweeping: Promise<void> | null = null;
  private storageProblem: string | null = null;

  constructor(
    private readonly backend: StorageBackend,
    private readonly opts: ReviewAlertOptions,
  ) {}

  private now() {
    return this.opts.now?.() ?? new Date();
  }
  private log(event: string, fields: LogFields, level: "info" | "warn" | "error" = "info") {
    this.opts.log?.(event, fields, level);
  }

  /** The fast path: one photo, now. Sends only its first alert (reminders are the sweep's). */
  async notify(photoId: string): Promise<AlertOutcome> {
    const row = await this.backend.photos.getById(photoId).catch(() => null);
    if (!row) return "not_needed";
    return this.consider(row, { firstOnly: true });
  }

  /** First alerts that were missed and due reminders. One at a time per instance. */
  sweep(): Promise<void> {
    this.sweeping ??= (async () => {
      try {
        if (!this.opts.target) return;
        const rows = await this.backend.photos.list({
          statuses: ["PENDING"],
          wallConsent: true,
          oldestFirst: true,
          limit: NOTIFY_CONFIG.scanLimit,
        });
        let sent = 0;
        for (const row of rows) {
          if (sent >= NOTIFY_CONFIG.perSweep) break;
          const out = await this.consider(row, { firstOnly: false });
          if (out === "sent" || out === "failed") sent++;
        }
      } catch (err) {
        this.storageProblem = "photo_list_failed";
        this.log("review_alert_error", { stage: "sweep", message: messageOf(err) }, "error");
      } finally {
        this.sweeping = null;
      }
    })();
    return this.sweeping;
  }

  async overview(): Promise<ReviewAlertOverview> {
    let status = { lastSuccessAt: null, lastFailureAt: null, lastFailureCode: null } as {
      lastSuccessAt: string | null;
      lastFailureAt: string | null;
      lastFailureCode: string | null;
    };
    let storageProblem = this.storageProblem;
    try {
      status = await this.backend.reviewAlerts.status();
    } catch {
      storageProblem = "alert_status_failed";
    }
    return {
      configured: !!this.opts.target,
      problem: this.opts.problem,
      ...status,
      storageProblem,
    };
  }

  private async consider(row: PhotoRow, { firstOnly }: { firstOnly: boolean }) {
    if (!waitsForPerson(row)) return "not_needed";
    const target = this.opts.target;
    if (!target) return "off";
    const now = this.now();
    let existing;
    try {
      [existing] = await this.backend.reviewAlerts.get([row.id]);
    } catch (err) {
      this.storageProblem = "alert_read_failed";
      this.log("review_alert_error", { photoId: row.id, message: messageOf(err) }, "error");
      return "storage_error";
    }
    const due = await this.isDue(row, existing, now, firstOnly);
    if (!due) return "not_due";
    try {
      const claimed = await this.backend.reviewAlerts.claim(
        row.id,
        existing?.lastAttemptAt ?? null,
        now.toISOString(),
      );
      if (!claimed) return "taken";
    } catch (err) {
      // Without the claim another instance may be sending: do not risk a double message.
      this.storageProblem = "alert_claim_failed";
      this.log("review_alert_error", { photoId: row.id, message: messageOf(err) }, "error");
      return "storage_error";
    }
    const reminder = existing?.sends ?? 0;
    const preview = await this.opts.preview(row.id).catch(() => null);
    const result = await this.opts
      .send(target, this.message(row, reminder, preview))
      .catch(() => ({ ok: false as const, code: "send_threw" }));
    const at = this.now();
    try {
      await this.backend.reviewAlerts.record(
        row.id,
        result.ok
          ? { ok: true, atIso: at.toISOString() }
          : { ok: false, code: result.code, atIso: at.toISOString() },
      );
      this.storageProblem = null;
    } catch (err) {
      this.storageProblem = "alert_record_failed";
      this.log("review_alert_error", { photoId: row.id, message: messageOf(err) }, "error");
    }
    this.log(
      "review_alert",
      {
        photoId: row.id,
        ok: result.ok,
        method: result.ok ? result.method : null,
        code: result.ok ? null : result.code,
        reminder,
        // From the photo's verdict (or its consent, with no AI) to the message leaving.
        sinceReviewMs: row.ai?.reviewedAt ? at.getTime() - Date.parse(row.ai.reviewedAt) : null,
      },
      result.ok ? "info" : "warn",
    );
    return result.ok ? "sent" : "failed";
  }

  private async isDue(
    row: PhotoRow,
    existing: { sends: number; lastSentAt: string | null; lastAttemptAt: string } | undefined,
    now: Date,
    firstOnly: boolean,
  ): Promise<boolean> {
    const t = now.getTime();
    if (!existing) {
      // A backlog from before alerts existed is not announced one by one.
      const created = Date.parse(row.createdAt);
      return !Number.isFinite(created) || t - created <= NOTIFY_CONFIG.maxAgeMs;
    }
    const lastAttempt = Date.parse(existing.lastAttemptAt);
    // Someone is sending right now, or just failed: wait for the retry time.
    if (t - lastAttempt < NOTIFY_CONFIG.retryAfterMs) return false;
    // Never sent (every try failed so far): try again.
    if (existing.sends === 0) return true;
    if (firstOnly) return false;
    if (existing.sends > NOTIFY_CONFIG.maxReminders) return false;
    const settings = await this.backend.settings.get();
    const every = settings.wallRotation.renotifyMinutes * 60_000;
    return !!existing.lastSentAt && t - Date.parse(existing.lastSentAt) >= every;
  }

  private message(row: PhotoRow, reminder: number, preview: Uint8Array | null): AlertMessage {
    const taken = new Intl.DateTimeFormat("ko-KR", {
      timeZone: this.opts.timeZone,
      month: "long",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(row.createdAt));
    const lines = [
      reminder > 0
        ? `[평화의 벽] 아직 확인 안 된 사진 (재알림 ${reminder}회째)`
        : "[평화의 벽] 사람 확인이 필요한 사진",
      `업로드: ${taken} (한국 시간)`,
      `판단: ${verdictText(row)}`,
    ];
    const buttons: AlertMessage["buttons"] = [];
    if (this.opts.baseUrl) {
      const link = (action: string) =>
        new URL(`/admin/review/${row.id}?do=${action}`, this.opts.baseUrl!).toString();
      buttons.push({ text: "승인하러 가기", url: link("approve") });
      buttons.push({ text: "숨기러 가기", url: link("reject") });
      lines.push("버튼을 누르면 관리자 로그인 뒤 그 사진이 열려요.");
    } else lines.push("관리자 화면 → 검수에서 확인해 주세요.");
    return { text: lines.join("\n"), photo: preview, buttons };
  }
}

/** In staff Korean: why this photo waits for a person. Codes and categories only. */
export function verdictText(row: PhotoRow): string {
  const ai = row.ai;
  if (!ai || ai.status === "NONE") return "AI 확인 없이 사람 검수 대기";
  if (ai.status === "UNSAFE") {
    const cats = ai.categories
      .map((c) => CATEGORY_LABEL_KO[c as ModerationCategory])
      .filter(Boolean);
    return `AI 주의${cats.length ? ` · ${cats.join(", ")}` : ""}`;
  }
  if (ai.status === "UNCERTAIN") return "AI가 판단을 보류함";
  if (ai.status === "FAILED")
    return `AI 확인 실패${ai.reason && REASON_LABEL_KO[ai.reason] ? ` · ${REASON_LABEL_KO[ai.reason]}` : ""}`;
  if (ai.status === "SKIPPED")
    return `AI 확인 안 함${ai.reason && REASON_LABEL_KO[ai.reason] ? ` · ${REASON_LABEL_KO[ai.reason]}` : ""}`;
  return "사람 검수 대기";
}

function messageOf(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}
