import type { AiReviewStatus, ModerationStatus, WallExposure } from "@/lib/storage/types";
import type { CaptureReport } from "./captures";
import type { AnalyticsEvent } from "./events";

/**
 * The read model one analytics computation works on (lib/analytics/facts.ts loads it; the
 * computations in metrics.ts are pure over it and tested with hand-made facts). Nothing here
 * can open a photo: no token, no link, no object path.
 */

export interface PhotoFact {
  id: string;
  /** sha256 of the photo's session id (the same key booth events carry). */
  session: string;
  kioskId: string | null;
  frameId: string;
  /** The booth's frame card, null for a phone photo or an unknown frame. */
  card: string | null;
  source: "booth" | "mobile";
  createdAt: string;
  wallConsent: boolean;
  wallPublic: boolean;
  status: ModerationStatus;
  ai: {
    status: AiReviewStatus;
    latencyMs: number | null;
    queuedAt: string | null;
    reviewedAt: string | null;
  } | null;
  hasVideo: boolean;
  /** Row carries the picture's SHA-256 (D137). */
  hashed: boolean;
  unavailableForCount?: boolean;
}

export interface ModerationFact {
  photoId: string;
  at: string;
  action: string;
  toState: string | null;
  actorType: string;
}

export interface ThreadFact {
  id: string;
  status: string;
  reason: string | null;
  createdAt: string;
  handoffAt: string | null;
  firstStaffAt: string | null;
  closedAt: string | null;
  deletionRequested: boolean;
}

export interface KioskFact {
  id: string;
  label: string;
  revoked: boolean;
  heartbeatAt: string | null;
  queueDepth: number | null;
  cameraState: string | null;
}

export type SourceState = "ok" | "truncated" | "failed" | "disabled";

export interface Facts {
  range: { from: string; to: string };
  generatedAt: string;
  analyticsEnabled: boolean;
  storeName: string;
  photos: PhotoFact[];
  captures?: CaptureReport;
  moderation: ModerationFact[];
  events: AnalyticsEvent[];
  threads: ThreadFact[];
  kiosks: KioskFact[];
  /** Hub only; null where the server keeps no exposure log (the cloud, D52). */
  exposures: WallExposure[] | null;
  store: { rows: number; lastReceivedAt: string | null; firstOccurredAt: string | null } | null;
  sources: {
    photos: SourceState;
    audit: SourceState;
    events: SourceState;
    threads: SourceState;
    kiosks: SourceState;
  };
}
