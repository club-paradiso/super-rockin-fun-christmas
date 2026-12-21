import { createHash } from "node:crypto";
import { ANALYTICS_CONFIG } from "@/config/analytics";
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
  if (body?.permissionConfirmed !== true) return jsonError(403, "confirmation_required");
  const { afterId, id } = body;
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
  if (id === undefined) {
    if (afterId !== "" && !isUuid(afterId)) return jsonError(400, "bad_cursor");
    const rows = await backend.photos.list({
      since: from,
      before: new Date(until).toISOString(),
      afterId,
      limit: 250,
    });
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
    unavailable(photo) ||
    Date.parse(photo.createdAt) < start ||
    Date.parse(photo.createdAt) >= until
  )
    return jsonError(404, "unavailable");
  const bytes = await backend.objects.get(photo.objectPath);
  if (
    !bytes ||
    (photo.contentSha256 &&
      createHash("sha256").update(bytes).digest("hex") !== photo.contentSha256)
  )
    return jsonError(422, "unreadable");
  const shots = await prepareStoredPhotoShots(bytes, photo.mime, photo.frameId, ALL_FRAMES);
  if (!shots?.length) return jsonError(422, "unreadable");
  const form = new FormData();
  for (const shot of shots)
    form.append("shot", new Blob([new Uint8Array(shot.data)], { type: shot.mime }), "shot.jpg");
  return new Response(form, {
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
});
