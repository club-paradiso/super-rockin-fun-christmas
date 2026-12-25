"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { externalBrowserUrl, type SaveEnv } from "@/lib/guest/save-env";
import { useSaveEnv } from "@/lib/guest/use-save-env";
import type { RecordedVideo } from "@/lib/kiosk/recorder";
import { videoExt } from "@/lib/video/format";
import { KioskDialog, useKioskCopy } from "./chrome";
import { BoothScreen } from "./ui";

/**
 * The last screen of the booth without a server (/booth, D155): the finished photo, kept in this
 * page's memory, and the buttons that hand it to the guest's own device. Nothing here makes a
 * request; the files are gone with the screen.
 */

type Notice = "shareDone" | "downloaded" | "downloadedAndroid" | "failed";

/** "studio-shalom-20261225-1432.jpg": this device's own clock, so two saves never share a name. */
export function saveFileName(at: Date, ext: string): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}`;
  return `studio-shalom-${day}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.${ext}`;
}

/** The share sheet is how iPhone and iPad save to Photos; everywhere else a plain download is. */
function canShareFile(env: SaveEnv, file: File): boolean {
  if (env.os !== "ios") return false;
  try {
    return (
      typeof navigator.share === "function" &&
      typeof navigator.canShare === "function" &&
      navigator.canShare({ files: [file] })
    );
  } catch {
    return false;
  }
}

/** (No lookbehind in the pattern: Safari 15 cannot read one.) */
function sentences(text: string): string[] {
  return (text.match(/[^.。]+[.。]?/g) ?? [text]).map((s) => s.trim());
}

function download(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

/**
 * Hands one ready file over. Called straight from the tap, with nothing awaited before
 * `navigator.share`: Safari allows it only then. Null = the guest closed the sheet, which is an
 * answer, not a fault.
 */
async function handOver(file: File, url: string, env: SaveEnv, share: boolean) {
  if (!share) {
    download(url, file.name);
    return env.os === "android" ? "downloadedAndroid" : "downloaded";
  }
  try {
    await navigator.share({ files: [file] });
    return "shareDone";
  } catch (error) {
    // InvalidStateError: a sheet is open already (a second tap).
    const name = (error as Error | undefined)?.name;
    return name === "AbortError" || name === "InvalidStateError" ? null : "failed";
  }
}

export function SaveScreen({
  progress,
  photo,
  preview,
  strip,
  failed,
  sessionId,
  filmOf,
  onRetry,
  onNext,
  onKeepAwake,
}: {
  progress: React.ComponentProps<typeof BoothScreen>["progress"];
  /** Null while the print is being made. */
  photo: { blob: Blob; url: string } | null;
  preview: React.ReactNode;
  /** A tall strip: beside the buttons on a tablet held upright too, so it is shown larger. */
  strip: boolean;
  /** The print could not be made. */
  failed: boolean;
  sessionId: string;
  filmOf: (sessionId: string) => Promise<RecordedVideo | null>;
  onRetry: () => void;
  onNext: () => void;
  /** Around the system's own sheet: the idle reset starts counting again. */
  onKeepAwake: () => void;
}) {
  const t = useKioskCopy();
  const env = useSaveEnv();
  // Made as soon as the print is, before any button is pressed.
  const photoFile = useMemo(
    () =>
      photo &&
      new File(
        [photo.blob],
        saveFileName(new Date(), photo.blob.type === "image/png" ? "png" : "jpg"),
        {
          type: photo.blob.type,
        },
      ),
    [photo],
  );
  const [film, setFilm] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    let url: string | null = null;
    void filmOf(sessionId).then((video) => {
      if (!live || !video) return;
      const file = new File([video.blob], saveFileName(new Date(), videoExt(video.mime)), {
        type: video.mime,
      });
      url = URL.createObjectURL(file);
      setFilm({ file, url });
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [filmOf, sessionId]);

  const [notice, setNotice] = useState<Notice | null>(null);
  // The sheet refused once: from then on the button downloads.
  const [shareBroken, setShareBroken] = useState(false);
  const [photoSaved, setPhotoSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const shares = !!photoFile && !shareBroken && canShareFile(env, photoFile);

  const save = async (file: File, url: string, isPhoto: boolean) => {
    onKeepAwake();
    const outcome = await handOver(file, url, env, !shareBroken && canShareFile(env, file));
    onKeepAwake();
    // Inside another app a download is often dropped without a word: never call that saved.
    if (outcome === null || (env.inApp && outcome !== "shareDone" && outcome !== "failed")) return;
    setNotice(outcome);
    if (outcome === "failed") setShareBroken(true);
    else if (isPhoto) setPhotoSaved(true);
  };

  if (failed && !photo)
    return (
      <BoothScreen testId="screen-save-failed" progress={progress}>
        <div className="booth-message">
          <h1 className="booth-title">{t.save.failedTitle}</h1>
          <p className="booth-lead">{t.save.failedLead}</p>
          <div className="booth-actions">
            <button type="button" className="booth-btn-primary" onClick={onRetry}>
              {t.delivery.retry}
            </button>
            <button type="button" className="booth-btn-secondary" onClick={onNext}>
              {t.delivery.home}
            </button>
          </div>
        </div>
      </BoothScreen>
    );

  return (
    <BoothScreen
      testId="screen-save"
      progress={progress}
      className={`consent save${strip ? " save-strip" : ""}`}
    >
      {preview}
      <div className="consent-body">
        <h1 className="booth-title">{t.save.title}</h1>
        <p className="booth-caption" data-testid="save-privacy">
          {/* A line breaks between the sentences before it breaks inside one. */}
          {sentences(t.save.privacy).map((sentence) => (
            <Fragment key={sentence}>
              <span className="inline-block">{sentence}</span>{" "}
            </Fragment>
          ))}
          <br />
          {t.save.shared}
        </p>
        <div className="consent-actions">
          <button
            type="button"
            className="booth-btn-primary w-full"
            data-testid="save-photo"
            disabled={!photo || !photoFile}
            onClick={() => photo && photoFile && void save(photoFile, photo.url, true)}
          >
            {t.save.photo}
          </button>
          <div className="save-row">
            {film && (
              <button
                type="button"
                className="booth-btn-secondary"
                data-testid="save-video"
                onClick={() => void save(film.file, film.url, false)}
              >
                {t.save.video}
              </button>
            )}
            <button
              type="button"
              className="booth-btn-secondary"
              data-testid="save-next"
              onClick={() => (photoSaved ? onNext() : setConfirming(true))}
            >
              {t.save.next}
            </button>
          </div>
        </div>
        <p className="booth-caption save-notice" role="status" data-testid="save-notice">
          {notice ? t.save[notice] : env.inApp ? t.save.inApp.onSave : shares && t.save.shareHint}
        </p>
      </div>
      {confirming && (
        <KioskDialog
          title={t.save.confirmTitle}
          onClose={() => setConfirming(false)}
          testId="confirm-unsaved"
          actions={
            <>
              <button
                type="button"
                className="booth-btn-secondary"
                data-testid="confirm-unsaved-leave"
                onClick={onNext}
              >
                {t.save.confirmLeave}
              </button>
              <button
                type="button"
                className="booth-btn-primary"
                data-testid="confirm-unsaved-stay"
                onClick={() => setConfirming(false)}
              >
                {t.save.confirmStay}
              </button>
            </>
          }
        >
          <p className="booth-lead">{t.save.confirmLead}</p>
        </KioskDialog>
      )}
    </BoothScreen>
  );
}

/**
 * On the cover, inside another app's own browser only (KakaoTalk, Instagram …): said before
 * anyone shoots, because a photo made here cannot be carried over to the other browser.
 */
export function OpenElsewhere() {
  const copy = useKioskCopy().save.inApp;
  const env = useSaveEnv();
  const [copied, setCopied] = useState(false);
  if (!env.inApp) return null;
  const android = env.os === "android";
  const external = externalBrowserUrl(env, window.location.href);
  return (
    <div
      className="save-elsewhere"
      data-testid="open-elsewhere"
      data-in-app={env.inApp}
      onClick={(e) => e.stopPropagation()}
    >
      <p className="booth-caption">{copy.title(android ? copy.browserAndroid : copy.browserIos)}</p>
      {external ? (
        <a className="booth-chrome-btn" href={external} data-testid="open-external">
          {android ? copy.openAndroid : copy.openIos}
        </a>
      ) : (
        <>
          <p className="booth-caption">{android ? copy.menuAndroid : copy.menuIos}</p>
          <button
            type="button"
            className="booth-chrome-btn"
            onClick={() =>
              void navigator.clipboard?.writeText(window.location.href).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? copy.copied : copy.copy}
          </button>
        </>
      )}
    </div>
  );
}
