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
    </div>
  );
}
