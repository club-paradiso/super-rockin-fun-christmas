#!/bin/bash
# STUDIO SHALOM - the media wall on a venue Mac whose LED is an extended display (macOS).
# One file. Double-click it (or run it with no argument) to install; after that the wall looks
# after itself and staff have two desktop icons.
#
#   install  (default) copy this file, write the LaunchAgent and the two desktop icons, ask which
#            screen is the LED when its name is not found, start, and say whether the wall is up.
#   run      the keeper (started by launchd at login, restarted if it stops). Every few seconds:
#              LED connected, wall not on it    -> open the wall there, full screen, once the
#                                                  address answers (never into an error page)
#              LED's size or place changed      -> open it again on the new size
#              LED unplugged or off             -> take the wall down, wait
#              Chrome closed or crashed         -> open it again
#              wall opened on another screen    -> try the other way of opening once, then say so
#              LED mirrored, not its own screen -> touch nothing, say so (someone may be showing
#                                                  the wall by hand, docs/RUNBOOK.md)
#   start    what 「미디어월 시작」 does: wake the keeper, watch until the wall is up (90 s at most)
#            and say in one box what happened and what to do.
#   stop     what 「미디어월 끄기」 does. The wall comes back at the next login or with start.
#   status   print the screens, the settings and the last log lines (for whoever is helping).
#
# It never mirrors and never changes a display setting. The LED must be 「확장된 디스플레이」.
# Settings are kept in the config file below; each can also come from the environment
# (WALL_URL, WALL_SCREEN; the tests use more).

ENV_URL="${WALL_URL-}"
ENV_SCREEN="${WALL_SCREEN-}"
APP_DIR="${WALL_APP_DIR:-$HOME/Library/Application Support/studio-shalom}"
CONFIG="$APP_DIR/config"
# shellcheck disable=SC1090
[ -f "$CONFIG" ] && . "$CONFIG"
[ -n "$ENV_URL" ] && WALL_URL="$ENV_URL"
[ -n "$ENV_SCREEN" ] && WALL_SCREEN="$ENV_SCREEN"

URL="${WALL_URL:-https://studio-shalom.vercel.app/wall?photos=4}"
SCREEN_NAME="${WALL_SCREEN:-X16E}"
CHROME="${WALL_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
PROFILE="${WALL_PROFILE:-$HOME/wall-chrome}"
LOG="${WALL_LOG:-$HOME/Library/Logs/studio-shalom-wall.log}"
# One word: starting | open | misplaced | wait-screen | mirrored | wait-network | no-chrome |
# chrome-fails.
STATUS="$APP_DIR/status"
STRATEGY_FILE="$APP_DIR/strategy"
INSTALLED="$APP_DIR/wall-mac.sh"
LABEL="kr.studioshalom.wall"
PLIST="${WALL_PLIST:-$HOME/Library/LaunchAgents/$LABEL.plist}"
DESKTOP="${WALL_DESKTOP:-$HOME/Desktop}"
POLL="${WALL_POLL:-5}"
# Never open Chrome more often than this (a page that fails at once must not flash in a loop).
MIN_GAP="${WALL_MIN_GAP:-15}"
# How long after opening the keeper looks where Chrome's window really is.
CHECK_AFTER="${WALL_CHECK_AFTER:-20}"
# Chrome's own status port for the wall's profile, bound to this Mac only (0 = do not ask).
DEBUG_PORT="${WALL_DEBUG_PORT:-9339}"
# start: one look every WAIT_STEP seconds, WAIT_TRIES looks at most.
WAIT_STEP="${WALL_WAIT_STEP:-2}"
WAIT_TRIES="${WALL_WAIT_TRIES:-45}"

log() {
  echo "$(date '+%m-%d %H:%M:%S') $*" >>"$LOG"
}
set_status() {
  [ "$(cat "$STATUS" 2>/dev/null)" = "$1" ] || printf '%s\n' "$1" >"$STATUS"
}
get_status() {
  cat "$STATUS" 2>/dev/null
}

