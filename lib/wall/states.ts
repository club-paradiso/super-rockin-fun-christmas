import type { WallRotation } from "./rotation-settings";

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
   * `priority` (2026-11-29, every audience): `photos` are the candidates, newest first, and the
   * wall picks with the three-tier rules of lib/wall/priority.ts from `rotation` and its own
   * record of what it put up. `fair`: photos are in rotation order (lib/wall/rotation.ts); the
   * wall takes the first usable one. `newest`: newest first, no server-side exposure history
   * (cloud fallback, D52). The last two only come from an older server.
   */
  ordering: "fair" | "newest" | "priority";
  /** `priority` only: the staff rules (lib/wall/rotation-settings.ts). */
  rotation?: WallRotation;
  photos: { id: string; frameId: string; createdAt: string }[];
  /** Staff asked for these now: the wall makes room for them at once. */
  showNow: string[];
  /**
   * Just approved and never shown (lib/wall/rotation.ts `debutIds`): the wall makes room for
   * them as soon as one it shows has been up a few seconds. Absent from an older server.
   */
  debut?: string[];
  /** Staff pace settings (D92): how long a photo stays up, and the half-life (0 = off). */
  pace: { visibleMs: number; halfLifeMs: number };
  /** `closed` only: when the wall opens again ("HH:MM"), if there are opening hours. */
  opensAt?: string | null;
}
