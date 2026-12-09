# HANDOFF — read this first

This file exists so a different model, machine, or session can continue Evoxa
without losing context. Keep it up to date after every meaningful change.

Last updated: **2026-12-09** · release **3.0** (versionCode 21)

---

## What Evoxa is

A free, keyless-by-default JARVIS-style Android assistant. Native Java shell +
WebView UI. It listens (tap-to-talk + wake word), speaks, controls the device
through real Android intents, uses the camera, remembers local facts, and routes
requests through free AI providers with an offline rule-based fallback.

- Package: `ai.evoxa.app` · minSdk 26 · targetSdk 34 · Java 8 source level
- Release APK: `build/Evoxa-3.0.apk` (28,527,155 bytes)
- SHA-256: `a3912d7a0cb3157257fc452029de1eb7ed7a6a5609d293f5ce029882d7000a64`
- Signed with `evoxa.keystore` (alias `evoxa`, passwords `evoxa-release`)

## Current release highlights (3.0)

- **Studio-clarity rendering.** `evoxa-vrm.js` init now creates the renderer
  with `antialias: true`, caps pixel ratio at 2.5 (was 1.6 in both init and
  `resize()` — the blur), uses `outputColorSpace = SRGBColorSpace` with
  `toneMapping = NoToneMapping` (ACES removed), and lights the scene with
  exactly one `DirectionalLight(0xffffff, 1.0)` at (1, 1.5, 2) plus
  `AmbientLight(0xffffff, 0.25)` (hemisphere/fill/rim/point deleted). On
  model load every texture gets `renderer.capabilities.getMaxAnisotropy()`.
- **Real motion clips + mixer state machine.** Nine `.vrma` clips ship in
  `app/src/main/assets/vrm_viewer/animations/` (idle, thinking, talking,
  greeting, dance, clap, sleepy, stretch, walk; sources/licences in
  `CREDITS.txt` there). `_loadClips()` loads them with GLTFLoader and
  `_bakeClip()` retargets each onto the normalized skeleton with a
  world-delta bake (sample source at 30 fps, replay world-space deltas on
  this rig's bind pose, hips offset from the first sampled frame, 180°
  facing correction when needed). `AnimationMixer` + `crossFadeTo(…, 0.45,
  true)` drives idle/thinking/talking/greeting; wave/dance/clap/stretch/
  yawn/walk/run/think/talk actions route to clips in `doAction()`. The
  calibrated pose library blends OVER the clip pose via `_blendPoseLayer`
  (envelope-weighted slerp), with hips position reset by `_hipsReset()` —
  `_rest()` alone never restored hips position, which matters once clips
  own it. Clip URLs resolve from the viewer script's own directory
  (`SCRIPT_DIR`), so they work in both the app page and the harness.

- **The attached model is the companion.** The user's uploaded VRM is stored
  byte-for-byte at `app/src/main/assets/avatar.vrm` (26,781,812 bytes; VRM 0.0,
  54 humanoid bones, 10 spring groups, MToon). It replaced the recoloured
  **Sendagaya Shino** placeholder, which was deleted. The viewer and Three.js +
  `@pixiv/three-vrm` bundle moved to `app/src/main/assets/vrm_viewer/`;
  `tools/build.sh` merges `app/src/main/assets` over `app/assets` and passes
  `aapt2 -0 .vrm -0 .glb` so the model is Stored, never deflated.
- **Voice reliability first; audio-true lip-sync second.** Playback always uses
  the normal `TextToSpeech.speak` path, so an `AudioTrack`/audio-focus conflict
  can no longer silence her. `TtsLipSync.java` runs a second TTS engine that
  synthesises the same text to a private WAV; its decoded PCM envelope drives
  the mouth at 50 fps via `AvatarController.audioFrame()` and
  `EvoxaAvatarAPI.audioFrame`, blending `aa/ih/ou/ee/oh` with 0.35 attack and
  0.20 release. If synthesis is slow, `MainActivity` starts the voice after at
  most 0.9 s and the analyser joins when frames are ready. If synthesis fails,
  the text-timeline visemes remain. STOP/barge-in calls `voice.stop()` and
  closes the mouth instantly.
