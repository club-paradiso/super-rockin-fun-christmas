"use client";

import { LOCAL_BOOTH } from "@/config/local-booth";
import type { CameraMode } from "@/lib/camera/types";
import { KioskApp } from "./kiosk-app";

export interface LocalKioskProps {
  /** Never "remote": the paired iPhone needs a server. */
  cameraMode: Exclude<CameraMode, "remote">;
  frontend?: "modern" | "legacy";
  perfHud?: boolean;
}

/** The booth without a server (/booth and its legacy renderer). Must never import event-server. */
export function LocalKiosk(props: LocalKioskProps) {
  return <KioskApp {...LOCAL_BOOTH} {...props} mode="local" />;
}
