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

// JS -> Native
EvoxaAvatarNative.notifyReady()                  // VRM is loaded and rendering
```

`TtsLipSync` synthesizes speech to `cacheDir/tts/*.wav`, plays it with an
`AudioTrack`, and pushes Visualizer waveform/FFT frames through
`AvatarController.audioFrame`. If synthesis or Visualizer fails within 6.5 s,
`MainActivity` falls back to `TextToSpeech.speak`; `speak(text)` then drives a
word-timeline viseme animation. `EmotionTagParser` strips tags before either
path and supplies `setEmotion`.

## Known gaps (as of this scaffold)

1. No native llama.cpp runner yet — needs NDK/arm64 build; `EngineFactory`
   returns `StubLlmEngine` until then.
2. `targetSdk` is 34, not 35: the workspace only has the platform-34 `android.jar`.
3. WebView UI copy still lives in `app/assets/js`. Native-facing copy is in
   `res/values/strings.xml`; a single source for JS strings is a follow-up.
4. `evoxa` is not a git repo yet.
