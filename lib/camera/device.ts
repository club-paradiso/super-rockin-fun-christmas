import { BrowserCamera } from "./browser-camera";
import { MOCK_CAMERA_PHOTOS, MockCamera } from "./mock-camera";
import type { CameraMode, CameraProvider } from "./types";

/**
 * The cameras that need no server: this device's own, or the generated one (`?camera=mock`).
 * The local booth (/booth) imports this module and never `@/lib/camera`, whose paired iPhone
 * carries a signalling client. Asked for "remote", it uses this device's camera.
 * `&scene=chart` gives the generated camera its test chart (measured by e2e/camera-engine.spec.ts)
 * instead of the sample people.
 */
export function createDeviceCamera(mode: CameraMode, legacyBudget = false): CameraProvider {
  if (mode !== "mock") return new BrowserCamera(undefined, undefined, legacyBudget);
  const chart =
    typeof location !== "undefined" &&
    new URLSearchParams(location.search).get("scene") === "chart";
  return new MockCamera(chart ? {} : { photos: MOCK_CAMERA_PHOTOS });
}
