"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import type { WallLook } from "@/lib/wall/themes";
import { errorText, postJson } from "./api";

type LookPart = Pick<WallLook, "theme" | "rotate" | "rotateMinutes" | "rotation">;

/**
 * One tap puts a background on the wall (2026-12-13, a user request: "배경 실시간으로 바로
 * 선택해서 바꿀 수 있게"). The same audited `wallLook` setting as before; the walls read it on
 * their next poll (`WALL_CONFIG.pollMs`, 2 s). Taps made while a save is under way are not lost:
 * the last one is sent when the first returns, so the wall ends on what was tapped last.
 */
export function useApplyLook() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const queued = useRef<{ look: LookPart; done: string } | null>(null);
  const running = useRef(false);

  async function apply(look: LookPart, done: string): Promise<boolean> {
    if (running.current) {
      queued.current = { look, done };
      return true;
    }
    running.current = true;
    setBusy(true);
    setMessage(null);
    let next: { look: LookPart; done: string } | null = { look, done };
    let ok = true;
    while (next) {
      const current: { look: LookPart; done: string } = next;
      queued.current = null;
      const res = await postJson("/api/admin/settings", { wallLook: current.look });
      ok = res.ok;
      setMessage(
        res.ok ? { ok: true, text: current.done } : { ok: false, text: errorText(res.error) },
      );
      next = queued.current;
    }
    running.current = false;
    setBusy(false);
    router.refresh();
    return ok;
  }

  return { apply, busy, message };
}
