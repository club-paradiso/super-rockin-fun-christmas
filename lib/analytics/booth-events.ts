import type { EventType } from "./taxonomy";

/**
 * The booth's journey events, derived from what the state machine (lib/kiosk/machine.ts) did:
 * one screen state before, one after. Pure, so the whole taxonomy is unit-tested against real
 * reducer runs, and the machine itself is not touched (no analytics rule in it, no extra step,
 * nothing a guest waits for).
 */

export interface BoothSnap {
  phase: string;
  sessionId: string;
  cardId: string;
  frameId: string;
  lookId: string | null;
  retouch: string;
  lang: string;
  consentAsked: boolean | null;
  deliveryStatus: string;
  deliveryReason: string | null;
  cameraError: string | null;
  shotsTaken: number;
}

export interface DraftEvent {
  type: EventType;
  /** Raw booth session id; the server hashes it before storing. */
  session: string | null;
  meta: Record<string, string | number | boolean>;
}

/** Events that happen at most once per session (a second one would be a retry, not a step). */
const ONCE = new Set<EventType>([
  "session_started",
  "capture_started",
  "capture_completed",
  "photo_selection_completed",
  "session_completed",
]);

const SHOOTING = new Set(["countdown", "capturing", "rest"]);

/**
 * `seen` holds the once-only types already emitted for the CURRENT session; the function
 * updates it and clears it when a session ends. `resetCause`: why the booth went back to the
 * cover, if it did ("idle" = the automatic reset, "user" = 처음으로 / 다음 분 차례예요).
 */
export function transitionEvents(
  prev: BoothSnap,
  next: BoothSnap,
  seen: Set<EventType>,
  resetCause: "idle" | "user",
  defaultCard: string,
): DraftEvent[] {
  const out: DraftEvent[] = [];
  const session = next.sessionId || prev.sessionId || null;
  const emit = (type: EventType, meta: DraftEvent["meta"] = {}, sid = session) => {
    if (ONCE.has(type)) {
      if (seen.has(type)) return;
      seen.add(type);
    }
    out.push({ type, session: sid, meta });
  };

  if (prev.phase === "attract" && next.phase === "pick" && next.sessionId) {
    seen.clear();
    emit("session_started", { lang: next.lang }, next.sessionId);
  }
  if (prev.phase === "attract" && next.phase === "mobile") {
    out.push({ type: "mobile_started", session: null, meta: {} });
  }
  if ((prev.phase === "pick" || prev.phase === "options") && next.phase === "camera") {
    emit("frame_selected", {
      card: next.cardId,
      frame: next.frameId,
      isDefaultCard: next.cardId === defaultCard,
    });
  }
  if (SHOOTING.has(next.phase) && !SHOOTING.has(prev.phase)) emit("capture_started");
  if (next.phase === "camera-error" && prev.phase !== "camera-error")
    emit("camera_error", { kind: next.cameraError ?? "unknown" });
  if (next.phase === "select" && prev.phase !== "select")
    emit("capture_completed", { shots: next.shotsTaken });
  if (prev.phase === "select" && (next.phase === "consent" || next.phase === "delivery"))
    emit("photo_selection_completed", {
      look: next.lookId ?? "none",
      retouch: next.retouch,
      consentAsked: next.consentAsked === true,
    });
  if (next.deliveryStatus !== prev.deliveryStatus && next.sessionId) {
    if (next.deliveryStatus === "queued")
      emit("upload_queued", { reason: next.deliveryReason === "auth" ? "auth" : "network" });
    if (next.deliveryStatus === "failed") emit("delivery_failed");
    if (next.deliveryStatus === "ready") emit("session_completed");
  }
  if (next.phase === "attract" && prev.phase !== "attract") {
    if (prev.phase !== "mobile" && prev.sessionId && !seen.has("session_completed"))
      emit(
        resetCause === "idle" ? "session_abandoned" : "session_cancelled",
        { phase: prev.phase },
        prev.sessionId,
      );
    seen.clear();
  }
  return out;
}
