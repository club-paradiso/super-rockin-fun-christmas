import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  chooseKioskFrontend,
  KIOSK_FRONTEND_COOKIE,
  KIOSK_PROBE_COOKIE,
  KIOSK_PROBE_PARAM,
} from "@/lib/kiosk/frontend";
import { boothCsp } from "@/lib/booth/csp";
import { shalomMode } from "@/lib/booth/mode";
import { parseWallHosts } from "@/lib/wall/host";

/** Which renderer this browser gets at /kiosk or /booth (`home`), and the way there. */
function bootRenderer(request: NextRequest, home: "/kiosk" | "/booth", headers?: Headers) {
  const frontend = chooseKioskFrontend({
    preference: request.cookies.get(KIOSK_FRONTEND_COOKIE)?.value,
    userAgent: request.headers.get("user-agent") ?? "",
    probe:
      request.nextUrl.searchParams.get(KIOSK_PROBE_PARAM) ??
      request.cookies.get(KIOSK_PROBE_COOKIE)?.value,
  });
  const destination = request.nextUrl.clone();
  destination.pathname = `${home}/${frontend}`;
  const init = headers ? { request: { headers } } : undefined;
  const response =
    frontend === "modern" ? NextResponse.next(init) : NextResponse.rewrite(destination, init);
  response.headers.set("Cache-Control", "private, no-store");
  response.headers.append("Vary", "User-Agent, Cookie");
  return response;
}

/** The local booth (D155): the browser itself is told to send nothing out (lib/booth/csp.ts). */
function booth(request: NextRequest, path: string) {
  const nonce = btoa(crypto.randomUUID());
  const csp = boothCsp({
    nonce,
    // The address the browser is on: behind a proxy (Next's own included, when a rewrite lands
    // on another name of this machine) the Host header is not it.
    host:
      request.headers.get("x-forwarded-host")?.split(",")[0]!.trim() || request.headers.get("host"),
    dev: process.env.NODE_ENV === "development",
  });
  // Next reads the nonce for its own scripts from the request's policy.
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", csp);
  const response =
    path === "/booth"
      ? bootRenderer(request, "/booth", headers)
      : NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  return response;
}

/**
 * Selects the booth's renderer at its public entries, gives the local booth its policy, sends
 * the event booth's addresses to the local one while SHALOM_MODE is "public", and refreshes the
 * Supabase session on staff pages. The booth renderers and staff routes verify their own
 * server-side authorization.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname.replace(/\/+$/, "") || "/";
  if (path === "/booth" || path.startsWith("/booth/")) return booth(request, path);

  const kiosk = path === "/kiosk" || path.startsWith("/kiosk/");
  if (kiosk || path === "/") {
    // A dedicated wall address keeps what it always had: "/" is the wall, and its display enrolls
    // at /kiosk/enroll.
    const host = (request.headers.get("host") ?? "").replace(/:\d+$/, "").toLowerCase();
    if (shalomMode() === "public" && !parseWallHosts(process.env.WALL_HOSTS).includes(host)) {
      const to = new URL("/booth", request.url);
      // A form post becomes a plain visit.
      const response = NextResponse.redirect(to, request.method === "GET" ? 307 : 303);
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    return path === "/kiosk" ? bootRenderer(request, "/kiosk") : NextResponse.next();
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  const hasSession = request.cookies.getAll().some((c) => c.name.startsWith("sb-"));
  if (!url || !key || !hasSession) return NextResponse.next();

  const secure = request.nextUrl.protocol === "https:";
  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookieOptions: { httpOnly: true, sameSite: "lax", secure, path: "/" },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const c of list) request.cookies.set(c.name, c.value);
        response = NextResponse.next({ request });
        for (const c of list) {
          response.cookies.set(c.name, c.value, {
            ...c.options,
            httpOnly: true,
            sameSite: "lax",
            secure,
            path: "/",
          });
        }
      },
    },
    auth: { detectSessionInUrl: false },
  });
  await supabase.auth.getUser();
  return response;
}

export const config = { matcher: ["/", "/kiosk/:path*", "/booth/:path*", "/admin/:path*"] };
