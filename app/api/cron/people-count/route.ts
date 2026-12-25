import { after, NextResponse } from "next/server";
import { PEOPLE_CONFIG } from "@/config/people";
import { peopleCountEnabled, runPeopleCount } from "@/lib/people/server";
import { getServerConfig } from "@/lib/server/env";
import { NO_STORE, jsonError, route } from "@/lib/server/http";
import { logEvent } from "@/lib/server/log";
import { bearer, safeEqual } from "@/lib/server/request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * 「촬영 인원」 (D150) at the scheduled hours (2026-12-21, a user decision: "분석은 매일 12시랑
 * 22시에"): `vercel.json` calls this at 03:00 and 13:00 UTC (12:00 and 22:00 in Korea; on the
 * Hobby plan Vercel starts it somewhere in that hour) with `Authorization: Bearer $CRON_SECRET`.
 *
 * One call counts for `PEOPLE_CONFIG.run.budgetMs` (one photo may take up to 20 s more, still
 * inside 60 s). While photos are left it calls itself again once its answer has gone out
 * (`?hop=n`, at most `run.maxHops`), so a slot drains the whole backlog, not one minute of it.
 * The next call goes to the public address (`PUBLIC_BASE_URL`), never to the address this one
 * came in on: Vercel's own cron may use the deployment's address, which sits behind a Vercel
 * login (from 12-22 to 12-25 every slot counted one hop, 13 to 20 photos, and stopped). A next call
 * that is refused is logged (`people_count_hop_failed`), never dropped in silence.
 * It counts only; it never changes a photo. A model that cannot load answers 503 and stops.
 */
async function handle(request: Request) {
  const { cronSecret, publicBaseUrl } = getServerConfig();
  const given = bearer(request);
  if (!cronSecret || !given || !safeEqual(given, cronSecret)) return jsonError(401, "unauthorized");
  if (!peopleCountEnabled())
    return NextResponse.json({ counted: 0, off: true }, { headers: NO_STORE });
  const url = new URL(request.url);
  const hop = Math.max(
    0,
    Math.min(PEOPLE_CONFIG.run.maxHops, Number(url.searchParams.get("hop")) || 0),
  );
  const r = await runPeopleCount();
  logEvent("people_count_run", {
    by: "cron",
    hop,
    counted: r.counted,
    skipped: r.skipped,
    more: r.more,
    modelError: r.modelError,
  });
  if (r.more && !r.modelError && hop < PEOPLE_CONFIG.run.maxHops) {
    const next = new URL(url.pathname, publicBaseUrl ?? url.origin);
    next.searchParams.set("hop", String(hop + 1));
    after(async () => {
      // Started, not awaited to the end: the next call runs as its own function, so running into
      // the time limit is the normal case. Only a refusal or a dead connection is a failure.
      const failed = (reason: string) =>
        logEvent("people_count_hop_failed", { hop: hop + 1, reason }, "warn");
      try {
        const res = await fetch(next, {
          method: "POST",
          headers: { authorization: `Bearer ${cronSecret}` },
          redirect: "manual",
          signal: AbortSignal.timeout(3_000),
        });
        if (!res.ok) failed(`http_${res.status}`);
      } catch (err) {
        if ((err as Error).name !== "TimeoutError") failed("network");
      }
    });
  }
  return NextResponse.json(r, { status: r.modelError ? 503 : 200, headers: NO_STORE });
}

export const GET = route("people_count_cron", handle);
export const POST = route("people_count_cron", handle);
