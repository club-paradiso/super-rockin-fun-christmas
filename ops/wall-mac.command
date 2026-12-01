#!/bin/bash
# STUDIO SHALOM - the media wall on a venue Mac whose LED is an extended display (macOS).
# One file, macOS's own tools, its bash 3.2 and Google Chrome only. Double-click it (or run it
# with no argument) to install; after that the wall looks after itself and staff have two icons.
#
#   install  (default) stage every file, check it, publish it, start, and say how it went.
#            Any step that fails stops the install and says so; nothing is reported as done.
#   run      the keeper (started by launchd at login, restarted if it stops).
#   start    what 「미디어월 시작」 does: wake the keeper, watch what it finds for up to 90 s and
#            say in one box what was checked and the one thing to do.
#   stop     what 「미디어월 끄기」 does, for this login session. Back at the next login or start.
#   status   one snapshot for whoever is helping: screens, target, the wall's process, where its
#            window is, what its page is, the last state and log lines.
#
# What the keeper holds to:
#   - The wall opens on ONE screen: the one whose name is exactly WALL_SCREEN ("X16E HDMI"), and
#     only while it is a screen of its own. Not there, mirrored, two of that name, or a list that
#     cannot be read are four different answers, and none of them is "use another screen": the
#     X4s beside it and the iMac's own screen are never a fallback.
#   - "open" is said only when, just now, the wall's own Chrome (found by its process, not by
#     name) has one window filling that screen edge to edge AND its one page is the wall's exact
#     address with the wall's title. Anything it cannot tell is "unverified", and a wall that may
#     be fine is never closed for it.
#   - A window seen on another screen twice running is closed and opened the other way once
#     (--start-fullscreen instead of --kiosk). If that lands wrong too, the wall stays closed and
#     says so: never left on another screen, never opened in a loop.
#   - Only its own Chrome is ever signalled: the process whose executable and --user-data-dir
#     are exactly the wall's. Never by pattern, never SIGKILL, never a personal Chrome.
#   - It never mirrors and never changes a display, Spaces or screen-saver setting.
#
# Settings: the config file below, or the environment (WALL_URL, WALL_SCREEN, WALL_TITLE).

ENV_URL="${WALL_URL-}"
ENV_SCREEN="${WALL_SCREEN-}"
ENV_TITLE="${WALL_TITLE-}"
APP_DIR="${WALL_APP_DIR:-$HOME/Library/Application Support/studio-shalom}"
CONFIG="$APP_DIR/config"
# shellcheck disable=SC1090
[ -f "$CONFIG" ] && . "$CONFIG"
[ -n "$ENV_URL" ] && WALL_URL="$ENV_URL"
[ -n "$ENV_SCREEN" ] && WALL_SCREEN="$ENV_SCREEN"
[ -n "$ENV_TITLE" ] && WALL_TITLE="$ENV_TITLE"

URL="${WALL_URL:-https://studio-shalom.vercel.app/wall?photos=4}"
# The LED's name exactly as macOS shows it (화면 미러링 menu, 시스템 설정 → 디스플레이).
SCREEN_NAME="${WALL_SCREEN:-X16E HDMI}"
# The wall page's own title: what tells the wall from Chrome's error page or another page.
TITLE="${WALL_TITLE:-STUDIO SHALOM · Media Wall}"
CHROME="${WALL_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="${WALL_PROFILE:-$HOME/wall-chrome}"
LOG="${WALL_LOG:-$HOME/Library/Logs/studio-shalom-wall.log}"
# One word: starting | open | unverified | misplaced | wait-screen | mirrored | wait-network |
# no-chrome | chrome-fails.
STATUS="$APP_DIR/status"
INSTALLED="$APP_DIR/wall-mac.sh"
LABEL="kr.studioshalom.wall"
PLIST="${WALL_PLIST:-$HOME/Library/LaunchAgents/$LABEL.plist}"
DESKTOP="${WALL_DESKTOP:-$HOME/Desktop}"
POLL="${WALL_POLL:-5}"
# Never open Chrome more often than this (a page that fails at once must not flash in a loop).
MIN_GAP="${WALL_MIN_GAP:-15}"
# How long after opening before the keeper judges the window and the page.
CHECK_AFTER="${WALL_CHECK_AFTER:-20}"
# Chrome's own status port for the wall's profile, bound to this Mac only (0 = do not ask).
DEBUG_PORT="${WALL_DEBUG_PORT:-9339}"
# After Chrome's error page: wait this long before opening again, doubling up to four times it.
PAGE_RETRY="${WALL_PAGE_RETRY:-60}"
# start: one look every WAIT_STEP seconds, WAIT_TRIES looks at most.
WAIT_STEP="${WALL_WAIT_STEP:-2}"
WAIT_TRIES="${WALL_WAIT_TRIES:-45}"

