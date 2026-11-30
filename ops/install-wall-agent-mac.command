#!/bin/bash
# STUDIO SHALOM - install the media wall keeper on the venue Mac (macOS). Double-click once.
#
# After this the wall looks after itself: it starts at login, waits for the network and for the
# LED, opens on the LED (a screen whose name contains WALL_SCREEN below) in full screen, and opens
# again whenever the LED comes back, changes size, or Chrome closes. See wall-agent-mac.sh.
# Two desktop icons are made for staff: 「미디어월 시작」 (one press: wakes the keeper, waits for the
# wall and says in one box whether it is up or what is missing) and 「미디어월 끄기」.
# The LED must be an extended display (화면 미러링 → 변경 → 확장된 디스플레이), not mirrored.
DIR="$(cd "$(dirname "$0")" && pwd)"
WALL_URL="${WALL_URL:-https://studio-shalom.vercel.app/wall?photos=4}"
WALL_SCREEN="${WALL_SCREEN:-X16E}"
LABEL="kr.studioshalom.wall"
HOME_DIR="$HOME/Library/Application Support/studio-shalom"
AGENT="$HOME_DIR/wall-agent.sh"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
UIDN="$(id -u)"

mkdir -p "$HOME_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$DIR/wall-agent-mac.sh" "$AGENT"
chmod +x "$AGENT"

xml() { sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$(printf '%s' "$AGENT" | xml)</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>WALL_URL</key><string>$(printf '%s' "$WALL_URL" | xml)</string>
    <key>WALL_SCREEN</key><string>$(printf '%s' "$WALL_SCREEN" | xml)</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardErrorPath</key><string>$(printf '%s' "$HOME/Library/Logs/studio-shalom-wall.err.log" | xml)</string>
</dict>
</plist>
PLIST

cat >"$HOME/Desktop/미디어월 시작.command" <<'ICON'
#!/bin/bash
# 미디어월 시작: 한 번 누르면 끝. 감시 프로그램을 깨우고, 큰 화면에 뜰 때까지 지켜본 뒤
# 결과를 창 하나로 알려 준다. (아이맥에 로그인하면 누르지 않아도 저절로 켜진다.)
LABEL="kr.studioshalom.wall"
UIDN="$(id -u)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
STATUS="$HOME/Library/Application Support/studio-shalom/status"
box() {
  osascript -e "display dialog \"$1\" buttons {\"확인\"} default button 1 with title \"미디어월\" giving up after 600" >/dev/null 2>&1
}
if [ "$(cat "$STATUS" 2>/dev/null)" = "open" ] && pgrep -f -- "--user-data-dir=$HOME/wall-chrome" >/dev/null; then
  box "미디어월이 이미 큰 화면에 켜져 있습니다."
  exit 0
fi
rm -f "$STATUS"
launchctl bootstrap "gui/$UIDN" "$PLIST" 2>/dev/null || launchctl kickstart -k "gui/$UIDN/$LABEL"
echo "미디어월을 켜는 중입니다. 잠시만 기다려 주세요..."
for _ in $(seq 1 45); do
  sleep 2
  [ "$(cat "$STATUS" 2>/dev/null)" = "open" ] && break
done
case "$(cat "$STATUS" 2>/dev/null)" in
  open) box "큰 화면에 미디어월을 띄웠습니다. 이제 아무것도 누르지 않으셔도 됩니다." ;;
  wait-screen) box "큰 화면을 찾지 못했습니다. 큰 화면 전원을 켜 주세요. 켜지면 저절로 나옵니다." ;;
  mirrored) box "큰 화면 설정이 「확장된 디스플레이」가 아닙니다. 담당자에게 연락해 주세요. (화면 미러링 → X16E HDMI 변경 → 확장된 디스플레이)" ;;
  wait-network) box "인터넷에 연결되지 않았습니다. 와이파이를 확인해 주세요. 연결되면 저절로 나옵니다." ;;
  no-chrome) box "Google Chrome 이 없습니다. 담당자에게 연락해 주세요." ;;
  *) box "아직 켜지는 중입니다. 1분 뒤 큰 화면을 봐 주세요. 그래도 안 나오면 담당자에게 연락해 주세요." ;;
esac
ICON
cat >"$HOME/Desktop/미디어월 끄기.command" <<ICON
#!/bin/bash
# 미디어월을 끈다. 아이맥에 다시 로그인하면 저절로 켜진다.
launchctl bootout gui/$UIDN/$LABEL 2>/dev/null
pkill -f -- "--user-data-dir=\$HOME/wall-chrome" 2>/dev/null
osascript -e 'display dialog "미디어월을 껐습니다. 다시 켜려면 「미디어월 시작」을 두 번 누르세요." buttons {"확인"} default button 1 with title "미디어월"' >/dev/null 2>&1
ICON
chmod +x "$HOME/Desktop/미디어월 시작.command" "$HOME/Desktop/미디어월 끄기.command"

# No screen saver on this Mac (caffeinate keeps the displays awake; a screen saver would still
# cover the wall). The user's own setting, reversible in 시스템 설정 → 잠금 화면.
defaults -currentHost write com.apple.screensaver idleTime -int 0 2>/dev/null

# (Re)start the keeper now.
launchctl bootout "gui/$UIDN/$LABEL" 2>/dev/null
launchctl bootstrap "gui/$UIDN" "$PLIST"
echo "설치했습니다. 큰 화면이 켜져 있으면 잠시 뒤 사진 벽이 나옵니다."
echo "기록: ~/Library/Logs/studio-shalom-wall.log"
