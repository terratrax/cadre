#!/usr/bin/env bash
set -euo pipefail

# Boot or stop the local KVM Android Emulator (cadre_pixel_api35) with Cadre's dual v4l2loopback cameras.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
AVD_NAME="${CADRE_KVM_AVD:-cadre_pixel_api35}"
ADB_PORT="${CADRE_KVM_PORT:-5554}"
SERIAL="emulator-${ADB_PORT}"
PID_FILE="/tmp/cadre-kvm-emulator.pid"
LOG_FILE="/tmp/cadre-kvm-emulator.log"
REAR_DEV="${CADRE_KVM_REAR_DEV:-/dev/video20}"
FRONT_DEV="${CADRE_KVM_FRONT_DEV:-/dev/video21}"
EMULATOR_BIN="$ANDROID_HOME/emulator/emulator"
ADB_BIN="$ANDROID_HOME/platform-tools/adb"

resolve_webcam_label() {
  local webcam_list="$1"
  local dev_path="$2"
  local friendly_name="$3"
  local match
  match="$(printf '%s\n' "$webcam_list" | grep -F "'$dev_path'" | sed -n "s/.*as '\(webcam[0-9]\+\)'.*/\1/p" | head -n 1 || true)"
  if [[ -z "$match" ]]; then
    match="$(printf '%s\n' "$webcam_list" | grep -F "'$friendly_name'" | sed -n "s/.*as '\(webcam[0-9]\+\)'.*/\1/p" | head -n 1 || true)"
  fi
  printf '%s' "$match"
}

boot_and_wait() {
  local gpu_mode="$1"
  local rear_cam="$2"
  local front_cam="$3"

  echo "Starting AVD $AVD_NAME on $SERIAL (gpu=$gpu_mode, back=$rear_cam, front=$front_cam)..."
  nohup "$EMULATOR_BIN" -avd "$AVD_NAME" \
    -port "$ADB_PORT" \
    -no-window \
    -no-audio \
    -no-boot-anim \
    -no-snapshot \
    -gpu "$gpu_mode" \
    -camera-back "$rear_cam" \
    -camera-front "$front_cam" \
    >"$LOG_FILE" 2>&1 < /dev/null &
  local emu_pid=$!
  echo "$emu_pid" > "$PID_FILE"

  local waited=0
  local max_wait=180
  while (( waited < max_wait )); do
    if ! kill -0 "$emu_pid" 2>/dev/null; then
      echo "Emulator process $emu_pid exited early (gpu=$gpu_mode)." >&2
      tail -n 25 "$LOG_FILE" >&2 || true
      return 1
    fi
    if grep -qE "Could not start renderer|Failed to get EGL display" "$LOG_FILE" 2>/dev/null; then
      echo "Emulator renderer failed early (gpu=$gpu_mode)." >&2
      tail -n 15 "$LOG_FILE" >&2 || true
      return 1
    fi
    local boot_done
    boot_done="$("$ADB_BIN" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r' || true)"
    if [[ "$boot_done" == "1" ]]; then
      echo "Android booted in ${waited}s (gpu=$gpu_mode)."
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done

  echo "Timed out waiting for Android boot after ${max_wait}s." >&2
  return 1
}

stop_emulator() {
  "$ADB_BIN" -s "$SERIAL" emu kill >/dev/null 2>&1 || true
  if [[ -f "$PID_FILE" ]]; then
    local pid
    pid="$(cat "$PID_FILE" || true)"
    if [[ -n "$pid" ]]; then
      for _ in $(seq 1 30); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.2
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
        sleep 0.5
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$PID_FILE"
  fi
  pkill -f "[q]emu-system.*${AVD_NAME}" >/dev/null 2>&1 || true
  rm -f "$HOME/.android/avd/${AVD_NAME}.avd/"*.lock
  "$SCRIPT_DIR/feed-v4l2.sh" stop
  echo "Stopped emulator $SERIAL and virtual camera feeds."
}