log() {
  echo "$(date '+%m-%d %H:%M:%S') $*" >>"$LOG" 2>/dev/null
}
# Written whole and moved into place, every time: a reader never sees half a word, and a fresh
# file is the proof that the keeper looked just now.
set_status() {
  printf '%s\n' "$1" >"$STATUS.$$" 2>/dev/null && mv -f "$STATUS.$$" "$STATUS" 2>/dev/null
}
get_status() {
  cat "$STATUS" 2>/dev/null
}

# Every screen, the main one first: "x,y,width,height<TAB>name<TAB>mode", in Chrome's
# coordinates (points, top-left of the main screen); mode is "mirror" for a screen in a mirror
# set, else "extended". Nothing at all when the screens cannot be read (no screen in this
# session, a name or id missing): "cannot tell" must not look like "the LED is not there".
list_screens() {
  osascript -l JavaScript - screens 2>/dev/null <<'JS'
function run() {
  ObjC.import("AppKit");
  ObjC.import("CoreGraphics");
  var list = $.NSScreen.screens;
  var count = list ? Number(list.count) : 0;
  if (!(count > 0)) return "";
  var main = list.objectAtIndex(0).frame;
  var out = [];
  for (var i = 0; i < count; i++) {
    var s = list.objectAtIndex(i);
    var f = s.frame;
    var name = ObjC.unwrap(s.localizedName) || "";
    var id = Number(ObjC.unwrap(s.deviceDescription.objectForKey("NSScreenNumber")));
    if (!name || !(id > 0)) throw new Error("display identity unavailable");
    var top = main.size.height - (f.origin.y + f.size.height);
    var box = [f.origin.x, top, f.size.width, f.size.height].map(Math.round).join(",");
    var mode = Number($.CGDisplayIsInMirrorSet(id)) ? "mirror" : "extended";
    out.push(box + "\t" + String(name).replace(/[\t\n]/g, " ") + "\t" + mode);
  }
  return out.join("\n");
}
JS
}

# The LED out of that list: its box when exactly one screen has exactly that name (case
# ignored) and is a screen of its own; "mirror" when that one screen is in a mirror set;
# "ambiguous" when more than one has the name; "missing" when none has.
pick_screen() {
  printf '%s\n' "$1" | awk -F'\t' -v w="$SCREEN_NAME" '
    tolower($2) == tolower(w) { hits++; box = $1; mode = $3 }
    END {
      if (hits == 1 && mode == "extended") print box
      else if (hits == 1) print "mirror"
      else if (hits > 1) print "ambiguous"
      else print "missing"
    }'
}

valid_geom() {
  [[ "$1" =~ ^-?[0-9]+,-?[0-9]+,[1-9][0-9]*,[1-9][0-9]*$ ]]
}

# The wall's own Chrome: the one process of this user whose executable is exactly CHROME and
# which has exactly --user-data-dir=PROFILE among its arguments (helpers run another executable
# or carry --type=). Prints its pid. 1: there is none, and no process at all is using that
# profile. 2: more than one, or the process list cannot be read, or something is using the
# profile that is not recognisably the wall's Chrome (seen with a real Chrome started through a
# wrapper, which shows under another path): nothing may then be assumed, signalled, or opened
# a second time on the same profile.
wall_pid() {
  local rows
  rows="$(ps -ww -U "$(id -un)" -o pid=,command= 2>/dev/null)" || return 2
  [ -n "$rows" ] || return 2
  printf '%s\n' "$rows" | awk -v exe="$CHROME" -v arg="--user-data-dir=$PROFILE" '
    {
      sub(/^[ \t]+/, "")
      pid = $1
      sub(/^[0-9]+[ \t]+/, "")
      if (index(" " $0 " ", " " arg " ") != 0) any++
      if (index($0 " ", exe " ") != 1) next
      rest = substr($0, length(exe) + 1) " "
      if (index(rest, " " arg " ") == 0) next
      if (index(rest, " --type=") != 0) next
      seen++
      found = pid
    }
    END {
      if (seen > 1 || (!seen && any)) exit 2
      if (!seen) exit 1
      print found
    }'
}

# Ask that one process to quit and see it gone. No pattern, no SIGKILL: 1 when it is still
# there after 5 seconds or could not be identified, and the caller then touches nothing else.
stop_wall() {
  local pid rc now
  pid="$(wall_pid)"
  rc=$?
  [ "$rc" = 1 ] && return 0
  [ "$rc" = 0 ] || return 1
  kill -TERM "$pid" 2>/dev/null || return 1
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    sleep 0.5
    now="$(wall_pid)"
    rc=$?
    [ "$rc" = 1 ] && return 0
    # Another pid under the same profile: not the one that was asked. Leave it alone.
    if [ "$rc" != 0 ] || [ "$now" != "$pid" ]; then return 1; fi
  done
  return 1
}

