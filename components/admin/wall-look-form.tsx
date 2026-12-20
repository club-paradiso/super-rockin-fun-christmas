"use client";

import { useState } from "react";
import { ROTATE_MINUTES, type WallLook, type WallTheme } from "@/lib/wall/themes";
import { useApplyLook } from "./use-apply-theme";

type ThemeCard = Pick<WallTheme, "id" | "name" | "note" | "preview" | "status">;

/**
 * Media-wall background (D85): tap a picture and the wall shows it (2026-12-13, a user request:
 * no separate save step), or let the wall change by itself between the ones ticked for rotation.
 * One audited setting; every wall follows on its next poll (2 s). Changing it never touches
 * photos, moderation or the booth.
 */
export function WallLookForm({
  look,
  themes,
  defaultTheme,
  activeTheme,
}: {
  look: WallLook;
  themes: ThemeCard[];
  defaultTheme: string;
  /** What the wall shows right now (differs from `look.theme` while rotating). */
  activeTheme: string;
}) {
  const { apply, busy, message } = useApplyLook();
  const [theme, setTheme] = useState(look.theme);
  const [rotate, setRotate] = useState(look.rotate);
  const [minutes, setMinutes] = useState(look.rotateMinutes);
  const [rotation, setRotation] = useState<string[]>(look.rotation);

  const nameOf = (id: string) => themes.find((t) => t.id === id)?.name ?? id;
  // Only the rotation needs a save button now; a single background goes up on the tap.
  const rotationDirty =
    rotate !== look.rotate ||
    minutes !== look.rotateMinutes ||
    rotation.join() !== look.rotation.join();
  const rotationShort = rotate && rotation.length < 2;

  /** Tap on a picture: that background, fixed, on the wall now (rotation stops). */
  async function showNow(id: string) {
    const before = theme;
    setTheme(id);
    const ok = await apply(
      { theme: id, rotate: false, rotateMinutes: minutes, rotation },
      `「${nameOf(id)}」 배경으로 바꿨어요. 미디어월은 2초 안에 바뀌어요.`,
    );
    if (!ok) setTheme(before);
  }

  function stopRotation() {
    setRotate(false);
    // Switching the saved rotation off is immediate too; an unsaved one is simply dropped.
    if (look.rotate) {
      void apply(
        { theme, rotate: false, rotateMinutes: minutes, rotation },
        `자동으로 바꾸기를 껐어요. 「${nameOf(theme)}」 배경이 계속 나와요.`,
      );
    }
  }

  function saveRotation() {
    void apply(
      { theme, rotate, rotateMinutes: minutes, rotation },
      "저장했어요. 미디어월은 2초 안에 바뀌어요.",
    );
  }

  function reset() {
    setTheme(defaultTheme);
    setRotate(false);
    setMinutes(ROTATE_MINUTES.default);
    setRotation([]);
    void apply(
      { theme: defaultTheme, rotate: false, rotateMinutes: ROTATE_MINUTES.default, rotation: [] },
      "기본 배경으로 되돌렸어요. 미디어월은 2초 안에 바뀌어요.",
    );
  }

  const toggleRotation = (id: string) =>
    setRotation((list) => (list.includes(id) ? list.filter((t) => t !== id) : [...list, id]));

  return (
    <section className="admin-card flex flex-col gap-4 p-4" data-testid="wall-look">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="admin-h2">미디어월 배경</h2>
          <a
            className="text-base font-bold underline underline-offset-4"
            href="/wall?check=1"
            target="_blank"
            rel="noopener noreferrer"
          >
            이 기기에서 미디어월 점검 (새 창)
          </a>
        </div>
        <p className="mt-1 text-base text-ink/75">
          {rotate
            ? "자동으로 바꿀 배경을 눌러 고르고 아래 「자동 바꾸기 저장」을 누르세요."
            : "그림을 누르면 바로 미디어월 배경이 바뀌어요. 사진·검수·부스는 그대로예요."}{" "}
          지금 화면:{" "}
          <strong className="text-ink" data-testid="wall-look-active">
            {nameOf(activeTheme)}
          </strong>
        </p>
      </div>

      <ul
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        role={rotate ? "group" : "radiogroup"}
        aria-label="배경"
      >
        {themes.map((t) => {
          const selected = rotate ? rotation.includes(t.id) : theme === t.id;
          const onWall = t.id === activeTheme;
          return (
            <li
              key={t.id}
              className={`flex flex-col overflow-hidden rounded-xl border bg-backdrop ${
                selected ? "border-ink ring-1 ring-ink" : "border-ink/15"
              }`}
              data-testid="wall-theme"
              data-theme={t.id}
              data-selected={selected}
            >
              <button
                type="button"
                {...(rotate
                  ? { "aria-pressed": selected }
                  : { role: "radio", "aria-checked": selected })}
                onClick={() => (rotate ? toggleRotation(t.id) : void showNow(t.id))}
                className="flex flex-col text-left active:bg-ink/10"
                data-testid="wall-theme-pick"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- bundled 640×180 preview */}
                <img
                  src={t.preview}
                  alt=""
                  width={640}
                  height={180}
                  loading="lazy"
                  className="aspect-[32/9] w-full object-cover"
                />
                <span className="flex flex-col gap-1 p-2.5">
                  <span className="text-[15px] leading-snug font-bold">
                    {selected && <span aria-hidden>✓ </span>}
                    {t.name}
                  </span>
                  <span className="admin-help">{t.note}</span>
                  <span className="flex flex-wrap gap-1.5">
                    {onWall && (
                      <span
                        className="admin-chip w-fit bg-ink text-paper"
                        data-testid="wall-theme-live"
                      >
                        지금 미디어월
                      </span>
                    )}
                    {(t.id === defaultTheme || t.status === "legacy") && (
                      <span className="admin-chip w-fit bg-ink/10 text-ink/75">
                        {t.id === defaultTheme && "기본 배경"}
                        {t.status === "legacy" && "이전 디자인"}
                      </span>
                    )}
                  </span>
                </span>
              </button>
              {rotate && (
                <label className="flex min-h-11 items-center gap-2 border-t border-ink/15 px-2.5 text-sm">
                  <input
                    type="checkbox"
                    className="h-6 w-6"
                    checked={rotation.includes(t.id)}
                    onChange={() => toggleRotation(t.id)}
                    data-testid={`wall-rotation-${t.id}`}
                  />
                  돌아가며 보여 주기
                </label>
              )}
            </li>
          );
        })}
      </ul>

      <div className="flex flex-col gap-3 rounded-xl bg-backdrop p-3">
        <label className="flex min-h-12 items-center gap-3 text-base">
          <input
            type="checkbox"
            className="h-6 w-6"
            checked={rotate}
            onChange={(e) => {
              if (!e.target.checked) return stopRotation();
              setRotate(true);
              // Start from the chosen theme, so ticking the box alone already makes sense.
              if (rotation.length === 0) setRotation([theme]);
            }}
            data-testid="wall-rotate"
          />
          배경을 자동으로 바꿔요
        </label>
        {rotate && (
          <>
            <label className="flex flex-wrap items-center gap-3 text-base">
              바꾸는 간격
              <select
                value={minutes}
                onChange={(e) => setMinutes(Number(e.target.value))}
                className="admin-input"
                data-testid="wall-rotate-minutes"
              >
                {[5, 10, 15, 20, 30, 45, 60, 90, 120].map((m) => (
                  <option key={m} value={m}>
                    {m}분
                  </option>
                ))}
              </select>
            </label>
            <p className="text-base text-ink/75">
              위에서 &ldquo;돌아가며 보여 주기&rdquo;를 켠 배경 {rotation.length}개가 차례로 나와요.
              {rotationShort && " 두 개 이상 골라 주세요."}
            </p>
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        {rotate && (
          <button
            type="button"
            className="admin-btn admin-btn-primary"
            disabled={busy || !rotationDirty || rotationShort}
            onClick={saveRotation}
            data-testid="wall-look-save"
          >
            {busy ? "저장 중…" : "자동 바꾸기 저장"}
          </button>
        )}
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          disabled={busy}
          onClick={reset}
          data-testid="wall-look-reset"
        >
          기본 배경으로 되돌리기
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="wall-look-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
