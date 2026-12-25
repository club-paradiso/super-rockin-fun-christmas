/**
 * The Content-Security-Policy of the local booth's pages (/booth, D155): the browser itself
 * refuses to send anything out. Only the proxy uses it, and only for /booth: /kiosk, /wall and
 * /admin have no such header.
 *
 *  - `connect-src` names the static folders the booth reads with fetch (the colour looks, the
 *    frame art), so fetch, XHR, sendBeacon, EventSource and WebSocket reach neither another site
 *    nor this site's own /api.
 *  - No WebAssembly: skin retouch and backgrounds, the only features that need it, are off here
 *    (config/local-booth.ts).
 *  - `form-action`, `frame-src`, `worker-src` and `object-src` are shut.
 */
const HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;
export const BOOTH_FETCH_PATHS = ["/looks/", "/frames/"] as const;

export function boothCsp({
  nonce,
  host,
  dev = false,
}: {
  nonce: string;
  /** The request's Host header: a path in a policy needs its host before it. */
  host: string | null;
  dev?: boolean;
}): string {
  // Without a scheme a source means "the page's own". An odd Host gets no fetch at all.
  const fetches =
    host && HOST.test(host)
      ? BOOTH_FETCH_PATHS.map((path) => `${host}${path}`).join(" ")
      : "'none'";
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self' data:",
    // `next dev` talks to its own page over a WebSocket.
    `connect-src ${dev ? "'self' ws: wss:" : fetches}`,
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}