# Where the wall's window is, from the window list (owner pid and bounds, no permission
# needed), in the same points as the screen list. $1 the LED's box, $2 the screen list, $3 the
# wall's pid. "on": that process has exactly one ordinary window and its four edges are the
# LED's. "off": its one window fills another screen. "unknown": no window of its own on screen
# (another Space, minimised, still opening), more than one, a partial one, or a list that cannot
# be read. Windows of any other process, a personal Chrome included, are not looked at.
window_state() {
  local others
  others="$(printf '%s\n' "$2" | cut -f1 | grep -v -x -- "$1" | tr '\n' ' ')"
  # shellcheck disable=SC2086
  osascript -l JavaScript - window "$1" "$3" $others 2>/dev/null <<'JS'
function run(argv) {
  try {
    ObjC.import("CoreGraphics");
    var box = function (t) {
      var p = String(t).split(",").map(Number);
      return { x: p[0], y: p[1], w: p[2], h: p[3] };
    };
    var led = box(argv[1]);
    var pid = Number(argv[2]);
    var others = argv.slice(3).map(box);
    var ref = $.CGWindowListCopyWindowInfo(1, 0); // on-screen windows only
    var list = ObjC.deepUnwrap(ObjC.castRefToObject(ref));
    if (!list || !list.length || !(pid > 0)) return "unknown";
    var found = [];
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      var b = w.kCGWindowBounds;
      if (Number(w.kCGWindowOwnerPID) !== pid || Number(w.kCGWindowLayer) !== 0) continue;
      if (!b || !(b.Width > 0 && b.Height > 0)) continue;
      var fills = function (o) {
        return Math.abs(b.X - o.x) <= 2 && Math.abs(b.Y - o.y) <= 2 &&
               Math.abs(b.Width - o.w) <= 2 && Math.abs(b.Height - o.h) <= 2;
      };
      found.push(fills(led) ? "on" : others.some(fills) ? "off" : "partial");
    }
    return found.length === 1 && found[0] !== "partial" ? found[0] : "unknown";
  } catch (e) {
    return "unknown";
  }
}
JS
}

# What the wall's Chrome is showing, asked of that Chrome on a port only this Mac can reach.
# Measured on a real Chrome (158; its answers are tests/fixtures/wall-mac): a page that failed to
# load keeps the wanted address and has the bare host name as its title, a page still loading
# has an empty title, the wall has its own.
#   ok       the port belongs to the wall's process, it has exactly one page, at exactly the
#            wall's address (query included), with exactly the wall's title
#   error    that same one page, with the host name as its title: Chrome's own error page
#   unknown  everything else: loading, another address, more than one page, the port held by
#            another process, no answer. Never taken for success, never acted on.
# This is the page Chrome reports, not proof that photos are on the LED.
page_state() {
  local pid="$1" owner body host
  case "$DEBUG_PORT" in 0 | '' | *[!0-9]*) echo unknown; return ;; esac
  [ -n "$pid" ] || { echo unknown; return; }
  owner="$(lsof -nP -a -p "$pid" -iTCP:"$DEBUG_PORT" -sTCP:LISTEN -t 2>/dev/null | head -n 1)"
  [ "$owner" = "$pid" ] || { echo unknown; return; }
  body="$(curl --noproxy '*' -fsS --max-time 3 "http://127.0.0.1:$DEBUG_PORT/json/list" 2>/dev/null)" ||
    { echo unknown; return; }
  host="${URL#*://}"
  host="${host%%/*}"
  host="${host%%:*}"
  printf '%s\n' "$body" | awk -v want="$URL" -v title="$TITLE" -v host="$host" '
    function value(line) {
      sub(/^[^:]*:[ ]*"/, "", line)
      sub(/",?[ ]*$/, "", line)
      return line
    }
    /^[ ]*"title":/ { t = value($0) }
    /^[ ]*"type":/ { ty = value($0) }
    /^[ ]*"url":/ { u = value($0) }
    /^[ ]*\}/ {
      if (ty == "page") { pages++; pt = t; pu = u }
      t = ""; ty = ""; u = ""
    }
    END {
      if (pages != 1 || pu != want) print "unknown"
      else if (pt == title) print "ok"
      else if (pt == host) print "error"
      else print "unknown"
    }'
}

