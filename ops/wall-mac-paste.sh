#!/bin/bash
# STUDIO SHALOM - print the text to paste into Terminal on the venue Mac: it rebuilds
# wall-mac.command from base64 (letters, digits, + / = only, so nothing in it is touched by the
# shell or by zsh's history expansion) and runs it. tests/unit/wall-mac.test.ts decodes this
# output and compares it with the script byte for byte.
#   bash ops/wall-mac-paste.sh > paste.txt
DIR="$(cd "$(dirname "$0")" && pwd)"
echo "base64 --decode > /tmp/wall-mac.command <<'B64'"
base64 <"$DIR/wall-mac.command" | tr -d '\n' | fold -w 76
echo
echo "B64"
echo "bash /tmp/wall-mac.command"
