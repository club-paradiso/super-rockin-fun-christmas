"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { ANDROID_SAVED_HINT, longPressHint, prefersShareToSave } from "@/lib/guest/save-env";
import { useSaveEnv } from "@/lib/guest/use-save-env";

const noSubscribe = () => () => {};

/**
 * One big "save" action that does the best thing the phone allows:
 *  - iPhone: Web Share with files opens the share sheet, where iPhone shows "이미지 저장"
 *    (save to Photos). JavaScript cannot save to the Photos library by itself.
 *  - Android (Galaxy included): a plain download, which lands in the gallery's Download album.
 *    Its share sheet has no "save" entry, so it is never the main action there.
 *  - Elsewhere: share where it is offered, a download otherwise.
 * Long-press on the image also saves (wording per phone: `longPressHint`).
 */
export function SavePhoto({ imageUrl, mime }: { imageUrl: string; mime: string }) {
  const env = useSaveEnv();
  const shareSupported = useSyncExternalStore(
    noSubscribe,
    () => typeof navigator.canShare === "function" && typeof navigator.share === "function",
    () => false,
  );
  const shareApi = shareSupported && prefersShareToSave(env);
  const android = env.os === "android";
  // Fetch ahead of time: Safari only allows share() right after the tap, so the file must be
  // ready before the guest presses the button.
  const [file, setFile] = useState<File | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);

  useEffect(() => {
    if (!shareApi) return;
    let cancelled = false;
    fetch(imageUrl)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then((blob) => {
        const f = new File([blob], `studio-shalom.${mime === "image/png" ? "png" : "jpg"}`, {
          type: blob.type || mime,
        });
        if (!cancelled && navigator.canShare({ files: [f] })) setFile(f);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [shareApi, imageUrl, mime]);

  const downloadHref = `${imageUrl}?download=1`;

  async function save(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!file) {
      setDownloaded(true); // the plain download link goes on by itself
      return;
    }
    event.preventDefault();
    try {
      await navigator.share({ files: [file] });
      setNotice(null);
    } catch (err) {
      if ((err as Error).name !== "AbortError")
        setNotice("저장이 안 되면 아래 ‘파일로 받기’를 눌러 주세요.");
    }
  }

  return (
    <div className="flex w-full flex-col items-center gap-3">
      <a
        href={downloadHref}
        download
        onClick={save}
        className="btn-primary w-full text-center"
        data-testid="download-button"
      >
        사진 저장하기
      </a>
      {file && (
        <p className="text-center text-sm text-ink/75" data-testid="share-hint">
          아이폰은 공유 메뉴에서 ‘이미지 저장’을 누르세요.
        </p>
      )}
      {notice && <p className="text-center text-sm text-ink">{notice}</p>}
      {android && downloaded && (
        <p
          className="text-center text-sm text-ink [word-break:keep-all]"
          role="status"
          data-testid="android-saved-hint"
        >
          {ANDROID_SAVED_HINT}
        </p>
      )}
      {!android && (
        <a href={downloadHref} download className="btn-quiet" data-testid="file-download">
          파일로 받기
        </a>
      )}
      <p className="text-center text-sm text-ink/75 [word-break:keep-all]">{longPressHint(env)}</p>
    </div>
  );
}
