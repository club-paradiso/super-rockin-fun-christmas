"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  DEFAULT_ENTRANCE,
  ENTRANCE_EFFECTS,
  ENTRANCE_INFO,
  type EntranceEffect,
} from "@/config/wall-entrance";
import { entranceProblem, normalizeEntrance, type WallEntrance } from "@/lib/wall/entrance";
import { errorText, postJson } from "./api";

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((e) => b.includes(e));
/** Kept in the catalogue's order, whatever order they were ticked in. */
const ordered = (list: readonly EntranceEffect[]) =>
  ENTRANCE_EFFECTS.filter((e) => list.includes(e));

type SettingsResponse = { settings?: { wallLook?: { entrance?: unknown } } };

function confirmedEntrance(data: SettingsResponse | null, wanted: WallEntrance) {
  const raw = data?.settings?.wallLook?.entrance;
  if (entranceProblem(raw)) return null;
  const actual = normalizeEntrance(raw);
  return same(actual.default, wanted.default) &&
    Object.entries(wanted.cards).every(([id, effects]) => same(actual.cards[id] ?? [], effects))
    ? actual
    : null;
}

async function readEntrance(wanted: WallEntrance) {
  try {
    const response = await fetch("/api/admin/settings", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return { checked: false, saved: null };
    const data = (await response.json()) as SettingsResponse;
    if (entranceProblem(data?.settings?.wallLook?.entrance))
      return { checked: false, saved: null };
    return { checked: true, saved: confirmedEntrance(data, wanted) };
  } catch {
    return { checked: false, saved: null };
  }
}

/**
 * 「등장 효과」 (D133, lib/wall/entrance.ts): how a photo that has just been approved, or that
 * staff call up with 「지금 띄우기」, arrives on the media wall. Each template takes one effect or
 * several; with two or more, every arrival draws one of them. One audited save; the walls
 * follow at their next poll. It changes only how a photo arrives.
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
  const [baseline, setBaseline] = useState(entrance);
  const saved = (id: string) => baseline.cards[id] ?? baseline.default;
  const [fallback, setFallback] = useState<EntranceEffect[]>(entrance.default);
  const [byCard, setByCard] = useState<Record<string, EntranceEffect[]>>(
    Object.fromEntries(cards.map((c) => [c.id, saved(c.id)])),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const rows = [
    ...cards.map((c) => ({
      id: c.id,
      label: c.label,
      value: byCard[c.id] ?? fallback,
      was: saved(c.id),
      set: (v: EntranceEffect[]) => setByCard((old) => ({ ...old, [c.id]: v })),
    })),
    {
      id: "default",
      label: "그 밖의 사진 (예전 틀 등)",
      value: fallback,
      was: baseline.default,
      set: setFallback,
    },
  ];
  const dirty = rows.some((r) => !same(r.value, r.was));
  const empty = rows.some((r) => r.value.length === 0);

  async function save() {
    setBusy(true);
    setMessage(null);
    // Keep older templates. A lost response does not prove the write failed.
    const wanted: WallEntrance = {
      default: fallback,
      cards: { ...baseline.cards, ...byCard },
    };
    const res = await postJson<SettingsResponse>("/api/admin/settings", {
      wallEntrance: wanted,
    });
    let actual = res.ok ? confirmedEntrance(res.data, wanted) : null;
    let failure = res.ok ? "저장 결과를 확인할 수 없어요." : errorText(res.error);
    if (!actual && (res.ok || (!res.ok && (res.status === 0 || res.status >= 500)))) {
      const readback = await readEntrance(wanted);
      actual = readback.saved;
      failure = readback.checked
        ? "서버에서 변경값이 확인되지 않았어요. 선택한 값은 그대로 있어요. 다시 저장해 주세요."
        : "저장 여부를 확인할 수 없어요. 연결을 확인한 뒤 다시 저장해 주세요.";
    }
    setBusy(false);
    if (actual) {
      setBaseline(actual);
      setMessage({ ok: true, text: "저장했어요. 다음에 올라가는 사진부터 이 효과로 나와요." });
      router.refresh();
    } else {
      setMessage({ ok: false, text: failure });
    }
  }

  function reset() {
    setFallback([DEFAULT_ENTRANCE.default]);
    setByCard(
      Object.fromEntries(
        cards.map((c) => [c.id, [DEFAULT_ENTRANCE.cards[c.id] ?? DEFAULT_ENTRANCE.default]]),
      ),
    );
  }

  return (
    <section className="admin-card flex flex-col gap-3 p-4" data-testid="wall-entrance">
      <div>
        <h2 className="admin-h2">등장 효과</h2>
        <p className="mt-1 text-base text-ink/75">
          방금 승인된 사진과 「지금 띄우기」로 부른 사진이 미디어월에 나타나는 방식이에요. 틀마다
          하나 이상 골라요. 두 개 이상 고르면 사진이 올라올 때마다 그중 하나가 무작위로 나와요.
          차례가 돌아와 다시 걸리는 사진은 지금처럼 그냥 걸려요.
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
      <div className="flex flex-col gap-2">
        {rows.map((row) => (
          <fieldset
            key={row.id}
            disabled={busy}
            className="flex flex-col gap-2 rounded-2xl bg-backdrop p-3"
            data-testid={`wall-entrance-${row.id}`}
            data-effects={row.value.join(",")}
          >
            <legend className="float-left text-lg font-semibold">{row.label}</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {ENTRANCE_EFFECTS.map((effect) => (
                <label key={effect} className="flex min-h-12 items-center gap-2 text-lg">
                  <input
                    type="checkbox"
                    className="h-6 w-6"
                    checked={row.value.includes(effect)}
                    onChange={(e) =>
                      row.set(
                        ordered(
                          e.target.checked
                            ? [...row.value, effect]
                            : row.value.filter((x) => x !== effect),
                        ),
                      )
                    }
                    data-testid={`wall-entrance-${row.id}-${effect}`}
                  />
                  {ENTRANCE_INFO[effect].label}
                </label>
              ))}
            </div>
            <p className="text-base text-ink/75" data-testid={`wall-entrance-${row.id}-note`}>
              {row.value.length === 0
                ? "하나 이상 골라 주세요."
                : row.value.length === 1
                  ? `항상 「${ENTRANCE_INFO[row.value[0]!].label}」로 나와요.`
                  : `${row.value.length}개 중 하나가 무작위로 나와요.`}
            </p>
          </fieldset>
        ))}
      </div>
      <p className="text-base text-ink/75">
        「네 컷」은 사진이 여러 칸인 틀에서만 컷마다 찍혀요. 한 칸짜리 틀에서는 「막 열림」으로
        나와요. 저사양 모드로 띄운 화면과 움직임 줄이기를 켠 기기에서는 효과 없이 걸려요.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="admin-btn admin-btn-primary"
          disabled={busy || !dirty || empty}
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