reachable() {
  local code
  code="$(curl -sS -o /dev/null --max-time 8 -w '%{http_code}' "$URL" 2>/dev/null)"
  [ "$code" = "200" ]
}

# Two ways of asking Chrome for a full-screen wall on that screen. "kiosk" is the usual one;
# "fullscreen" is tried once after kiosk was seen to put the window on another screen.
start_wall() {
  local gx gy gw gh full port
  IFS=, read -r gx gy gw gh <<<"$1"
  full="--kiosk"
  [ "$2" = "fullscreen" ] && full="--start-fullscreen"
  port=""
  case "$DEBUG_PORT" in 0 | '' | *[!0-9]*) ;; *) port="--remote-debugging-port=$DEBUG_PORT" ;; esac
  # shellcheck disable=SC2086
  "$CHROME" --user-data-dir="$PROFILE" "$full" $port --app="$URL" \
    --window-position="$gx,$gy" --window-size="$gw,$gh" --no-first-run \
    --no-default-browser-check --disable-session-crashed-bubble \
    --hide-crash-restore-bubble --disable-features=Translate >/dev/null 2>&1 &
}

run_keeper() {
  mkdir -p "$APP_DIR" "$(dirname "$LOG")"
  if [ -f "$LOG" ] && [ "$(wc -l <"$LOG")" -gt 4000 ]; then
    tail -n 2000 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
  fi
  # Keep the Mac and its displays awake for as long as this runs.
  command -v caffeinate >/dev/null 2>&1 && caffeinate -dimsu -w $$ &

  local said="" list geom pid rc now seen page
  local prev="" miss=0 strategy="kiosk" held="" opened_at=0 placed="" judged=1
  local off=0 bad=0 quick=0 gap next_retry=0 retry="$PAGE_RETRY"
  say() { # log only when the situation changes, not every poll
    if [ "$1" != "$said" ]; then
      log "$1"
      said="$1"
    fi
  }
  # Whatever an earlier run left: the icon must never read yesterday's "open".
  set_status starting
  log "started (screen '$SCREEN_NAME', $URL)"

  while true; do
    list="$(list_screens)"
    if [ -z "$list" ]; then
      # Nothing is known about the screens this time, so nothing is touched and nothing is
      # claimed: an "open" from the last look would no longer be something just seen.
      set_status unverified
      say "could not read the screens"
      prev=""
      sleep "$POLL"
      continue
    fi
    pid="$(wall_pid)"
    rc=$?
    if [ "$rc" -gt 1 ]; then
      set_status unverified
      say "cannot tell the wall's Chrome apart (more than one, or no process list): touching nothing"
      sleep "$POLL"
      continue
    fi
    geom="$(pick_screen "$list")"

    if [ "$geom" = "mirror" ] || [ "$geom" = "ambiguous" ]; then
      # A person set this up, or two screens share the name: not ours to decide or to touch.
      prev=""
      miss=0
      if [ "$geom" = "mirror" ]; then
        set_status mirrored
        say "the LED '$SCREEN_NAME' is in a mirror set: it must be 확장된 디스플레이"
      else
        set_status unverified
        say "more than one screen is called '$SCREEN_NAME'"
      fi
      sleep "$POLL"
      continue
    fi

    if ! valid_geom "$geom"; then
      # A readable list without the LED. Once is not enough to take a running wall down.
      miss=$((miss + 1))
      prev=""
      if [ "$miss" -ge 2 ]; then
        if [ -n "$pid" ]; then
          log "LED '$SCREEN_NAME' gone: closing the wall (it would move to another screen)"
          if ! stop_wall; then
            set_status unverified
            say "could not close the wall's Chrome"
            sleep "$POLL"
            continue
          fi
        fi
        held=""
        strategy="kiosk"
        placed=""
        off=0
        bad=0
        set_status wait-screen
        say "waiting for the LED '$SCREEN_NAME' (screens: $(printf '%s' "$list" | cut -f2 | tr '\n' '|'))"
      fi
      sleep "$POLL"
      continue
    fi

    # The LED is there, a screen of its own.
    miss=0
    if [ "$geom" != "$prev" ]; then
      # First sight of this box (just connected, or still settling): look once more first.
      prev="$geom"
      off=0
      [ -n "$pid" ] || set_status starting
      sleep "$POLL"
      continue
    fi
    if [ -n "$held" ] && [ "$held" = "$geom" ] && [ -z "$pid" ]; then
      # Both ways of opening put the window on another screen. Stay closed until the LED
      # changes or someone starts again; opening a third time would only repeat it.
      set_status misplaced
      sleep "$POLL"
      continue
    fi
    [ "$held" = "$geom" ] || held=""
    now=$(date +%s)

    if [ -z "$pid" ]; then
      # Chrome gone before it was ever judged, three times running: it is not staying up.
      # Said so, and tried four times less often, so the LED does not flash all day.
      gap="$MIN_GAP"
      if [ "$quick" -ge 3 ]; then
        gap=$((MIN_GAP * 4))
        set_status chrome-fails
        say "Chrome does not stay open (closed $quick times right after opening)"
      fi
      if [ ! -x "$CHROME" ]; then
        set_status no-chrome
        say "Chrome not found at $CHROME"
      elif [ $((now - opened_at)) -lt "$gap" ]; then
        : # opened moments ago; give it time
      elif ! reachable; then
        set_status wait-network
        say "the wall's address does not answer ($URL)"
      else
        if [ "$judged" = 0 ] && [ "$opened_at" -gt 0 ]; then quick=$((quick + 1)); else quick=0; fi
        log "opening the wall on the LED at $geom ($strategy)"
        start_wall "$geom" "$strategy"
        opened_at=$now
        placed="$geom"
        judged=0
        off=0
        bad=0
        [ "$quick" -ge 3 ] || set_status starting
        said="opening"
      fi
      sleep "$POLL"
      continue
    fi

    # The wall's Chrome is running (opened here, or found running when the keeper started).
    if [ $((now - opened_at)) -lt "$CHECK_AFTER" ]; then
      set_status starting
      sleep "$POLL"
      continue
    fi
    judged=1
    seen="$(window_state "$geom" "$list" "$pid")"
    page="$(page_state "$pid")"
    if [ "$seen" = "off" ]; then off=$((off + 1)); else off=0; fi
    if [ "$page" = "error" ]; then bad=$((bad + 1)); else bad=0; fi

    if [ "$off" -ge 2 ]; then
      # Seen filling another screen twice running: close it there.
      log "the wall's window is filling another screen ($strategy)"
      if ! stop_wall; then
        set_status unverified
        say "could not close the wall's Chrome"
      elif [ "$strategy" = "kiosk" ]; then
        strategy="fullscreen"
        opened_at=0
        set_status starting
        say "trying --start-fullscreen instead of --kiosk, once"
      else
        held="$geom"
        strategy="kiosk"
        set_status misplaced
        say "both ways of opening put the window on another screen: staying closed"
      fi
      off=0
    elif [ "$seen" = "off" ]; then
      set_status unverified
    elif [ "$page" = "error" ]; then
      # Chrome's own error page, which nothing on it will leave. Twice running, after the wait
      # (longer each time), and only once the address answers: open afresh.
      set_status wait-network
      say "the wall's Chrome is on its error page"
      if [ "$bad" -ge 2 ] && [ "$now" -ge "$next_retry" ] && reachable; then
        log "error page and the address answers again: opening the wall afresh (next wait ${retry}s)"
        if stop_wall; then
          next_retry=$((now + retry))
          [ "$retry" -ge $((PAGE_RETRY * 4)) ] || retry=$((retry * 2))
          opened_at=0
          bad=0
        else
          set_status unverified
        fi
      fi
    elif [ "$seen" = "on" ] && [ "$page" = "ok" ]; then
      set_status open
      say "open: the wall's window fills the LED and its page is the wall"
      quick=0
      retry="$PAGE_RETRY"
      next_retry=0
      placed="$geom"
    else
      # Could not confirm one of the two. A wall that may be fine is left alone, with one
      # exception: the LED's box changed since this wall was opened and its window no longer
      # fills it; then it is opened again for the new box, once per change.
      set_status unverified
      say "not confirmed (window: ${seen:-unknown}, page: ${page:-unknown})"
      if [ "$placed" != "$geom" ] && [ -n "$placed" ] && [ "$seen" != "on" ]; then
        log "the LED's box changed ($placed -> $geom): opening the wall again"
        if stop_wall; then
          opened_at=0
          placed="$geom"
        fi
      fi
    fi
    sleep "$POLL"
  done
}