- **Procedural full-body actions.** `evoxa-vrm.js` now has an `ACTION_ALIASES`
  / `ACTION_DUR` / `ACTION_EXPR` library and a `doAction(name, opts)` API for
  dance, wave, hug, kiss, blow_kiss, sleep, wake, sit, stand, jump, spin, bow,
  clap, stretch, laugh, cry, angry, shy, cover_face, heart_hands, peace, salute,
  pray, think, look_around, yawn, sneeze, sing, walk, run, point, shrug, lean,
  hip_sway, fix_hair, nod, shake_head and talk. Clips are additive on the base
  stance, fade in/out, can be interrupted, and are driven by
  `EvoxaAvatar.prototype._poseAction`.
- **Self-directed behaviour.** `AUTO_ACTIONS` plus `_autoAction()` run a varied
  action every 7–20 s while idle (including a short nap), and small hand
  gestures punctuate speech. This removes the old fixed nod-on-every-message
  behaviour.
- **Action tags and instant commands.** `app/assets/js/emotion.js` and
  `EmotionTagParser.java` parse stream-safe `[ACTION:name]` tags alongside the
  emotion tags and strip both from display/TTS. `app.js` triggers actions while
  streaming and has a deterministic `actionFromCommand()` table so "dance",
  "go to sleep", "blow me a kiss", "hug me", "salute" and "stop dancing" work
  instantly and offline. `MainActivity` forwards parsed native action tags to
  `AvatarController.doAction()`; a 5 s dedupe stops the stream and TTS pass
  from starting the same performance twice.
- **Emotion tags, stream-safe.** `app/assets/js/emotion.js` and
  `EmotionTagParser.java` strip `[HAPPY] [THINKING] [SURPRISED] [PLAYFUL]
  [SERIOUS]` from display and TTS while exposing the latest emotion and cue
  offsets. A trailing partial tag is held back during streaming. `app.js`
  applies the emotion to the avatar and resets to neutral after speech.
- **Companion system prompt.** `buildSystem()` now opens with the supplied
  companion prompt: exactly one leading emotion tag, optional mid-reply shift,
  contractions, 1–3 concise spoken sentences, no markdown, URLs, emojis or raw
  symbols, direct personal acknowledgements.
- **Renderer rebuild.** `evoxa-vrm.js` has bust/chest framing, soft
  key/fill/rim lighting, ACES filmic exposure, 60 fps, `removeUnnecessaryVertices`,
  `removeUnnecessaryJoints`, `combineSkeletons`, `combineMorphs`,
  `rotateVRM0`, `frustumCulled = false`, gaze target, natural 2.5–5.5 s blinks
  with double-blinks, breathing/sway, listening lean and micro-nods, thinking
  hand pose, speaking micro-nods, and gestures. The obsolete procedural sailor
  collar is gone.
- **Native presentation layer.** `VrmAvatarView` is a transparent,
  hardware-accelerated WebView; `AvatarController` is exposed to JS as
  `EvoxaAvatarNative` and drives `window.EvoxaAvatarAPI`. `app.js` calls
  `notifyReady()` when the VRM is up. WebGL/model failure still falls back to
  the orb.
- **APK growth.** 27,215,663 bytes because the model ships uncompressed, with
  no network download at runtime.

## Current release highlights (2.7)

- **A real 3D anime companion replaced the procedural figure.** The stage now
  renders the CC0 VRoid sample model **Sendagaya Shino** from
  `app/assets/models/evoxa-girl.vrm` with Three.js + `@pixiv/three-vrm`
  (bundled together in `vendor/three-vrm.min.js`). She has long chestnut hair,
  large brown eyes, a cream sailor-style top with a navy/white sailor collar,
  a royal-blue ribbon, a navy pleated skirt and navy shoes. Her hair and skirt
  run on 17 VRM spring-bone groups, so they settle naturally.
