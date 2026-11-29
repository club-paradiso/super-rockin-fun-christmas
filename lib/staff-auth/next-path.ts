/**
 * Where to go after signing in: a staff page the person was sent to (a review alert's link), or
 * /admin. Only a path inside /admin on this site: never another origin, never a protocol-relative
 * or backslash trick, so the login page cannot be used to bounce someone elsewhere.
 */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || raw.length > 300) return "/admin";
  if (!/^\/admin(\/[A-Za-z0-9\-_/]*)?(\?[A-Za-z0-9=&\-_]*)?$/.test(raw)) return "/admin";
  if (raw.includes("//")) return "/admin";
  return raw;
}

/** In the browser: the `next` of the current address, made safe. */
export function nextAfterLogin(): string {
  if (typeof window === "undefined") return "/admin";
  return safeNextPath(new URLSearchParams(window.location.search).get("next"));
}