# Every screen, the main one first: "x,y,width,height<TAB>name", in Chrome's coordinates
# (points, top-left of the main screen).
list_screens() {
  osascript -l JavaScript - screens 2>/dev/null <<'JS'
function run() {
  ObjC.import("AppKit");
  var list = $.NSScreen.screens;
  if (!list || list.count === 0) return "";
  var main = list.objectAtIndex(0).frame;
  var out = [];
  for (var i = 0; i < list.count; i++) {
    var s = list.objectAtIndex(i);
    var f = s.frame;
    var name = "";
    try { name = ObjC.unwrap(s.localizedName) || ""; } catch (e) { name = ""; }
    var top = main.size.height - (f.origin.y + f.size.height);
    var box = [f.origin.x, top, f.size.width, f.size.height].map(Math.round).join(",");
    out.push(box + "\t" + String(name).replace(/[\t\n]/g, " "));
  }
  return out.join("\n");
}
JS
}

# The LED's box out of that list: the screen whose name contains SCREEN_NAME (case ignored), and
# no other: with the LED off, a second screen that happens to be the only one left (the venue has
# an X4s beside the X16E) must not get the wall. SCREEN_NAME "auto" is for a Mac with one other
# screen whose name is not known: exactly one screen besides the main one, that one.
# "missing" otherwise: the keeper never opens the wall on a screen it is not sure of.
pick_screen() {
  local list="$1" found
  [ -n "$list" ] || { echo missing; return; }
  if [ "$SCREEN_NAME" = "auto" ]; then
    [ "$(printf '%s\n' "$list" | grep -c .)" -eq 2 ] && found="$(printf '%s\n' "$list" | sed -n 2p | cut -f1)"
  else
    found="$(printf '%s\n' "$list" | awk -F'\t' -v w="$SCREEN_NAME" '
      BEGIN { w = tolower(w) }
      w != "" && index(tolower($2), w) { print $1; exit }')"
  fi
  echo "${found:-missing}"
}

valid_geom() {
  [[ "$1" =~ ^-?[0-9]+,-?[0-9]+,[1-9][0-9]*,[1-9][0-9]*$ ]]
}

# Where Chrome's window really is, read from the window list (bounds only, no permission).
# "on": a Chrome window sits on the LED. "off": none does, and a Chrome window fills another
# screen edge to edge (the wall, opened on the wrong one). "unknown" for everything else: an
# ordinary Chrome window on the iMac, or a list that cannot be read, concludes nothing, so a
# working wall is never called misplaced. $1 the LED's box, $2 the whole screen list.
window_on_led() {
  local others
  others="$(printf '%s\n' "$2" | cut -f1 | grep -v -x -- "$1" | tr '\n' ' ')"
  # shellcheck disable=SC2086
  osascript -l JavaScript - window "$1" $others 2>/dev/null <<'JS'
function run(argv) {
  try {
    ObjC.import("CoreGraphics");
    var box = function (t) {
      var p = String(t).split(",").map(Number);
      return { x: p[0], y: p[1], w: p[2], h: p[3] };
    };
    var led = box(argv[1]);
    var others = argv.slice(2).map(box);
    var ref = $.CGWindowListCopyWindowInfo(1, 0); // on-screen windows only
    var list = ObjC.deepUnwrap(ObjC.castRefToObject(ref));
    if (!list || !list.length) return "unknown";
    var elsewhere = false;
    for (var i = 0; i < list.length; i++) {
      var w = list[i];
      if (String(w.kCGWindowOwnerName || "").indexOf("Chrome") === -1) continue;
      if (w.kCGWindowLayer !== 0) continue;
      var b = w.kCGWindowBounds;
      if (!b || b.Width < 400 || b.Height < 300) continue;
      var cx = b.X + b.Width / 2, cy = b.Y + b.Height / 2;
      if (cx >= led.x && cx < led.x + led.w && cy >= led.y && cy < led.y + led.h) return "on";
      for (var j = 0; j < others.length; j++) {
        var o = others[j];
        if (Math.abs(b.X - o.x) <= 2 && Math.abs(b.Y - o.y) <= 2 &&
            Math.abs(b.Width - o.w) <= 2 && Math.abs(b.Height - o.h) <= 2) elsewhere = true;
      }
    }
    return elsewhere ? "off" : "unknown";
  } catch (e) {
    return "unknown";
  }
}
JS
}

