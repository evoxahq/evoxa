# Evoxa native bridge — on-device model API

Status: native scaffold in place, engine = `stub`. Real llama.cpp runner is the
next piece; the interface is frozen so the JS side can be built against it now.

## Files

| File | Purpose |
|---|---|
| `ModelSpec.java` | Pinned artifact: Qwen2.5 1.5B Instruct Q4_K_M GGUF, SHA256, size, min RAM. |
| `ModelStore.java` | State machine `missing / downloading / verifying / ready / corrupt`, file paths, diag overrides. |
| `ModelDownloader.java` | Resumable download to `.part`, SHA256 verify, atomic rename. |
| `LlmEngine.java` | The only brain interface (load / generate-stream / cancel / close). |
| `StubLlmEngine.java` | Honest placeholder: replies are prefixed `[stub]`, streams token by token. |
| `EngineFactory.java` | Single switch point for llama.cpp / MediaPipe / cloud engines. |
| `DiagReceiver.java` | Debug-only test hooks (broadcast). Release builds ignore it. |

## Model artifact (do not point MediaPipe at this)

`qwen2.5-1.5b-instruct-q4_k_m.gguf` is GGUF → runs on **llama.cpp**. MediaPipe /
LiteRT-LM needs `.task` / `.litertlm` bundles. Decision: **llama.cpp is the
primary engine** for this pinned Apache-2.0 artifact; MediaPipe stays a second
engine for LiteRT-format models (Gemma 3n etc.), never for this URL.

## JS bridge (window.EvoxaNative)

```js
EvoxaNative.llmStatus()          // JSON string, no side effects
EvoxaNative.llmDownload()        // idempotent; errors come back as events
EvoxaNative.llmCancel()
EvoxaNative.llmDelete()          // deletes model + .part, resets flags
EvoxaNative.llmGenerate('{"prompt":"hi","maxTokens":256,"id":"r1"}')
EvoxaNative.llmStop()            // cancels the running generation
EvoxaNative.diagState()          // same JSON as llmStatus + {debuggable}
EvoxaNative.diagSet('{"state":"corrupt"}')   // debug builds only
```

### `llmStatus()` shape

```json
{
  "engine": "stub",
  "engineReady": true,
  "model": "qwen2.5-1.5b-instruct-q4_k_m",
  "state": "missing",
  "bytes": 0,
  "expected": 1202590843,
  "sha256": "6a1a2eb6…",
  "url": "https://huggingface.co/…/qwen2.5-1.5b-instruct-q4_k_m.gguf",
  "ramMb": 5834,
  "minRamMb": 4096,
  "canRunOnDevice": true,
  "debug": false,
  "busy": false,
  "diag": { "forcedState": null, "cloudOffline": false }
}
```

`state` is what the UI must render. `engineReady` is about the engine, not the
model: the stub reports `true` while `state` can still be `missing`.

### Events

`window.EvoxaNativeEvent(type, rawJson)` → use `Bridge.on(...)`.

```js
// type = "model"
{"state":"downloading","bytes":48123904,"total":1202590843,"percent":4}
{"state":"verifying"}                    // then "ready" or "corrupt"
{"state":"ready"}
{"state":"corrupt","error":{"code":"checksum","message":"…"}}
{"state":"missing","error":{"code":"storage","message":"…"}}
```

```js
// type = "llm"
{"id":"r1","type":"token","text":"Hello"}
{"id":"r1","type":"done","text":"…","tokens":42,"firstTokenMs":95,"totalMs":1830,"engine":"stub"}
{"id":"r1","type":"error","code":"cancelled","message":"…"}
```

Error codes: `offline`, `http`, `storage`, `checksum`, `io`, `busy`, `cancelled`
(download) and `not_ready`, `cancelled`, `oom`, `native`, `io` (engine).

## WhatsApp bridge (2.3)

All methods return JSON strings; `Bridge` parses them. Numbers are E.164-ish
digits without `+` where WhatsApp expects them.

