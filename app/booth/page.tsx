import type { Metadata, Viewport } from "next";
import { LocalKiosk } from "@/components/kiosk/local-kiosk";
import { localBoothProps } from "@/lib/booth/props";

// Rendered per request for the nonce of its Content-Security-Policy (proxy.ts). Nothing here
// reads a setting, a cookie or the store.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "STUDIO SHALOM · Photo Booth",
  robots: { index: false, follow: false },
  manifest: "/booth.webmanifest",
  appleWebApp: {
    capable: true,
    title: "STUDIO SHALOM",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ddbda1",
};

/** The booth anyone can use (D155): no enrollment, no login, no server behind it. */
export default async function BoothPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { camera, perf } = await searchParams;
  const text = (value: string | string[] | undefined) =>
    typeof value === "string" ? value : undefined;
  return <LocalKiosk {...localBoothProps({ camera: text(camera), perf: text(perf) })} />;
}