# One box for the person at the Mac, and the same words in the Terminal window. The words go
# in as an argument, so nothing in them can break the script.
tell() {
  printf '\n  %s\n\n' "$1"
  osascript - "$1" >/dev/null 2>&1 <<'APPLESCRIPT'
on run argv
  try
    activate
  end try
  display dialog (item 1 of argv) buttons {"확인"} default button 1 with title "미디어월" giving up after 600
end run
APPLESCRIPT
}

# What was checked, and the one thing to do. Nothing here is a guess at a cause.
message_for() {
  case "$1" in
    open) echo "큰 화면 크기의 미디어월 창과 페이지를 확인했습니다. 큰 화면에 사진이 보이면 준비가 끝났습니다." ;;
    unverified) echo "미디어월이 큰 화면에 나왔는지 확인하지 못했습니다. 큰 화면을 봐 주세요. 사진이 보이면 그대로 두시고, 비어 있으면 담당자에게 연락해 주세요." ;;
    misplaced) echo "미디어월이 다른 화면에서 열려서 닫았습니다. 큰 화면에는 나오지 않습니다. 담당자에게 연락해 주세요." ;;
    wait-screen) echo "큰 화면을 찾지 못했습니다. 큰 화면 전원과 HDMI 선을 확인해 주세요. 연결되면 저절로 나옵니다. 켜져 있는데도 이 창이 나오면 매뉴얼의 「큰 화면 설정 되돌리기」를 해 주세요." ;;
    mirrored) echo "큰 화면이 「미러링」으로 설정되어 있습니다. 매뉴얼의 「큰 화면 설정 되돌리기」를 해 주세요. 되돌리면 저절로 나옵니다." ;;
    wait-network) echo "미디어월 주소가 열리지 않습니다. 이 컴퓨터의 인터넷(와이파이)을 확인해 주세요. 열리면 저절로 나옵니다." ;;
    no-chrome) echo "Google Chrome 이 없습니다. 담당자에게 연락해 주세요." ;;
    chrome-fails) echo "Chrome 이 켜지자마자 꺼지고 있습니다. 담당자에게 연락해 주세요." ;;
    not-started) echo "미디어월 자동 실행을 시작하지 못했습니다. 담당자에게 연락해 주세요." ;;
    busy) echo "미디어월을 이미 켜는 중입니다. 잠시 기다려 주세요." ;;
    *) echo "아직 켜지는 중입니다. 1분 뒤 큰 화면을 봐 주세요. 그래도 안 나오면 담당자에게 연락해 주세요." ;;
  esac
}

