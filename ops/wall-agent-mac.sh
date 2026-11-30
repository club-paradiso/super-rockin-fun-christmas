#!/bin/bash
# STUDIO SHALOM - media wall keeper for a Mac whose LED is an extended display (macOS).
#
# Installed by install-wall-agent-mac.command as a LaunchAgent: it starts at login and launchd
# restarts it if it ever stops. Every few seconds it looks at the situation and puts it right:
#   - the LED (a screen whose name contains WALL_SCREEN, e.g. "X16E") is connected and the wall is
#     not on it        -> open the wall there, full screen (Chrome --kiosk), once the address answers
#   - the LED's size or place changed                 -> open the wall again on the new size
#   - the LED is gone (off or unplugged)              -> take the wall down (it would otherwise
#                                                        fall back onto the iMac screen)
#   - Chrome closed or crashed                        -> open it again
# It never mirrors and never opens the wall on another screen. Settings are the lines below;
# each can also come from the environment (the tests use that).
URL="${WALL_URL:-https://studio-shalom.vercel.app/wall?photos=4}"
SCREEN_NAME="${WALL_SCREEN:-X16E}"
CHROME="${WALL_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="${WALL_PROFILE:-$HOME/wall-chrome}"
LOG="${WALL_LOG:-$HOME/Library/Logs/studio-shalom-wall.log}"
POLL="${WALL_POLL:-5}"
# One word for the 「미디어월 시작」 icon: open | wait-screen | mirrored | wait-network | no-chrome.
STATUS="${WALL_STATUS:-$HOME/Library/Application Support/studio-shalom/status}"
# Never open Chrome more often than this (a page that fails at once must not flash in a loop).
MIN_GAP="${WALL_MIN_GAP:-15}"

mkdir -p "$(dirname "$LOG")" "$(dirname "$STATUS")"
status() {
  [ "$(cat "$STATUS" 2>/dev/null)" = "$1" ] || printf '%s\n' "$1" >"$STATUS"
}
log() {
  echo "$(date '+%m-%d %H:%M:%S') $*" >>"$LOG"
}
# Keep the log small: last 2000 lines.
if [ -f "$LOG" ] && [ "$(wc -l <"$LOG")" -gt 4000 ]; then
  tail -n 2000 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

# "x,y,width,height" of the LED in Chrome's coordinates (top-left of the main screen), or
# "missing". The screen whose name contains SCREEN_NAME; when no name matches and there is exactly
# one screen besides the main one, that one (wall-screen.js's name: rule, plus that fallback).
find_screen() {
  osascript -l JavaScript - "$SCREEN_NAME" 2>/dev/null <<'JS'
function run(argv) {
  ObjC.import("AppKit");
  var want = String(argv[0] || "").toLowerCase();
  var list = $.NSScreen.screens;
  if (!list || list.count === 0) return "missing";
  var main = list.objectAtIndex(0).frame;
  var box = function (s) {
    var f = s.frame;
    var top = main.size.height - (f.origin.y + f.size.height);
    return [f.origin.x, top, f.size.width, f.size.height].map(Math.round).join(",");
  };
  for (var i = 0; i < list.count; i++) {
    var s = list.objectAtIndex(i);
    var name = "";
    try { name = ObjC.unwrap(s.localizedName) || ""; } catch (e) { name = ""; }
    if (want && name.toLowerCase().indexOf(want) !== -1) return box(s);
  }
  if (list.count === 2) return box(list.objectAtIndex(1));
  return "missing";
}
JS
}

# The LED is plugged in but is not a screen of its own: mirrored, or shown as 「윈도우 또는 앱」.
# Asked only while the LED is missing, at most every 30 s (system_profiler takes a second or two).
mirror_checked=0
mirror_state=""
led_connected_elsewhere() {
  local now
  now=$(date +%s)
  if [ $((now - mirror_checked)) -ge 30 ]; then
    mirror_checked=$now
    if system_profiler SPDisplaysDataType 2>/dev/null | grep -qi -- "$SCREEN_NAME"; then
      mirror_state=yes
    else
      mirror_state=no
    fi
  fi
  [ "$mirror_state" = yes ]
}

valid_geom() {
  [[ "$1" =~ ^-?[0-9]+,-?[0-9]+,[1-9][0-9]*,[1-9][0-9]*$ ]]
}
wall_running() {
  pgrep -f -- "--user-data-dir=$PROFILE" >/dev/null 2>&1
}
stop_wall() {
  pkill -f -- "--user-data-dir=$PROFILE" >/dev/null 2>&1
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    wall_running || return 0
    sleep 0.5
  done
  pkill -9 -f -- "--user-data-dir=$PROFILE" >/dev/null 2>&1
}
reachable() {
  local code
  code="$(curl -sS -o /dev/null --max-time 8 -w '%{http_code}' "$URL" 2>/dev/null)"
  [ "$code" = "200" ]
}
start_wall() {
  local gx gy gw gh
  IFS=, read -r gx gy gw gh <<<"$1"
  "$CHROME" --user-data-dir="$PROFILE" --kiosk --app="$URL" \
    --window-position="$gx,$gy" --window-size="$gw,$gh" --no-first-run \
    --no-default-browser-check --disable-session-crashed-bubble \
    --hide-crash-restore-bubble --disable-features=Translate >/dev/null 2>&1 &
}

if [ ! -x "$CHROME" ]; then
  log "Chrome not found at $CHROME. Waiting."
fi

# Keep the Mac and its displays awake for as long as this runs.
command -v caffeinate >/dev/null 2>&1 && caffeinate -dimsu -w $$ &

placed=""   # geometry the running wall was opened with; empty = not opened by us
last_open=0
said=""
say() { # log only when the situation changes, not every poll
  if [ "$1" != "$said" ]; then
    log "$1"
    said="$1"
  fi
}
log "started (screen '$SCREEN_NAME', $URL)"

while true; do
  geom="$(find_screen)"
  if ! valid_geom "$geom"; then
    if wall_running; then
      log "LED '$SCREEN_NAME' gone: taking the wall down"
      stop_wall
    fi
    placed=""
    if led_connected_elsewhere; then
      status mirrored
      say "the LED '$SCREEN_NAME' is connected but mirrored: set it to 확장된 디스플레이"
    else
      status wait-screen
      say "waiting for the LED '$SCREEN_NAME'"
    fi
  else
    mirror_checked=0
    if wall_running && [ "$geom" != "$placed" ]; then
      # Opened by hand, by an earlier run, or the LED changed size/place: open it again right.
      log "wall not placed on the LED ($placed -> $geom): reopening"
      stop_wall
      placed=""
    fi
    if ! wall_running; then
      now=$(date +%s)
      if [ ! -x "$CHROME" ]; then
        status no-chrome
        say "Chrome not found"
      elif [ $((now - last_open)) -lt "$MIN_GAP" ]; then
        : # opened moments ago; give it time
      elif ! reachable; then
        status wait-network
        say "waiting for the network ($URL)"
      else
        if [ -n "$placed" ]; then log "wall closed (Chrome quit or crashed): opening again"; fi
        log "opening the wall on the LED at $geom"
        start_wall "$geom"
        placed="$geom"
        last_open=$now
        said="open"
      fi
    else
      status open
      say "open"
    fi
  fi
  sleep "$POLL"
done
