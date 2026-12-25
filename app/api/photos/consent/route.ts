import { NextResponse } from "next/server";
import { authenticateKioskRequest } from "@/lib/kiosk-auth/server";
import { getServerConfig } from "@/lib/server/env";
import { NO_STORE, jsonError, route } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { limiters } from "@/lib/server/rate-limit";
import { isSameOrigin } from "@/lib/server/request";
import { refuseWhenClosed } from "@/lib/server/shalom-mode";
import { isUuid } from "@/lib/server/validate";
import { requestAiReview } from "@/lib/moderation/server";
import { getBackend, getPhotoService } from "@/lib/storage/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Room for one AI check after the response has gone out (lib/moderation/server.ts).
export const maxDuration = 30;

/**
 * Record the guest's media-wall choice, from the kiosk that took the photo. Independent of
 * delivery: the guest link works the same whatever is sent here. YES → PENDING review, or
 * APPROVED for new booth consent in explicit direct mode.
 * YES is refused (409) while staff have paused wall submissions.
 *
 * Body: {"sessionId","consent"} (the kiosk's durable consent queue) or {"token","consent"}, plus
 * "scope":"public" when the booth showed the guest the public-wall notice (D86). That scope is
 * recorded only if the public wall is switched on right now; otherwise the consent is for the
 * venue wall alone.
 *
 * While staff have the event in "auto" mode a YES is also queued for the automatic check (D95,
 * D96: the booth does not announce the check); the answer says which: "review": "ai" | "staff" | "approved".
 * In direct mode, the consent transaction approves a fresh booth photo without pre-review.
 * A failure to queue in auto mode is not an error: the photo waits for a person.
 */
export const POST = route("consent", async (request: Request) => {
  const config = getServerConfig();
  if (!isSameOrigin(request, [config.publicBaseUrl]))
    return jsonError(403, "cross-origin request refused");
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return jsonError(415, "expected application/json");
  }
  const auth = await authenticateKioskRequest(request);
  if (!auth.ok) return jsonError(401, "kiosk not enrolled");
  if (!limiters.consent.take(auth.kioskId ?? "dev")) return jsonError(429, "too many requests");

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "invalid json");
  }
  const { token, sessionId, consent, scope } = (body ?? {}) as {
    token?: unknown;
    sessionId?: unknown;
    consent?: unknown;
    scope?: unknown;
  };
  if (typeof consent !== "boolean" || (typeof token !== "string" && !isUuid(sessionId))) {
    return jsonError(400, "consent and a sessionId or token are required");
  }
  // Closed (SHALOM_MODE=public): no new yes. The answer is inside this small body, so here the
  // refusal can only come after reading it; "no" (a withdrawal) is always taken.
  if (consent) {
    const closed = refuseWhenClosed();
    if (closed) return closed;
  }
  // PAUSE SUBMISSIONS stops new wall submissions only; "NO" and the photo link keep working.
  const settings = await getBackend().settings.get();
  const opts = {
    submissionsPaused: settings.pauseSubmissions,
    publicScope: scope === "public" && settings.wallPublic,
    directPost: settings.moderationMode === "direct",
  };
  const service = getPhotoService();
  const result = isUuid(sessionId)
    ? await service.setWallConsentForSession(sessionId, consent, auth.kioskId, opts)
    : await service.setWallConsent(token as string, consent, auth.kioskId, opts);
  if (!result.ok) {
    if (result.reason === "paused") return jsonError(409, "wall submissions paused");
    return jsonError(404, "not found");
  }
  // A direct transition may lose a race with the operator changing modes. Retry the
  // consent against the latest settings instead of acknowledging a YES that was not stored.
  if (consent && result.moderationStatus === "NONE" && !result.wallConsent)
    return jsonError(503, "consent not recorded; retry");
  // The automatic check (D95): every YES while the event is in "auto" mode. Never fatal.
  let review: "ai" | "staff" | "approved" =
    result.moderationStatus === "APPROVED" ? "approved" : "staff";
  if (consent && settings.moderationMode === "auto" && result.moderationStatus === "PENDING") {
    const queued = await requestAiReview(result.photoId).catch((err: Error) => {
      logEvent("ai_review_error", { photoId: result.photoId, message: err.message }, "warn");
      return false;
    });
    if (queued) review = "ai";
  }
  logEvent("wall_consent", {
    kioskId: auth.kioskId,
    consent,
    moderation: result.moderationStatus,
    review,
  });
  return NextResponse.json(
    { wallConsent: result.wallConsent, moderationStatus: result.moderationStatus, review },
    { headers: NO_STORE },
  );
});
