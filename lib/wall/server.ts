import "server-only";
import { WALL_CONFIG } from "@/config/wall";
import { DEFAULT_WALL_THEME, WALL_THEMES } from "@/config/wall-themes";
import { getBackend, getPhotoService } from "@/lib/storage/server";
import { feedEffects } from "./entrance";
import { wallOpen } from "./hours";
import { filterByMaxAge, maxAgeCutoffMs } from "./max-age";
import type { WallPriority } from "./priority";
import { cloudFeedPhotos, debutIds, feedSize, rotationOrder } from "./rotation";
import type { WallAudience, WallFeed } from "./states";
import type { WallShowNow } from "@/lib/storage/types";
import { activeThemeId, normalizeLook, type WallLook } from "./themes";

/** Upper bound on eligible photos read per poll (the event expects ~5,000 in total). */
const MAX_ELIGIBLE = 20_000;

/**
 * The wall's view of the world. Emergency switches are applied here, on the server, so a paused
 * or holding wall is never sent a photo id in the first place.
 *
 * `onWall` are the ids the display is showing right now. They stay in the answer while they are
 * still eligible, even when the rotation has moved on, so the wall never has to drop a photo in
 * the middle of its turn just because it fell out of the top of the order.
 *
 * `audience` (D86): an anonymous viewer of the wall address is `public`. It gets the same
 * switches and the same background, but only photos whose consent covers the public address, and
 * none at all while the public wall is switched off. It always gets the newest photos (the wall
 * itself rotates through them): the fair order needs exposure reports, and nothing an anonymous
 * viewer sends may change the rotation. Only staff enqueue urgent requests; only an enrolled
 * display acknowledges them through /api/wall/shown.
 */
export async function wallFeed(
  onWall: readonly string[] = [],
  /** Photos the display shows at once (its scene decides); sizes the answer. */
  slots: number = WALL_CONFIG.slots,
  audience: WallAudience = "display",
): Promise<WallFeed> {
  const backend = getBackend();
  const settings = await backend.settings.get();
  const now = new Date();
  const look = normalizeLook(settings.wallLook, WALL_THEMES, DEFAULT_WALL_THEME);
  const pace = { visibleMs: look.showSeconds * 1000 };
  const priority = appliedPriority(look);
  const base = {
    audience,
    theme: activeThemeId(look, now.getTime()),
    pace,
    priority,
    ordering: "fair" as const,
    photos: [],
    showNow: [],
    debut: [],
  };
  if (settings.showHoldingScreen) return { ...base, mode: "holding" };
  if (settings.pauseWall) return { ...base, mode: "paused" };
  const hours = wallOpen(settings, now, WALL_CONFIG.timeZone);
  if (!hours.open) return { ...base, mode: "closed", opensAt: hours.opensAt };
  const publicOnly = audience === "public";
  // Public wall switched off: the address still shows the scene, with no photos.
  if (publicOnly && !settings.wallPublic) return { ...base, mode: "live", ordering: "newest" };

  // 「오래된 사진 내리기」 (D132): photos taken before the staff's limit are never sent, to either
  // audience; an id the display still shows drops out with them (`withOnWall` keeps only
  // eligible ids), and the image route refuses it too (`wallImage` below).
  const young = <T extends { createdAt: string }>(photos: T[]) =>
    filterByMaxAge(photos, look.maxAgeDays, now.getTime());

  // 「등장 효과」 (D133): how each show-now photo and each debut arrives.
  const arrivals = (
    photos: { id: string; frameId: string }[],
    requests: WallShowNow[],
    debut: string[],
  ) => ({
    effects: feedEffects({ entrance: look.entrance, photos, showNow: requests, debut }),
    showNowAt: Object.fromEntries(requests.map((r) => [r.photoId, r.askedAt])),
  });

  if (publicOnly) {
    const [all, recent] = await Promise.all([
      getPhotoService().wallPhotos(MAX_ELIGIBLE, true),
      backend.wall.recentShowNow(
        new Date(now.getTime() - WALL_CONFIG.showNowPublicWindowMs).toISOString(),
      ),
    ]);
    const eligible = young(all);
    const byId = new Map(eligible.map((p) => [p.id, p]));
    // 「지금 띄우기」 on the public address (D133): this audience cannot acknowledge a request
    // (it only reads, D86), so a request counts for a short while after staff asked and the
    // wall shows each asking once. Only photos this audience may see anyway.
    // Whether an enrolled display has shown it meanwhile makes no difference here.
    const requests = recent.filter((r) => byId.has(r.photoId));
    const showNow = requests.map((r) => r.photoId);
    const regular = cloudFeedPhotos(eligible, now.getTime(), priority);
    const listed = new Set(regular.map((p) => p.id));
    const photos = [
      ...showNow.filter((id) => !listed.has(id)).map((id) => byId.get(id)!),
      ...regular,
    ];
    const debut = debutIds(photos, null, now.getTime(), WALL_CONFIG.debutWindowMs);
    return {
      ...base,
      mode: "live",
      ordering: "newest",
      photos,
      showNow,
      debut,
      ...arrivals(photos, requests, debut),
    };
  }

  const [all, exposures, queue] = await Promise.all([
    getPhotoService().wallPhotos(MAX_ELIGIBLE),
    backend.wall.exposures(),
    backend.wall.showNowQueue(),
  ]);
  const eligible = young(all);
  const byId = new Map(eligible.map((p) => [p.id, p]));
  const withOnWall = (ids: string[]) => {
    const picked = new Set(ids);
    for (const id of onWall) {
      if (!byId.has(id) || picked.has(id)) continue;
      ids.push(id);
      picked.add(id);
    }
    return ids.map((id) => byId.get(id)!);
  };

  const requests = queue.filter((r) => byId.has(r.photoId));
  const showNow = requests.map((r) => r.photoId);
  if (!exposures) {
    // Include eligible urgent requests even outside the normal recent/sample feed.
    const regular = cloudFeedPhotos(eligible, now.getTime(), priority).map((p) => p.id);
    const photos = withOnWall([...new Set([...showNow, ...regular])]);
    const debut = debutIds(photos, null, now.getTime(), WALL_CONFIG.debutWindowMs);
    return {
      ...base,
      mode: "live",
      ordering: "newest",
      photos,
      showNow,
      debut,
      ...arrivals(photos, requests, debut),
    };
  }
  const exposureMap = new Map(exposures.map((e) => [e.photoId, e]));
  const order = rotationOrder({
    eligible,
    exposures: exposureMap,
    showNow,
    nowMs: now.getTime(),
    debutWindowMs: WALL_CONFIG.debutWindowMs,
    priority,
    limit: feedSize(slots),
  });
  const photos = withOnWall(order.slice(0, feedSize(slots)));
  const debut = debutIds(photos, exposureMap, now.getTime(), WALL_CONFIG.debutWindowMs);
  return {
    ...base,
    mode: "live",
    ordering: "fair",
    photos,
    showNow,
    debut,
    ...arrivals(photos, requests, debut),
  };
}