- **Runs fully on the device.** The model, textures and runtime all ship inside
  the APK; nothing is downloaded and no account or key is used. The APK grows
  from 362 KB to 2.6 MB. Loading shows a short **Summoning companion** state;
  any parse/WebGL/timeout failure disposes the module and builds the 2D orb.
- **Voice-linked performance.** `speak(text)` drives VRM expressions
  (`aa`, `oh`, `ee`) from a word/viseme timeline; `stopSpeak()` closes the mouth
  instantly on done, barge-in or STOP. Random blink, `happy` mood, gaze that
  drifts when idle and locks on while listening/speaking, plus idle breathing,
  listening lean, hand-to-collar thinking, a wave, nod, point and shrug.
- **Offline palette bake.** `tools/avatar/bake.py` rebuilt the 15 MB source VRM
  into a 5.1 MB phone model: recoloured hair/eyes/top/skirt/ribbon/shoes,
  downscaled and re-encoded 29 textures, repacked the GLB. The original model
  is CC0; `app/assets/models/CREDITS.txt` records attribution.
- **Fallback preserved.** The 2D orb remains the fallback and the Settings →
  Interface → **3D companion** toggle still selects it. Low-RAM/two-core
  devices keep the orb automatically.
- **Lock-screen wake for scheduled WhatsApp** from 2.6 is unchanged: a due
  alarm wakes the screen briefly so the unlock card is visible and diagnostics
  record whether the phone was locked/awake/full-screen/a11y ready.

## Release highlights (2.6)

- **A procedural 3D companion introduced (replaced in 2.7).**
  `app/assets/js/evoxa3d.js` built a rigged holographic figure on Three.js
  r149. It has been removed; see 2.7 above for the VRM replacement.
- **Interface rebuilt around the stage:** taller stage (226–348 px), accent
  haze, HUD telemetry over the avatar, glass console, compact state pill and
  voice waveform, plus short-screen rules. Settings → Interface → **3D
  companion** turns it off (classic orb) on the next launch.
- **Body language follows the app:** a WhatsApp send nods, wake brightens the
  accent, local actions gesture, and any stop/error/wake state closes the
  mouth immediately.
- **Lock-screen wake for scheduled WhatsApp:** a due alarm wakes the screen
  briefly so the unlock card is visible instead of hidden on a dark screen, and
  records `stage:"due"` with locked/awake/fullScreen/a11y flags in diagnostics.

## Release highlights (2.5)

- **Scheduled sends now launch WhatsApp even with the app closed.** Delivery
  first asks `EvoxaA11yService` to open the chat: an accessibility service is
  bound by the system, so it is exempt from background-activity-launch limits.
  This works with Evoxa swiped away and no overlay permission. If the service is
  not live yet, `WhatsAppSendReceiver` starts `WhatsAppLaunchActivity` directly
  during the alarm broadcast's own activity-start window. A locked or sleeping
  phone still gets the full-screen alert (`WhatsAppLaunchActivity` is
  `showWhenLocked`), because Android requires the user to unlock a secure device.
  The reason for any fallback is recorded in WhatsApp diagnostics.
- **Auto-send is confirmed, not assumed.** The pending send is armed before
  launch. The accessibility watchdog waits for the WhatsApp composer, types only
  when it is empty, taps Send, and reports success only after the composer
  clears. The delivery notification stays until “sent”, and a short-lived
  sent-id record prevents a second tap from sending the same message twice.
- **Deep app actions** (`AppActions.java`): Chrome/Chromium/Brave/Firefox
  incognito (intent extras for every known browser, then an accessibility
  overflow-menu fallback), Google app search, alarms in the user's own Clock app
  (time, weekday selection, label), timers, open-app and generic UI steps.
  Intent-first; Accessibility is only used after Evoxa itself opened the target.
