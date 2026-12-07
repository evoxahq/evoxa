# HANDOFF — read this first

This file exists so a different model, machine, or session can continue Evoxa
without losing context. Keep it up to date after every meaningful change.

Last updated: **2026-12-07** · release **1.9** (versionCode 10)

---

## What Evoxa is

A free, keyless-by-default JARVIS-style Android assistant. Native Java shell +
WebView UI. It listens (tap-to-talk + wake word), speaks, controls the device
through real Android intents, uses the camera, remembers local facts, and routes
requests through free AI providers with an offline rule-based fallback.

- Package: `ai.evoxa.app` · minSdk 26 · targetSdk 34 · Java 8 source level
- Release APK: `build/Evoxa-1.9.apk`
- SHA-256: `c501de1cf93488ad2b1b9984c60dbb57cdbbf1005d87d9dc06c18bf33b2709a4`
- Signed with `evoxa.keystore` (alias `evoxa`, passwords `evoxa-release`)

## Current release highlights (1.9)

- `SpeechRecognizer` is created/started/cancelled on the main thread via
  `runMain()` — the original silent-mic bug.
- Mic tap requests `RECORD_AUDIO` and auto-starts listening after approval.
- Live partial transcripts, 12 s listen watchdog, retries for transient errors.
- Hands-free follow-up loop (Voice setting, max 6 turns) and tap-to-interrupt TTS.
- Wake mode waits for the final result instead of firing on the word "Evoxa".
- TTS utterance IDs + `speakSeq` prevent stale speech after interruption.
- Android 14 `FOREGROUND_SERVICE_TYPE_MICROPHONE` for the wake service.
- WebView `LOAD_NO_CACHE` + `clearCache(true)` so updates are not stale.
- Keyless built-in provider (`evoxa` → Pollinations `openai-fast`), Groq GPT-OSS
  empty-response fix, refreshed free model lists.
- **1.7 voice recovery:** prefers the Google recognition service, instruments
  every recognizer callback, cancels a wake session before a manual start and
  waits out the audio path, retries once with a minimal intent, then switches
  to `ACTION_RECOGNIZE_SPEECH` via `startActivityForResult` when the embedded
  engine keeps answering `ERROR_NO_MATCH`.
- New Voice controls: **Phone voice input** switch (`setSystemStt` persisted in
  `evoxa_voice` prefs), **Copy voice log** (`voiceLog()` returns the last 40
  events), and muted-microphone detection.
- **1.8 continuous listening:** one mic tap starts a hands-free session
  (`S.continuous`), every reply restarts the mic, silence restarts the
  recognizer, and a second tap stops everything. Native `continuousListen`
  (set via `setContinuous`) keeps ordinary silence in the embedded engine
  instead of escalating to the system dialog; three consecutive JS-level
  failures bound the loop. Works with the phone voice screen too.
- **1.9 device-log fix:** the user's log showed the pinned engine was
  `com.google.android.as/...AiAiSpeechRecognitionService` (Android System
  Intelligence) and every full intent sent `EXTRA_LANGUAGE=en-IN`; the
  minimal retry without that extra transcribed correctly. 1.9 ranks engines
  (Google app 100, Google TTS 80, other Google 60, vendor 40, AIS 10), logs
  every recognizer found, and no longer sends any language tag to the embedded
  recognizer (wake still gets short silence endpointing). Continuous restarts
  are counted (`continuousMisses`); after 10 empty/no-match turns it switches
  to the system voice screen instead of looping forever.

## Voice bug status (was OPEN in 1.6, fixed for 1.7)

**Symptom in 1.6:** tap the mic, speak or stay silent — it always ended with
`I did not catch that — tap the mic and speak clearly`
(`sttErrorMessage(7)`, Android `SpeechRecognizer.ERROR_NO_MATCH`).

**1.7 mitigation (user verification still pending):**

1. Manual tap cancels any active wake session, waits 220 ms, and retries a
   start instead of silently returning while `recognizing` is true.
2. `preferredEngine()` pins a Google `RecognitionService` when one is installed,
   falling back to the platform default if creation fails.
3. A second embedded attempt drops language/silence extras and uses a minimal
   intent, so a rejected locale tag cannot force an early no-match.
4. A `NO_MATCH`/timeout/audio error that happens within 900 ms, or repeats,
   switches to the phone's own voice-input screen (`REQ_VOICE_INPUT`).
   `systemStt` persists, so later taps skip the broken engine.
5. `onRmsChanged`/`onBeginningOfSpeech` set `heardAudio`; every callback is
   timestamped into the ring buffer exposed by `voiceLog()`.
6. `AudioManager.isMicrophoneMute()` and TTS audio-path release are handled.
7. The message for code 7 no longer blames the user's pronunciation.

**If the user still reports failure, ask for:** the output of
**Voice → Copy voice log**, the engine name, whether the phone voice screen
opens, and whether the Google app has microphone permission. Then check the
log for `engine …`, `start …`, `error 7 … heard=…`, `switch to system`.

**Not verifiable here:** no adb/device access in this environment. All five
jsdom tests pass, but they cannot exercise `SpeechRecognizer`.