# What the wall's Chrome is showing, asked of Chrome itself on a port only this Mac can reach
# (its list of pages: address and title). Measured on a real Chrome (158, the answers kept in
# tests/fixtures/wall-mac): a page that failed to load keeps the wanted address and gets the
# bare host name as its title; a page still loading has an empty title; the wall has its own.
# So "error" is a page on the wall's host whose title is exactly that host: Chrome's own error
# page, which nothing on it would ever leave (the network dropped while the page was loading).
# "ok" any other page on that host, "unknown" when Chrome cannot be asked. Only "error" makes the
# keeper act.
page_state() {
  local host
  [ "$DEBUG_PORT" = "0" ] && { echo unknown; return; }
  host="${URL#*://}"
  host="${host%%/*}"
  host="${host%%:*}"
  curl -sS --max-time 3 "http://127.0.0.1:$DEBUG_PORT/json/list" 2>/dev/null |
    awk -v host="$host" '
      function value(line) {
        sub(/^[^:]*:[ ]*"/, "", line)
        sub(/",?[ ]*$/, "", line)
        return line
      }
      /^[ ]*"title":/ { title = value($0) }
      /^[ ]*"type":/ { type = value($0) }
      /^[ ]*"url":/ { url = value($0) }
      /^[ ]*\}/ {
        if (type == "page" && (index(url, "://" host "/") || index(url, "://" host ":"))) {
          seen = 1
          if (title == host) bad = 1
        }
        title = ""; type = ""; url = ""
      }
      END { print bad ? "error" : (seen ? "ok" : "unknown") }'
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
# Two ways of asking Chrome for a full-screen wall on that screen. "kiosk" is the usual one;
# "fullscreen" is tried when the keeper has seen kiosk put the window on another screen.
start_wall() {
  local gx gy gw gh full port
  IFS=, read -r gx gy gw gh <<<"$1"
  full="--kiosk"
  [ "$2" = "fullscreen" ] && full="--start-fullscreen"
  port=""
  [ "$DEBUG_PORT" != "0" ] && port="--remote-debugging-port=$DEBUG_PORT"
  # shellcheck disable=SC2086
  "$CHROME" --user-data-dir="$PROFILE" "$full" $port --app="$URL" \
    --window-position="$gx,$gy" --window-size="$gw,$gh" --no-first-run \
    --no-default-browser-check --disable-session-crashed-bubble \
    --hide-crash-restore-bubble --disable-features=Translate >/dev/null 2>&1 &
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
    if [ "$SCREEN_NAME" != "auto" ] &&
      system_profiler SPDisplaysDataType 2>/dev/null | grep -qi -- "$SCREEN_NAME"; then
      mirror_state=yes
    else
      mirror_state=no
    fi
  fi
  [ "$mirror_state" = yes ]
}

run_keeper() {
  mkdir -p "$APP_DIR" "$(dirname "$LOG")"
  if [ -f "$LOG" ] && [ "$(wc -l <"$LOG")" -gt 4000 ]; then
    tail -n 2000 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
  fi
  # Keep the Mac and its displays awake for as long as this runs.
  command -v caffeinate >/dev/null 2>&1 && caffeinate -dimsu -w $$ &

  local placed="" last_open=0 checked=1 misplaced=0 said="" bad=0 miss=0 prev="" quick=0 gap strategy list geom now seen
  strategy="$(cat "$STRATEGY_FILE" 2>/dev/null)"
  [ "$strategy" = "fullscreen" ] || strategy="kiosk"
  say() { # log only when the situation changes, not every poll
    if [ "$1" != "$said" ]; then
      log "$1"
      said="$1"
    fi
  }
  # Whatever an earlier run left: the icon must never read yesterday's "open".
  set_status starting
  log "started (screen '$SCREEN_NAME', $URL, $strategy)"

  while true; do
    list="$(list_screens)"
    if [ -z "$list" ]; then
      # The screens could not be read this time (the Mac is busy, a display is settling):
      # nothing is known, so nothing is touched.
      say "could not read the screens"
      sleep "$POLL"
      continue
    fi
    geom="$(pick_screen "$list")"
    if ! valid_geom "$geom"; then
      miss=$((miss + 1))
      prev=""
      if [ "$miss" -lt 2 ]; then
        : # one reading without the LED is not enough to take a running wall down
      elif led_connected_elsewhere; then
        # Not ours to touch: someone may be showing the wall by hand.
        set_status mirrored
        say "the LED '$SCREEN_NAME' is connected but not a screen of its own: set it to 확장된 디스플레이"
      else
        if wall_running; then
          log "LED '$SCREEN_NAME' gone: taking the wall down"
          stop_wall
        fi
        placed=""
        set_status wait-screen
        say "waiting for the LED '$SCREEN_NAME' (screens: $(printf '%s' "$list" | cut -f2 | tr '\n' '|'))"
      fi
    else
      miss=0
      mirror_checked=0
      if wall_running && [ "$geom" != "$placed" ] && [ "$geom" = "$prev" ]; then
        # Opened by hand, by an earlier run, or the LED changed size/place (the same new box
        # twice in a row, so a display that is still settling is not chased): open it again.
        log "wall not placed on the LED ($placed -> $geom): reopening"
        stop_wall
        placed=""
      fi
      prev="$geom"
      now=$(date +%s)
      if wall_running && [ "$geom" != "$placed" ]; then
        : # waiting for the new box to be confirmed
      elif ! wall_running; then
        # Chrome gone before its window was even looked for, three times running: it is not
        # staying up (a damaged profile, a Chrome that will not start). Said so, and tried four
        # times less often, so the LED does not flash all day.
        gap="$MIN_GAP"
        if [ "$quick" -ge 3 ]; then
          gap=$((MIN_GAP * 4))
          set_status chrome-fails
          say "Chrome does not stay open (closed $quick times right after opening)"
        fi
        if [ ! -x "$CHROME" ]; then
          set_status no-chrome
          say "Chrome not found at $CHROME"
        elif [ $((now - last_open)) -lt "$gap" ]; then
          : # opened moments ago; give it time
        elif ! reachable; then
          set_status wait-network
          say "waiting for the network ($URL)"
        else
          [ -n "$placed" ] && log "wall closed (Chrome quit or crashed): opening again"
          if [ "$checked" = 0 ] && [ "$last_open" -gt 0 ]; then quick=$((quick + 1)); else quick=0; fi
          log "opening the wall on the LED at $geom ($strategy)"
          start_wall "$geom" "$strategy"
          placed="$geom"
          last_open=$now
          checked=0
          misplaced=0
          bad=0
          [ "$quick" -ge 3 ] || set_status starting
          said="opening"
        fi
      elif [ "$checked" = 0 ]; then
        if [ $((now - last_open)) -ge "$CHECK_AFTER" ]; then
          checked=1
          seen="$(window_on_led "$geom" "$list")"
          if [ "$seen" = "off" ] && [ "$strategy" = "kiosk" ]; then
            log "Chrome's window is not on the LED: trying --start-fullscreen instead of --kiosk"
            strategy="fullscreen"
            printf '%s\n' "$strategy" >"$STRATEGY_FILE"
            stop_wall
            placed=""
            last_open=0
          elif [ "$seen" = "off" ]; then
            misplaced=1
            set_status misplaced
            say "Chrome's window is not on the LED with either way of opening"
          elif [ "$(page_state)" = "error" ]; then
            # In the right place, but on Chrome's error page: not "open" (handled below).
            bad=1
            set_status wait-network
            say "Chrome is showing an error page: waiting for the network"
          else
            set_status open
            say "open (window check: ${seen:-unknown})"
          fi
        fi
      elif [ "$(page_state)" = "error" ]; then
        # Chrome is on its own error page. Twice in a row, and only once the address answers
        # again: open the wall afresh.
        bad=$((bad + 1))
        if [ "$bad" -ge 2 ] && reachable; then
          log "Chrome is showing an error page: opening the wall again"
          stop_wall
          placed=""
          last_open=0
        else
          set_status wait-network
          say "Chrome is showing an error page: waiting for the network"
        fi
      elif [ "$misplaced" = 1 ]; then
        bad=0
        set_status misplaced
      else
        bad=0
        set_status open
        say "open"
      fi
    fi
    sleep "$POLL"
  done
}

# One box for the person at the Mac, and the same words in the Terminal window.
tell() {
  echo
  echo "  $1"
  echo
  # "activate" brings the box to the front; inside try, so a Mac that refuses it still shows it.
  osascript -e 'try' -e 'activate' -e 'end try' \
    -e "display dialog \"$1\" buttons {\"확인\"} default button 1 with title \"미디어월\" giving up after 600" >/dev/null 2>&1
}
message_for() {
  case "$1" in
    open) echo "큰 화면에 미디어월을 띄웠습니다. 이제 아무것도 누르지 않으셔도 됩니다." ;;
    misplaced) echo "큰 화면을 봐 주세요. 사진 벽이 나와 있으면 그대로 두시면 됩니다. 나와 있지 않으면 매뉴얼의 「예비」 순서대로 해 주시고, 담당자에게 알려 주세요." ;;
    wait-screen) echo "큰 화면을 찾지 못했습니다. 큰 화면 전원을 켜 주세요. 켜지면 저절로 나옵니다." ;;
    mirrored) echo "큰 화면 설정이 「확장된 디스플레이」가 아닙니다. 매뉴얼의 「큰 화면 설정 되돌리기」를 해 주세요. 되돌리면 저절로 나옵니다." ;;
    wait-network) echo "인터넷에 연결되지 않았습니다. 와이파이를 확인해 주세요. 연결되면 저절로 나옵니다." ;;
    no-chrome) echo "Google Chrome 이 없습니다. 담당자에게 연락해 주세요." ;;
    chrome-fails) echo "Chrome 이 켜지자마자 꺼지고 있습니다. 담당자에게 연락해 주세요." ;;
    not-loaded) echo "이 컴퓨터가 미디어월 자동 실행을 막고 있습니다. 담당자에게 연락해 주세요. (시스템 설정 → 일반 → 로그인 항목 → 백그라운드에서 허용)" ;;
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
      wait-screen | mirrored | wait-network | no-chrome | chrome-fails) [ "$i" -ge $((WAIT_TRIES / 3)) ] && break ;;
    esac
  done
  echo "$s"
}
keeper_loaded() {
  launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1
}
# Make sure launchd has the keeper and it is running. Right after a stop launchd may still be
# letting the old one go and refuse for a moment, so this asks again for a few seconds.
# Fails only when the Mac will not load it at all (switched off in 로그인 항목).
wake_keeper() {
  local uid i
  uid="$(id -u)"
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if keeper_loaded; then
      launchctl kickstart "gui/$uid/$LABEL" 2>/dev/null
      return 0
    fi
    launchctl bootstrap "gui/$uid" "$PLIST" 2>/dev/null
    keeper_loaded && return 0
    sleep "$WAIT_STEP"
  done
  return 1
}