- **Background typed commands** (`CommandNotifier.java`): a persistent,
  low-importance notification with an inline `RemoteInput` reply field, a
  **Talk** voice action, and a launcher shortcut, so a command can be typed while
  the app is closed. Android requires the app to open to process the command;
  tapping the notification does that and Evoxa runs the text immediately.
- **WhatsApp diagnostics** in Settings: accessibility vs service state,
  background-launch/overlay status, pending auto-send record, and the last
  auto-send observations, for debugging device-only failures.
- Everything from 2.3 is unchanged.

## Release highlights (2.3)

- **Scheduled WhatsApp sends now fire with Evoxa closed.** The old receiver
  called `startActivity()` from the background, which Android 10+ silently
  blocks. Delivery now goes through a high-priority notification whose
  `PendingIntent` is launched by the system, which is always allowed.
- **Locked phone support:** when the screen is off or the keyguard is up, the
  notification is also a full-screen intent (`USE_FULL_SCREEN_INTENT`). It wakes
  the screen and opens `WhatsAppLaunchActivity`, which shows the contact and
  message, requests unlock, then opens the chat; Accessibility taps Send. A
  secure lock cannot be bypassed by Android, but everything after unlock is
  automatic.
- **Alarms survive reboot and app updates:** `WhatsAppBootReceiver` re-arms
  stored schedules on `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `TIME_SET` and
  `TIMEZONE_CHANGED`. `MainActivity.onCreate` and every schedule-list read also
  re-arm, recovering alarms cleared by a force-stop or an OEM cleanup.
- **More reliable timing:** schedules use `setAlarmClock`, which is never
  deferred by Doze and wakes the device. `USE_EXACT_ALARM` is declared for
  sideloaded builds, with `canScheduleExactAlarms()` checks and an inexact
  fallback. The settings panel exposes Alerts, Lock-screen alerts, Exact alarms
  and battery-optimization shortcuts and shows their live state.
- **Offline:** no network is needed at fire time. WhatsApp itself queues the
  unsent message until connectivity returns.
- Everything in 2.2 (deterministic WhatsApp parsing, contact resolution,
  ambiguity chooser, aliases, SMS fallback) is unchanged.

## Release highlights (2.2)

- **WhatsApp messaging** works from natural language in both prompt styles:
  “Send Hii message to Maa on WhatsApp” and “Open WhatsApp and send Hii message
  to Maa” (plus Hinglish variants such as “Maa ko Hii message bhej do WhatsApp
  par”). A deterministic parser (`app/assets/js/whatsapp.js`) intercepts these
  turns before the AI/offline brain, so they work without a key and never need
  the cloud model to “understand” the action.
- **On-device contact resolution** (`WhatsAppKit.java`): fuzzy name/token
  matching, deduplication, E.164 normalisation using the configured country code
  then SIM/network country, and detection of WhatsApp vs WhatsApp Business.
  `READ_CONTACTS` is requested lazily the first time a name must be resolved.
- **Ambiguity and failure UX:** duplicate names show an inline chooser (with
  “Someone else” and “Cancel”); a missing contact asks for a number and saves it
  as an alias; a missing message asks what to say; no WhatsApp at all offers SMS;
  invalid numbers and scheduling conflicts are explained — never a silent fail.
- **Prefilled send intents:** `whatsapp://send?phone=…&text=…` (falling back to
  `https://wa.me/…`) opens the right chat with the message ready. When the user
  enables Evoxa Accessibility, `EvoxaA11yService` taps Send automatically and
  broadcasts a `sent` / `timeout` result back to the UI. Without Accessibility
  the chat simply waits for a manual Send tap.
- **Scheduled WhatsApp sends:** “in 10 minutes”, “at 8 pm”, “tomorrow at 9 am”,
  or a full date and time. `WhatsAppKit.schedule()` stores the request in
  `SharedPreferences` and arms an `AlarmManager` exact alarm (with an inexact
  fallback); `WhatsAppSendReceiver` fires it, cleans up, notifies, and performs
  the same prefilled/auto-send flow. Schedules survive app restarts and can be
  listed/cancelled by voice or from Settings.
