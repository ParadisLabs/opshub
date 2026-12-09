#!/usr/bin/env bash
# Prepare the browser runner on a locked-down Linux host, with no root and no
# paid service.
#
#   1. Extract any staged Debian packages in ../.debs into ../.libs/extracted.
#   2. Let server.mjs discover those libraries automatically (lib-path.mjs).
#   3. Run the acceptance suite against a real Chromium.
#
# The extracted libraries are only used by this process tree. Nothing is
# installed system-wide and no system file is changed.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
EXTRACT="$REPO/../.libs/extracted"
DEBS="$REPO/../.debs"

if [ -d "$EXTRACT/usr/lib/x86_64-linux-gnu" ] || [ -d "$EXTRACT/lib/x86_64-linux-gnu" ]; then
  echo "[setup] using existing libraries in $EXTRACT"
elif [ -d "$DEBS" ] && ls "$DEBS"/*.deb >/dev/null 2>&1; then
  echo "[setup] extracting staged packages from $DEBS"
  mkdir -p "$EXTRACT"
  for deb in "$DEBS"/*.deb; do
    if command -v dpkg-deb >/dev/null 2>&1; then
      dpkg-deb -x "$deb" "$EXTRACT"
    else
      echo "[setup] dpkg-deb is missing; cannot extract $(basename "$deb")" >&2
      exit 1
    fi
  done
else
  echo "[setup] no staged libraries and no .debs; Chromium may need system packages." >&2
  echo "[setup] On Debian/Ubuntu: sudo npx playwright install-deps chromium" >&2
fi

export RUNNER_LIB_DIR="$EXTRACT"
echo "[setup] library discovery check"
node --input-type=module -e "import(process.argv[1]).then(m=>{const r=m.ensureChromiumLibraryPath();console.log(JSON.stringify({applied:r.applied,dirs:r.dirs.length}))})" "$HERE/lib-path.mjs"

cd "$REPO"
echo "[setup] running runner acceptance (12 checks)"
node runner/acceptance.mjs
