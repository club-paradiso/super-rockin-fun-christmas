/**
 * 「등장 효과」 (D133, 2026-12-04, a user request): how a photo that has just been approved, or that
 * staff asked for with 「지금 띄우기」, arrives on the media wall. A small light crosses the wall
 * from its lower right corner and the photo comes out of it. Photos that only come round again
 * in the rotation keep the ordinary hang (`wall-hang`), and so does everything in low-spec mode
 * and with reduced motion.
 *
 * 혜성 낙하 and 핵폭탄 (a user request the same day: "넣어줘") are in no default matching: they
 * play only where staff choose them, for a template or for one 「지금 띄우기」.
 *
 * The effects are data: an id, the words staff read, and timings. Which template gets which
 * effect is a staff setting (`wallLook.entrance`, lib/wall/entrance.ts); the numbers below were
 * settled on the prototype the user reviewed, change them there first.
 */
export const ENTRANCE_EFFECTS = ["hang", "carry", "wipe", "cuts", "comet", "nuke"] as const;
export type EntranceEffect = (typeof ENTRANCE_EFFECTS)[number];

export const ENTRANCE_INFO: Record<EntranceEffect, { label: string; hint: string }> = {
  hang: { label: "걸림", hint: "빛 없이, 지금처럼 위에서 내려와 걸려요." },
  carry: { label: "실려 옴", hint: "빛이 사진을 데려와 줄에 걸어요." },
  wipe: { label: "막 열림", hint: "빛이 닿은 자리에서 사진이 위에서 아래로 열려요." },
  cuts: { label: "네 컷", hint: "빛이 닿으면 컷이 위에서부터 하나씩 찍혀요." },
  comet: { label: "혜성 낙하", hint: "혜성이 떨어진 자리에 사진이 남아요. 옆 사진이 흔들려요." },
  nuke: {
    label: "핵폭탄",
    hint: "화면이 번쩍이고 흔들리며 버섯구름이 올라와요. 재미용: 고르거나 부를 때만 나와요.",
  },
};

/** What a look stored before D133 gets, and what the form's "처음 값으로" restores. */
export const DEFAULT_ENTRANCE: { default: EntranceEffect; cards: Record<string, EntranceEffect> } =
  {
    default: "carry",
    cards: { film: "cuts", film35: "cuts", meme4: "cuts", check2: "wipe", polaroid1: "carry" },
  };

export const ENTRANCE_TIMING = {
  /** The light's flight, corner to clip. */
  flyMs: 1450,
  /** The real photo takes over from the effect's copy in this long. */
  crossMs: 220,
  carry: { landMs: 2400 },
  wipe: { delayMs: 140, openMs: 1150, settleMs: 500 },
  cuts: { delayMs: 110, gapMs: 190, flashMs: 800, settleMs: 1000 },
  /** 혜성 낙하: a faster fall; the photo is there when it lands. */
  comet: { flyMs: 950 },
  /** 핵폭탄: the light falls to the ground under the place; the blast reaches the wall a beat later. */
  nuke: { flyMs: 600, hitMs: 830 },
} as const;

/** Pictures of the light (the user's own generated glint and streak, black keyed out). */
export const ENTRANCE_ASSETS = {
  glint: "/wall/fx/glint.webp",
  streak: "/wall/fx/streak.webp",
  comet: "/wall/fx/comet.webp",
  cloud: "/wall/fx/cloud.webp",
} as const;