# Watch the keeper until it has an answer: at once for "open"/"misplaced", after a third of the
# wait for a state that needs a person (it may still be settling before that).
watch_keeper() {
  local i s=""
  for i in $(seq 1 "$WAIT_TRIES"); do
    sleep "$WAIT_STEP"
    s="$(get_status)"
    case "$s" in
      open | misplaced) break ;;
      unverified | wait-screen | mirrored | wait-network | no-chrome | chrome-fails)
        [ "$i" -ge $((WAIT_TRIES / 3)) ] && break
        ;;
    esac
  done
  echo "$s"
}

keeper_loaded() {
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1
}
# Make sure launchd has the keeper and has started it: registered, then started, each checked.
# Right after a stop launchd may refuse for a moment, so this asks again for a few seconds.
# What launchd said goes to the log; the reason is not guessed at here.
# $1 = "again": start the keeper afresh even if it is running (it had given up).
wake_keeper() {
  local domain i again=""
  [ "$1" = "again" ] && again="-k"
  domain="gui/$(id -u)"
  if ! plutil -lint "$PLIST" >>"$LOG" 2>&1; then
    log "the agent file does not read as a property list: $PLIST"
    return 1
  fi
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if ! keeper_loaded; then
      launchctl bootstrap "$domain" "$PLIST" >>"$LOG" 2>&1 || log "bootstrap refused (try $i)"
    fi
    if keeper_loaded; then
      # shellcheck disable=SC2086
      if launchctl kickstart $again "$domain/$LABEL" >>"$LOG" 2>&1; then return 0; fi
      log "kickstart refused (try $i)"
    fi
    sleep "$WAIT_STEP"
  done
  return 1
}

do_start() {
  local lock="$APP_DIR/start.lock" before
  if [ ! -f "$PLIST" ] || [ ! -f "$INSTALLED" ]; then
    tell "미디어월이 이 컴퓨터에 설치되어 있지 않습니다. 담당자에게 연락해 주세요."
    return 1
  fi
  # One start at a time: a second double-click must not answer from the first one's leftovers.
  # A lock older than three minutes is from a start that never finished.
  if ! mkdir "$lock" 2>/dev/null; then
    if [ -n "$(find "$lock" -maxdepth 0 -mmin +3 2>/dev/null)" ]; then
      rmdir "$lock" 2>/dev/null
      mkdir "$lock" 2>/dev/null
    else
      tell "$(message_for busy)"
      return 0
    fi
  fi
  # shellcheck disable=SC2064
  trap "rmdir '$lock' 2>/dev/null" EXIT
  echo "미디어월을 켜는 중입니다. 잠시만 기다려 주세요..."
  # What is read below must be what the keeper finds now, not what an earlier run left.
  # A keeper that had given up (closed a misplaced wall, or Chrome kept closing) gets a fresh
  # start, which is what the person pressing the icon is asking for. A healthy one is only woken.
  before="$(get_status)"
  rm -f "$STATUS"
  case "$before" in misplaced | chrome-fails) before="again" ;; *) before="" ;; esac
  if ! wake_keeper "$before"; then
    tell "$(message_for not-started)"
    return 1
  fi
  tell "$(message_for "$(watch_keeper)")"
}

