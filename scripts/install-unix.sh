#!/usr/bin/env bash
set -Eeuo pipefail

MODE=""
DEST="$HOME/Pathfinder-RoboRoute"
FORCE=0
SKIP_TESTS=0
NO_OPEN=0
PLATFORM="auto"
SERVER_PID=""
TMP=""

usage() {
  echo "Usage: bash scripts/install-unix.sh [--mode path|full-iot] [--dest DIRECTORY] [--force] [--skip-tests] [--no-open]"
}

while (($#)); do
  case "$1" in
    --mode) [[ $# -ge 2 ]] || { usage; exit 2; }; MODE="$2"; shift 2 ;;
    --dest) [[ $# -ge 2 ]] || { usage; exit 2; }; DEST="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --skip-tests) SKIP_TESTS=1; shift ;;
    --no-open) NO_OPEN=1; shift ;;
    --platform) [[ $# -ge 2 ]] || { usage; exit 2; }; PLATFORM="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

case "$(uname -s)" in Linux*) DETECTED="linux" ;; Darwin*) DETECTED="macos" ;; *) echo "Linux and macOS only." >&2; exit 1 ;; esac
if [[ "$PLATFORM" != "auto" && "$PLATFORM" != "$DETECTED" ]]; then echo "Wrong platform installer." >&2; exit 1; fi

if [[ -z "$MODE" ]]; then
  if { : </dev/tty; } 2>/dev/null; then
    echo "Choose what to install:"
    echo "  1) Pathfinder only"
    echo "  2) Complete project + IoT"
    read -r -p "Enter 1 or 2 [1]: " answer </dev/tty || answer=""
    case "$answer" in 2) MODE="full-iot" ;; ""|1) MODE="path" ;; *) echo "Invalid selection." >&2; exit 2 ;; esac
  else
    echo "No terminal available for the install prompt; installing the Pathfinder-only edition."
    echo "Pass --mode full-iot to install the complete project with the IoT sources."
    MODE="path"
  fi
fi
case "$MODE" in path|full-iot) ;; *) echo "--mode must be path or full-iot." >&2; exit 2 ;; esac

install_linux_packages() {
  if command -v apt-get >/dev/null 2>&1; then
    if [[ "$(id -u)" -eq 0 ]]; then apt-get update && apt-get install -y "$@"; else sudo apt-get update && sudo apt-get install -y "$@"; fi
  elif command -v dnf >/dev/null 2>&1; then
    if [[ "$(id -u)" -eq 0 ]]; then dnf install -y "$@"; else sudo dnf install -y "$@"; fi
  elif command -v pacman >/dev/null 2>&1; then
    local mapped=()
    for package in "$@"; do if [[ "$package" == "python3" ]]; then mapped+=("python"); else mapped+=("$package"); fi; done
    if [[ "$(id -u)" -eq 0 ]]; then pacman -Sy --noconfirm "${mapped[@]}"; else sudo pacman -Sy --noconfirm "${mapped[@]}"; fi
  elif command -v zypper >/dev/null 2>&1; then
    if [[ "$(id -u)" -eq 0 ]]; then zypper --non-interactive install "$@"; else sudo zypper --non-interactive install "$@"; fi
  else
    echo "Install Python 3.10+, curl and ca-certificates manually." >&2
    exit 1
  fi
}

if [[ "$DETECTED" == "linux" ]]; then
  if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import sys; raise SystemExit(sys.version_info < (3,10))'; then install_linux_packages python3 curl ca-certificates; fi
  if ! command -v curl >/dev/null 2>&1; then install_linux_packages curl ca-certificates; fi
  if command -v python3 >/dev/null 2>&1; then PYTHON="$(command -v python3)"
  elif command -v python >/dev/null 2>&1; then PYTHON="$(command -v python)"
  else echo "Python 3 was not found after package installation." >&2; exit 1; fi
else
  command -v curl >/dev/null 2>&1 || { echo "curl is required on macOS." >&2; exit 1; }
  if ! command -v python3 >/dev/null 2>&1 || ! python3 -c 'import sys; raise SystemExit(sys.version_info < (3,10))'; then
    if ! command -v brew >/dev/null 2>&1; then
      read -r -p "Python 3.10+ is missing. Install Homebrew now? [y/N] " answer </dev/tty
      case "$answer" in
        y|Y) /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" ;;
        *) echo "Install Python from https://www.python.org/downloads/macos/ and rerun." >&2; exit 1 ;;
      esac
      if [[ -x /opt/homebrew/bin/brew ]]; then eval "$(/opt/homebrew/bin/brew shellenv)"; elif [[ -x /usr/local/bin/brew ]]; then eval "$(/usr/local/bin/brew shellenv)"; fi
    fi
    brew install python
    export PATH="$(brew --prefix)/bin:$(brew --prefix)/sbin:$PATH"
  fi
  if command -v python3 >/dev/null 2>&1; then PYTHON="$(command -v python3)"
  elif command -v python >/dev/null 2>&1; then PYTHON="$(command -v python)"
  else echo "Python 3 was not found after package installation." >&2; exit 1; fi
fi

"$PYTHON" -c 'import sys; raise SystemExit(sys.version_info < (3,10))' || { echo "Python 3.10+ is required." >&2; exit 1; }
if [[ -e "$DEST" ]]; then
  if [[ "$FORCE" -eq 1 ]]; then rm -rf -- "$DEST"; else echo "Destination exists: $DEST (use --force)." >&2; exit 1; fi
