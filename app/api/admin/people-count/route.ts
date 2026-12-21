import { NextResponse } from "next/server";
import { peopleCountEnabled, runPeopleCount } from "@/lib/people/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { staffRoute } from "@/lib/server/staff-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST {} — 「지금 분석」 on /admin/analytics (2026-12-21, a user request: "내가 버튼 누르면 분석
 * 가능하게"). Counts for about 35 s and answers how many, and whether photos are left; the page
 * calls again while they are. It counts only: it never changes a photo, its consent or the wall.
 */
export const POST = staffRoute("admin_people_count", async (_request, { staff }) => {
  if (!peopleCountEnabled()) return jsonError(409, "people_count_off");
  const r = await runPeopleCount();
  logEvent("people_count_run", {
    by: "staff",
    staffId: staff.userId,
    counted: r.counted,
    skipped: r.skipped,
    more: r.more,
    modelError: r.modelError,
  });
  return NextResponse.json(r, { headers: NO_STORE });
});
