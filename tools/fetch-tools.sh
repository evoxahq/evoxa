#!/data/data/ai.antigem/files/usr/bin/bash
# Restore the Android build toolchain used by tools/build.sh.
# Pinned downloads, safe to re-run. Only fetches what is missing.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOOLS="$ROOT/tools"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TOOLS"

if [ ! -f "$TOOLS/android.jar" ]; then
  echo "[1/2] downloading Android 34 platform stubs"
  curl -fL --retry 3 --retry-delay 2 -o "$TMP/platform.zip" \
    "https://dl.google.com/android/repository/platform-34-ext7_r03.zip"
  unzip -q -j "$TMP/platform.zip" "android-34/android.jar" -d "$TOOLS"
else
  echo "[1/2] android.jar present"
fi

if [ ! -f "$TOOLS/r8.jar" ]; then
  echo "[2/2] downloading R8/D8 8.3.37"
  curl -fL --retry 3 --retry-delay 2 -o "$TOOLS/r8.jar" \
    "https://maven.google.com/com/android/tools/r8/8.3.37/r8-8.3.37.jar"
else
  echo "[2/2] r8.jar present"
fi

ls -lh "$TOOLS/android.jar" "$TOOLS/r8.jar"
echo "Toolchain ready. Run tools/build.sh next."
