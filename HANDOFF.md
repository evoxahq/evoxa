# HANDOFF — read this first

This file exists so a different model, machine, or session can continue Evoxa
without losing context. Keep it up to date after every meaningful change.

Last updated: **2026-12-07** · release **2.1** (versionCode 12)

---

## What Evoxa is

A free, keyless-by-default JARVIS-style Android assistant. Native Java shell +
WebView UI. It listens (tap-to-talk + wake word), speaks, controls the device
through real Android intents, uses the camera, remembers local facts, and routes
requests through free AI providers with an offline rule-based fallback.

- Package: `ai.evoxa.app` · minSdk 26 · targetSdk 34 · Java 8 source level
- Release APK: `build/Evoxa-2.1.apk`
- SHA-256: `7d73b5b520cbcbde7e3964d90227ed97dab88860271dcc88a7db8e24a173947f`
- Signed with `evoxa.keystore` (alias `evoxa`, passwords `evoxa-release`)

## Current release highlights (2.1)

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
- **2.0 hands-free control:**
  - **Barge-in during TTS:** a native monitor reads `VOICE_COMMUNICATION`
    (echo-cancelled) 50 ms frames. It learns the echo floor, then triggers on a
    sustained signal above the adaptive threshold. Trigger stops TTS, emits
    `tts stopped barge:true` + `stt bargein`, and starts listening. Toggle:
    **Voice → Interrupt by speaking** (`setBargeIn`, persisted in JS settings
    only). Only runs in a continuous session.
  - **Mic tap semantics:** tap while speaking = interrupt + reopen mic (keeps
    the session); tap while listening/continuous = end session; tap otherwise =
    start continuous. The native `startListening()` also stops TTS, so both
    paths barge in.
  - **Background:** `onPause` keeps recognition alive while
    `continuousListen`; `setContinuous(true)` and every manual start call
    `startContinuousService()` (mic-type foreground service). The notification
    says “Evoxa is listening” and has a **Stop** action. `EvoxaService` broadcasts
    `MainActivity.ACTION_STOP`; the activity's `stopRx` ends listening, stops
    TTS and emits `idle stop:true`. JS timers allow follow-ups while
    `document.hidden` when `S.continuous`.
- **2.1 STOP/cancel fix (user report from 2.0):**
  - User reported: talking over the answer did not stop it; the floating STOP
    only returned to standby and the request kept “thinking”. Root causes:
    (a) STOP only set `S.stopRequested`, never aborted the HTTP stream, so the
    turn finished and posted an answer anyway; (b) the STOP button was hidden
    outside listening/speaking, so it was absent during a text-mode “thinking”
    turn; (c) barge-in only ran while TTS was already playing, never during
    reply generation; (d) the barge monitor gave up permanently if
    `AudioRecord` was still blocked by the releasing recognizer.
  - **HTTP cancellation:** `Bridge.cancelHttp()` aborts every in-flight request
    (native `httpAbort` resolves the pending native promise; web fallback uses
    `AbortController`). `AI.stream()` accepts `isCancelled`, throws a
    `cancelled` error, and never falls through to another provider or the
    offline brain after STOP. `runTurn()` checks `S.stopRequested` after
    streaming and after tools, removes an empty “ghost” bubble, keeps any
    partial text without speaking it, and clears `S.busy`.
  - **STOP visibility:** `setState()` shows `#btnStop` whenever `S.busy` or
    thinking/responding/listening/speaking/continuous; `.stop-btn.busy` pulses.
    It now works in text/standby mode and during a voice turn.
  - **Notification STOP:** `idle stop:true` also calls `cancelHttp()` and hides
    the typing spinner, not just the mic.
  - **Barge-in during thinking:** `setBusy(true/false)` from `runTurn()` starts
    and stops the native monitor for the generation phase. It monitors while
    `speaking || busy`, so speaking over “thinking” aborts the request. The
    monitor retries `AudioRecord` init/start for up to ~3 s (20 × 150 ms) and
    logs `barge-in mic ready after N tries` / `unavailable after N tries`.
    Threshold lowered to `max(1000, floor*1.7+400)` with 3 × 50 ms frames
    (150 ms) after a 400 ms settle.
  - **No dropped follow-up:** `send()` retries for up to 1 s when a new voice
    turn arrives while a just-cancelled turn is still winding down.
  - **Tests:** `voicetest.cjs` covers normal voice flow; new `stoptest.cjs`
    covers text-mode STOP (abort, no late answer, no speech), notification
    STOP, barge-in during thinking, and a successful turn after a stop.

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

**Not verifiable here:** no adb/device access in this environment. All six
jsdom tests pass, but they cannot exercise `SpeechRecognizer` or AEC.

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
| `app/src/ai/evoxa/app/EvoxaService.java` | Foreground wake/continuous service (mic type, Stop action) |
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
The script currently hardcodes `--version-code 12 --version-name 2.1`; bump both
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
node voicetest.cjs    # tap → reply → auto-listen → tap stop → barge-in → STOP
node stoptest.cjs     # STOP aborts thinking (button + notification + voice barge)
```

All six pass as of 2.1. They mock the native layer, so they cannot catch
device-only `SpeechRecognizer` or `AudioRecord` failures.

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
