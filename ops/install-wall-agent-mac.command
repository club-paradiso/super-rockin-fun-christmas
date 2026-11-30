#!/bin/bash
# STUDIO SHALOM - install the media wall keeper on the venue Mac (macOS). Double-click once.
#
# After this the wall looks after itself: it starts at login, waits for the network and for the
# LED, opens on the LED (a screen whose name contains WALL_SCREEN below) in full screen, and opens
# again whenever the LED comes back, changes size, or Chrome closes. See wall-agent-mac.sh.
# Two desktop icons are made for staff: 「미디어월 시작」 and 「미디어월 끄기」.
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

cat >"$HOME/Desktop/미디어월 시작.command" <<ICON
#!/bin/bash
# 미디어월을 켠다 (꺼 둔 뒤 다시 켤 때만 필요하다. 아이맥에 로그인하면 저절로 켜진다).
launchctl bootstrap gui/$UIDN "$PLIST" 2>/dev/null || launchctl kickstart gui/$UIDN/$LABEL
osascript -e 'display dialog "미디어월을 켭니다. 큰 화면이 켜져 있으면 잠시 뒤 사진 벽이 나옵니다." buttons {"확인"} default button 1 with title "미디어월"' >/dev/null 2>&1
ICON
cat >"$HOME/Desktop/미디어월 끄기.command" <<ICON
#!/bin/bash
# 미디어월을 끈다. 아이맥에 다시 로그인하면 저절로 켜진다.
launchctl bootout gui/$UIDN/$LABEL 2>/dev/null
pkill -f -- "--user-data-dir=\$HOME/wall-chrome" 2>/dev/null
osascript -e 'display dialog "미디어월을 껐습니다. 다시 켜려면 「미디어월 시작」을 두 번 누르세요." buttons {"확인"} default button 1 with title "미디어월"' >/dev/null 2>&1
ICON
chmod +x "$HOME/Desktop/미디어월 시작.command" "$HOME/Desktop/미디어월 끄기.command"

# (Re)start the keeper now.
launchctl bootout "gui/$UIDN/$LABEL" 2>/dev/null
launchctl bootstrap "gui/$UIDN" "$PLIST"
echo "설치했습니다. 큰 화면이 켜져 있으면 잠시 뒤 사진 벽이 나옵니다."
echo "기록: ~/Library/Logs/studio-shalom-wall.log"
