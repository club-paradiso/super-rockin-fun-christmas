import "server-only";
import { NextResponse } from "next/server";
import { NO_STORE, jsonError } from "@/lib/server/http";
import { clientIp, isSameOrigin } from "@/lib/server/request";
import { getServerConfig } from "@/lib/server/env";
import { inquiryLimits } from "./server";
import type { PostResult } from "./service";

/** The visitor's key to their conversation travels in a header, never in a URL the server sees. */
export const TOKEN_HEADER = "x-help-token";

export const tokenOf = (request: Request) => request.headers.get(TOKEN_HEADER)?.trim() || null;

export function afterOf(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** Null = go on. Visitor routes carry no cookie, so this is abuse control, not authorization. */
export function refuseVisitor(request: Request, opts: { write: boolean }): Response | null {
  if (!inquiryLimits().perIp.take(clientIp(request))) return jsonError(429, "rate");
  if (opts.write && !isSameOrigin(request, [getServerConfig().publicBaseUrl]))
    return jsonError(403, "cross-origin request refused");
  return null;
}

const STATUS: Record<string, number> = {
  blocked: 422,
  rate: 429,
  too_many: 429,
  closed: 409,
  unavailable: 409,
  unknown_thread: 404,
  ask_first: 409,
  invalid: 400,
  image: 415,
};

export function visitorResponse(result: PostResult): Response {
  if ("error" in result)
    return NextResponse.json(result, { status: STATUS[result.error] ?? 400, headers: NO_STORE });
  return NextResponse.json(result, { headers: NO_STORE });
}
