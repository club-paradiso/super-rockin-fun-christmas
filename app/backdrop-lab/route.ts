import { existsSync } from "node:fs";
import { join } from "node:path";
import { backdropLabAccess, backdropLabHost } from "@/lib/backdrop-lab/gate";
import { NO_STORE } from "@/lib/server/http";
import { authorizeStaffRequest } from "@/lib/staff-auth/server";

export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found", { status: 404, headers: NO_STORE });

/**
 * BACKDROP LAB: a research page that compares two matting candidates on the same test picture.
 * Standalone (no Next scripts), so Safari 15 can open it. It is not a guest page and not part
 * of the booth: lib/backdrop-lab/gate.ts says where it exists at all, and outside development
 * it also needs a staff session. A visitor without one gets the same 404 as where it is off.
 *
 * The page's Content-Security-Policy is the second half of "nothing leaves": scripts may
 * connect only to the lab host and to the face-model runtime folder of this origin, so no
 * request to /api/* (upload, QR, wall, hub, review) can be made from it at all.
 */
export async function GET(request: Request): Promise<Response> {
  const access = backdropLabAccess();
  if (access === "off") return notFound();
  if (access === "staff") {
    const { auth } = await authorizeStaffRequest(request).catch(() => ({ auth: { ok: false } }));
    if (!auth.ok) return notFound();
  }
  if (!existsSync(join(process.cwd(), "public", "backdrop-lab-assets", "entry.js"))) {
    return new Response("Backdrop Lab bundle is not built (npm run build:backdrop-lab)", {
      status: 503,
      headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" },
    });
  }
  const host = backdropLabHost();
  // The address the browser used (the Host header), not the one the server listens on.
  const url = new URL(request.url);
  const hostHeader = request.headers.get("host");
  const proto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    url.protocol.replace(":", "");
  const origin =
    hostHeader && /^[a-z0-9.:[\]-]+$/i.test(hostHeader)
      ? `${proto === "https" ? "https" : "http"}://${hostHeader}`
      : url.origin;
  const csp = [
    "default-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    // MediaPipe compiles WebAssembly; Safari 15 only knows 'unsafe-eval' for that.
    `script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'${host ? ` ${host}` : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    `connect-src ${origin}/retouch/mediapipe/ ${origin}/backdrop-lab-assets/${host ? ` ${host}` : ""}`,
    "worker-src 'none'",
  ].join("; ");
  return new Response(
    `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="backdrop-lab-host" content="${host ?? ""}">
<title>STUDIO SHALOM · BACKDROP LAB (연구용)</title>
<link rel="stylesheet" href="/backdrop-lab-assets/entry.css">
<script type="module" src="/backdrop-lab-assets/entry.js"></script>
</head>
<body><div id="backdrop-lab"><p class="bl-boot">Lab을 여는 중…</p><noscript>JavaScript를 켜 주세요.</noscript></div></body>
</html>`,
    {
      headers: {
        ...NO_STORE,
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": csp,
        "x-robots-tag": "noindex, nofollow",
      },
    },
  );
}