cmd="${1:-start}"
case "$cmd" in
  start)
    if [[ ! -x "$EMULATOR_BIN" || ! -x "$ADB_BIN" ]]; then
      echo "Android SDK tools missing under $ANDROID_HOME" >&2
      exit 1
    fi

    # Stop any stale instance first and ensure adb server is freshly initialized with ~/.android/adbkey
    stop_emulator >/dev/null 2>&1 || true
    "$ADB_BIN" kill-server >/dev/null 2>&1 || true
    "$ADB_BIN" start-server >/dev/null

    rear_clip="${2:-$REPO_ROOT/tests/e2e/fixtures/videos/05-serene-chin-tilt.mp4}"
    front_clip="${3:-$REPO_ROOT/tests/e2e/fixtures/videos/02-warm-smile.mp4}"
    camera_mode="${CADRE_KVM_CAMERA_MODE:-videofile}"

    if [[ "$camera_mode" == "videofile" ]]; then
      if [[ ! -f "$rear_clip" || ! -f "$front_clip" ]]; then
        echo "Missing clip(s): rear=$rear_clip front=$front_clip" >&2
        exit 1
      fi
      prepare_videofile() {
        local src="$1"
        local out="$2"
        local dims w h
        dims="$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0:s=x "$src" 2>/dev/null || true)"
        w="${dims%x*}"
        h="${dims#*x}"
        if [[ -n "$w" && -n "$h" && "$w" -lt "$h" ]]; then
          # QEMU videofile camera reads the left 3:4 window (x=0..540) of a 960x720 buffer;
          # left-anchoring portrait clips at (0,0) preserves 100% of the subject uncropped.
          ffmpeg -y -hide_banner -loglevel error -i "$src" \
            -vf "scale=540:720:force_original_aspect_ratio=decrease,pad=960:720:0:0:black,format=yuv420p" \
            -c:v libx264 -preset veryfast -crf 18 -an "$out"
          printf '%s' "$out"
        else
          printf '%s' "$src"
        fi
      }
      rear_prepared="$(prepare_videofile "$rear_clip" "/tmp/cadre-kvm-rear.mp4")"
      front_prepared="$(prepare_videofile "$front_clip" "/tmp/cadre-kvm-front.mp4")"
      rear_arg="videofile:$rear_prepared"
      front_arg="videofile:$front_prepared"
      echo "Resolved camera bindings (videofile): back=$rear_prepared, front=$front_prepared"
    else
      "$SCRIPT_DIR/feed-v4l2.sh" start "$rear_clip" "$front_clip"
      webcam_list="$("$EMULATOR_BIN" -avd "$AVD_NAME" -webcam-list)"
      echo "$webcam_list"
      rear_arg="$(resolve_webcam_label "$webcam_list" "$REAR_DEV" "Cadre Rear Cam")"
      front_arg="$(resolve_webcam_label "$webcam_list" "$FRONT_DEV" "Cadre Front Cam")"
      if [[ -z "$rear_arg" || -z "$front_arg" ]]; then
        echo "Failed to resolve Cadre virtual webcams from -webcam-list (rear=$rear_arg, front=$front_arg)" >&2
        "$SCRIPT_DIR/feed-v4l2.sh" stop
        exit 1
      fi
      echo "Resolved camera bindings (webcam): back=$rear_arg ($REAR_DEV), front=$front_arg ($FRONT_DEV)"
    fi

    default_gpu="swiftshader_indirect"
    if [[ -n "${DISPLAY:-}" ]]; then
      default_gpu="host"
    fi
    gpu_pref="${CADRE_KVM_GPU:-$default_gpu}"
    if ! boot_and_wait "$gpu_pref" "$rear_arg" "$front_arg"; then
      if [[ "$gpu_pref" != "swiftshader_indirect" ]]; then
        echo "Falling back to -gpu swiftshader_indirect..."
        if [[ -f "$PID_FILE" ]]; then
          kill "$(cat "$PID_FILE")" >/dev/null 2>&1 || true
        fi
        pkill -f "[q]emu-system.*${AVD_NAME}" >/dev/null 2>&1 || true
        rm -f "$HOME/.android/avd/${AVD_NAME}.avd/"*.lock
        sleep 1
        boot_and_wait "swiftshader_indirect" "$rear_arg" "$front_arg"
      else
        "$SCRIPT_DIR/feed-v4l2.sh" stop
        exit 1
      fi
    fi

    "$ADB_BIN" -s "$SERIAL" wait-for-device
    "$ADB_BIN" -s "$SERIAL" shell settings put global window_animation_scale 0 >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" shell settings put global transition_animation_scale 0 >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" shell settings put global animator_duration_scale 0 >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" shell svc power stayon true >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" shell wm dismiss-keyguard >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" shell input keyevent KEYCODE_WAKEUP >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" shell input keyevent 82 >/dev/null 2>&1 || true
    "$ADB_BIN" -s "$SERIAL" reverse tcp:5173 tcp:5173
    "$ADB_BIN" -s "$SERIAL" shell pm grant com.android.chrome android.permission.CAMERA >/dev/null 2>&1 || true
    if "$ADB_BIN" -s "$SERIAL" shell pm path com.microsoft.emmx >/dev/null 2>&1; then
      "$ADB_BIN" -s "$SERIAL" shell pm grant com.microsoft.emmx android.permission.CAMERA >/dev/null 2>&1 || true
    fi

    echo "Installed browser packages:"
    "$ADB_BIN" -s "$SERIAL" shell pm list packages | grep -E 'chrome|emmx' || true
    echo "ADB reverse tunnels:"
    "$ADB_BIN" -s "$SERIAL" reverse --list || true
    ;;
  stop)
    stop_emulator
    ;;
  status)
    "$ADB_BIN" devices -l
    "$ADB_BIN" -s "$SERIAL" shell getprop sys.boot_completed 2>/dev/null || true
    ;;
  *)
    echo "Usage: $0 {start [rear.mp4] [front.mp4]|stop|status}" >&2
    exit 1
    ;;
esac
