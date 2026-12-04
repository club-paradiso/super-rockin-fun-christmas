"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  DEFAULT_ENTRANCE,
  ENTRANCE_EFFECTS,
  ENTRANCE_INFO,
  type EntranceEffect,
} from "@/config/wall-entrance";
import type { WallEntrance } from "@/lib/wall/entrance";
import { errorText, postJson } from "./api";

/**
 * 「등장 효과」 (D133, lib/wall/entrance.ts): how a photo that has just been approved, or that
 * staff call up with 「지금 띄우기」, arrives on the media wall, one choice per template. One
 * audited save; the walls follow at their next poll. It changes only how a photo arrives.
 */
export function WallEntranceForm({
  entrance,
  cards,
}: {
  /** Saved value. */
  entrance: WallEntrance;
  /** The templates a guest can choose today: id and the name the booth shows. */
  cards: { id: string; label: string }[];
}) {
  const router = useRouter();
  const saved = (id: string) => entrance.cards[id] ?? entrance.default;
  const [fallback, setFallback] = useState<EntranceEffect>(entrance.default);
  const [byCard, setByCard] = useState<Record<string, EntranceEffect>>(
    Object.fromEntries(cards.map((c) => [c.id, saved(c.id)])),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const dirty = fallback !== entrance.default || cards.some((c) => byCard[c.id] !== saved(c.id));

  async function save() {
    setBusy(true);
    setMessage(null);
    // Templates this form does not list (older ones) keep what was saved for them.
    const res = await postJson("/api/admin/settings", {
      wallEntrance: { default: fallback, cards: { ...entrance.cards, ...byCard } },
    });
    setBusy(false);
    setMessage(
      res.ok
        ? { ok: true, text: "저장했어요. 다음에 올라가는 사진부터 이 효과로 나와요." }
        : { ok: false, text: errorText(res.error) },
    );
    router.refresh();
  }

  function reset() {
    setFallback(DEFAULT_ENTRANCE.default);
    setByCard(
      Object.fromEntries(
        cards.map((c) => [c.id, DEFAULT_ENTRANCE.cards[c.id] ?? DEFAULT_ENTRANCE.default]),
      ),
    );
  }

  const select = (
    id: string,
    label: string,
    value: EntranceEffect,
    onChange: (v: EntranceEffect) => void,
  ) => (
    <label
      key={id}
      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-backdrop p-3 text-lg"
    >
      <span>{label}</span>
      <select
        className="admin-input w-40"
        value={value}
        onChange={(e) => onChange(e.target.value as EntranceEffect)}
        data-testid={`wall-entrance-${id}`}
      >
        {ENTRANCE_EFFECTS.map((effect) => (
          <option key={effect} value={effect}>
            {ENTRANCE_INFO[effect].label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="wall-entrance">
      <div>
        <h2 className="admin-h2">등장 효과</h2>
        <p className="mt-1 text-base text-ink/75">
          방금 승인된 사진과 「지금 띄우기」로 부른 사진이 미디어월에 나타나는 방식이에요. 틀마다
          고를 수 있어요. 차례가 돌아와 다시 걸리는 사진은 지금처럼 그냥 걸려요.
        </p>
      </div>
      <ul className="flex flex-col gap-1 text-base text-ink/75">
        {ENTRANCE_EFFECTS.map((effect) => (
          <li key={effect}>
            <span className="font-semibold text-ink">{ENTRANCE_INFO[effect].label}</span>{" "}
            {ENTRANCE_INFO[effect].hint}
          </li>
        ))}
      </ul>
      <div className="grid gap-2 md:grid-cols-2">
        {cards.map((c) =>
          select(c.id, c.label, byCard[c.id] ?? fallback, (v) =>
            setByCard((old) => ({ ...old, [c.id]: v })),
          ),
        )}
        {select("default", "그 밖의 사진 (예전 틀 등)", fallback, setFallback)}
      </div>
      <p className="text-base text-ink/75">
        「네 컷」은 사진이 여러 칸인 틀에서만 컷마다 찍혀요. 한 칸짜리 틀에서는 「막 열림」으로
        나와요. 저사양 모드로 띄운 화면과 움직임 줄이기를 켠 기기에서는 효과 없이 걸려요.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          disabled={busy || !dirty}
          onClick={save}
          data-testid="wall-entrance-save"
        >
          {busy ? "저장 중…" : "저장"}
        </button>
        <button
          type="button"
          className="admin-btn admin-btn-quiet"
          disabled={busy}
          onClick={reset}
          data-testid="wall-entrance-reset"
        >
          처음 값으로
        </button>
      </div>
      {message && (
        <p
          role="status"
          className={`text-base ${message.ok ? "text-ink/75" : "text-danger"}`}
          data-testid="wall-entrance-message"
        >
          {message.text}
        </p>
      )}
    </section>
  );
}
