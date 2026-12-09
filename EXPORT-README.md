# Evoxa — complete project export

Exported: 2026-12-09
Current release: **Evoxa 2.8** (versionCode 19), signed APK `build/Evoxa-2.8.apk`

This archive is a full snapshot of the Evoxa project: Android source, WebView
UI/assets, build toolchain, tests, docs, signing key, and every release APK.

## Contents

```
evoxa/
├── app/                     Android source, resources, assets (HTML/CSS/JS)
│   ├── AndroidManifest.xml
│   ├── res/
│   ├── assets/              WebView UI: index.html, js/, css/, fonts/
│   └── src/main/assets/     avatar.vrm + vrm_viewer/ (Three.js runtime)
│   └── src/ai/evoxa/app/    MainActivity.java, TtsLipSync.java, ...
├── build/                   Built + signed APKs and install page
│   ├── Evoxa.apk            Current build (2.8)
│   ├── Evoxa-1.0..2.8.apk   Release history
│   ├── Evoxa-debug.apk      Debug build with diagnostics enabled
│   └── install.html         Local download page
├── docs/NATIVE_API.md       Native bridge / JS API reference
├── tools/
│   ├── build.sh             Full compile → dex → package → sign pipeline
│   ├── zipalign.py          Pure-Python zipalign
│   ├── android.jar          Android API 34 stubs
│   ├── r8.jar               R8/D8 dexer
│   ├── platform-34.zip      Android platform package
│   └── uitest/              jsdom UI/regression tests
├── evoxa.keystore           Release signing key
└── README.md                Project documentation
```

## Release APK

- File: `build/Evoxa-2.8.apk` (27.2 MB)
- Package: `ai.evoxa.app`
- Version: 2.8 (code 19)
- Min SDK: 26 (Android 8.0+), target SDK: 34
- SHA-256: `0db87669f624e9be6893adc93fa340d89fd69459c95b73772062d653d85a6a24`
- Signing certificate SHA-256:
  `F3:BF:69:D0:12:6C:A4:91:61:95:9C:A1:8A:18:2F:56:B7:C3:48:1E:B0:BF:73:DF:36:93:30:11:7F:15:6A:97`

Every APK's SHA-256 is listed in `SHA256SUMS.txt`.

## Build

Requirements (the ones used here): JDK 17, `aapt2`, `apksigner`, `zip`,
Python 3, bash. The Android SDK jars are bundled in `tools/`, so no SDK
install is needed.

```sh
cd evoxa
./tools/build.sh            # release → build/Evoxa.apk
./tools/build.sh --debug    # debug   → build/Evoxa-debug.apk
```

Bump the version in `tools/build.sh` and `app/AndroidManifest.xml` (`--version-code` / `--version-name`)
and update `build/install.html` + `README.md` for each release.

## Tests

```sh
cd tools/uitest
node run.cjs         # app boot + core UI
node tooltest.cjs    # tool-call parsing
node actiontest.cjs  # "open YouTube and play …" action resolution
node braintest.cjs   # provider routing / fallbacks
node voicetest.cjs   # tap → reply → auto-listen → barge-in → STOP button
node stoptest.cjs    # STOP aborts thinking (button, notification, voice barge)
node whatsapptest.cjs # WhatsApp sends, both prompt styles, ambiguity, scheduling
node appactiontest.cjs # incognito, Google search, clock alarm/timer, command bar
node avatarcheck.cjs  # 3D companion VRM, emotion parser, lip-sync and native wiring
```

`node_modules` is included, so the tests run offline. The companion is a
WebGL/VRM pipeline, so `avatarcheck.cjs` validates the shipped model, rig,
emotion parser, TTS analyser and native wiring rather than rasterising it in
Node.

## Signing key

`evoxa.keystore` (alias `evoxa`) signs every release so updates install over
older versions. Store password and key password are both `evoxa-release`.
**This is a self-signed key for sideloading only.** Do not publish the keystore
if you plan to distribute the app publicly; generate your own and re-sign.

## Notes

- Free AI stack: built-in keyless provider (`evoxa` via Pollinations) plus
  optional free keys for Gemini / OpenRouter / Groq / Mistral, with an offline
  deterministic fallback.
- WhatsApp sending uses a deterministic parser + native contact lookup. With
  Accessibility enabled Evoxa taps Send; otherwise it opens a prefilled chat.
  Scheduled sends use `setAlarmClock` + `AlarmManager`, survive app death,
  reboots and app updates, and work offline. They fire with Evoxa closed; when
  the phone is locked, a full-screen notification wakes the screen, asks for
  unlock, then opens the chat and sends.
- Voice uses Android `SpeechRecognizer` + TTS on the main thread. If the
  embedded engine keeps returning no match, Evoxa prefers the Google engine,
  retries with minimal settings, and falls back to the phone voice-input screen
  (`ACTION_RECOGNIZE_SPEECH`) or the **Phone voice input** switch.
- Assets are packaged inside the APK; the WebView loads them from the local
  `https://` asset server and caching is disabled after updates.
- The 3D companion is the attached **AvatarSample_A** VRM
  (`app/src/main/assets/avatar.vrm`, stored uncompressed) rendered with the
  bundled Three.js + three-vrm runtime
  (`app/src/main/assets/vrm_viewer/three-vrm.min.js`). Its mouth is driven by
  the native TTS waveform and its expression by emotion tags. The 2D orb
  remains the fallback and the **3D companion** toggle in Settings.