```js
EvoxaNative.whatsappContacts('maa')       // {ok, contacts:[{name,number,digits,label,contactId}]}
EvoxaNative.requestContacts()             // asks for READ_CONTACTS; emits "contacts"
EvoxaNative.whatsappSend('{"number":"…","name":"Maa","message":"Hi","autoSend":true}')
EvoxaNative.whatsappSchedule('{"number":"…","name":"Maa","message":"Hi","at":1733590000000,"autoSend":true}')
EvoxaNative.whatsappSchedules()           // {ok, schedules:[…], now}
EvoxaNative.whatsappCancel('s1')          // by id, or by name when no id matches
EvoxaNative.whatsappCancelAll()
EvoxaNative.whatsappStatus()              // {contacts, whatsapp, business, a11y, exactAlarms,
                                          //  notifications, fullScreen, battery, countryCode}
EvoxaNative.whatsappSetCountry('91')
EvoxaNative.whatsappOpenAlarmSettings()
EvoxaNative.whatsappOpenNotificationSettings()
EvoxaNative.whatsappOpenFullScreenSettings()
EvoxaNative.whatsappOpenBatterySettings()
EvoxaNative.whatsappOpenA11y()
```

Events:

```js
// type = "contacts"
{"granted":true}
// type = "wa"
{"status":"sent","name":"Maa"}       // accessibility tapped Send
{"status":"opened","name":"Maa"}     // scheduled chat opened directly
{"status":"notified","name":"Maa"}   // scheduled notification/full-screen card posted
{"status":"timeout","name":"Maa"}    // chat opened but Send was not found
{"status":"failed","error":"…"}      // scheduled send failed
```

`whatsappSend` returns `{ok, mode:"auto"|"manual", autoSend, number, name}` or
`{ok:false, error:"bad-number"|"whatsapp-missing"|"open-failed"}`. On
`whatsapp-missing` the JS offers SMS. A pending auto-send record expires after
2 minutes for an immediate send and up to 10 minutes for a scheduled delivery,
so a stale chat cannot be sent by a later accessibility event.

`whatsappSchedule` returns the resolved `at` plus `exact`, `notifications` and
`fullScreen`. `false` on the latter two means the user still has to allow
alerts / lock-screen alerts; the UI warns at schedule time. Scheduled alarms
are re-armed on boot, app update, clock change and app launch. On a locked
phone the system full-screen notification opens `WhatsAppLaunchActivity` after
unlock, then opens the prefilled chat.

## Diagnostics — Tester

Debug build: `tools/build.sh --debug` → `build/Evoxa-debug.apk`.

```bash
adb shell am broadcast -a ai.evoxa.app.DIAG --es state corrupt
adb shell am broadcast -a ai.evoxa.app.DIAG --es state missing
adb shell am broadcast -a ai.evoxa.app.DIAG --es state ready
adb shell am broadcast -a ai.evoxa.app.DIAG --es state clear
adb shell am broadcast -a ai.evoxa.app.DIAG --ei ramMb 2048      # test RAM gate
adb shell am broadcast -a ai.evoxa.app.DIAG --ez cloudOffline true
adb shell am broadcast -a ai.evoxa.app.DIAG --ez clearAll true
```

Forced state wins over the real one until `state clear` / `clearAll`. Forcing
`corrupt` does **not** touch the file, so you can flip back to `ready` without
re-downloading. All of this is refused when `debuggable=false`.

The same hooks are exposed in-app via `diagSet` for UI-UX's hidden diagnostics
screen (long-press version).


## Avatar bridge (window.EvoxaAvatarNative and window.EvoxaAvatarAPI)

`AvatarController` is exposed to the page as `EvoxaAvatarNative`; the web app
exposes the renderer side as `window.EvoxaAvatarAPI`. The native assistant calls
the latter for every TTS/emotion change.