do_start() {
  if [ ! -f "$PLIST" ]; then
    tell "미디어월이 이 컴퓨터에 설치되어 있지 않습니다. 담당자에게 연락해 주세요."
    return 1
  fi
  if [ "$(get_status)" = "open" ] && wall_running; then
    tell "미디어월이 이미 큰 화면에 켜져 있습니다."
    return 0
  fi
  echo "미디어월을 켜는 중입니다. 잠시만 기다려 주세요..."
  # What is read below must be what the keeper says now, not what an earlier run left.
  rm -f "$STATUS"
  if ! wake_keeper; then
    tell "$(message_for not-loaded)"
    return 1
  fi
  tell "$(message_for "$(watch_keeper)")"
}

do_stop() {
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  stop_wall
  rm -f "$STATUS"
  tell "미디어월을 껐습니다. 다시 켜려면 「미디어월 시작」을 두 번 누르세요."
}

do_status() {
  echo "screen name wanted : $SCREEN_NAME"
  echo "address            : $URL"
  echo "status             : $(get_status)"
  echo "way of opening     : $(cat "$STRATEGY_FILE" 2>/dev/null || echo kiosk)"
  echo "screens (x,y,width,height  name):"
  list_screens | sed 's/^/  /'
  echo
  echo "LED picked         : $(pick_screen "$(list_screens)")"
  echo "last log lines:"
  tail -n 25 "$LOG" 2>/dev/null | sed 's/^/  /'
}

