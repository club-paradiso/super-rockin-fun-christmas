import type { LocalKioskProps } from "@/components/kiosk/local-kiosk";

/**
 * What the address may say to the local booth: `?camera=mock` (generated pictures, for tests)
 * and `?perf=1` (the speed table). Reads no setting and no secret, so it works with no
 * environment at all.
 */
export function localBoothProps(
  query: { camera?: string; perf?: string },
  env: string | undefined = process.env.NEXT_PUBLIC_CAMERA_MODE,
): LocalKioskProps {
  return {
    cameraMode: (query.camera ?? env) === "mock" ? "mock" : "browser",
    perfHud: query.perf === "1",
  };
}
