import { NextResponse } from "next/server";
import { explorerCsv } from "@/lib/analytics/export";
import { parseQuery, runQuery } from "@/lib/analytics/explorer";
import { parseRangeParams, readAnalytics } from "@/lib/analytics/read";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { staffRoute } from "@/lib/server/staff-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** PROJECT INSIGHT Data Explorer: allowlisted dataset × dimensions × metric. No SQL. */
export const GET = staffRoute("admin_analytics_explorer", async (request) => {
  const params = new URL(request.url).searchParams;
  const q = parseQuery({
    dataset: params.get("dataset"),
    dim: params.get("dim"),
    dim2: params.get("dim2"),
    metric: params.get("metric"),
  });
  if ("error" in q) return jsonError(400, q.error);
  try {
    const { facts } = await readAnalytics(parseRangeParams(params));
    const result = runQuery(facts, q);
    if (params.get("format") === "csv")
      return new Response(explorerCsv(q.dims, q.metric, result.cells), {
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="studio-shalom-explorer.csv"',
          "cache-control": "private, no-store",
        },
      });
    return NextResponse.json({ query: q, ...result }, { headers: NO_STORE });
  } catch (err) {
    if (err instanceof RangeError) return jsonError(400, err.message);
    throw err;
  }
});
