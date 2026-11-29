import { HelpHome } from "@/components/help/help-home";
import { getInquiry } from "@/lib/inquiry/server";
import { logEvent } from "@/lib/server/log";

export const dynamic = "force-dynamic";

/**
 * 문의, the first screen: the page guests open from the QR beside the booth and the wall. Two
 * ways in (D129): 자주 묻는 질문 (/help/faq) and 문의하기 (/help/chat). The server only says
 * whether staff are on now; if even that cannot be read the page still opens.
 */
export default async function HelpPage() {
  let staffed = true;
  try {
    staffed = (await getInquiry().poll(null)).staffed;
  } catch (err) {
    logEvent(
      "help_page_failed",
      { message: err instanceof Error ? err.message : String(err) },
      "error",
    );
  }
  return <HelpHome staffed={staffed} />;
}
