import type { Metadata, Viewport } from "next";
import { HelpApp } from "@/components/help/help-app";
import { getInquiry } from "@/lib/inquiry/server";
import { logEvent } from "@/lib/server/log";
import type { VisitorState } from "@/lib/inquiry/service";
import "./help.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "문의 · STUDIO SHALOM",
  description: "STUDIO SHALOM 포토부스와 미디어월 문의",
  robots: { index: false, follow: false },
  // The conversation token is after "#" and is never sent anywhere; this keeps the address itself
  // out of other sites' logs too.
  referrer: "no-referrer",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#ddbda1",
};

/**
 * 문의 채팅 (/help): the page guests open from the QR beside the booth and the wall. The FAQ is
 * read from the store on every request, so what staff change in /admin shows at the next load.
 * If the store cannot be read the page still opens and says so; it never shows a made-up FAQ.
 */
export default async function HelpPage() {
  let initial: VisitorState | null = null;
  try {
    initial = await getInquiry().poll(null);
  } catch (err) {
    logEvent(
      "help_page_failed",
      { message: err instanceof Error ? err.message : String(err) },
      "error",
    );
  }
  return <HelpApp initial={initial} />;
}
