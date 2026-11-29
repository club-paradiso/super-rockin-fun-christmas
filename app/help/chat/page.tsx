import { HelpChat } from "@/components/help/help-chat";
import { getInquiry } from "@/lib/inquiry/server";
import { logEvent } from "@/lib/server/log";
import type { VisitorState } from "@/lib/inquiry/service";

export const dynamic = "force-dynamic";

/**
 * 문의하기: the chatbot first, a person only when that did not solve it (D129). The page starts
 * with no conversation; the phone's own key (kept after "#" and in its storage) brings one back.
 */
export default async function HelpChatPage() {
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
  return <HelpChat initial={initial} />;
}
