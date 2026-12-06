import { NextResponse } from "next/server";
import { reportJson } from "@/lib/analytics/export";
import { parseRangeParams, readAnalytics } from "@/lib/analytics/read";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { staffRoute } from "@/lib/server/staff-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PROJECT INSIGHT: the whole report for a range (aggregates only). Staff session required. */
export const GET = staffRoute("admin_analytics_report", async (request) => {
  const q = parseRangeParams(new URL(request.url).searchParams);
  try {
    const { report } = await readAnalytics(q);
    return NextResponse.json(reportJson(report), { headers: NO_STORE });
  } catch (err) {
    if (err instanceof RangeError) return jsonError(400, err.message);
    throw err;
  }
});
