/**
 * Where /backdrop-lab is served. Stricter than the other lab pages, because this one handles
 * test photographs:
 *
 * - `BACKDROP_LAB=0` turns it off everywhere.
 * - In development (`next dev`) it is open: a local tool on the developer's own machine.
 * - Anywhere else it exists only with `BACKDROP_LAB=1`, and then only for a signed-in staff
 *   session (the route checks it). A production or preview deployment without the variable
 *   answers 404, and its build carries no lab bundle (scripts/backdrop-lab-build.mjs).
 */
export type BackdropLabAccess = "off" | "open" | "staff";

export function backdropLabAccess(
  env: Record<string, string | undefined> = process.env,
): BackdropLabAccess {
  if (env.BACKDROP_LAB === "0") return "off";
  if (env.NODE_ENV !== "production") return "open";
  return env.BACKDROP_LAB === "1" ? "staff" : "off";
}

/** Where the bundle is built: in development and wherever the lab was asked for. */
export function backdropLabBuilt(env: Record<string, string | undefined> = process.env): boolean {
  return backdropLabAccess(env) !== "off";
}

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/;
const HTTPS_ORIGIN = /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i;

/**
 * The lab host (scripts/backdrop-lab-host.mjs) the page may talk to: loopback over http, or an
 * https origin somebody set on purpose. Anything else is refused, and the page then says the
 * host is not configured rather than guessing one.
 */
export function backdropLabHost(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = (env.BACKDROP_LAB_HOST ?? "http://127.0.0.1:8787").trim().replace(/\/+$/, "");
  if (raw === "" || raw === "off") return null;
  return LOOPBACK.test(raw) || HTTPS_ORIGIN.test(raw) ? raw : null;
}
