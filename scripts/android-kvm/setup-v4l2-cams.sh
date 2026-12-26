#!/usr/bin/env bash
set -euo pipefail

# Provision dedicated Cadre virtual cameras without touching /dev/video10 (OBS Virtual Cam).
REAR_DEV="${CADRE_KVM_REAR_DEV:-/dev/video20}"
FRONT_DEV="${CADRE_KVM_FRONT_DEV:-/dev/video21}"

if ! command -v v4l2loopback-ctl >/dev/null 2>&1; then
  echo "v4l2loopback-ctl not found. Install v4l2loopback-utils first." >&2
  exit 1
fi

ensure_cam() {
  local dev="$1"
  local label="$2"
  if [[ ! -e "$dev" ]]; then
    sudo v4l2loopback-ctl add -x 1 -n "$label" "$dev" >/dev/null
  fi
  sudo chgrp video "$dev"
  sudo chmod 660 "$dev"
}

ensure_cam "$REAR_DEV" "Cadre Rear Cam"
ensure_cam "$FRONT_DEV" "Cadre Front Cam"

echo "Virtual cameras ready:"
v4l2-ctl --list-devices | grep -A1 -E "Cadre (Rear|Front) Cam|OBS Virtual Cam" || true