- **WhatsApp settings panel** (Settings → System → WhatsApp): auto-send toggle,
  default country code, contacts/accessibility/alarms shortcuts, scheduled
  message list with cancel, and saved name→number aliases with forget buttons.
- New native bridge methods: `whatsappContacts`, `requestContacts`,
  `whatsappSend`, `whatsappSchedule`, `whatsappSchedules`, `whatsappCancel`,
  `whatsappCancelAll`, `whatsappStatus`, `whatsappSetCountry`,
  `whatsappOpenAlarmSettings`, `whatsappOpenA11y`.
- New regression test `tools/uitest/whatsapptest.cjs` covers both prompt styles,
  ambiguity, missing contact/message, Hinglish, scheduling, listing, cancelling,
  plain “Open WhatsApp”, the cloud tool path, and parser coverage for clock
  time, date+time and raw numbers.
- Device verification of real contacts permission, WhatsApp intents, alarms and
  accessibility auto-send is still **pending** — no adb/device access here.

## Release highlights (2.1)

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

## WhatsApp implementation (2.5)

**Turn flow**

1. `app.js` `runTurn()` calls the deterministic `tryFastAction()` before any AI
   call. `WA.detect()` in `whatsapp.js` matches send / schedule / list / cancel /
   save-number intents, including “Open WhatsApp and send …” (the leading
   “Open WhatsApp” is stripped) and Hinglish/Devanagari-ish variants.
2. The parser extracts recipient, message and optional time. Message extraction
   is quote-aware; duration/time/date spans are removed before the recipient is
   cleaned. “WhatsApp Maa” with no message stores a pending request and asks what
   to say.
3. `WA.resolve()` calls native `whatsappContacts(query)`. Exact name/token
   matches win; otherwise aliases (`waAliases` in settings) are checked, then the
   UI shows an inline chooser for duplicates or asks for a number.
4. `WA.deliver()` calls native `whatsappSend({number,name,message,autoSend})` or
   `whatsappSchedule({number,name,message,at,autoSend})`. Results are surfaced as
   chat messages, toasts and settings refreshes.

**Native side (`WhatsAppKit.java`)**

- `contacts()` queries `ContactsContract` phones, dedupes by digits, scores name
  matches, returns at most 20 candidates as JSON.
- `waDigits()` prefers the configured country code, then SIM/network country,
  then `PhoneNumberUtils.formatNumberToE164`; strips punctuation.
- `installedPackage()` prefers `com.whatsapp`, then `com.whatsapp.w4b`.
- `send()` (immediate, app in foreground) arms a pending auto-send record (2 min
  expiry) only when Accessibility is enabled, then starts `whatsapp://send`.
  `armPending()` broadcasts `ACTION_WA_ARMED`; the accessibility service listens
  for it and also retries on `onServiceConnected`, so a slow chat open still
  gets auto-sent. The watchdog types into an empty composer, taps Send, and only
  reports `sent` after the composer clears.
- `schedule()` stores items in `SharedPreferences` and calls `armAlarm()`.
  `armAlarm()` uses `setAlarmClock()` (exact, Doze-proof, wakes the device),
  falling back to `setExactAndAllowWhileIdle()` and then `setAndAllowWhileIdle()`
  when exact-alarm access is unavailable. It returns `exact`, `notifications`
  and `fullScreen` so the UI can warn about missing access.
- `restoreAlarms()` re-arms every future schedule and is called from
  `WhatsAppBootReceiver` (boot, package replace, clock/timezone change) and from
  `MainActivity.onCreate`. `listSchedules()` also re-arms while listing. A due
  schedule is fired if it is at most 30 minutes late, otherwise it becomes a
  “Missed scheduled message” notification.
