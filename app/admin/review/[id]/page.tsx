import type { Metadata } from "next";
import Link from "next/link";
import { BrandWordmark } from "@/components/brand";
import { PhotoCard } from "@/components/admin/photo-card";
import { STATUS_LABEL, formatTime } from "@/components/admin/labels";
import { kioskLabelMap, toStaffPhotoView } from "@/lib/ops/admin";
import { verdictText, waitsForPerson } from "@/lib/notify/review-alerts";
import { isUuid } from "@/lib/server/validate";
import { requireStaff } from "@/lib/staff-auth/page";
import { getBackend } from "@/lib/storage/server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "사진 검수 · STUDIO SHALOM",
  robots: { index: false, follow: false },
};

/**
 * Where a review alert's buttons lead (lib/notify): one photo, its AI verdict, and the usual
 * approve / reject buttons. Opening the page changes nothing: the decision is still a press of a
 * button here, through the same audited moderation call as /admin → 검수. Staff only; outside the
 * (staff) layout so the login can bring the person back to this photo.
 */
export default async function ReviewPhotoPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const asked = (await searchParams).do;
  const action = asked === "approve" || asked === "reject" ? asked : null;
  await requireStaff(`/admin/review/${isUuid(id) ? id : ""}${action ? `?do=${action}` : ""}`);
  const row = isUuid(id) ? await getBackend().photos.getById(id) : null;
  const view = row ? toStaffPhotoView(row, await kioskLabelMap()) : null;
  return (
    <div className="admin-root min-h-dvh bg-backdrop text-ink">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-4 pt-3 pb-1">
        <Link
          href="/admin"
          className="flex items-baseline gap-1.5"
          aria-label="STUDIO SHALOM Admin"
        >
          <BrandWordmark className="text-[15px]" />
          <span className="text-[13px] font-semibold text-ink/75">Admin</span>
        </Link>
        <Link href="/admin/moderation" className="text-base font-semibold underline">
          검수 목록
        </Link>
      </header>
      <main className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-4" data-testid="review-photo">
        <h1 className="admin-h1">사진 검수</h1>
        {!row || !view ? (
          <p className="text-lg" data-testid="review-photo-missing">
            이 사진을 찾을 수 없어요. 이미 삭제됐을 수 있어요.
          </p>
        ) : (
          <>
            <p className="text-base text-ink/75">
              업로드 {formatTime(row.createdAt)} · {verdictText(row)}
            </p>
            {waitsForPerson(row) ? (
              action && (
                <p className="text-lg font-bold" data-testid="review-photo-hint">
                  {action === "approve"
                    ? "문제가 없으면 아래 「승인」을 누르세요."
                    : "미디어월에 올리지 않으려면 아래 「반려」를 누르세요."}
                </p>
              )
            ) : (
              <p className="text-lg font-bold" data-testid="review-photo-done">
                이미 처리됐어요: {STATUS_LABEL[row.moderationStatus]}
              </p>
            )}
            <PhotoCard photo={view} primaryOnly={waitsForPerson(row)} />
          </>
        )}
      </main>
    </div>
  );
}
