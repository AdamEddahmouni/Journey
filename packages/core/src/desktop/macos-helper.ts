/**
 * The macOS helper, kept as a string so it ships with the package without a
 * build-time asset copy. It is plain bash plus macOS built-ins: osascript
 * (AppleScript), open and screencapture. Pointer control has no macOS built-in,
 * so move/click/drag use the optional `cliclick` tool when it is on PATH and
 * print an error JSON object with exit code 2 when it is not.
 */
export const MACOS_HELPER = String.raw`
#!/bin/bash
# Journey macOS desktop helper.
#
# Built-ins only: osascript (AppleScript automation), open and screencapture.
# Permissions: Screen Recording is required for capture, Accessibility for
# keystrokes and window control (System Settings > Privacy & Security).
#
# Keys: type sends literal text with System Events keystroke. key sends a
# numeric key code with optional modifiers (command, shift, option, control),
# so chords follow the active keyboard layout; the adapter assumes a US layout
# and maps only the keys the protocol allows.
#
# Output is JSON on stdout, one object per line. windows prints one line per
# window; every other command prints exactly one line.
set -u

if [ "$#" -lt 1 ]; then
  printf '{"error":"missing command"}\n'
  exit 2
fi
cmd="$1"
shift

json_escape() {
  printf '%s' "$1" | tr -d '\r\n' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

fail() {
  printf '{"error":"%s"}\n' "$(json_escape "$1")"
  exit 2
}

is_int() {
  printf '%s' "$1" | grep -Eq '^-?[0-9]+$'
}

require_cliclick() {
  if ! command -v cliclick >/dev/null 2>&1; then
    fail "cliclick is required for pointer control"
  fi
}

case "$cmd" in
  windows)
    osascript - <<'APPLESCRIPT'
on jsonEscape(value)
  set textValue to value as text
  set savedDelimiters to AppleScript's text item delimiters
  set AppleScript's text item delimiters to linefeed
  set textParts to text items of textValue
  set AppleScript's text item delimiters to space
  set textValue to textParts as text
  set AppleScript's text item delimiters to tab
  set textParts to text items of textValue
  set AppleScript's text item delimiters to space
  set textValue to textParts as text
  set AppleScript's text item delimiters to "\\"
  set textParts to text items of textValue
  set AppleScript's text item delimiters to "\\\\"
  set textValue to textParts as text
  set AppleScript's text item delimiters to "\""
  set textParts to text items of textValue
  set AppleScript's text item delimiters to "\\\""
  set textValue to textParts as text
  set AppleScript's text item delimiters to savedDelimiters
  return textValue
end jsonEscape

set frontName to ""
tell application "System Events"
  try
    set frontName to name of first application process whose frontmost is true
  end try
  set outputLines to {}
  repeat with appProcess in (every application process whose background only is false)
    set processName to ""
    try
      set processName to name of appProcess
    end try
    if processName is not "" then
      set processWindows to {}
      try
        set processWindows to every window of appProcess
      end try
      repeat with appWindow in processWindows
        set windowTitle to ""
        try
          set windowTitle to name of appWindow
        end try
        set windowId to "null"
        try
          set windowId to (value of attribute "AXWindowNumber" of appWindow) as text
        end try
        set frontFlag to "false"
        if processName is frontName then set frontFlag to "true"
        set end of outputLines to "{\"app\":\"" & my jsonEscape(processName) & "\",\"title\":\"" & my jsonEscape(windowTitle) & "\",\"id\":" & windowId & ",\"frontmost\":" & frontFlag & "}"
      end repeat
    end if
  end repeat
end tell
set AppleScript's text item delimiters to linefeed
return outputLines as text
APPLESCRIPT
    ;;

  focus)
    if [ "$#" -lt 1 ]; then fail "focus needs an application name"; fi
    if osascript - "$1" <<'APPLESCRIPT' >/dev/null 2>&1
on run argv
  tell application (item 1 of argv) to activate
end run
APPLESCRIPT
    then
      printf '{"focused":true}\n'
    else
      printf '{"focused":false}\n'
    fi
    ;;

  launch)
    if [ "$#" -lt 1 ]; then fail "launch needs an application name"; fi
    if open -a "$1" >/dev/null 2>&1; then
      printf '{"launched":true}\n'
    else
      printf '{"launched":false}\n'
    fi
    ;;

  close)
    if [ "$#" -lt 1 ]; then fail "close needs an application name"; fi
    closeApp="$1"
    closeMatch=""
    if [ "$#" -ge 2 ]; then closeMatch="$2"; fi
    osascript - "$closeApp" "$closeMatch" <<'APPLESCRIPT'
on run argv
  set appName to item 1 of argv
  set matchText to item 2 of argv
  tell application "System Events"
    tell application process appName
      repeat with appWindow in windows
        set windowTitle to ""
        try
          set windowTitle to name of appWindow
        end try
        if matchText is "" or windowTitle contains matchText then
          set frontmost to true
          try
            perform action "AXRaise" of appWindow
          end try
          try
            click button 1 of appWindow
            return "{\"closed\":true}"
          end try
        end if
      end repeat
    end tell
  end tell
  return "{\"closed\":false}"
end run
APPLESCRIPT
    ;;

  type)
    if [ "$#" -lt 1 ]; then fail "type needs text"; fi
    if osascript - "$1" <<'APPLESCRIPT' >/dev/null 2>&1
on run argv
  tell application "System Events" to keystroke (item 1 of argv)
end run
APPLESCRIPT
    then
      printf '{"typed":true}\n'
    else
      printf '{"error":"keystroke failed: grant Accessibility permission"}\n'
    fi
    ;;

  key)
    if [ "$#" -lt 1 ]; then fail "key needs a key code"; fi
    keyCode="$1"
    keyMods=""
    if [ "$#" -ge 2 ]; then keyMods="$2"; fi
    if ! printf '%s' "$keyCode" | grep -Eq '^[0-9]+$'; then fail "invalid key code"; fi
    if osascript - "$keyCode" "$keyMods" <<'APPLESCRIPT' >/dev/null 2>&1
on run argv
  set theCode to item 1 of argv as integer
  set theMods to item 2 of argv
  set usingList to {}
  if theMods contains "command" then set end of usingList to command down
  if theMods contains "shift" then set end of usingList to shift down
  if theMods contains "option" then set end of usingList to option down
  if theMods contains "control" then set end of usingList to control down
  tell application "System Events" to key code (theCode) using usingList
end run
APPLESCRIPT
    then
      printf '{"pressed":{"code":%s}}\n' "$keyCode"
    else
      printf '{"error":"key code %s failed: grant Accessibility permission"}\n' "$keyCode"
    fi
    ;;

  capture)
    if [ "$#" -lt 1 ]; then fail "capture needs an output path"; fi
    if screencapture -x "$1" >/dev/null 2>&1; then
      printf '{"captured":true}\n'
    else
      printf '{"error":"screencapture failed: grant Screen Recording permission"}\n'
    fi
    ;;

  move)
    require_cliclick
    if [ "$#" -lt 2 ]; then fail "move needs x and y"; fi
    is_int "$1" || fail "invalid x"
    is_int "$2" || fail "invalid y"
    if cliclick "m:$1,$2" >/dev/null 2>&1; then
      printf '{"moved":{"x":%s,"y":%s}}\n' "$1" "$2"
    else
      printf '{"error":"cliclick could not move the pointer"}\n'
    fi
    ;;

  click)
    require_cliclick
    if [ "$#" -lt 2 ]; then fail "click needs x and y"; fi
    is_int "$1" || fail "invalid x"
    is_int "$2" || fail "invalid y"
    clickButton="left"
    if [ "$#" -ge 3 ]; then clickButton="$3"; fi
    case "$clickButton" in
      left) clickSpec="c:$1,$2" ;;
      right) clickSpec="rc:$1,$2" ;;
      middle) clickSpec="mc:$1,$2" ;;
      *) fail "unknown button $clickButton" ;;
    esac
    if cliclick "$clickSpec" >/dev/null 2>&1; then
      printf '{"clicked":{"x":%s,"y":%s,"button":"%s"}}\n' "$1" "$2" "$clickButton"
    else
      printf '{"error":"cliclick could not click"}\n'
    fi
    ;;

  drag)
    require_cliclick
    if [ "$#" -lt 4 ]; then fail "drag needs from x,y and to x,y"; fi
    for value in "$1" "$2" "$3" "$4"; do
      is_int "$value" || fail "invalid coordinate"
    done
    if cliclick "dd:$1,$2" "du:$3,$4" >/dev/null 2>&1; then
      printf '{"dragged":{"from":{"x":%s,"y":%s},"to":{"x":%s,"y":%s}}}\n' "$1" "$2" "$3" "$4"
    else
      printf '{"error":"cliclick could not drag"}\n'
    fi
    ;;

  scroll)
    fail "scrolling is not supported on macOS"
    ;;

  *)
    fail "unknown command $cmd"
    ;;
esac
`;
