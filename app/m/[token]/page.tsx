import type { Metadata } from "next";
import { readUploadToken } from "@/lib/mobile/server";
import { getBackend, getPhotoService } from "@/lib/storage/server";
import { BrandLockup } from "@/components/brand";
import { MobileUpload } from "./mobile-upload";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "내 사진으로 참여하기 · STUDIO SHALOM",
  robots: { index: false, follow: false },
  // The QR token is in this address; never send it to another site.
  referrer: "no-referrer",
};

/**
 * Guest phone page for "내 사진으로 참여하기" (D66). Opened from the booth QR; no install, no
 * account. Unknown, forged and expired QR codes all get the same page.
 */
export default async function MobileUploadPage({ params }: { params: Promise<{ token: string }> }) {
  const token = safeDecode((await params).token);
  const verified = readUploadToken(token);
  if (!verified.ok) return <Closed testId="mobile-expired" />;
  const status = await getPhotoService().mobileStatus(
    verified.claims.sessionId,
    verified.claims.kioskId,
  );
  if (status === "closed") return <Closed testId="mobile-expired" />;
  // Public wall on (D86): the page says so before the guest agrees, and the upload carries that
  // scope. The server checks the switch again when the photo arrives.
  const settings = await getBackend().settings.get();
  const publicWall = settings.wallPublic;
  // 「배경 설정」 (2026-12-07): the same staff switch as the booth's, read once when the page is
  // made (the phone's "화면을 눌러 시작"); off, the page loads no model and no picture.
  const backdrop = settings.virtualBackdrop === true;
  return (
    <MobileUpload
      token={token}
      publicWall={publicWall}
      backdrop={backdrop}
      expiresAt={new Date(verified.claims.expiresAt * 1000).toISOString()}
      alreadySent={status === "received"}
      serverNow={new Date().toISOString()}
    />
  );
}

/** Tokens are URL-safe; a broken %-sequence is simply an unusable QR, not a server error. */
function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

function Closed({ testId }: { testId: string }) {
  return (
    <main className="flex min-h-dvh items-center px-5 py-10" data-testid={testId}>
      <div className="mx-auto flex max-w-md flex-col items-center gap-5 text-center">
        <BrandLockup className="text-[52px]" />
        <h1 className="text-2xl font-bold text-ink">이 QR은 더 이상 쓸 수 없어요</h1>
        <p className="text-lg leading-relaxed text-ink/75">
          시간이 지났거나 이미 쓴 QR이에요.
          <br />
          포토부스 화면에서 &lsquo;내 사진으로 참여하기&rsquo;를 다시 눌러 새 QR을 받아 주세요.
        </p>
      </div>
    </main>
  );
}
