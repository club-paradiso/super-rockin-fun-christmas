"use client";

import Link from "next/link";
import { useState } from "react";
import type { WallLook, WallTheme } from "@/lib/wall/themes";
import { useApplyLook } from "./use-apply-theme";

type ThemeCard = Pick<WallTheme, "id" | "name" | "preview">;

/**
 * 개요's background switcher (2026-12-13, a user request: change the wall's background live from
 * /admin). A tap puts that background on every wall on its next poll; rotation and the rest of
 * the look stay in 설정 (`WallLookForm`). Same audited setting, same API.
 */
export function WallThemeQuick({
  look,
  themes,
  activeTheme,
}: {
  look: Pick<WallLook, "theme" | "rotate" | "rotateMinutes" | "rotation">;
  themes: ThemeCard[];
  activeTheme: string;
}) {
  const { apply, busy, message } = useApplyLook();
  const [picked, setPicked] = useState<string | null>(null);
  const shown = picked ?? activeTheme;

  async function showNow(t: ThemeCard) {
    setPicked(t.id);
    const ok = await apply(
      { theme: t.id, rotate: false, rotateMinutes: look.rotateMinutes, rotation: look.rotation },
      `「${t.name}」 배경으로 바꿨어요. 미디어월은 2초 안에 바뀌어요.`,
    );
    if (!ok) setPicked(null);
  }

  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="wall-theme-quick">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="admin-h2">미디어월 배경 바로 바꾸기</h2>
        <Link href="/admin/settings" className="admin-help underline">
          자동으로 바꾸기 설정 ›
        </Link>
      </div>
      {look.rotate && (
        <p className="admin-help" data-testid="wall-theme-quick-rotating">
          지금은 {look.rotateMinutes}분마다 자동으로 바뀌고 있어요. 그림을 누르면 자동 바꾸기를
          멈추고 그 배경으로 고정해요.
        </p>
      )}
      <ul
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4"
        role="radiogroup"
        aria-label="미디어월 배경"
      >
        {themes.map((t) => {
          const selected = t.id === shown;
          return (
            <li key={t.id}>
              <button
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => void showNow(t)}
                className={`flex w-full flex-col overflow-hidden rounded-xl border bg-backdrop text-left active:bg-ink/10 ${
                  selected ? "border-ink ring-2 ring-ink" : "border-ink/15"
                }`}
                data-testid="wall-theme-quick-pick"
                data-theme={t.id}
                data-selected={selected}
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
                <span className="flex min-h-11 items-center px-2.5 py-1.5 text-[15px] leading-snug font-bold">
                  {selected && <span aria-hidden>✓&nbsp;</span>}
                  {t.name}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {busy && !message && <p className="admin-help">바꾸는 중…</p>}
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="wall-theme-quick-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
