"use client";

import { useEffect, useRef, useState } from "react";
import { browserRecorderEnv, SessionRecorder } from "@/lib/kiosk/recorder";
import { browserFramedVideoDeps, FramedVideo } from "@/lib/kiosk/video-canvas";
import { videoExt } from "@/lib/video/format";
import { useSkinRetouch } from "@/components/kiosk/skin-retouch";
import { RETOUCH_LEVEL_IDS, RETOUCH_LEVEL_LABELS, type RetouchLevelId } from "@/config/retouch";
import {
  develop,
  expose,
  filters,
  framePng,
  papers,
  template,
  type Tone,
  type Paper,
} from "./print";
import s from "./studio.module.css";

type Phase = "start" | "opening" | "ready" | "taking" | "edit";
type Print = Awaited<ReturnType<typeof develop>>;
type Frame = { name: string; canvas: HTMLCanvasElement };
function stop(stream: MediaStream | null) {
  stream?.getTracks().forEach((t) => t.stop());
}
function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function PublicBooth() {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [guest, setGuest] = useState(0);
  return (
    <Session
      key={guest}
      frame={frame}
      changeFrame={setFrame}
      reset={() => setGuest((n) => n + 1)}
    />
  );
}

function Session({
  frame,
  changeFrame,
  reset,
}: {
  frame: Frame | null;
  changeFrame: (f: Frame | null) => void;
  reset: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const release = useRef<() => void>(() => {});
  const run = useRef(0);
  const [phase, setPhase] = useState<Phase>("start");
  const [front, setFront] = useState(true);
  const [timer, setTimer] = useState(3);
  const [count, setCount] = useState(0);
  const [index, setIndex] = useState(0);
  const [shots, setShots] = useState<HTMLCanvasElement[]>([]);
  const [clip, setClip] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [tone, setTone] = useState<Tone>("plain");
  const [level, setLevel] = useState<RetouchLevelId>("off");
  const [paper, setPaper] = useState<Paper>("milk");
  const [print, setPrint] = useState<Print | null>(null);
  const [grid, setGrid] = useState(false);
  const [useFrame, setUseFrame] = useState(!!frame);
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState(true);
  const [canShare, setCanShare] = useState(false);
  const retouch = useSkinRetouch(level !== "off", level);
  const active = phase !== "start";
  const overlay = useFrame && frame ? frame.canvas : null;
  const editing = phase === "edit";
  useEffect(() => {
    const token = run;
    const camera = stream;
    const close = release;
    return () => {
      token.current++;
      close.current();
      stop(camera.current);
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    let timeout: ReturnType<typeof setTimeout>;
    const touch = () => {
      clearTimeout(timeout);
      timeout = setTimeout(reset, 120000);
    };
    const leave = () => {
      run.current++;
      release.current();
      stop(stream.current);
      reset();
    };
    touch();
    window.addEventListener("pointerdown", touch);
    window.addEventListener("keydown", touch);
    window.addEventListener("pagehide", leave);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
      window.removeEventListener("pagehide", leave);
    };
  }, [active, reset]);
  useEffect(() => {
    if (!editing) return;
    let live = true;
    const job = setTimeout(() => {
      void develop(shots, retouch.stage, tone, paper, grid, overlay)
        .then((result) => {
          if (!live) return;
          setPrint(result);
          const file = new File([result.photo], "shalom.jpg", { type: "image/jpeg" });
          setCanShare(!!navigator.canShare?.({ files: [file] }));
        })
        .catch(() => {
          if (live) setError("사진을 만들지 못했어요. 다른 틀이나 보정을 선택해 주세요.");
        });
    }, 80);
    return () => {
      live = false;
      clearTimeout(job);
    };
  }, [editing, shots, retouch.stage, tone, paper, grid, overlay, frame]);
  const preview = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const img = preview.current;
    if (!img || !print) return;
    const url = URL.createObjectURL(print.photo);
    img.src = url;
    return () => {
      img.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [print]);

  async function openCamera(selfie: boolean) {
    const id = ++run.current;
    stop(stream.current);
    stream.current = null;
    setPhase("opening");
    setFront(selfie);
    setError("");
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: selfie ? "user" : "environment" },
          width: { ideal: 1920 },
          height: { ideal: 1440 },
        },
      });
      const el = video.current;
      if (run.current !== id || !el) {
        stop(media);
        return;
      }
      stream.current = media;
      el.srcObject = media;
      await el.play();
      if (run.current === id) setPhase("ready");
    } catch (e) {
      if (id !== run.current) return;
      stop(stream.current);
      setPhase("start");
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "카메라 권한이 꺼져 있어요. 주소창의 사이트 설정에서 허용한 뒤 다시 시도해 주세요."
          : "카메라를 열 수 없어요. 다른 앱의 카메라를 끄고 Safari 또는 Chrome에서 다시 열어 주세요.",
      );
    }
  }
  async function shoot() {
    const el = video.current;
    if (!el || !stream.current || phase !== "ready") return;
    const id = ++run.current;
    const list: HTMLCanvasElement[] = [];
    setPhase("taking");
    setError("");
    setIndex(0);
    const recorder = new SessionRecorder(browserRecorderEnv(), {
      maxSeconds: 35,
      maxBytes: 24 * 1024 * 1024,
      bitsPerSecond: 3000000,
    });
    const deps = browserFramedVideoDeps();
    const framed = record && deps ? new FramedVideo(deps, 24, () => el) : null;
    const feed =
      framed?.open({ captureAspect: 4 / 3, windowAspect: 4 / 3, maxEdge: 960, mirror: front }) ??
      null;
    release.current = () => {
      recorder.discard();
      framed?.close();
      stop(feed);
    };
    if (record) recorder.record(feed ?? stream.current);
    try {
      for (let i = 0; i < 4; i++) {
        setIndex(i);
        for (let t = timer; t > 0; t--) {
          setCount(t);
          await wait(1000);
          if (id !== run.current) return;
          if (
            document.hidden ||
            !stream.current?.getVideoTracks()[0]?.enabled ||
            stream.current.getVideoTracks()[0]?.readyState !== "live"
          )
            throw Error("interrupted");
        }
        list.push(expose(el, front));
        setCount(0);
        await wait(260);
        if (id !== run.current) return;
      }
      const done = recorder.finish();
      stop(stream.current);
      el.srcObject = null;
      setShots(list);
      setPhase("edit");
      const result = await done;
      if (result && id === run.current)
        setClip(new File([result.blob], "shalom." + videoExt(result.mime), { type: result.mime }));
    } catch {
      if (id === run.current) {
        stop(stream.current);
        setPhase("start");
        setError("촬영이 중단됐어요. 카메라를 다시 켜 주세요.");
      }
    } finally {
      framed?.close();
      stop(feed);
      recorder.discard();
    }
  }
  function adjust(fn: () => void) {
    setError("");
    setPrint(null);
    fn();
  }
  async function load(file: File) {
    setBusy(true);
    setError("");
    const id = run.current;
    try {
      const canvas = await framePng(file);
      if (id === run.current)
        adjust(() => {
          changeFrame({ name: file.name, canvas });
          setUseFrame(true);
          setGrid(false);
        });
    } catch (e) {
      if (id === run.current)
        setError(
          e instanceof DOMException ? "이 PNG 파일을 읽을 수 없어요." : (e as Error).message,
        );
    } finally {
      setBusy(false);
    }
  }
  async function share() {
    if (!print) return;
    try {
      await navigator.share({
        files: [new File([print.photo], "shalom.jpg", { type: "image/jpeg" })],
      });
    } catch (e) {
      if ((e as Error).name !== "AbortError")
        setError("공유할 수 없어요. 사진을 먼저 저장해 주세요.");
    }
  }
  const custom = (
    <details className={s.custom}>
      <summary>{frame ? "내 프레임 · " + frame.name : "내 프레임 불러오기"}</summary>
      <p>
        1200 × 3600 px · 8 MB 이하의 투명 PNG
        <br />
        사진 칸을 비워 두고 꾸며 주세요. 다음 사람에게도 틀이 유지돼요.
      </p>
      <div className={s.row}>
        <button onClick={() => void template().then((b) => download(b, "shalom-template.png"))}>
          빈 틀 저장
        </button>
        <label>
          PNG 선택
          <input
            type="file"
            accept="image/png"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void load(file);
            }}
          />
        </label>
        {frame && (
          <button
            onClick={() =>
              adjust(() => {
                changeFrame(null);
                setUseFrame(false);
              })
            }
          >
            틀 지우기
          </button>
        )}
      </div>
    </details>
  );
  return (
    <main className={s.page}>
      <header>
        <span>STUDIO SHALOM</span>
        {active ? (
          <button onClick={reset}>처음으로 ↗</button>
        ) : (
          <small>SELF PORTRAIT &nbsp; / &nbsp; 04</small>
        )}
      </header>
      <div className={s.space}>
        <section className={s.desk}>
          {editing ? (
            <div className={s.proof}>
              {!print && <span role="status">사진 현상 중…</span>}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img ref={preview} hidden={!print} alt="완성된 네컷 사진" />
            </div>
          ) : (
            <div className={s.camera}>
              <div className={s.top}>
                <span>SHALOM</span>
                <i /> <b>● ● ● ● ●</b>
              </div>
              <div className={s.view}>
                <video
                  ref={video}
                  autoPlay
                  muted
                  playsInline
                  style={{ transform: front ? "scaleX(-1)" : "none" }}
                  hidden={!active}
                />
                {!active && (
                  <div className={s.lens}>
                    <i />
                  </div>
                )}
                {phase === "opening" && <strong>카메라 연결 중…</strong>}
                {phase === "taking" &&
                  (count ? <b aria-live="polite">{count}</b> : <div className={s.flash} />)}
              </div>
              <div className={s.base}>
                <span>F / 4.0</span>
                <span>
                  {[0, 1, 2, 3].map((i) => (
                    <i key={i} data-lit={phase === "taking" && i <= index} />
                  ))}
                </span>
                <span>4 CUT</span>
              </div>
            </div>
          )}
          <div className={s.controls}>
            {!active && (
              <>
                <small>STUDIO SHALOM &nbsp; / &nbsp; PHOTO BOOTH</small>
                <h1>오늘의 네 컷</h1>
                <p>
                  카메라 앞에 모여 보세요.
                  <br />네 번의 순간을 한 장에 담아 드려요.
                </p>
                <button className={s.primary} disabled={busy} onClick={() => void openCamera(true)}>
                  카메라 켜기 <span>→</span>
                </button>
                {custom}
              </>
            )}
            {active && !editing && (
              <>
                <small>
                  CAMERA &nbsp; / &nbsp;{" "}
                  {phase === "taking" ? "0" + (index + 1) + " OF 04" : "READY"}
                </small>
                <h1>{phase === "taking" ? index + 1 + "번째 컷" : "준비됐나요?"}</h1>
                {phase === "taking" ? (
                  <>
                    <p>숫자가 사라지면 찰칵!</p>
                    <button onClick={reset}>촬영 취소</button>
                  </>
                ) : (
                  <>
                    <div className={s.row}>
                      <span>컷 간격</span>
                      {[2, 3, 5].map((n) => (
                        <button key={n} aria-pressed={timer === n} onClick={() => setTimer(n)}>
                          {n}초
                        </button>
                      ))}
                    </div>
                    <div className={s.row}>
                      <button disabled={phase !== "ready"} onClick={() => void openCamera(!front)}>
                        카메라 전환
                      </button>
                      <button aria-pressed={record} onClick={() => setRecord(!record)}>
                        무음 영상 {record ? "켬" : "끔"}
                      </button>
                    </div>
                    <button
                      className={s.primary}
                      disabled={phase !== "ready"}
                      onClick={() => void shoot()}
                    >
                      네 컷 촬영하기 <span>●</span>
                    </button>
                  </>
                )}
              </>
            )}
            {editing && (
              <>
                <small>PRINT &nbsp; / &nbsp; 04 OF 04</small>
                <h1>사진 꾸미기</h1>
                <div className={s.row}>
                  <button
                    aria-pressed={!grid && !overlay}
                    onClick={() => {
                      if (grid || overlay)
                        adjust(() => {
                          setGrid(false);
                          setUseFrame(false);
                        });
                    }}
                  >
                    세로 네컷
                  </button>
                  <button
                    aria-pressed={grid}
                    onClick={() => {
                      if (!grid)
                        adjust(() => {
                          setGrid(true);
                          setUseFrame(false);
                        });
                    }}
                  >
                    두 줄 네컷
                  </button>
                  {frame && (
                    <button
                      aria-pressed={!!overlay}
                      onClick={() => {
                        if (!overlay)
                          adjust(() => {
                            setGrid(false);
                            setUseFrame(true);
                          });
                      }}
                    >
                      내 프레임
                    </button>
                  )}
                </div>
                <div className={s.row}>
                  <span>배경</span>
                  {(Object.keys(papers) as Paper[]).map((p, i) => (
                    <button
                      aria-label={["크림", "먹색", "올리브", "살구"][i]}
                      style={{ background: papers[p] }}
                      className={s.swatch}
                      key={p}
                      aria-pressed={paper === p}
                      onClick={() => {
                        if (p !== paper) adjust(() => setPaper(p));
                      }}
                    />
                  ))}
                </div>
                <div className={s.row}>
                  {(Object.keys(filters) as Tone[]).map((t) => (
                    <button
                      key={t}
                      aria-pressed={tone === t}
                      onClick={() => {
                        if (tone !== t) adjust(() => setTone(t));
                      }}
                    >
                      {filters[t]}
                    </button>
                  ))}
                </div>
                <div className={s.row}>
                  <span>보정</span>
                  {RETOUCH_LEVEL_IDS.map((l) => (
                    <button
                      key={l}
                      aria-pressed={level === l}
                      onClick={() => {
                        if (l !== level) adjust(() => setLevel(l));
                      }}
                    >
                      {RETOUCH_LEVEL_LABELS[l].ko}
                    </button>
                  ))}
                </div>
                {level !== "off" && !retouch.offered && (
                  <p>이 기기에서 보정을 불러오지 못해 원본으로 만들었어요.</p>
                )}
                {custom}
                <button
                  className={s.primary}
                  disabled={!print || busy}
                  onClick={() => print && download(print.photo, "shalom.jpg")}
                >
                  사진 저장 <span>↓</span>
                </button>
                <div className={s.row}>
                  {canShare && (
                    <button disabled={!print} onClick={() => void share()}>
                      공유
                    </button>
                  )}
                  <button
                    disabled={!print}
                    onClick={() => print && download(print.story, "shalom-story.jpg")}
                  >
                    스토리 저장
                  </button>
                  {clip && <button onClick={() => download(clip, clip.name)}>영상 저장</button>}
                </div>
                <div className={s.row}>
                  <button
                    onClick={() => {
                      setPrint(null);
                      setShots([]);
                      setClip(null);
                      void openCamera(front);
                    }}
                  >
                    다시 찍기
                  </button>
                  <button onClick={reset}>다음 사람 →</button>
                </div>
              </>
            )}
            {error && (
              <p className={s.error} role="alert">
                {error}
              </p>
            )}
            <p className={s.note}>
              사진과 영상은 서버에 전송되지 않아요.
              {active && " 2분간 조작이 없으면 처음으로 돌아가요."}
            </p>
          </div>
        </section>
      </div>
      <footer>
        <span>MADE FOR CHRISTMAS.</span>
        <span>SHARED WITH EVERYONE.</span>
      </footer>
    </main>
  );
}
