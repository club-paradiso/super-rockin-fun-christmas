/**
 * 「배경 설정」 gate (2026-12-07, a user decision): a booth may offer or run a virtual backdrop
 * only while staff have the switch on in /admin (`settings.virtualBackdrop`, off by default).
 *
 * The switch reaches a booth with its heartbeat, at any moment; the booth takes it up only on
 * "화면을 눌러 시작" (phase `attract`), the same rule as the looks (`sessionLooks`). A guest who
 * has started keeps what they started with, whichever way staff flip it. Nothing here imports
 * `lib/backdrop-lab` (the lab is a research page, not a booth feature).
 */
export function sessionBackdrop(phase: string, current: boolean, heard: boolean): boolean {
  return phase === "attract" ? heard : current;
}

/**
 * What this guest's session may do with a background: only an explicit `true`, which exists only
 * because staff had the switch on when the session began (`sessionBackdrop`).
 */
export function backdropAllowed(sessionValue: unknown): boolean {
  return sessionValue === true;
}
