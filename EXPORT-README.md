# Evoxa — complete source export

Snapshot: **2026-12-20**
Release in this tree: **Evoxa 10.3.25** (versionCode 130), signed `build/Evoxa.apk`
Package: `ai.evoxa.app` · min SDK 26 · target SDK 34

This archive is the full working source of the Evoxa Android app: Java native
code, WebView UI (HTML/CSS/JS), resources, JNI/C++ sources, bundled on-device
models, build scripts, the test suite, docs and the release signing key.

## Contents

```
evoxa/
├── app/
│   ├── AndroidManifest.xml
│   ├── res/                     layouts, drawables, accessibility config
│   ├── assets/                  WebView UI: index.html, js/, css/, fonts/
│   ├── cpp/                     native helper sources
│   ├── jni/                     bundled arm64 native libraries
│   └── src/
│       ├── ai/evoxa/app/        all Java sources (services, voice, computer-use)
│       └── main/assets/         avatar.vrm, vrm_viewer/, sherpa-hi/ STT model
├── docs/NATIVE_API.md           native bridge / JS API reference
├── server/                      local asset/dev server helper
├── tools/
│   ├── build.sh                 compile → dex → package → align → sign
│   ├── fetch-tools.sh           downloads the Android SDK jars build.sh needs
│   ├── zipalign.py              pure-Python zipalign
│   ├── sync.sh                  asset sync helper
│   ├── sherpa/                  sherpa-onnx jars used by the STT engine
│   ├── avatar/                  avatar tooling
│   └── uitest/                  jsdom + JVM regression suites (node_modules included)
├── evoxa.keystore               release signing key (alias `evoxa`)
├── README.md                    project documentation
├── HANDOFF.md                   engineering handoff notes
├── SHA256SUMS.txt               historical APK checksums
└── EXPORT-README.md             this file
```

## What is intentionally not in the archive

| Excluded | Why / how to restore |
| --- | --- |
| `build/` (4 GB) | Generated APKs, release history, install page, export bundles. Recreate with `tools/build.sh`. |
| `tools/android.jar`, `tools/r8.jar`, `tools/platform-34.zip` | ~100 MB of SDK/toolchain binaries. `./tools/fetch-tools.sh` downloads the exact pinned versions. |
| `.git/` | Repository history; the archive is a working-tree snapshot, not a clone. |

Everything else needed to build is present, including the keystore and the
132 MB Hindi STT model (`app/src/main/assets/sherpa-hi/model.int8.onnx`).

## Build

Requirements: JDK 17, `aapt2`, `apksigner`, `zip`, Python 3, bash.

```sh
cd evoxa
./tools/fetch-tools.sh      # one-time: Android 34 stubs + R8/D8 8.3.37
./tools/build.sh            # release → build/Evoxa.apk
./tools/build.sh --debug    # debug   → build/Evoxa-debug.apk
```

Version lives in two places — keep them in sync:
`app/AndroidManifest.xml` (`android:versionCode` / `android:versionName`) and
the `--version-code` / `--version-name` flags in `tools/build.sh`.

## Tests

```sh
cd tools/uitest
node run.cjs            # app boot + core UI
node taptest.cjs        # computer-use tap precision / gesture fallback chain
node voicetest.cjs      # tap → reply → auto-listen → barge-in → STOP
node braintest.cjs      # provider routing / fallbacks
node computeruse100test.cjs
node unifiedvoice105test.cjs
# … 47 suites total; several are load-sensitive and pass on rerun
```

The Java suites (`ComputerUseJavaTests.java`, `VoiceEngineJavaTests.java`) run
against `tools/uitest/jvm_stubs` with plain `javac`/`java`.

## Signing key

`evoxa.keystore`, alias `evoxa`, store and key password both `evoxa-release`.
It is a self-signed key for sideloading. Do not publish the keystore if you
plan to distribute the app publicly; generate your own and re-sign.

## Notes

- Providers: Evoxa Built-in, Gemini, Groq, OpenRouter, Mistral, xAI; modes
  Auto / Live / Eco / Offline.
- Voice: Gemini Live plus a local path (Silero VAD via sherpa-onnx + Indic
  Conformer Hindi int8 STT), all inside `EvoxaVoiceSessionManager` /
  `EvoxaHearingEngine`.
- Device control: `EvoxaA11yService` + `EvoxaComputerUseEngine` +
  `EvoxaElementMatcher`, with an on-screen `VisualCursor`, a layered tap
  fallback (ACTION_CLICK → gesture → verified BACK) and verify-before-speaking.
- The floating pill is a foreground service (`stopWithTask=false`) with a
  watchdog restore receiver; it survives Home and Recents clear until ended.
