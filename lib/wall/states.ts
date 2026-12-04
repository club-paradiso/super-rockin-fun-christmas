import type { WallPriority } from "./priority";

/**
 * Media-wall state model. Shared by the wall renderer (components/wall), the feed endpoint and
 * the scheduler (lib/wall/scheduler.ts).
 */

export type WallScreenState = "BOOT" | "EMPTY" | "ACTIVE" | "OFFLINE" | "MAINTENANCE";

/** Lifecycle of one photo on the wall. Not a slideshow: photos arrive, live a while, leave. */
export type WallPhotoPhase = "ENTER" | "VISIBLE" | "EXIT" | "COOLDOWN";

export const WALL_PHOTO_NEXT: Record<WallPhotoPhase, WallPhotoPhase | null> = {
  ENTER: "VISIBLE",
  VISIBLE: "EXIT",
  EXIT: "COOLDOWN",
  COOLDOWN: null, // eligible to be scheduled again
};

export function wallScreenState(input: {
  booted: boolean;
  online: boolean;
  maintenance: boolean;
  approvedCount: number;
}): WallScreenState {
  if (!input.booted) return "BOOT";
  if (input.maintenance) return "MAINTENANCE";
  if (!input.online) return "OFFLINE";
  return input.approvedCount > 0 ? "ACTIVE" : "EMPTY";
}

/**
 * What the server lets the wall do right now. `holding` (SHOW HOLDING SCREEN) wins over `paused`
 * (PAUSE MEDIA WALL), which wins over `closed` (outside opening hours, lib/wall/hours.ts). None of
 * them sends any photos.
 */
export type WallFeedMode = "live" | "paused" | "holding" | "closed";

/**
 * Who is asking (D86). `display`: an enrolled venue screen; it reports what it shows and is sent
 * every eligible photo. `public`: anyone who opened the wall address; it is sent only photos
 * whose consent covers the public address, and it never reports anything back.
 */
export type WallAudience = "display" | "public";

export interface WallFeed {
  mode: WallFeedMode;
  audience: WallAudience;
  /** The background on the wall right now (config/wall-themes.ts), in every mode (D85). */
  theme: string;
  /**
   * `fair`: photos are in rotation order (lib/wall/rotation.ts); the wall takes the first usable
   * one. `newest`: newest first, no server-side exposure history (cloud fallback, D52).
   */
  ordering: "fair" | "newest";
  photos: { id: string; frameId: string; createdAt: string }[];
  /** Staff asked for these now: the wall makes room for them at once. */
  showNow: string[];
  /**
   * Just approved and never shown (lib/wall/rotation.ts `debutIds`): the wall makes room for
   * them as soon as one it shows has been up a few seconds. Absent from an older server.
   */
  debut?: string[];
  /**
   * 「등장 효과」 (D133, lib/wall/entrance.ts): the entrance of each photo that may arrive with
   * one now, the show-now requests and the debuts. Absent or unknown = the ordinary hang.
   */
  effects?: Record<string, string>;
  /**
   * When staff last asked for each show-now photo (D133). The public audience cannot
   * acknowledge a request, so it shows each asking once and tells them apart by this time.
   */
  showNowAt?: Record<string, string>;
  /** Staff pace setting (D92): how long a photo stays up. */
  pace: { visibleMs: number };
  /**
   * Staff priority (D125, lib/wall/priority.ts). The hub has already applied it to a `fair`
   * order; with `newest` the wall applies it itself. Absent from an older server: the wall keeps
   * the last one it had, else the defaults.
   */
  priority?: WallPriority;
  /** `closed` only: when the wall opens again ("HH:MM"), if there are opening hours. */
  opensAt?: string | null;
}
