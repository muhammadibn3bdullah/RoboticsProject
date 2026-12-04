#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
BOOTSTRAP="$ROOT/scripts/install-unix.sh"
if [[ ! -f "$BOOTSTRAP" || ! -f "$ROOT/package.json" || ! -f "$ROOT/index.html" ]]; then
  command -v curl >/dev/null 2>&1 || { echo "curl is required to download the installer." >&2; exit 1; }
  BOOTSTRAP="$(mktemp)"
  trap 'rm -f "$BOOTSTRAP"' EXIT
  curl --fail --location --silent --show-error https://raw.githubusercontent.com/muhammadibn3bdullah/RoboticsProject/main/scripts/install-unix.sh -o "$BOOTSTRAP"
fi
bash "$BOOTSTRAP" --platform linux "$@"
exit $?
