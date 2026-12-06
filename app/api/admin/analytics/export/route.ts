import { reportCsv, reportJson } from "@/lib/analytics/export";
import { parseRangeParams, readAnalytics } from "@/lib/analytics/read";
import { jsonError } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { staffRoute } from "@/lib/server/staff-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PROJECT INSIGHT export: `format=csv|json`. Aggregates only, small cells suppressed
 * (lib/analytics/export.ts). Every export is logged with who and which range (no data).
 */
export const GET = staffRoute("admin_analytics_export", async (request, { staff }) => {
  const params = new URL(request.url).searchParams;
  const format = params.get("format") === "json" ? "json" : "csv";
  try {
    const { report, range } = await readAnalytics(parseRangeParams(params));
    logEvent("analytics_export", { staff: staff.userId, format, range: range.label });
    const name = `studio-shalom-analytics-${range.label.replace(/[^0-9-]+/g, "_")}`;
    const body =
      format === "json" ? JSON.stringify(reportJson(report), null, 2) : reportCsv(report);
    return new Response(body, {
      headers: {
        "content-type":
          format === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name}.${format}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (err) {
    if (err instanceof RangeError) return jsonError(400, err.message);
    throw err;
  }
});
