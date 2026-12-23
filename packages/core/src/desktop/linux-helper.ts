/**
 * The Linux helper, kept as a string so it ships with the package without a
 * build-time asset copy. It is plain bash over X11 tools (wmctrl, xdotool,
 * ffmpeg): no third party code and no admin rights.
 *
 * X11 is the supported session. On Wayland every command except session and
 * capture refuses with exit 3 and a JSON error; Wayland capture is unqualified
 * (grim when installed, otherwise XWayland's x11grab, which only sees X11
 * clients). There is no portal-backed input path yet.
 */
export const LINUX_HELPER = String.raw`
#!/usr/bin/env bash
# Journey Linux desktop helper: one command per call, JSON on stdout.

session_type() {
  case "$(printenv XDG_SESSION_TYPE 2>/dev/null)" in
    wayland|Wayland) printf 'wayland' ;;
    *) printf 'x11' ;;
  esac
}

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/\r/\\r/g' -e 's/\t/\\t/g' | tr '\n' ' '
}

button_number() {
  case "$1" in
    right|3) printf '3' ;;
    middle|2) printf '2' ;;
    *) printf '1' ;;
  esac
}

# Journey chords use Ctrl+Shift+S; xdotool wants ctrl+shift+s.
translate_chord() {
  old_ifs=$IFS
  IFS='+'
  set -- $1
  IFS=$old_ifs
  out=''
  last=$#
  index=0
  for part in "$@"; do
    index=$((index + 1))
    case "$part" in
      Ctrl) mapped=ctrl ;;
      Alt) mapped=alt ;;
      Shift) mapped=shift ;;
      Win) mapped=super ;;
      Enter) mapped=Return ;;
      Escape) mapped=Escape ;;
      Tab) mapped=Tab ;;
      Backspace) mapped=BackSpace ;;
      Delete) mapped=Delete ;;
      Space) mapped=space ;;
      Home) mapped=Home ;;
      End) mapped=End ;;
      PageUp) mapped=Prior ;;
      PageDown) mapped=Next ;;
      ArrowUp) mapped=Up ;;
      ArrowDown) mapped=Down ;;
      ArrowLeft) mapped=Left ;;
      ArrowRight) mapped=Right ;;
      *) mapped=$part ;;
    esac
    # A modified letter is a keysym, so Shift+S must be sent as shift+s.
    if [ "$index" -eq "$last" ] && [ "$last" -gt 1 ]; then
      case "$mapped" in
        [A-Z]) mapped=$(printf '%s' "$mapped" | tr 'A-Z' 'a-z') ;;
      esac
    fi
    if [ -z "$out" ]; then out=$mapped; else out=$out+$mapped; fi
  done
  printf '%s' "$out"
}

scroll_steps() {
  delta=$1
  if [ "$delta" -lt 0 ]; then delta=$((-delta)); fi
  steps=$((delta / 120))
  if [ "$steps" -lt 1 ]; then steps=1; fi
  if [ "$steps" -gt 10 ]; then steps=10; fi
  printf '%s' "$steps"
}

emit_window() {
  id=$1
  pid=$2
  title=$3
  active=$4
  app=''
  if [ -n "$pid" ] && [ "$pid" != "0" ]; then
    app=$(ps -p "$pid" -o comm= 2>/dev/null)
  fi
  [ -n "$app" ] || app=unknown
  printf '{"id":"%s","app":"%s","title":"%s","active":%s}\n' "$id" "$(json_escape "$app")" "$(json_escape "$title")" "$active"
}

cmd=$1
shift

if [ "$cmd" != "session" ] && [ "$cmd" != "capture" ] && [ "$(session_type)" = "wayland" ]; then
  printf '{"error":"Wayland is not supported yet; see the documented limits"}\n'
  exit 3
fi

case "$cmd" in
  session)
    printf '{"session":"%s"}\n' "$(session_type)"
    ;;
  windows)
    active=$(xdotool getactivewindow 2>/dev/null)
    if command -v wmctrl >/dev/null 2>&1; then
      wmctrl -lp | while read -r id desktop pid host title; do
        [ -n "$id" ] || continue
        decimal=$((id))
        is_active=false
        if [ -n "$active" ] && [ "$active" -eq "$decimal" ] 2>/dev/null; then is_active=true; fi
        emit_window "$decimal" "$pid" "$title" "$is_active"
      done
    elif command -v xdotool >/dev/null 2>&1; then
      # The documented fallback is xdotool search --name . getwindowname %@;
      # looping per id also yields the pid and the active flag.
      for id in $(xdotool search --name . 2>/dev/null); do
        title=$(xdotool getwindowname "$id" 2>/dev/null)
        [ -n "$title" ] || continue
        pid=$(xdotool getwindowpid "$id" 2>/dev/null)
        is_active=false
        if [ -n "$active" ] && [ "$active" -eq "$id" ] 2>/dev/null; then is_active=true; fi
        emit_window "$id" "$pid" "$title" "$is_active"
      done
    fi
    ;;
  focus)
    if xdotool windowactivate "$1" >/dev/null 2>&1; then
      printf '{"focused":true}\n'
    else
      printf '{"focused":false}\n'
    fi
    ;;
  close)
    if xdotool windowclose "$1" >/dev/null 2>&1; then
      printf '{"closed":true}\n'
    else
      printf '{"closed":false}\n'
    fi
    ;;
  launch)
    if command -v setsid >/dev/null 2>&1; then
      setsid "$1" >/dev/null 2>&1 &
    else
      nohup "$1" >/dev/null 2>&1 &
    fi
    printf '{"launched":"%s"}\n' "$(json_escape "$1")"
    ;;
  move)
    xdotool mousemove "$1" "$2"
    printf '{"moved":{"x":%s,"y":%s}}\n' "$1" "$2"
    ;;
  click)
    x=$1
    y=$2
    button=$(button_number "$3")
    xdotool mousemove "$x" "$y" click "$button"
    printf '{"clicked":{"x":%s,"y":%s,"button":%s}}\n' "$x" "$y" "$button"
    ;;
  drag)
    x1=$1
    y1=$2
    x2=$3
    y2=$4
    button=$(button_number "$5")
    xdotool mousemove "$x1" "$y1" mousedown "$button" mousemove "$x2" "$y2" mouseup "$button"
    printf '{"dragged":true}\n'
    ;;
  scroll)
    x=$1
    y=$2
    dx=$3
    dy=$4
    xdotool mousemove "$x" "$y"
    if [ "$dy" -ne 0 ]; then
      if [ "$dy" -gt 0 ]; then button=4; else button=5; fi
      steps=$(scroll_steps "$dy")
      i=0
      while [ "$i" -lt "$steps" ]; do xdotool click "$button"; i=$((i + 1)); done
    fi
    if [ "$dx" -ne 0 ]; then
      if [ "$dx" -gt 0 ]; then button=7; else button=6; fi
      steps=$(scroll_steps "$dx")
      i=0
      while [ "$i" -lt "$steps" ]; do xdotool click "$button"; i=$((i + 1)); done
    fi
    printf '{"scrolled":{"x":%s,"y":%s}}\n' "$dx" "$dy"
    ;;
  type)
    xdotool type --clearmodifiers -- "$1"
    printf '{"typed":true}\n'
    ;;
  key)
    chord=$(translate_chord "$1")
    xdotool key --clearmodifiers "$chord"
    printf '{"key":"%s"}\n' "$(json_escape "$chord")"
    ;;
  capture)
    out=$1
    display=$(printenv DISPLAY)
    [ -n "$display" ] || display=':0'
    if [ "$(session_type)" = "wayland" ]; then
      # Wayland capture is unqualified: grim is only a best effort.
      if command -v grim >/dev/null 2>&1 && grim "$out"; then
        printf '{"captured":"%s","method":"grim"}\n' "$(json_escape "$out")"
        exit 0
      fi
      # Otherwise fall through to XWayland: only X11 clients are visible.
    fi
    if ffmpeg -hide_banner -loglevel error -f x11grab -i "$display" -frames:v 1 -update 1 "$out"; then
      printf '{"captured":"%s","method":"x11grab"}\n' "$(json_escape "$out")"
    else
      printf '{"error":"capture failed"}\n'
      exit 1
    fi
    ;;
  *)
    printf '{"error":"unknown command"}\n'
    exit 2
    ;;
esac
`;