- `WhatsAppSendReceiver` handles `WA_SEND` and `WA_CANCEL`. `fireScheduled()`
  has an at-most-once guard, removes the record, then:
  - arms auto-send whenever Accessibility is enabled and tries a direct chat
    launch only when the phone is unlocked, awake and `SYSTEM_ALERT_WINDOW` is
    granted;
  - otherwise launches `WhatsAppLaunchActivity` through an `AlarmManager`
    `getActivity` `PendingIntent` — the system starts it, so the background
    activity-launch restriction does not apply. When the keyguard is up or the
    screen is off the same intent is also used as a full-screen notification.
  Notifications carry **Open chat** and **Cancel** actions and a stable id;
  `result()` cancels the card only once a send is confirmed.
- `WhatsAppLaunchActivity` (transparent, `showWhenLocked`, `turnScreenOn`) wakes
  the screen, re-arms the pending auto-send, and requests keyguard dismissal.
  After unlock it opens the prefilled WhatsApp chat and finishes; the
  accessibility service taps Send. If WhatsApp is missing it finishes and the
  notification explains why.
- `EvoxaA11yService` watches `com.whatsapp` / `com.whatsapp.w4b`, finds the
  message input and Send control, fills the pending text if needed, taps Send,
  and clears the pending record. It only acts on a fresh, valid pending request;
  the 15-second tapping window starts at the first WhatsApp event, not at arm
  time, so a notification opened minutes later still works. For scheduled sends
  it also opens the chat itself (`launchPendingChat`): a system-bound
  accessibility service is exempt from background-activity-launch limits, so
  this works with Evoxa closed. It refuses to launch while the phone is locked or
  asleep and leaves those cases to `WhatsAppLaunchActivity`.

**Caveats**

- Auto-send requires the user to enable Evoxa in Android Accessibility. Without
  it, the chat opens prefilled and the user taps Send.
- Delivery needs **Notifications** enabled. Scheduled messages are surfaced by a
  notification; if the user denied POST_NOTIFICATIONS there is no UI to open the
  chat when the app is dead. Settings shows “alerts off”.
- On Android 14+, a locked-screen takeover additionally needs **Full-screen
  alerts**. Without it the notification is still posted (heads-up / tray) and
  opens the chat on tap. Settings shows “Lock-screen alerts”.
- A secure lock screen cannot be bypassed by any third-party app. The alarm wakes
  the phone and asks for unlock; the chat opens and auto-sends immediately after
  unlocking. If the user cancels the unlock the card stays available.
- Exact timing needs “Alarms & reminders” access on Android 12+ (the build also
  declares `USE_EXACT_ALARM` for sideloaded installs). Without it the alarm is
  inexact and may be delayed.
- OEM battery savers (Xiaomi/Redmi, Oppo/Realme, Vivo, Samsung) can cancel alarms
  after a swipe-away. The settings panel has **Keep alarms running**, which opens
  the battery-optimization request. A true Android **force stop** clears all
  alarms until Evoxa is opened again; `MainActivity.onCreate` then restores them.
- Reboots and app updates are handled by `WhatsAppBootReceiver`; the schedules
  themselves are in `SharedPreferences` and survive process death.
- Offline sends need no network at fire time: the chat opens and WhatsApp queues
  the message until connectivity returns. Auto-send taps Send while offline just
  like while online.
- Contacts are read on-device only. If permission is denied, Evoxa asks for a
  raw number instead.
- The parser is rule-based. Very unusual phrasings may fall through to the AI
  tool path (`whatsapp_send`), which uses the same resolver and reports
  `not-found` / `ambiguous` / `whatsapp-missing`.
- In 2.5 the send watchdog types into the composer only when it is empty, so an
  unsent draft the user left in the chat is never concatenated or overwritten.
- Chrome/Brave/Firefox honour the incognito intent extras on most builds. If a
  browser ignores them, the accessibility overflow-menu fallback is best-effort:
  OEM skins and Chromium forks rename the menu, and a cold start can take longer
  than the retry window.
- Alarm/timer intents open the user's own Clock app (`AlarmClock.ACTION_*`), so
  labels and weekday support depend on that app. Some OEM clock apps ignore
  weekday/label extras and set a one-shot alarm instead.
