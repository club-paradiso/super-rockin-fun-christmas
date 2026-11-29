import { InquiryConsole } from "@/components/admin/inquiry-console";
import { isUuid } from "@/lib/server/validate";
import { requireStaff } from "@/lib/staff-auth/page";

export const dynamic = "force-dynamic";

/**
 * 문의 채팅, the staff side: every conversation (waiting first), the one that is open, and the
 * state of the Telegram connection and the automatic answers. `?t=<conversation id>` is the link
 * in a Telegram alert; it opens that conversation after the ordinary staff login.
 */
export default async function InquiriesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireStaff();
  const sp = await searchParams;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="admin-h1">문의</h1>
      <InquiryConsole initialThread={isUuid(sp.t) ? sp.t : null} />
      <p className="admin-help">
        방문자 문의 화면:{" "}
        <a
          href="/help"
          target="_blank"
          rel="noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          /help
        </a>{" "}
        · 붙일 QR:{" "}
        <a
          href="/help-qr/help-sign.png"
          target="_blank"
          rel="noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          A5 안내판(PNG)
        </a>
        ,{" "}
        <a
          href="/help-qr/help-qr.png"
          target="_blank"
          rel="noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          QR만(PNG)
        </a>
        ,{" "}
        <a
          href="/help-qr/help-qr.svg"
          target="_blank"
          rel="noreferrer"
          className="font-semibold underline underline-offset-4"
        >
          QR만(SVG)
        </a>{" "}
        · 답장 방법은 docs/HELP_STAFF_GUIDE.md
      </p>
    </div>
  );
}
