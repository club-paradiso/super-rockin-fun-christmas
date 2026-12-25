import type { ComponentType } from "react";
import type { CameraMode, CameraProvider } from "@/lib/camera/types";
import type { CameraEngineStatus } from "@/lib/camera-engine/status";
import type { UploadOutcome, UploadSuccess } from "@/lib/offline/upload-queue";
import type { ReviewLine } from "@/lib/kiosk/delivery";
import type { KioskState } from "@/lib/kiosk/machine";
import type { PerfReport } from "@/lib/kiosk/perf";
import type { RecordedVideo } from "@/lib/kiosk/recorder";
import type { HelpPanelProps, HelpQueueView } from "./help-panel";

/**
 * Everything the booth says to a server, in one place (D155). The event booth (/kiosk) gets one
 * from `components/kiosk/event-server.tsx`; the local booth (/booth) gets none at all. This file is
 * types only, so `KioskApp` can name the contract without carrying a line of the implementation:
 * the local bundle has no queue, no `/api/` address and no signalling client in it
 * (`tests/unit/local-booth-bundle.test.ts`).
 *
 * A new request of the booth is a new method here. Never a `fetch` in `KioskApp`.
 */
export interface BoothServer {
  /** The camera, the paired iPhone included ("remote" needs this server's signalling). */
  createCamera(mode: CameraMode, legacyBudget: boolean): CameraProvider;
  /** Opens the durable upload and consent queues, and keeps sending what is in them. */
  openDelivery(events: DeliveryEvents): BoothDelivery;
  /** The photo of this session is on the server: its video may follow. Never awaited. */
  sendVideo(sessionId: string, video: Promise<RecordedVideo | null>): void;
  /** Draws the QR of a guest link. */
  drawQr(url: string): Promise<string>;
  /** Hub + cloud: asks for a pending QR every few seconds until stopped. */
  pollQr(sessionId: string, onLink: (result: UploadSuccess) => Promise<void>): () => void;
  /** Asks how the automatic check is going until it is settled, given up or stopped. */
  followReview(sessionId: string, onLine: (line: ReviewLine) => void): () => void;
  /** 「내 사진으로 참여하기」: asks for a phone QR. */
  requestMobile(events: MobileEvents): () => void;
  /** Watches for the phone's photo. */
  watchMobile(sessionId: string, onReceived: () => void): () => void;
  /** Operational state every HEARTBEAT_INTERVAL_MS, and what staff changed meanwhile. */
  startHeartbeat(status: () => HeartbeatStatus, onAnswer: HeartbeatHandler): () => void;
  /** PROJECT INSIGHT: watches the screens, renders nothing. */
  Analytics: ComponentType<BoothAnalyticsProps>;
  /** Staff help mode (hub). */
  Help: ComponentType<HelpPanelProps>;
}

export interface DeliveryEvents {
  onStatus(status: { depth: number; authBlocked: boolean; durable: boolean }): void;
  onUploaded(sessionId: string, result: UploadSuccess): void;
  onDropped(sessionId: string): void;
}

export interface BoothDelivery {
  /** Stores the photo on this device, then tries to send it. */
  deliver(photo: { sessionId: string; frameId: string; blob: Blob }): Promise<UploadOutcome>;
  /** The guest's wall answer: stored once the photo is queued, sent when it is on the server. */
  answer(sessionId: string, consent: boolean, scope: "public" | undefined): void;
  /** For the staff help menu. */
  view(): Promise<HelpQueueView>;
  sendNow(): Promise<void>;
  close(): void;
}

export interface MobileEvents {
  onReady(session: {
    sessionId: string;
    url: string;
    expiresAt: string;
    via: "cloud" | "lan";
    svg: string;
  }): void;
  onFailed(reason: "paused" | "offline" | "error"): void;
}

export interface HeartbeatStatus {
  queueDepth: number;
  camera: "ok" | "error" | "unknown";
  retouchFailures?: number;
  retouchError?: string;
  looksError?: string;
  perf?: PerfReport;
  perfProfile?: "legacy" | "modern";
  cameraEngine?: CameraEngineStatus | null;
}

export interface HeartbeatAnswer {
  wallSubmissions?: "open" | "paused";
  wallPublic?: boolean;
  aiReview?: boolean;
  photoLooks?: boolean;
  mobileUpload?: boolean;
  virtualBackdrop?: boolean;
  cameraEngine?: unknown;
  serverNow?: string;
}

export type HeartbeatHandler = (
  answer: HeartbeatAnswer,
  sentAt: number,
  receivedAt: number,
) => void;

export interface BoothAnalyticsProps {
  state: KioskState<unknown>;
  resetCause: { current: "idle" | "user" };
  profile: "legacy" | "modern";
}