## Device log analysis (1.9)

The user's 1.8 voice log (2026-12-07 20:05–20:06) showed:

```
engine com.google.android.as/...AiAiSpeechRecognitionService
start manual lang=en-IN
error 7 manual heard=false ms=2316
retry embedded
start manual lang=en-IN minimal
results 9 chars manual          <- minimal intent worked
...
start manual lang=en-IN
error 7 manual heard=true ms=1404
continuous restart
```

Conclusions:

1. `preferredEngine()` picked AIS, not the Google app, because it returned the
   first package containing `google`. AIS is flaky for `SpeechRecognizer`.
2. The full intent always included `EXTRA_LANGUAGE=en-IN`; every successful
   transcription came from the minimal retry that omitted it. The AIS engine
   was rejecting/mishandling the tag.
3. Continuous mode was resetting `manualNoMatch` on every follow-up
   `startListening()`, so the "two failures then system dialog" escalation never
   fired. That is why the log shows endless embedded restarts.
4. The 34 s gap after a transcript is the free-brain reply/TTS, not the mic.

1.9 changes: ranked engines + full recognizer list in the log, no language tag
on embedded starts, minimal intent is the default, and `continuousMisses`
escalates to the system voice screen after 10 dry turns. If the user reports
again, ask for a fresh **Copy voice log** — it now starts with `recognizers …`.

## Repository map

| Path | Purpose |
|---|---|
| `app/src/ai/evoxa/app/MainActivity.java` | WebView host, JS bridge, STT/TTS, intents, HTTP |
| `app/src/ai/evoxa/app/EvoxaService.java` | Foreground wake-word service |
| `app/src/ai/evoxa/app/EvoxaA11yService.java` | Optional YouTube ad-skip accessibility service |
| `app/src/ai/evoxa/app/{ReminderReceiver,ModelStore,…}.java` | Reminders, on-device model metadata |
| `app/assets/js/app.js` | UI state machine, mic tap, voice loop, settings, chat |
| `app/assets/js/ai.js` | Provider registry, routing, fallbacks, offline brain |
| `app/assets/js/bridge.js` | JS ↔ native bridge (+ browser speech fallback) |
| `app/assets/index.html`, `css/app.css` | HUD UI |
| `tools/build.sh` | aapt2 → javac → D8 → zipalign → apksigner |
| `tools/fetch-tools.sh` | Restores `android.jar` + `r8.jar` (pinned URLs) |
| `tools/uitest/*.cjs` | jsdom regression tests |
| `tools/sync.sh` | Commit + pull --rebase + push to GitHub |
| `docs/NATIVE_API.md` | Native bridge reference |

## Build

The build script defaults to the JDK path used in this workspace. Elsewhere:

```sh
export JAVA_HOME=/path/to/jdk-17
cd evoxa
./tools/fetch-tools.sh      # only if tools/android.jar or tools/r8.jar is missing
./tools/build.sh            # → build/Evoxa.apk
./tools/build.sh --debug    # → build/Evoxa-debug.apk (debuggable)
```

Also required on PATH: `aapt2`, `apksigner`, `zip`, `python3`, `curl`, `unzip`.
The script currently hardcodes `--version-code 10 --version-name 1.9`; bump both
for every release, then copy `build/Evoxa.apk` to `build/Evoxa-<ver>.apk`,
update `build/install.html`, `README.md`, `SHA256SUMS.txt` and this file.

## Test

```sh
cd tools/uitest
pnpm install          # restores jsdom (node_modules is not committed)
node run.cjs          # boot + core UI
node tooltest.cjs     # tool-call parsing
node actiontest.cjs   # YouTube/action resolution
node braintest.cjs    # provider routing + fallback
node voicetest.cjs    # tap → partial → reply → auto-listen → tap stop/restart
```

All five pass as of 1.9. They mock the native layer, so they cannot catch
device-only `SpeechRecognizer` failures.

## AI providers (no key required)

- Built-in `evoxa`: Pollinations `https://text.pollinations.ai/openai`, model
  `openai-fast` (GPT-5 Nano alias). No key, text-only, ~1 req/45 s and
  ~100 req/day per IP. On 402/limit, the UI explains and falls back.
- Optional user keys: Gemini, OpenRouter (free `google/gemma-4-31b-it:free`),
  Groq (`openai/gpt-oss-120b`), Mistral.
- Offline deterministic brain is the final fallback. No bundled on-device LLM.
- Keys are entered by the user at runtime and stored on-device; they are **not**
  in this repository.

## Sync / handoff workflow

```sh
./tools/sync.sh "what changed"   # commit, pull --rebase, push
git pull                         # resume work pushed by another model/machine
```

GitHub: `evoxahq/evoxa` (private). Read `EXPORT-README.md` for the full snapshot
format and `build/install.html` for the download page.

**Security:** the release keystore is committed so updates install over older
versions. Keep the repo private. If it is ever made public, remove
`evoxa.keystore`, rotate to a new key (users must uninstall/reinstall once), and
scrub the password from `tools/build.sh`.
