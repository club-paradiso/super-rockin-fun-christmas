import { BrowserCamera } from "./browser-camera";
import { MockCamera } from "./mock-camera";
import type { CameraMode, CameraProvider } from "./types";

/**
 * The cameras that need no server: this device's own, or the generated one (`?camera=mock`).
 * The local booth (/booth) imports this module and never `@/lib/camera`, whose paired iPhone
 * carries a signalling client. Asked for "remote", it uses this device's camera.
 */
export function createDeviceCamera(mode: CameraMode, legacyBudget = false): CameraProvider {
  return mode === "mock" ? new MockCamera() : new BrowserCamera(undefined, undefined, legacyBudget);
}