# Stop the keeper, then the wall's own Chrome, and say "stopped" only when both are seen gone.
do_stop() {
  local target i
  target="gui/$(id -u)/$LABEL"
  if keeper_loaded && ! launchctl bootout "$target" >>"$LOG" 2>&1; then
    log "bootout refused"
    tell "미디어월 자동 실행을 멈추지 못했습니다. 담당자에게 연락해 주세요."
    return 1
  fi
  for i in 1 2 3 4 5 6 7 8 9 10; do
    keeper_loaded || break
    sleep "$WAIT_STEP"
  done
  if keeper_loaded || ! stop_wall; then
    tell "미디어월이 꺼졌는지 확인하지 못했습니다. 담당자에게 연락해 주세요."
    return 1
  fi
  rm -f "$STATUS"
  tell "미디어월을 껐습니다. 다시 켜려면 「미디어월 시작」을 두 번 누르세요."
}

do_status() {
  local list geom pid rc
  list="$(list_screens)"
  echo "찾는 화면 이름   : $SCREEN_NAME"
  echo "주소             : $URL"
  echo "화면 목록 (좌표, 이름, 모드):"
  if [ -n "$list" ]; then printf '%s\n' "$list" | sed 's/^/  /'; else echo "  (읽지 못함)"; fi
  geom="$(pick_screen "$list")"
  [ -n "$list" ] || geom="(화면 목록을 읽지 못함)"
  echo "고른 화면        : $geom"
  pid="$(wall_pid)"
  rc=$?
  echo "미디어월 Chrome  : ${pid:-없음} (조회 결과 $rc: 0 하나, 1 없음, 2 여럿이거나 조회 실패)"
  if valid_geom "$geom" && [ "$rc" = 0 ]; then
    echo "창 위치          : $(window_state "$geom" "$list" "$pid")  (on 큰 화면을 채움, off 다른 화면을 채움, unknown 확인 못 함)"
    echo "페이지           : $(page_state "$pid")  (ok 미디어월, error Chrome 오류 화면, unknown 확인 못 함)"
  fi
  echo "자동 실행 등록   : $(keeper_loaded && echo 됨 || echo 안 됨)"
  echo "마지막 상태      : $(get_status)"
  echo "최근 기록:"
  tail -n 15 "$LOG" 2>/dev/null | sed 's/^/  /'
}

