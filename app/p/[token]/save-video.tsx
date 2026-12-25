"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { blobToArrayBuffer } from "@/lib/canvas";
import { ANDROID_SAVED_HINT, prefersShareToSave } from "@/lib/guest/save-env";
import { baseVideoMime, hasVideoSignature, videoExt } from "@/lib/video/format";
import { useSaveEnv } from "@/lib/guest/use-save-env";

const noSubscribe = () => () => {};
const VIDEO_CHECK_INTERVAL_MS = 3_000;
const VIDEO_CHECK_ATTEMPTS = 20;

type VideoProps = { videoUrl: string; initialMime: string | null };

export function SaveVideo(props: VideoProps) {
  // A different QR must never inherit the previous guest's in-memory file, even for one render.
  return <GuestClip key={props.videoUrl} {...props} />;
}

function GuestClip({ videoUrl, initialMime }: VideoProps) {
  const env = useSaveEnv();
  const shareSupported = useSyncExternalStore(
    noSubscribe,
    () => typeof navigator.canShare === "function" && typeof navigator.share === "function",
    () => false,
  );
  // Android's share sheet has no "save" entry: a plain download goes to the gallery there.
  const shareApi = shareSupported && prefersShareToSave(env);
  const android = env.os === "android";
  const [downloaded, setDownloaded] = useState(false);
  const [knownVideo, setKnownVideo] = useState(Boolean(initialMime));
  const [checking, setChecking] = useState(true);
  const [retry, setRetry] = useState(0);
  const [clip, setClip] = useState<{ file: File; url: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);

  // Even a HEAD or a tiny media range reads the entire private object upstream. Poll with
  // one GET at a time until it exists, then reuse those same bytes for playback and saving.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active: AbortController | undefined;
    let objectUrl: string | undefined;
    let attempts = 0;
    let receiving = Boolean(initialMime);

    async function load() {
      const controller = new AbortController();
      active = controller;
      const timeout = setTimeout(() => controller.abort(), 60_000);
      try {
        const response = await fetch(videoUrl, { cache: "no-store", signal: controller.signal });
        if (cancelled) return;
        const mime = baseVideoMime(response.headers.get("content-type"));
        if (response.status === 200 && mime) {
          if (!receiving) attempts = 0; // Allow a retry even after a long wait for the upload.
          receiving = true;
          setKnownVideo(true);
          const blob = await response.blob();
          const header = new Uint8Array(await blobToArrayBuffer(blob.slice(0, 16)));
          if (cancelled) return;
          if (hasVideoSignature(header, mime)) {
            const name = response.headers
              .get("content-disposition")
              ?.match(/filename="(studio-shalom-\d{4}-\d{2}-\d{2}\.(?:mp4|webm))"/)?.[1];
            const file = new File([blob], name ?? "studio-shalom." + videoExt(mime), {
              type: mime,
            });
            objectUrl = URL.createObjectURL(file);
            setClip({ file, url: objectUrl });
            setChecking(false);
            return;
          }
        }
      } catch {
        // The photo remains usable even if the connection drops while receiving the clip.
      } finally {
        clearTimeout(timeout);
      }
      if (cancelled) return;
      attempts += 1;
      if (attempts < (receiving ? 2 : VIDEO_CHECK_ATTEMPTS)) {
        timer = setTimeout(() => void load(), VIDEO_CHECK_INTERVAL_MS);
      } else {
        setChecking(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
      active?.abort();
      clearTimeout(timer);
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [initialMime, videoUrl, retry]);

  const downloadHref = videoUrl + "?download=1";
  const canShare = shareApi && clip && canShareFile(clip.file);

  async function save(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!canShare || !clip) {
      setDownloaded(true);
      return;
    }
    event.preventDefault();
    try {
      await navigator.share({ files: [clip.file] });
      setNotice(null);
    } catch (err) {
      if ((err as Error).name !== "AbortError")
        setNotice("저장이 안 되면 아래 ‘파일로 받기’를 눌러 주세요.");
    }
  }

  return (
    <section className="flex w-full flex-col items-center gap-3" data-testid="video-save">
      <h2 className="text-lg font-semibold text-ink">촬영 영상</h2>
      {clip && !previewFailed && (
        <video
          src={clip.url}
          controls
          playsInline
          preload="auto"
          onError={() => setPreviewFailed(true)}
          className="w-full rounded-lg bg-black"
          aria-label="촬영 영상 미리보기"
          data-testid="video-preview"
        />
      )}
      {previewFailed && <p role="status">이 기기에서 미리보기가 어려워요. 파일로 저장해 주세요.</p>}
      {!clip && (
        <p className="text-center text-sm text-ink/75" role="status" data-testid="video-status">
          {checking
            ? knownVideo
              ? "끊김 없이 재생할 수 있도록 영상을 불러오고 있어요."
              : "영상을 확인하고 있어요. 준비되면 저장 버튼이 자동으로 나타나요."
            : initialMime
              ? "미리보기를 불러오지 못했어요. 파일로 바로 저장할 수 있어요."
              : "아직 영상을 받지 못했어요. 잠시 후 다시 확인해 주세요."}
        </p>
      )}
      {(clip || initialMime) && (
        <>
          <a
            href={clip?.url ?? downloadHref}
            download={clip?.file.name ?? true}
            onClick={save}
            className="btn-secondary w-full text-center"
            data-testid="video-download-button"
          >
            영상 저장
          </a>
          {canShare && (
            <p className="text-center text-sm text-ink/75">
              아이폰은 공유 메뉴에서 ‘비디오 저장’을 선택하세요.
            </p>
          )}
          {android && downloaded && (
            <p className="text-center text-sm text-ink [word-break:keep-all]" role="status">
              {ANDROID_SAVED_HINT}
            </p>
          )}
          {!android && (
            <a href={downloadHref} download className="btn-quiet" data-testid="video-file-download">
              파일로 받기
            </a>
          )}
          <p className="text-center text-sm text-ink/75">
            촬영하는 모습을 담은 짧은 영상이에요. 소리는 없어요.
          </p>
          {notice && <p className="text-center text-sm text-ink">{notice}</p>}
        </>
      )}
      {!clip && !checking && (
        <button
          type="button"
          className="btn-quiet"
          onClick={() => {
            setChecking(true);
            setRetry((value) => value + 1);
          }}
          data-testid="video-retry"
        >
          영상 다시 확인
        </button>
      )}
    </section>
  );
}

function canShareFile(file: File): boolean {
  try {
    return navigator.canShare({ files: [file] });
  } catch {
    return false;
  }
}
