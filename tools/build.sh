#!/data/data/ai.antigem/files/usr/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BUILD="$ROOT/build"
TOOLS="$ROOT/tools"
JAVA_HOME="${JAVA_HOME:-/data/data/ai.antigem/files/usr/lib/jvm/java-17-openjdk}"
PATH="$JAVA_HOME/bin:$PATH"

MODE="release"
OUT="Evoxa.apk"
if [ "${1:-}" = "--debug" ]; then
  MODE="debug"
  OUT="Evoxa-debug.apk"
fi

rm -rf "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$BUILD/res.zip" "$BUILD/base.apk" "$BUILD/assets"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$BUILD/assets"
cp -r app/assets/. "$BUILD/assets/"
# Canonical viewer + model live under app/src/main/assets (as requested).
cp -r app/src/main/assets/. "$BUILD/assets/"

MANIFEST="$ROOT/app/AndroidManifest.xml"
if [ "$MODE" = "debug" ]; then
  # Debug builds expose the diagnostics broadcast receiver; release builds do not.
  sed 's/android:allowBackup="true"/android:allowBackup="true" android:debuggable="true"/' \
    "$ROOT/app/AndroidManifest.xml" > "$BUILD/AndroidManifest.xml"
  MANIFEST="$BUILD/AndroidManifest.xml"
  echo "mode: debug (diagnostics enabled)"
else
  echo "mode: release (diagnostics ignored)"
fi

echo "[1/6] compiling resources"
aapt2 compile --dir app/res -o "$BUILD/res.zip"

echo "[2/6] linking resources + assets"
aapt2 link -o "$BUILD/base.apk" \
  -I "$TOOLS/android.jar" \
  --manifest "$MANIFEST" \
  -R "$BUILD/res.zip" \
  -A "$BUILD/assets" \
  --java "$BUILD/gen" \
  --min-sdk-version 26 \
  --target-sdk-version 34 \
  --version-code 130 \
  --version-name 10.3.25 \
  -0 .vrm -0 .glb -0 .onnx \
  --auto-add-overlay

echo "[3/6] compiling java"
javac -source 8 -target 8 -Xlint:-options -encoding UTF-8 \
  -classpath "$TOOLS/android.jar:$TOOLS/sherpa/classes.jar" \
  -d "$BUILD/classes" \
  "$BUILD/gen/ai/evoxa/app/R.java" \
  app/src/ai/evoxa/app/*.java \
  app/src/ai/evoxa/app/hearing/*.java \
  app/src/ai/evoxa/app/voice/*.java \
  app/src/ai/evoxa/app/capabilities/*.java \
  app/src/ai/evoxa/app/computeruse/*.java \
  app/src/ai/evoxa/app/brains/*.java

echo "[4/6] dexing"
java -cp "$TOOLS/r8.jar" com.android.tools.r8.D8 \
  --release --min-api 26 --lib "$TOOLS/android.jar" \
  --output "$BUILD/dex" "$TOOLS/sherpa/classes.jar" "$TOOLS/sherpa/kotlin-stdlib.jar" $(find "$BUILD/classes" -name '*.class')

echo "[5/6] packaging"
cp "$BUILD/base.apk" "$BUILD/evoxa-unsigned.apk"
(cd "$BUILD/dex" && zip -q "$BUILD/evoxa-unsigned.apk" classes.dex)
if [ -d "$ROOT/app/jni" ] && [ -n "$(find "$ROOT/app/jni" -name '*.so' 2>/dev/null)" ]; then
  rm -rf "$BUILD/native_lib" && mkdir -p "$BUILD/native_lib/lib"
  cp -r "$ROOT/app/jni/"* "$BUILD/native_lib/lib/"
  (cd "$BUILD/native_lib" && zip -q -r "$BUILD/evoxa-unsigned.apk" lib)
fi
python3 "$ROOT/tools/zipalign.py" "$BUILD/evoxa-unsigned.apk" "$BUILD/evoxa-aligned.apk"

echo "[6/6] signing"
if [ ! -f evoxa.keystore ]; then
  keytool -genkeypair -keystore evoxa.keystore -alias evoxa -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass evoxa-release -keypass evoxa-release \
    -dname "CN=Evoxa, O=Evoxa, C=IN" >/dev/null 2>&1
fi
apksigner sign --ks evoxa.keystore --ks-key-alias evoxa \
  --ks-pass pass:evoxa-release --key-pass pass:evoxa-release \
  --min-sdk-version 26 \
  --out "$BUILD/$OUT" "$BUILD/evoxa-aligned.apk"

apksigner verify --print-certs "$BUILD/$OUT" | head -4
ls -lh "$BUILD/$OUT"
echo "DONE: $BUILD/$OUT"