- The background command bar is a notification, not an always-on overlay. Android
  requires the app to become visible to process the command, so tapping the
  notification (or its **Talk** action) opens Evoxa and runs the text. It cannot
  silently execute while Evoxa is force-stopped.

## Repository map

| Path | Purpose |
|---|---|
| `app/src/ai/evoxa/app/MainActivity.java` | WebView host, JS bridge, STT/TTS, intents, HTTP |
| `app/src/ai/evoxa/app/EvoxaService.java` | Foreground wake/continuous service (mic type, Stop action) |
| `app/src/ai/evoxa/app/EvoxaA11yService.java` | Optional YouTube ad-skip + WhatsApp Send watchdog + UI-step fallbacks |
| `app/src/ai/evoxa/app/AppActions.java` | Intent-first incognito / Google search / alarm / timer / open-app / UI actions |
| `app/src/ai/evoxa/app/CommandNotifier.java` | Persistent background typed-command notification (`RemoteInput`) |
| `app/src/ai/evoxa/app/WhatsAppKit.java` | Contact lookup, send intents, scheduled sends, pending auto-send |
| `app/src/ai/evoxa/app/WhatsAppSendReceiver.java` | Alarm receiver that fires scheduled WhatsApp sends |
| `app/src/ai/evoxa/app/{ReminderReceiver,ModelStore,…}.java` | Reminders, on-device model metadata |
| `app/assets/js/app.js` | UI state machine, mic tap, voice loop, settings, chat |
| `app/assets/js/whatsapp.js` | WhatsApp intent parser, contact resolution, chooser, scheduling UI |
| `app/assets/js/ai.js` | Provider registry, routing, fallbacks, offline brain, tool help |
| `app/assets/js/bridge.js` | JS ↔ native bridge (+ browser speech fallback, WhatsApp wrappers) |
| `app/src/main/assets/vrm_viewer/evoxa-vrm.js` | VRM companion: rig, expressions, audio lip sync, gaze, gestures |
| `app/src/main/assets/vrm_viewer/three-vrm.min.js` | Bundled Three.js + GLTFLoader + three-vrm 3.6.1 (MIT) |
| `app/src/main/assets/avatar.vrm` | The attached rigged VRM (26.8 MB, Stored uncompressed) |
| `app/src/main/assets/vrm_viewer/CREDITS.txt` | Model attribution and licence |
| `app/assets/js/emotion.js` | Stream-safe emotion tag parser (`window.EvoxaEmotion`) |
| `app/src/ai/evoxa/app/{VrmAvatarView,AvatarController,EmotionTagParser,TtsLipSync}.java` | Transparent avatar WebView, native JS control, tag parser, TTS/WAV/Visualizer lip-sync |
| `app/assets/js/orb.js` | 2D orb visualizer and the visualizer API reference/fallback |
| `app/assets/index.html`, `css/app.css` | HUD UI, avatar stage, settings |
| `tools/build.sh` | aapt2 → javac → D8 → zipalign → apksigner |
| `tools/fetch-tools.sh` | Restores `android.jar` + `r8.jar` (pinned URLs) |
| `tools/uitest/*.cjs` | jsdom regression tests + shipped-asset avatar check |
| `tools/sync.sh` | Commit + pull --rebase + push to GitHub |
| `docs/NATIVE_API.md` | Native bridge reference |

## 3D companion (`evoxa-vrm.js`)

The stage renders the user's attached model. Three.js and `three-vrm` are
bundled locally in `app/src/main/assets/vrm_viewer/`, so nothing loads from the
network. The 2D orb remains the fallback.

- **Model:** `app/src/main/assets/avatar.vrm` (26,781,812 bytes, VRM 0.0, 54
  humanoid bones, 10 spring-bone groups, MToon materials, expressions
  `neutral/a/i/u/e/o/blink/blink_l/blink_r/angry/fun/joy/sorrow/unknown`). It
  is the user's upload stored byte-for-byte; never re-bake or recolour it.
  `CREDITS.txt` records the VRoid Project terms. The old 5.1 MB Shino model and
  `tools/avatar/bake.py` are gone.