xml() {
  sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

do_install() {
  local self list count n choice
  self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  mkdir -p "$APP_DIR" "$(dirname "$PLIST")" "$(dirname "$LOG")" "$DESKTOP"

  # Which screen is the LED. Its name is looked for; when it is not there, the person installing
  # picks it from the list (its name is then what the keeper looks for).
  list="$(list_screens)"
  echo "이 컴퓨터의 화면:"
  printf '%s\n' "$list" | awk -F'\t' '{ printf "  %d) %s  (%s)\n", NR, $2, $1 }'
  if ! valid_geom "$(pick_screen "$list")"; then
    count="$(printf '%s\n' "$list" | grep -c .)"
    if [ "$count" -ge 2 ] && [ -t 0 ]; then
      echo "이름에 '$SCREEN_NAME' 이 들어간 화면이 없습니다."
      printf "큰 화면(LED)의 번호를 치고 엔터를 누르세요 (모르면 그냥 엔터): "
      read -r choice
      if [[ "$choice" =~ ^[0-9]+$ ]] && [ "$choice" -ge 2 ] && [ "$choice" -le "$count" ]; then
        n="$(printf '%s\n' "$list" | sed -n "${choice}p" | cut -f2)"
        [ -n "$n" ] && SCREEN_NAME="$n"
      fi
    else
      echo "큰 화면('$SCREEN_NAME')이 지금은 보이지 않습니다. 켜지거나 「확장된 디스플레이」가 되면 저절로 띄웁니다."
    fi
  fi
  echo "큰 화면으로 쓸 이름: $SCREEN_NAME"

  {
    printf 'WALL_URL=%q\n' "$URL"
    printf 'WALL_SCREEN=%q\n' "$SCREEN_NAME"
  } >"$CONFIG"
  if [ "$self" != "$INSTALLED" ]; then cp "$self" "$INSTALLED"; fi
  chmod +x "$INSTALLED"
  rm -f "$APP_DIR/wall-agent.sh" "$STATUS"

  cat >"$PLIST" <<PLIST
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

  # Desktop icons: thin wrappers, so a later install replaces what they run.
  printf '#!/bin/bash\n# 미디어월을 켠다. 한 번 누르면 끝.\nexec /bin/bash %q start\n' "$INSTALLED" \
    >"$DESKTOP/미디어월 시작.command"
  printf '#!/bin/bash\n# 미디어월을 끈다.\nexec /bin/bash %q stop\n' "$INSTALLED" \
    >"$DESKTOP/미디어월 끄기.command"
  chmod +x "$DESKTOP/미디어월 시작.command" "$DESKTOP/미디어월 끄기.command"

  # No screen saver over the wall (the keeper's caffeinate keeps the displays awake; a screen
  # saver would still cover them). The user's own setting, reversible in 시스템 설정 → 잠금 화면.
  defaults -currentHost write com.apple.screensaver idleTime -int 0 2>/dev/null
  # "디스플레이마다 별도의 Spaces 사용" off makes a full-screen window black out the other screens.
  if [ "$(defaults read com.apple.spaces spans-displays 2>/dev/null)" = "1" ]; then
    echo "주의: 시스템 설정 → 데스크탑 및 Dock → 「디스플레이마다 별도의 Spaces 사용」이 꺼져 있습니다. 켜고 로그아웃했다가 다시 로그인해 주세요."
  fi

  # (Re)start the keeper and say how it went.
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  stop_wall
  echo "설치했습니다. 미디어월을 켜는 중입니다. 잠시만 기다려 주세요..."
  if wake_keeper; then
    tell "$(message_for "$(watch_keeper)")"
  else
    tell "$(message_for not-loaded)"
  fi
  echo "기록: $LOG"
}

case "${1:-install}" in
  run) run_keeper ;;
  start) do_start ;;
  stop) do_stop ;;
  status) do_status ;;
  install) do_install ;;
  *)
    echo "usage: $0 [install|run|start|stop|status]"
    exit 2
    ;;
esac
