#!/bin/sh
# Checks the macOS layout fix with key presses in a new TextEdit document.
# Needs the ABC, Hebrew and Ukrainian-PC keyboard layouts, `npm run build:mac`, and Accessibility
# for the app this runs in. Do not use the keyboard or mouse for about 20 seconds.
# Turn off the layout fix in DeskKit first, so that only this run's helper fixes words.
set -u
cd "$(dirname "$0")/../.."

ABC=com.apple.keylayout.ABC
HEBREW=com.apple.keylayout.Hebrew
UKRAINIAN=com.apple.keylayout.Ukrainian-PC
TYPER="$(mktemp -d)/mac-type-keys"
TRACE="$(mktemp)"
failures=0

swiftc -O -o "$TYPER" tests/manual/mac-type-keys.swift || exit 2
if ! "$TYPER" trusted; then
  echo "Allow this app in System Settings → Privacy & Security → Accessibility, then run again."
  exit 2
fi
original_source="$("$TYPER" source)"

NOTE_DIR="$(mktemp -d)"
NOTE_NAME="deskkit-layout-fix-check.txt"
: >"$NOTE_DIR/$NOTE_NAME"
DOCUMENT="(first document whose name is \"$NOTE_NAME\")"

document_text() {
  osascript -e "tell application \"TextEdit\" to get text of $DOCUMENT"
}

finish() {
  kill "$helper" 2>/dev/null
  "$TYPER" select:"$original_source"
  osascript -e "tell application \"TextEdit\" to close $DOCUMENT saving no" >/dev/null 2>&1
  rm -rf "$NOTE_DIR"
}

# Runs typer steps only while TextEdit is in front, and stops the check otherwise.
type_in_textedit() {
  "$TYPER" front:com.apple.TextEdit "$@" || { echo "Stopped: TextEdit is not in front."; exit 1; }
}

# Expects the document text and the keyboard layout after a step.
expect() {
  text="$(document_text)"
  source="$("$TYPER" source)"
  if [ "$text" = "$1" ] && [ "$source" = "$2" ]; then
    echo "ok:   $3"
  else
    echo "FAIL: $3 (text \"$text\", layout $source)"
    failures=$((failures + 1))
  fi
}

open -a TextEdit "$NOTE_DIR/$NOTE_NAME"
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  "$TYPER" front:com.apple.TextEdit 2>/dev/null && break
  sleep 0.5
done
{ echo 'CONFIG {"automatic":true,"pauseFullscreen":true,"hotkey":"ctrl-shift-space","excludedLanguages":[],"pausedApps":[]}'; sleep 60; } |
  DESKKIT_LAYOUT_ACCEPT_POSTED=1 DESKKIT_LAYOUT_TRACE=1 scripts/mac-layout-fix >"$TRACE" &
helper=$!
trap finish EXIT
sleep 3 # The helper verifies the dictionaries first.

type_in_textedit select:$ABC type:"ghbdsn " wait:800
expect "привіт " $UKRAINIAN "Ukrainian typed on ABC is fixed and the layout switches"

type_in_textedit type:"hello " wait:800
expect "привіт hello " $ABC "English typed on Ukrainian is fixed and the layout switches back"

type_in_textedit type:"akuo " wait:800
expect "привіт hello שלום " $HEBREW "Hebrew typed on ABC is fixed"

type_in_textedit hotkey:ctrl-shift-space wait:800
expect "привіт hello akuo " $ABC "the hotkey undoes the last fix"

type_in_textedit type:"word " wait:800
expect "привіт hello akuo word " $ABC "a real word is left alone"

echo "--- helper output"
cat "$TRACE"
[ "$failures" -eq 0 ]
