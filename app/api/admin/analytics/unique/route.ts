import { createHash, createHmac } from "node:crypto";
import { ANALYTICS_CONFIG } from "@/config/analytics";
import { photoSource } from "@/config/mobile";
import { storedDigest } from "@/lib/analytics/captures";
import { kstDay } from "@/lib/analytics/time";
import { getServerConfig } from "@/lib/server/env";
import { ALL_FRAMES } from "@/config/frames";
import { prepareStoredPhotoShots } from "@/lib/moderation/image";
import { peopleCountEnabled } from "@/lib/people/server";
import { jsonError, NO_STORE } from "@/lib/server/http";
import { readJson, staffRoute } from "@/lib/server/staff-route";
import { isUuid } from "@/lib/server/validate";
import { getBackend } from "@/lib/storage/server";
import type { PhotoRow } from "@/lib/storage/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const unavailable = (p: PhotoRow) =>
  p.moderationStatus === "DELETED" ||
  !!p.deletedAt ||
  !!p.objectDeletedAt ||
  Date.parse(p.retentionExpiresAt) <= Date.now();

/**
 * Staff already have full image access. Return only prepared shots, never signed links or
 * biometric data. Recheck staff, feature flags and deletion for every photo in a long scan.
 */
export const POST = staffRoute("admin_unique_people", async (request) => {
  if (!peopleCountEnabled()) return jsonError(403, "disabled");
  const body = await readJson<Record<string, unknown>>(request);
  if (!body) return jsonError(400, "invalid_body");
  const { afterId, id, source } = body;
  // A v4 worker may still be finishing a scan during deployment.
  if (source !== undefined && source !== "all" && source !== "booth" && source !== "mobile")
    return jsonError(400, "bad_source");
  const inSource = (p: PhotoRow) =>
    source === undefined || source === "all" || photoSource(p) === source;
  const now = Date.now();
  const all = body.all === true;
  const from = all ? new Date(0).toISOString() : body.from;
  const to = all ? new Date(now).toISOString() : body.to;
  if (typeof from !== "string" || typeof to !== "string") return jsonError(400, "bad_range");
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (
    !(end > start && (all || end - start <= ANALYTICS_CONFIG.maxRangeDays * 86400000)) ||
    new Date(start).toISOString() !== from ||
    new Date(end).toISOString() !== to
  )
    return jsonError(400, "bad_range");

  // Freeze the upper bound for the whole UUID walk, even if the booth is still in use.
  const snapshot = body.snapshot ?? now;
  if (
    typeof snapshot !== "number" ||
    !Number.isSafeInteger(snapshot) ||
    snapshot < 0 ||
    snapshot > now
  )
    return jsonError(400, "bad_snapshot");
  const until = Math.min(snapshot, end);
  const backend = getBackend();
  // Equality only within this scan. Never return the stored SHA, token or session.
  const auth = getServerConfig().kioskAuth;
  const key = (digest: string) =>
    createHmac("sha256", auth.mode === "required" ? auth.sessionSecret : String(snapshot))
      .update("shalom:census-file:v1:" + snapshot + ":" + source + ":" + digest)
      .digest("hex");
  if (id === undefined) {
    if (afterId !== "" && !isUuid(afterId)) return jsonError(400, "bad_cursor");
    const rows = await backend.photos.list({
      since: from,
      before: new Date(until).toISOString(),
      afterId,
      limit: 250,
    });
    if (source !== undefined) {
      const entries = rows.filter(inSource).map((p) => {
        const sha = storedDigest(p.contentSha256);
        return {
          id: unavailable(p) ? null : p.id,
          day: kstDay(p.createdAt),
          key: sha ? key(sha) : null,
        };
      });
      // Walk the underlying page even if every row on it was filtered out.
      return Response.json(
        { snapshot, entries, next: rows.at(-1)?.id ?? null },
        { headers: NO_STORE },
      );
    }
    const ids = rows.filter((p) => !unavailable(p)).map((p) => p.id);
    return Response.json(
      { snapshot, ids, unavailable: rows.length - ids.length, next: rows.at(-1)?.id ?? null },
      { headers: NO_STORE },
    );
  }
  if (!isUuid(id)) return jsonError(400, "bad_id");
  const photo = await backend.photos.getById(id);
  if (
    !photo ||
    !inSource(photo) ||
    unavailable(photo) ||
    Date.parse(photo.createdAt) < start ||
    Date.parse(photo.createdAt) >= until
  )
    return jsonError(404, "unavailable");
  const bytes = await backend.objects.get(photo.objectPath);
  if (!bytes) return jsonError(422, "unreadable");
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (photo.contentSha256 && digest !== storedDigest(photo.contentSha256))
    return jsonError(422, "unreadable");
  // A legacy row without a digest can be verified now, without writing anything back.
  const headers = new Headers({
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  });
  if (source !== undefined) headers.set("x-census-file", key(digest));
  const shots = await prepareStoredPhotoShots(bytes, photo.mime, photo.frameId, ALL_FRAMES);
  if (!shots?.length) return Response.json({ error: "unreadable" }, { status: 422, headers });
  const form = new FormData();
  for (const shot of shots)
    form.append("shot", new Blob([new Uint8Array(shot.data)], { type: shot.mime }), "shot.jpg");
  return new Response(form, { headers });
});
