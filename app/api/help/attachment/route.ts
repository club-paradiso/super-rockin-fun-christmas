import { INQUIRY_CONFIG } from "@/config/inquiry";
import { jsonError, route } from "@/lib/server/http";
import { BodyTooLargeError, clientIp, readBodyLimited } from "@/lib/server/request";
import { afterOf, refuseVisitor, tokenOf, visitorResponse } from "@/lib/inquiry/http";
import { getInquiry, inquiryLimits } from "@/lib/inquiry/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A screenshot of the photo a visitor wants removed. Body = the image bytes. Only once a person
 * has been called, at most three per conversation, re-encoded on the server (no EXIF/GPS) and
 * kept in the private bucket: staff see it in /admin, nobody else, and it is never sent out.
 */
export const POST = route("help_attachment", async (request: Request) => {
  const refused = refuseVisitor(request, { write: true });
  if (refused) return refused;
  const token = tokenOf(request);
  if (!token) return jsonError(404, "unknown_thread");
  if (!inquiryLimits().uploadsPerIp.take(clientIp(request))) return jsonError(429, "rate");
  let data: Uint8Array;
  try {
    data = await readBodyLimited(request, INQUIRY_CONFIG.attachment.maxBytes);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return jsonError(413, "image");
    throw err;
  }
  if (data.byteLength === 0) return jsonError(415, "image");
  const afterId = afterOf(new URL(request.url).searchParams.get("after"));
  return visitorResponse(await getInquiry().attach({ token, data, afterId }));
});