- **Boot:** `start()` creates `new window.EvoxaAvatar($('avatar3d'))` unless
  **3D companion** is off or the device reports < 2 GB RAM / ≤ 2 cores. The
  module loads the VRM asynchronously, shows the **Summoning companion** loader,
  then adds `body.has-avatar` on `onReady` and calls
  `EvoxaAvatarNative.notifyReady()`. On init/load/WebGL/timeout failure it calls
  `onFallback`, disposes itself and builds the orb, so the stage never dies.
  `body.avatar-loading` hides the idle orb while loading.
- **Mobile pass:** `VRMUtils.removeUnnecessaryVertices`, `removeUnnecessaryJoints`,
  `combineSkeletons`, `combineMorphs`, `rotateVRM0`; every mesh has
  `frustumCulled = false`; DPR capped at 1.6; 60 fps; ACES filmic exposure with
  soft key/fill/rim and a small accent glow. Camera frames head + chest.
- **Rig/animation:** normalized humanoid bones (hips, spine, chest, upperChest,
  neck, head, shoulders, arms, hands, legs). `_update()` resets the rest pose,
  applies a relaxed stance, state pose, emotion posture, idle breathing/sway and
  gestures, then `vrm.update(dt)` runs expressions and spring bones.
- **Face/lip-sync:** native `TtsLipSync` sends `audioFrame(rms, low, mid, high)`
  from a `Visualizer` on the TTS `AudioTrack`; the JS blends all five visemes
  (`aa/ih/ou/ee/oh`) with 0.35 attack / 0.20 release. If native frames stop for
  420 ms, it uses `speak(text)`'s deterministic word timeline. `stopSpeak()`
  zeroes every viseme and is called on done, barge-in and STOP.
- **Life signs:** randomized 2.5–5.5 s blinks with occasional double-blinks,
  gaze drift at rest, finger tracking, listening lean/micro-nods, thinking hand
  pose, speaking micro-nods tied to amplitude, breathing and weight shift.
- **Emotion:** `setEmotion('happy'|'thinking'|'surprised'|'playful'|'serious')`
  maps to VRM expression weights and head/neck pose. `EmotionTagParser` in JS
  and Java removes tags from display/TTS and feeds the latest emotion.
- **States/gestures:** idle, listening/wake, thinking/responding, speaking and
  offline poses, plus nod, wave, listen, think, point and shrug. Accent changes
  recolour the rim/glow lights (`cyan`, `violet`, `emerald`, `amber`, `rose`).
- **Testing:** `avatarcheck.cjs` validates the GLB/VRM, licence, bones,
  expressions, spring groups, the module API/optimisations, emotion parser,
  native lip-sync wiring and version. The browser preview lives in gitignored
  `build/vrm/`; direct WebGL screenshots are black, so render to a
  `WebGLRenderTarget`, read pixels, flip Y into a 2D canvas.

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
The script currently hardcodes `--version-code 21 --version-name 3.0`; bump both
for every release, then copy `build/Evoxa.apk` to `build/Evoxa-<ver>.apk`,
update `build/install.html`, `README.md`, `EXPORT-README.md`, `SHA256SUMS.txt`
and this file. Rebuild the source/full-project export zips last.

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
node whatsapptest.cjs # WhatsApp sends, both prompt styles, ambiguity, scheduling
node appactiontest.cjs # incognito, Google search, clock alarm/timer, command bar
node avatarcheck.cjs  # avatar VRM, bones, expressions, actions, assets, app wiring
node animationtest.cjs # local dance/sleep/kiss/wave/stop commands and clean text
```

All ten pass as of 3.0. They mock the native layer, so they cannot catch
device-only `SpeechRecognizer`, `AudioRecord`, contacts, alarm or accessibility
failures. The WhatsApp test mocks `whatsappContacts` / `whatsappSend` /
`whatsappSchedule`; real contact matching, alarm delivery and lock-screen
behavior must be checked on a phone.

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