/**
 * The last priority that was read without a fault, in this server process. A stored field that
 * cannot be read takes its value from here before falling back to the default (D125); /admin
 * shows the fault either way (`priorityProblems`).
 */
let lastGoodPriority: WallPriority | null = null;

export function appliedPriority(look: WallLook): WallPriority {
  const problems = look.priorityProblems ?? [];
  if (!problems.length) {
    lastGoodPriority = { ...look.priority };
    return look.priority;
  }
  const value = { ...look.priority };
  if (lastGoodPriority) for (const f of problems) value[f] = lastGoodPriority[f];
  return value;
}

/** Tests only: forget the last good priority. */
export function resetLastGoodPriority() {
  lastGoodPriority = null;
}

/** Image bytes for the wall, or null when the wall is not live or the photo is not eligible. */
export async function wallImage(photoId: string, audience: WallAudience = "display") {
  const settings = await getBackend().settings.get();
  if (settings.showHoldingScreen || settings.pauseWall) return null;
  if (!wallOpen(settings, new Date(), WALL_CONFIG.timeZone).open) return null;
  const publicOnly = audience === "public";
  if (publicOnly && !settings.wallPublic) return null;
  const look = normalizeLook(settings.wallLook, WALL_THEMES, DEFAULT_WALL_THEME);
  const takenAfterMs = maxAgeCutoffMs(look.maxAgeDays, Date.now());
  return getPhotoService().wallImage(photoId, publicOnly, takenAfterMs);
}

/** The display reports what it put up (`shown`) and what is up now (`onWall`). */
export async function wallReport(shown: readonly string[], onWall: readonly string[]) {
  await getBackend().wall.report({
    shown: [...shown],
    onWall: [...onWall],
    at: new Date().toISOString(),
  });
}

/** The background on the wall right now (for the page's first paint; the feed says it again). */
export async function currentWallTheme(): Promise<string> {
  const settings = await getBackend().settings.get();
  return activeThemeId(
    normalizeLook(settings.wallLook, WALL_THEMES, DEFAULT_WALL_THEME),
    Date.now(),
  );
}
