import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/server/env";
import { NO_STORE, jsonError, route } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";
import { getInquiry } from "@/lib/inquiry/server";
import { purgeAnalyticsEvents } from "@/lib/analytics/server";
import { getBackend, getPhotoService } from "@/lib/storage/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Retention cleanup. Vercel Cron calls GET with `Authorization: Bearer $CRON_SECRET` (see
 * vercel.json). Deletes image objects past PHOTO_RETENTION_DAYS and marks their rows DELETED.
 * Idempotent; anything that fails is retried on the next run. Also runs the 문의 채팅 cleanup
 * (lib/inquiry/service.ts `purge`).
 */
async function handle(request: Request) {
  const { cronSecret } = getServerConfig();
  const given = bearer(request);
  if (!cronSecret || !given || !safeEqual(given, cronSecret)) return jsonError(401, "unauthorized");

  const service = getPhotoService();
  let total = { examined: 0, deleted: 0, failed: 0 };
  // A few bounded batches per run keeps each invocation short.
  for (let i = 0; i < 5; i++) {
    const r = await service.purgeRetention(200);
    total = {
      examined: total.examined + r.examined,
      deleted: total.deleted + r.deleted,
      failed: total.failed + r.failed,
    };
    if (r.examined < 200 || r.deleted === 0) break;
  }
  logEvent("retention_cleanup", total, total.failed ? "warn" : "info");
  await getBackend()
    .retentionRuns.record({ ranAt: new Date().toISOString(), ...total })
    .catch((err: Error) =>
      logEvent("retention_run_record_failed", { message: err.message }, "warn"),
    );
  // 문의 채팅 keeps its promise on the same daily run (no second cron job to configure): chat
  // records and screenshots past their time go, and any reminder still owed is sent. A failure
  // here is logged and never fails the photo cleanup above.
  try {
    const inquiry = getInquiry();
    await inquiry.runReminders();
    await inquiry.purge();
  } catch (err) {
    logEvent(
      "inquiry_cleanup_failed",
      { message: err instanceof Error ? err.message : String(err) },
      "error",
    );
  }
  // PROJECT INSIGHT raw events past their time (never throws).
  await purgeAnalyticsEvents();
  return NextResponse.json(total, { headers: NO_STORE });
}

export const GET = route("retention", handle);
export const POST = route("retention", handle);