```js
// Native -> JS (implemented by app.js; idempotent and safe before load)
EvoxaAvatarAPI.setState('idle'|'listening'|'thinking'|'speaking'|'offline')
EvoxaAvatarAPI.setEmotion('happy'|'thinking'|'surprised'|'playful'|'serious')
EvoxaAvatarAPI.audioFrame(rms, low, mid, high)   // 0..1, ~50 Hz
EvoxaAvatarAPI.lookAt(x, y)                      // -1..1
EvoxaAvatarAPI.speak(text)                       // text-timeline fallback
EvoxaAvatarAPI.stopSpeak()                       // closes the mouth instantly
EvoxaAvatarAPI.gesture('nod'|'wave'|'listen'|'think'|'point'|'shrug')
EvoxaAvatarAPI.doAction('dance'|'hug'|'kiss'|'sleep'|'bow'|...)  // procedural clip
EvoxaAvatarAPI.setAuto(true|false)                // self-directed idle actions

// JS -> Native
EvoxaAvatarNative.notifyReady()                  // VRM is loaded and rendering
```

Playback always goes through the normal `TextToSpeech.speak` path, so audio
focus problems can never silence her. `TtsLipSync` runs a second engine that
synthesizes the same text to `cacheDir/tts/*.wav`, decodes the PCM and pushes
envelope frames (~50 Hz) through `AvatarController.audioFrame`. The voice starts
after at most 0.9 s even if analysis is slower, and lip-sync joins when frames
arrive. If synthesis fails, `speak(text)` drives the word-timeline fallback.
`EmotionTagParser` strips both emotion tags and `[ACTION:name]` tags before
either path, supplies `setEmotion`, and forwards actions to
`AvatarController.doAction`.

### Actions

`doAction(name, opts)` fades a procedural clip in on top of the base stance,
`opts.duration` overrides its natural length, and any new action interrupts the
current one. Names are normalised, so `heart hands`, `heart-hands` and
`heart_hands` all resolve. Idle behaviour is autonomous by default: a varied
action every 7–20 s (with an occasional short nap) and small gestures while
speaking. `setAuto(false)` disables that.

The companion prompt may emit one `[ACTION:name]` tag per reply; `app.js` also
matches common spoken requests deterministically, so actions work offline and
without model cooperation.

### Studio rendering & motion clips (3.0)

The renderer is created with `antialias: true`, `powerPreference:
"high-performance"`, pixel ratio capped at 2.5, `outputColorSpace =
SRGBColorSpace` and `toneMapping = NoToneMapping` (ACES blew the MToon
palette to white). Lighting is exactly one soft key —
`DirectionalLight(0xffffff, 1.0)` at (1, 1.5, 2) — plus
`AmbientLight(0xffffff, 0.25)`; the old hemisphere/fill/rim/point stack is
gone. On load, every texture gets the maximum anisotropy the GPU offers.

Nine real humanoid `.vrma` clips ship in `vrm_viewer/animations/`
(idle, thinking, talking, greeting, dance, clap, sleepy, stretch, walk).
`_bakeClip()` retargets each onto the normalized skeleton with a
world-delta bake (sample the source clip, replay world-space deltas from
bind pose, hips offset from the first frame, facing correction when the
source faces the other way). An `AnimationMixer` then cross-fades state
clips (`crossFadeTo(next, 0.45, true)`): idle ↔ thinking (THINKING) ↔
talking (SPEAKING), with greeting on wave. `vrm.update(dt)` still runs
after `mixer.update(dt)`, so spring bones and blinking ride the clips.
Calibrated pose actions (hug, kiss, bow…) blend over the clip pose by
their envelope. If a clip fails to load, the procedural pose layer is the
fallback.

## Known gaps (as of this scaffold)

1. No native llama.cpp runner yet — needs NDK/arm64 build; `EngineFactory`
   returns `StubLlmEngine` until then.
2. `targetSdk` is 34, not 35: the workspace only has the platform-34 `android.jar`.
3. WebView UI copy still lives in `app/assets/js`. Native-facing copy is in
   `res/values/strings.xml`; a single source for JS strings is a follow-up.
4. `evoxa` is not a git repo yet.
