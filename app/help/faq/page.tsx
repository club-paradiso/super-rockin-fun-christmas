import { HelpFaq } from "@/components/help/help-faq";
import { getInquiry } from "@/lib/inquiry/server";
import { logEvent } from "@/lib/server/log";
import type { VisitorState } from "@/lib/inquiry/service";

export const dynamic = "force-dynamic";

/**
 * 자주 묻는 질문. The FAQ is read from the store on every request, so what staff change in
 * /admin shows at the next load. If the store cannot be read the page still opens and says so;
 * it never shows a made-up FAQ.
 */
export default async function HelpFaqPage() {
  let state: VisitorState | null = null;
  try {
    state = await getInquiry().poll(null);
  } catch (err) {
    logEvent(
      "help_page_failed",
      { message: err instanceof Error ? err.message : String(err) },
      "error",
    );
  }
  return <HelpFaq faqs={state?.faqs ?? null} staffed={state?.staffed ?? true} />;
}