fi
mkdir -p "$(dirname "$DEST")"
DEST="$("$PYTHON" -c 'import pathlib,sys; print(pathlib.Path(sys.argv[1]).expanduser().resolve())' "$DEST")"
TMP="$(mktemp -d)"
cleanup() {
  if [[ -n "$SERVER_PID" ]]; then kill "$SERVER_PID" 2>/dev/null || true; fi
  if [[ -n "$TMP" ]]; then rm -rf "$TMP"; fi
}
trap cleanup EXIT INT TERM

ARCHIVE_URL="https://codeload.github.com/muhammadibn3bdullah/RoboticsProject/zip/refs/heads/main"
echo "Downloading Pathfinder from GitHub..."
curl --fail --location --retry 3 --silent --show-error "$ARCHIVE_URL" -o "$TMP/source.zip"
"$PYTHON" - "$TMP/source.zip" "$TMP/extract" <<'PY'
import pathlib, sys, zipfile
archive, destination = map(pathlib.Path, sys.argv[1:])
destination.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(archive) as zf: zf.extractall(destination)
PY
SOURCE="$(find "$TMP/extract" -mindepth 1 -maxdepth 1 -type d -print -quit)"
[[ -n "$SOURCE" && -f "$SOURCE/index.html" ]] || { echo "Downloaded archive is missing index.html." >&2; exit 1; }
mkdir -p "$DEST"
cp -a "$SOURCE/." "$DEST/"

if [[ "$MODE" == "path" ]]; then
  rm -rf "$DEST/integrations"
  rm -f "$DEST/WOKWI_LINKS_TO_FILL.txt"
  rm -f "$DEST/docs/WOKWI_DEMO_RUNBOOK_AR.md" "$DEST/docs/ROBOROUTE_SENTINEL_BRIEF.md" "$DEST/docs/RoboRoute_Sentinel_Custom_IoT_Proposal_AR.pdf" "$DEST/docs/RoboRoute_Sentinel_Custom_IoT_Proposal_AR.docx"
  if [[ -f "$DEST/docs/PATHFINDER_ONLY_README.md" ]]; then cp "$DEST/docs/PATHFINDER_ONLY_README.md" "$DEST/README.md"
  else echo "Warning: docs/PATHFINDER_ONLY_README.md is missing; README.md still describes the IoT edition." >&2; fi
  "$PYTHON" - "$DEST/package.json" <<'PY'
import json, pathlib, sys
p=pathlib.Path(sys.argv[1]); data=json.loads(p.read_text(encoding="utf-8"))
data["name"]="pathfinder-browser-only"; data["scripts"]={"start":"python3 -m http.server 4173","test":"node --test"}
p.write_text(json.dumps(data,indent=2)+"\n",encoding="utf-8")
PY
  EDITION="path"
else EDITION="full-iot"
fi
printf '%s\n' "$MODE" > "$DEST/.pathfinder-edition"

if [[ "$SKIP_TESTS" -eq 0 ]] && command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
  if (( NODE_MAJOR >= 20 )); then
    if [[ "$MODE" == "path" ]]; then (cd "$DEST" && npm test) || echo "Planner tests failed; see output above."
    else (cd "$DEST" && npm run test:all) || echo "Some policy tests failed; see output above."; fi
  else
    echo "Tests skipped: the installed Node.js is older than 20. The browser app does not need it."
    echo "  To run the tests later, install Node.js 20 or newer, then run: cd \"$DEST\" && npm run test:all"
    echo "    Debian/Ubuntu: sudo apt-get install -y nodejs npm   (newer: https://nodejs.org/en/download)"
    echo "    Fedora:        sudo dnf install -y nodejs npm"
    echo "    Arch:          sudo pacman -S nodejs npm"
    echo "    macOS:         brew install node"
  fi
else
  echo "Tests skipped: Node.js 20+ and npm are needed for the test suite. The browser app does not need them."
  echo "  To run the tests later, install Node.js 20 or newer from https://nodejs.org/en/download"
  echo "  (macOS: brew install node), then run: cd \"$DEST\" && npm run test:all"
fi

PORT="$("$PYTHON" - <<'PY'
import socket
for port in range(4173,4194):
    with socket.socket() as sock:
        try: sock.bind(("127.0.0.1",port))
        except OSError: continue
        print(port); break
else: raise SystemExit("No free port between 4173 and 4193")
PY
)"
URL="http://127.0.0.1:$PORT/?edition=$MODE"
echo "Installed edition: $MODE"
echo "Project directory: $DEST"
echo "Opening: $URL"
if [[ "$MODE" == "full-iot" ]]; then echo "Firmware sources are included. Create the three cloud projects from docs/WOKWI_DEMO_RUNBOOK_AR.md; this script cannot publish them."; fi
echo "Press Ctrl+C to stop the local server."
"$PYTHON" -m http.server "$PORT" --bind 127.0.0.1 --directory "$DEST" >"$DEST/.pathfinder-server.log" 2>&1 &
SERVER_PID=$!
sleep 1
kill -0 "$SERVER_PID" 2>/dev/null || { cat "$DEST/.pathfinder-server.log" >&2; exit 1; }
if [[ "$NO_OPEN" -eq 0 ]]; then
  if [[ "$DETECTED" == "macos" ]]; then open "$URL" || true
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1 || true
  elif command -v gio >/dev/null 2>&1; then gio open "$URL" >/dev/null 2>&1 || true
  else echo "Open this URL in your browser: $URL"; fi
fi
wait "$SERVER_PID"
