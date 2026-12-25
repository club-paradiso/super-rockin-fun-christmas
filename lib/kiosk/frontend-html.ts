import { KIOSK_PROBE_COOKIE, KIOSK_PROBE_PARAM } from "@/lib/kiosk/frontend";
import { NO_STORE } from "@/lib/server/http";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Response body for booth pages that must load even without Next's browser runtime. */
export function kioskHtml(
  body: string,
  head = "",
  status = 200,
  manifest = "/kiosk.webmanifest",
): Response {
  return new Response(
    `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#ddbda1">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="STUDIO SHALOM">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="manifest" href="${manifest}">
<meta name="robots" content="noindex, nofollow">
<title>STUDIO SHALOM · Photo Booth</title>
<link rel="stylesheet" href="/kiosk-shell.css">
${head}
</head>
<body>${body}</body>
</html>`,
    {
      status,
      headers: { ...NO_STORE, "content-type": "text/html; charset=utf-8" },
    },
  );
}

/**
 * The page that finds out which renderer this browser needs, when its name does not say
 * (public/kiosk-probe.js). `home` is the public address it belongs to: /kiosk or /booth.
 */
export function kioskProbe(request: Request, home: "/kiosk" | "/booth"): Response {
  const destination = new URLSearchParams(new URL(request.url).search);
  destination.set(KIOSK_PROBE_PARAM, "legacy");
  return kioskHtml(
    `<main class="kiosk-notice" data-testid="kiosk-probe" data-probe-home="${home}" data-probe-cookie="${KIOSK_PROBE_COOKIE}" data-probe-param="${KIOSK_PROBE_PARAM}">
<h1>STUDIO SHALOM</h1>
<p>키오스크 화면을 준비하고 있어요.</p>
<p><a href="${home}?${escapeHtml(destination.toString())}">호환 모드로 열기</a></p>
<noscript><p>촬영하려면 브라우저에서 JavaScript를 켜 주세요.</p></noscript>
</main>`,
    '<script defer src="/kiosk-probe.js"></script>',
    200,
    `${home}.webmanifest`,
  );
}
