# HANDOFF — read this first

This file exists so a different model, machine, or session can continue Evoxa
without losing context. Keep it up to date after every meaningful change.

Last updated: **2026-12-07** · release **1.6** (versionCode 7)

---

## What Evoxa is

A free, keyless-by-default JARVIS-style Android assistant. Native Java shell +
WebView UI. It listens (tap-to-talk + wake word), speaks, controls the device
through real Android intents, uses the camera, remembers local facts, and routes
requests through free AI providers with an offline rule-based fallback.

- Package: `ai.evoxa.app` · minSdk 26 · targetSdk 34 · Java 8 source level
- Release APK: `build/Evoxa-1.6.apk`
- SHA-256: `c38a8d179e694c506dca7d58e5186e9c6851aa94d4859e755f1d9deaf7ceb71e`
- Signed with `evoxa.keystore` (alias `evoxa`, passwords `evoxa-release`)

## Current release highlights (1.6)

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

## OPEN BUG — voice still reports "I did not catch that"

**Symptom (user-reported on a real device, after installing 1.6):** tap the mic,
speak or stay silent — it always ends with
`I did not catch that — tap the mic and speak clearly`.
That string is `sttErrorMessage(7)` in `app/assets/js/app.js`, i.e. Android
`SpeechRecognizer.ERROR_NO_MATCH` (7) surfaced from
`MainActivity.java` → `onError`.

**Already ruled out / changed in 1.6**

- Recognizer creation off the UI thread (fixed).
- Missing runtime permission (now requested; denial shows a dialog, not no-match).
- Stale WebView JS after update (cache disabled).
- TTS feedback into the recognizer (listening is cancelled while speaking).
- Slow restarts after `cancel()` (140 ms guard) and wake partials cutting commands.

**Leading hypotheses (not yet verified — no adb in this environment)**

1. **Session race with wake mode.** `startListening()` sets `wakeMode=false`,
   `manualWant=true`, then `scheduleListenStart(0)`. If a wake session is still
   `recognizing`, `startSessionNow()` returns without starting a manual session;
   the old wake session then ends with `ERROR_NO_MATCH` and is reported as a
   manual error. Fix ideas: `cancelRecognizer()` before a manual start, or
   defer/retry `startSessionNow()` while `recognizing` is true instead of
   returning silently.
2. **Broken default recognition service.** Some vendor ROMs answer
   `isRecognitionAvailable() == true` but always return `ERROR_NO_MATCH`.
   Try `SpeechRecognizer.createSpeechRecognizer(this, ComponentName)` pinned to
   Google (`com.google.android.googlequicksearchbox/...GoogleRecognitionService`
   or `com.google.android.tts`), or fall back to the system voice-input activity
   (`RecognizerIntent.ACTION_RECOGNIZE_SPEECH` via `startActivityForResult`)
   when two embedded attempts fail.
3. **Unsupported `EXTRA_LANGUAGE` tag.** `Locale.getDefault().toLanguageTag()`
   can produce tags the engine rejects; try omitting the extra or forcing `en-US`.
4. **Mic held/muted by another app** (recorder, call, assistant). Check
   `AudioManager` mode and `isMicrophoneMute()`; ask the user to test with
   another recorder app.
5. **Aggressive silence extras.** `EXTRA_SPEECH_INPUT_*_MILLIS` may end the
   session before speech on some engines — try removing all three.

**Recommended next steps**

- Add temporary `android.util.Log` lines around every recognizer callback
  (`onReadyForSpeech`, `onBeginningOfSpeech`, `onRmsChanged`, `onError`,
  `onResults`) and ship a debug build so the user can capture `adb logcat -s Evoxa`.
- Add an in-app "voice log" list (last 20 native STT events with timestamps) so
  the user can screenshot it without adb.
- Reproduce the manual-tap-while-wake-armed path in `tools/uitest/voicetest.cjs`
  and in the native state machine.
- Bump to 1.7 / code 8 once fixed. Never reuse a code that was installed.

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
The script currently hardcodes `--version-code 7 --version-name 1.6`; bump both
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
node voicetest.cjs    # mic tap → partial → final → reply → TTS → follow-up
```

All five pass as of 1.6. They mock the native layer, so they cannot catch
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
