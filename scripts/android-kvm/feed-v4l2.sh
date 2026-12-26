#!/usr/bin/env bash
set -euo pipefail

# Stream compressed .mp4 test fixtures to Cadre's dedicated v4l2loopback devices (/dev/video20 & /dev/video21).
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
DEFAULT_REAR_CLIP="$REPO_ROOT/tests/e2e/fixtures/videos/01-soft-editorial.mp4"
DEFAULT_FRONT_CLIP="$REPO_ROOT/tests/e2e/fixtures/videos/02-warm-smile.mp4"

REAR_DEV="${CADRE_KVM_REAR_DEV:-/dev/video20}"
FRONT_DEV="${CADRE_KVM_FRONT_DEV:-/dev/video21}"
REAR_PID_FILE="/tmp/cadre-kvm-v4l2-rear.pid"
FRONT_PID_FILE="/tmp/cadre-kvm-v4l2-front.pid"

WIDTH="${CADRE_KVM_CAM_WIDTH:-1280}"
HEIGHT="${CADRE_KVM_CAM_HEIGHT:-720}"
FPS="${CADRE_KVM_CAM_FPS:-24}"

stop_pid_file() {
  local pid_file="$1"
  if [[ -f "$pid_file" ]]; then
    local pid
    pid="$(cat "$pid_file" || true)"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      for _ in $(seq 1 20); do
        if ! kill -0 "$pid" 2>/dev/null; then
          break
        fi
        sleep 0.1
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
      fi
    fi
    rm -f "$pid_file"
  fi
}

start_stream() {
  local role="$1"
  local dev="$2"
  local clip="$3"
  local pid_file="$4"
  local log_file="/tmp/cadre-kvm-v4l2-${role}.log"

  if [[ ! -f "$clip" ]]; then
    echo "Missing clip for $role camera: $clip" >&2
    exit 1
  fi
  if [[ ! -e "$dev" ]]; then
    echo "Virtual device $dev missing; run setup-v4l2-cams.sh first." >&2
    exit 1
  fi

  stop_pid_file "$pid_file"

  # Pad portrait/square source clips cleanly into fixed landscape 16:9 V4L2 caps for Android Camera2 HAL stability.
  nohup ffmpeg -hide_banner -loglevel error \
    -re -stream_loop -1 -i "$clip" \
    -vf "scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,format=yuv420p" \
    -r "$FPS" -vcodec rawvideo -pix_fmt yuv420p -f v4l2 "$dev" \
    >"$log_file" 2>&1 < /dev/null &
  echo $! > "$pid_file"
}

cmd="${1:-}"
case "$cmd" in
  start)
    rear_clip="${2:-$DEFAULT_REAR_CLIP}"
    front_clip="${3:-$DEFAULT_FRONT_CLIP}"
    "$SCRIPT_DIR/setup-v4l2-cams.sh" >/dev/null
    start_stream "rear" "$REAR_DEV" "$rear_clip" "$REAR_PID_FILE"
    start_stream "front" "$FRONT_DEV" "$front_clip" "$FRONT_PID_FILE"
    sleep 1
    echo "Streaming rear -> $REAR_DEV ($rear_clip), front -> $FRONT_DEV ($front_clip)"
    ;;
  swap)
    role="${2:-}"
    clip="${3:-}"
    if [[ "$role" == "rear" ]]; then
      start_stream "rear" "$REAR_DEV" "$clip" "$REAR_PID_FILE"
    elif [[ "$role" == "front" ]]; then
      start_stream "front" "$FRONT_DEV" "$clip" "$FRONT_PID_FILE"
    else
      echo "Usage: $0 swap <rear|front> <clip.mp4>" >&2
      exit 1
    fi
    sleep 1
    echo "Swapped $role stream -> $clip"
    ;;
  stop)
    stop_pid_file "$REAR_PID_FILE"
    stop_pid_file "$FRONT_PID_FILE"
    echo "Stopped Cadre v4l2loopback streams."
    ;;
  *)
    echo "Usage: $0 {start [rear.mp4] [front.mp4]|swap <rear|front> <clip.mp4>|stop}" >&2
    exit 1
    ;;
esac
