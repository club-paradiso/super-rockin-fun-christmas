import Link from "next/link";
import { FaqEditor } from "@/components/admin/faq-editor";
import { getInquiry } from "@/lib/inquiry/server";
import { requireStaff } from "@/lib/staff-auth/page";

export const dynamic = "force-dynamic";

/** The FAQ guests see on /help and the only facts the automatic answers may use. */
export default async function FaqPage() {
  await requireStaff();
  const faqs = await getInquiry().faqs();
  return (
    <div className="flex flex-col gap-4">
      <h1 className="admin-h1">FAQ</h1>
      <p className="admin-help">
        방문자 문의 화면(
        <Link href="/help" className="font-semibold underline underline-offset-4" target="_blank">
          /help
        </Link>
        )에 보이는 질문과 답이에요. 저장하면 바로 반영되고, 자동 답변도 여기 적힌 내용만 말해요.
        답을 비워 두면 방문자에게 “스태프에게 문의해 주세요”가 보여요. 확인되지 않은 내용은 적지
        말고 비워 두세요.
      </p>
      <FaqEditor initial={faqs} />
    </div>
  );
}