xml() {
  sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

# Everything is written and checked in a staging folder first and only then moved into place;
# the old keeper and wall are stopped before the move. Any failure returns 1 with the step named,
# and the caller says the install did not finish. Running the install again is the way back.
do_install() {
  local self stage list geom i icon
  fail() {
    echo "설치 중단: $1"
    log "install failed: $1"
    [ -n "$stage" ] && rm -rf "$stage"
    return 1
  }
  self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  stage=""
  mkdir -p "$APP_DIR" "$(dirname "$PLIST")" "$(dirname "$LOG")" 2>/dev/null ||
    { fail "폴더를 만들지 못했습니다 ($APP_DIR)"; return 1; }
  [ -d "$DESKTOP" ] && [ -w "$DESKTOP" ] ||
    { fail "바탕화면 폴더에 쓸 수 없습니다 ($DESKTOP)"; return 1; }
  stage="$(mktemp -d "$APP_DIR/.install.XXXXXXXX" 2>/dev/null)" ||
    { fail "임시 폴더를 만들지 못했습니다"; return 1; }

  # Which screen is the LED: its exact name. Nothing is picked for the person from a list (a
  # wrong pick would send the wall to the other equipment's screen for good).
  list="$(list_screens)"
  echo "이 컴퓨터의 화면 (좌표, 이름, 모드):"
  if [ -n "$list" ]; then printf '%s\n' "$list" | sed 's/^/  /'; else echo "  (지금은 읽지 못했습니다)"; fi
  geom="$(pick_screen "$list")"
  echo "큰 화면으로 쓸 이름: $SCREEN_NAME"
  if ! valid_geom "$geom"; then
    echo "  지금은 그 이름의 독립 화면이 없습니다 (${geom}). 연결되어 「확장된 디스플레이」가 되면 저절로 띄웁니다."
    echo "  이름이 위 목록과 다르면 이렇게 다시 설치하세요:  WALL_SCREEN='목록의 이름 그대로' bash \"$self\""
  fi

  {
    printf 'WALL_URL=%q\n' "$URL"
    printf 'WALL_SCREEN=%q\n' "$SCREEN_NAME"
    printf 'WALL_TITLE=%q\n' "$TITLE"
  } >"$stage/config" || { fail "설정 파일을 쓰지 못했습니다"; return 1; }
  cp "$self" "$stage/script" && chmod +x "$stage/script" ||
    { fail "스크립트를 복사하지 못했습니다"; return 1; }
  /bin/bash -n "$stage/script" || { fail "복사한 스크립트가 온전하지 않습니다"; return 1; }
  cmp -s "$self" "$stage/script" || { fail "복사한 스크립트가 원본과 다릅니다"; return 1; }

  cat >"$stage/agent.plist" <<PLIST || { fail "자동 실행 파일을 쓰지 못했습니다"; return 1; }
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(printf '%s' "$INSTALLED" | xml)</string>
    <string>run</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardErrorPath</key><string>$(printf '%s' "$(dirname "$LOG")/studio-shalom-wall.err.log" | xml)</string>
</dict>
</plist>
PLIST
  plutil -lint "$stage/agent.plist" >/dev/null 2>&1 ||
    { fail "자동 실행 파일이 올바르지 않습니다"; return 1; }

  # Desktop icons: thin wrappers, so a later install replaces what they run.
  printf '#!/bin/bash\n# 미디어월을 켠다. 한 번 열면 끝.\nexec /bin/bash %q start\n' "$INSTALLED" \
    >"$stage/start.command" &&
    printf '#!/bin/bash\n# 미디어월을 끈다.\nexec /bin/bash %q stop\n' "$INSTALLED" \
      >"$stage/stop.command" &&
    chmod +x "$stage/start.command" "$stage/stop.command" ||
    { fail "바탕화면 아이콘을 만들지 못했습니다"; return 1; }
  for icon in start stop; do
    /bin/bash -n "$stage/$icon.command" || { fail "바탕화면 아이콘이 온전하지 않습니다"; return 1; }
  done

  # The old keeper and its wall go before anything is replaced.
  if keeper_loaded; then
    launchctl bootout "gui/$(id -u)/$LABEL" >>"$LOG" 2>&1 ||
      { fail "이전 자동 실행을 멈추지 못했습니다"; return 1; }
    for i in 1 2 3 4 5 6 7 8 9 10; do
      keeper_loaded || break
      sleep "$WAIT_STEP"
    done
    keeper_loaded && { fail "이전 자동 실행이 끝나지 않습니다"; return 1; }
  fi
  stop_wall || { fail "이전 미디어월 Chrome 을 닫지 못했습니다"; return 1; }

  mv -f "$stage/config" "$CONFIG" && mv -f "$stage/script" "$INSTALLED" &&
    mv -f "$stage/agent.plist" "$PLIST" &&
    mv -f "$stage/start.command" "$DESKTOP/미디어월 시작.command" &&
    mv -f "$stage/stop.command" "$DESKTOP/미디어월 끄기.command" ||
    { fail "파일을 제자리에 놓지 못했습니다. 다시 설치해 주세요"; return 1; }
  rmdir "$stage" 2>/dev/null
  stage=""
  rm -f "$APP_DIR/wall-agent.sh" "$APP_DIR/strategy" "$STATUS"

  # Settings the keeper never changes; said here so the person installing can look.
  echo "확인해 주세요: 화면 보호기와 화면 잠금이 미디어월을 가리지 않는지 (시스템 설정 → 잠금 화면)."
  if [ "$(defaults read com.apple.spaces spans-displays 2>/dev/null)" = "1" ]; then
    echo "확인해 주세요: 시스템 설정 → 데스크탑 및 Dock → 「디스플레이마다 별도의 Spaces 사용」이 꺼져 있습니다. 켜고 로그아웃했다가 다시 로그인해야 합니다."
  fi

  echo "설치했습니다. 미디어월을 켜는 중입니다. 잠시만 기다려 주세요..."
  if wake_keeper; then
    tell "$(message_for "$(watch_keeper)")"
  else
    tell "$(message_for not-started)"
    return 1
  fi
  echo "기록: $LOG"
}

case "${1:-install}" in
  run) run_keeper ;;
  start) do_start ;;
  stop) do_stop ;;
  status) do_status ;;
  install)
    if ! do_install; then
      tell "설치를 마치지 못했습니다. 이 창에 나온 글을 담당자에게 보여 주세요."
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 [install|run|start|stop|status]"
    exit 2
    ;;
esac
