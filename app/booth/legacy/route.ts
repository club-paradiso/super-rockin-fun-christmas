import { localBoothProps } from "@/lib/booth/props";
import { escapeHtml, kioskHtml } from "@/lib/kiosk/frontend-html";

export const dynamic = "force-dynamic";

/** The local booth for iPadOS 15 (proxy.ts chooses it at /booth). No enrollment, no settings. */
export function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const props = localBoothProps({
    camera: params.get("camera") ?? undefined,
    perf: params.get("perf") ?? undefined,
  });
  return kioskHtml(
    `<div id="legacy-kiosk" data-config="${escapeHtml(JSON.stringify(props))}">
<main class="kiosk-notice">
<h1>STUDIO SHALOM</h1>
<p>호환 모드에서 포토부스를 여는 중이에요.</p>
<noscript><p>촬영하려면 브라우저에서 JavaScript를 켜 주세요.</p></noscript>
</main>
</div>`,
    '<link rel="stylesheet" href="/booth-legacy-assets/entry.css"><script type="module" src="/booth-legacy-assets/entry.js"></script>',
    200,
    "/booth.webmanifest",
  );
}
