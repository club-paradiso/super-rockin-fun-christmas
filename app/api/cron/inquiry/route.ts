import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/server/env";
import { NO_STORE, jsonError, route } from "@/lib/server/http";
import { bearer, safeEqual } from "@/lib/server/request";
import { getInquiry } from "@/lib/inquiry/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 문의 채팅 housekeeping on its own, `Authorization: Bearer $CRON_SECRET`: deletes conversations,
 * messages and screenshots whose time is up (config/inquiry.ts: 30 days after the event ends) and
 * sends any reminder still owed. The daily /api/cron/retention run already does both, so nothing
 * has to call this; it is here for an external timer that runs more often, and for a manual run.
 * Reminders do not depend on either (lib/inquiry/server.ts `sweepInquirySoon`). Idempotent.
 */
async function handle(request: Request) {
  const { cronSecret } = getServerConfig();
  const given = bearer(request);
  if (!cronSecret || !given || !safeEqual(given, cronSecret)) return jsonError(401, "unauthorized");
  const service = getInquiry();
  const reminders = await service.runReminders();
  const purged = await service.purge();
  return NextResponse.json({ reminders, ...purged }, { headers: NO_STORE });
}

export const GET = route("cron_inquiry", handle);
export const POST = route("cron_inquiry", handle);
