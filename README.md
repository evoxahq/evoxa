# Evoxa

**A JARVIS-class personal AI for Android — free models, on-device voice, real device control.**

Evoxa is a native Android app with a custom HUD-style interface. A real 3D anime companion — a rigged VRM rendered on-device with three.js — hosts the screen. She breathes, blinks, holds your gaze, leans in to listen, thinks, lip-syncs every spoken answer from the actual TTS waveform, and changes expression and body language with the emotion of each reply. Evoxa listens for a wake word, controls your phone through real Android intents, sees through your camera, remembers you, and routes every request through free-tier AI providers with an offline brain as the safety net.

- **No subscription. No account. No tracking.**
- **APK:** [`build/Evoxa.apk`](build/Evoxa.apk) (11.8 MB, signed, Android 8.0+, version 7.0 / code 56)
- **Release copy:** [`build/Evoxa-7.0.apk`](build/Evoxa-7.0.apk)

---

## Backup and handoff

Source is mirrored to GitHub at [`evoxahq/evoxa`](https://github.com/evoxahq/evoxa) (private). If a session or model hits its limit mid-task, the next one can clone the repo, read [`HANDOFF.md`](HANDOFF.md), and continue.

- `tools/sync.sh "what changed"` — commit, pull, and push.
- `git pull` — pick up work done from another machine or model.
- `tools/fetch-tools.sh` — restore the Android build toolchain after a fresh clone.

---

## Install

1. Copy `Evoxa.apk` to your phone (USB, cloud drive, or `adb install -r build/Evoxa.apk`).
2. Tap the APK and allow **Install unknown apps** for the app you opened it from.
3. Open Evoxa. Grant **Microphone**, **Camera**, and **Notifications** when asked.
4. On the welcome screen, choose **Built-in** to start with no API key, or paste a free provider key for faster replies.

> The APK is signed with the project's self-signed release key. Android will warn about an unknown developer — that is expected for a sideloaded app.

### Verify the download

```
sha256  f9b7f308bb8a1c9d65ecaab5b39ff65d58151fb611b25a80a7ee228f9f0ca1d3
```

APK signing certificate SHA-256:
`F3:BF:69:D0:12:6C:A4:91:61:95:9C:A1:8A:18:2F:56:B7:C3:48:1E:B0:BF:73:DF:36:93:30:11:7F:15:6A:97`

---

## Free brains (optional keys)

Evoxa works with **no key at all** through a built-in free brain, but a free key unlocks faster replies, vision, coding, and live web answers.

| Provider | Free key | Best for |
|---|---|---|
| **Built-in (Evoxa Free)** | **None** | Instant setup; text-only; about 1 reply/45 s, 100/day |
| **Google Gemini** | https://aistudio.google.com/app/apikey | Best all-round + vision + 1,500 req/day |
| **Groq** | https://console.groq.com/keys | Fastest responses (GPT-OSS 120B / 20B) |
| **Cerebras** | https://cloud.cerebras.ai | Ultra-low latency |
| **OpenRouter** | https://openrouter.ai/keys | Many free models with one key |
| **Mistral** | https://console.mistral.ai/api-keys | Free experiment tier |

Keys are stored only in the app's local WebView storage on your phone and sent directly to the provider you choose. There is no Evoxa server.

**Recommended setup:** start with the built-in brain, then add **Gemini** and **Groq** when you want speed and vision. Evoxa auto-falls back across providers when one is rate-limited or down. The built-in brain sends prompts to Pollinations; keys and prompts are never sent through an Evoxa server.

---

## Release highlights (3.3)

- **Eight native system capabilities**, additive in
  `ai.evoxa.app.capabilities` (Java — this build has no Kotlin/Gradle
  toolchain) behind one router, `EvoxaCapabilityRouter`, reached from the
  existing tool protocol via `Bridge.capability(tool, json)`:
  app control (fuzzy/alias launch, list, app-info, home/back/recents),
  browser (URL, search engines, Custom-Tab-capable tabs), volume
  (media/ring/alarm/notification/call, set/adjust/mute with memory),
  brightness (get/set 0–100%, auto toggle — `WRITE_SETTINGS` reported as
  permission guidance, never a crash), power (battery/charging/health/
  temperature/saver, lock screen + power dialog via Accessibility, saver
  settings), files (MediaStore search by name/category, recent files,
  storage summary, open by content URI), screenshot (Accessibility
  `takeScreenshot` on API 30+, global-action fallback on API 28–29, saved
  to Pictures/Evoxa; `analyze:true` attaches a downscaled preview to the
  next brain round as a real vision image), clipboard (copy/read/clear
  with the Android 10+ foreground-read caveat spoken honestly).
  `capabilities_status` reports READY vs NEEDS_PERMISSION per capability.
  Deterministic offline phrases cover brightness, lock, screenshot,
  volume, clipboard and battery+storage; everything else goes through the
  brain/tools, so nothing existing changed behaviour.
- **Requested actions actually play (3.2 fix, kept).** State changes no
  longer cancel a running dance/performance clip — see HANDOFF.md.

## Release highlights (3.0)

- **Studio-clarity rendering.** The washed-out white face in 2.9 had three
  stacked causes, all fixed: the renderer now runs with MSAA on
  (`antialias: true`) and a pixel-ratio cap of 2.5 instead of 1.6 (that cap
  was the blur on hi-dpi phones); tone mapping is `NoToneMapping` — ACES was
  blowing the MToon cel colours out; and the six-light stack (ambient +
  hemisphere + key + fill + cyan rim + cyan point) is gone, replaced by
  exactly one `DirectionalLight(0xffffff, 1.0)` at (1, 1.5, 2) plus a
  whisper of `AmbientLight(0xffffff, 0.25)`. Every texture also gets the
  GPU's maximum anisotropy, so eyes and outfit stay razor-sharp.
- **Real humanoid motion, not sine waves.** Nine genuine `.vrma` skeletal
  clips ship in `vrm_viewer/animations/` (idle, thinking, talking, greeting,
  dance, clap, sleepy, stretch, walk). A world-delta bake retargets them
  onto this rig at load — frame-independent, so Mixamo/Unity/VRMA exports
  all land correctly — and an `AnimationMixer` state machine cross-fades
  between them (`crossFadeTo(next, 0.45, true)`) as she idles, thinks,
  speaks and greets. Spring-bone hair/clothes still update right after the
  mixer, and blinking/lip-sync are untouched.
- **The calibrated pose library stays, blended over the clips.** Hug, kiss,
  bow, salute, heart hands and the rest still play exactly as tuned, now
  easing in and out over the running clip pose instead of fighting it.
- **Everything from 2.9 is intact.** Reliable `TextToSpeech.speak` playback
  with parallel WAV analysis for lip-sync, emotion tags, `[ACTION:name]`
  performances, offline action commands, wake word, barge-in/STOP, WhatsApp
  sends and schedules, memory and device actions.

## What it can do

### Talk and listen
- **A real 3D companion on the stage.** The attached rigged VRM (54 humanoid bones, 10 spring-bone groups, MToon cel-shading) is rendered on-device at 60 fps with three.js + `@pixiv/three-vrm`. She breathes, blinks at natural intervals (with occasional double-blinks), follows your finger, leans in while listening, thinks with a hand raised, and lip-syncs from the actual TTS waveform — all five visemes, fast attack and smooth release, closing instantly on STOP or barge-in. Ask her to dance, sleep, kiss, hug, bow, salute or just wave, and she performs it on her own rig; when nothing is happening she stretches, looks around or takes a short nap on her own. Emotion tags from the LLM drive her brows, cheeks, gaze and posture. Her hair and clothes run on spring bones. Turn her off in **Settings → Interface → 3D companion** for the classic orb; low-RAM devices keep the orb automatically.
- Streaming chat with a live "reactor" orb that responds to your voice level (the orb is also the visual fallback).
- Native Android **text-to-speech** (choose any installed voice, rate, pitch).
- Native **speech recognition** with live partial results and automatic retry after transient errors.
- **Tap once to talk continuously.** A single tap starts a hands-free session: after every spoken answer Evoxa listens again automatically, and silence just restarts the recognizer.
- **Interrupt any time.** Start speaking while Evoxa is answering *or still thinking*, and it cancels the request and hears you (echo-cancelled barge-in, toggle in **Voice**). You can also tap the mic or the red **STOP** button.
- **STOP really cancels.** The red **STOP** button appears while thinking, listening and speaking. It aborts the in-flight brain request, hides the spinner, suppresses late answers, and works in text/standby mode as well as voice. The notification **Stop** action does the same.
- **Works in the background.** A continuous session keeps listening when you leave the app, and the ongoing notification has a **Stop** action. Wake word runs in the background too.
- **Microphone permission:** tapping the mic requests access and starts listening automatically once allowed.
- **Hands-free follow-up:** optional Voice setting that listens again after a spoken answer, so you can keep the conversation going. Says “Go ahead…” and stops after six turns or silence.
- **Wake word:** long-press the mic button to arm it, then say **"Evoxa"** + your command. Long-press again to disable.
- **Voice diagnostics:** the Voice panel reports microphone/speech-engine status and includes **Test microphone**, **Test voice** and **Copy voice log**.
- **Phone voice input fallback:** if the embedded recognizer keeps returning "no match" (common on some vendor ROMs), Evoxa prefers the Google engine, retries once with minimal settings, then opens the phone's own voice-input screen automatically. You can also force this with **Voice → Phone voice input**.
- **Background wake:** when armed, a low-priority foreground service keeps listening while Evoxa is backgrounded or the screen is off. A persistent notification shows when it is active.

### Control the phone
Ask naturally — the model emits a tool call and the native layer performs it:

- Open any installed app: *"Open YouTube"*, *"Launch WhatsApp"*
- **Play a specific YouTube video:** *"Open YouTube and play Syahi"* resolves the song and opens the video directly with autoplay
- **Skip YouTube ads:** optional accessibility helper taps the visible “Skip ad” button, even while Evoxa is in the background
- Spotify search/play and Google Maps navigation
- **WhatsApp messages:** *"Send Hii message to Maa on WhatsApp"* or *"Open WhatsApp and send Hii message to Maa"*. Evoxa resolves contacts (with an inline chooser for duplicates), opens the chat, and — with Accessibility enabled — types the message, taps Send, and confirms the composer cleared. Missing contacts trigger a number request; the number is remembered for next time.
- **Scheduled WhatsApp sends:** *"Send Hello to Maa on WhatsApp in 10 minutes"*, *"WhatsApp Papa at 8 pm saying I'll be late"*, *"Send this tomorrow at 9 am"*, or a full date and time. At fire time Evoxa opens WhatsApp and auto-sends even when the app is closed; it re-arms after a reboot or app update and works offline (WhatsApp queues the message). On a locked phone the chat opens as soon as you unlock. Scheduled messages can be listed or cancelled by voice.
- **Incognito browsing:** *"Open Chrome in incognito"*, *"Open google.com in incognito"*, *"Search cheap flights in incognito"*. Works with Chrome, Chromium, Brave and Firefox, with an Accessibility menu fallback for browsers that ignore the intent.
- **Google app search:** *"Search best phones on Google"* opens the Google app with the query.
- **Clock alarms and timers:** *"Set an alarm for 7:30 am"*, *"Wake me up at 6:45 pm on weekdays labelled Gym"*, *"Set a timer for 10 minutes"*. These use your own Clock app, so its labels and weekday options apply.
- **Type commands from anywhere:** enable the command bar in Settings to get a persistent notification with an inline text field, a **Talk** voice action, and a launcher shortcut. Typing a command opens Evoxa and runs it, so you can use Evoxa with the keyboard while the app is closed.
- Open links, dial numbers, compose SMS
- Set system alarms and timers
- Schedule notifications and reminders
- Flashlight on/off, media play/pause/next, volume control
- Read battery, storage, RAM, network, screen and volume telemetry
- Copy to clipboard, open the share sheet, vibrate
- Open Android settings pages
- Live web search / weather through DuckDuckGo Lite, Wikipedia and wttr.in

### See
- Point the camera, capture a frame, and ask about it.
- Requires a vision-capable route: **Gemini** (default) or a vision model on Groq/OpenRouter.

### Remember
- Long-term facts stored on-device and injected into every system prompt.
- Notes and tasks with a memory panel.
- Conversation history, export/import backup via clipboard.
- Everything lives in local storage; clearing app data erases it.

### Work modes
- **AUTO** — balanced and proactive.
- **DEEP** — structured, thorough reasoning and complete code.
- **BRIEF** — answers under 120 words unless asked for depth.

### Built-in and offline brains
Out of the box, the keyless built-in brain handles open conversation, with a rate limit. If the network is also unavailable, the deterministic offline brain still handles:
- Time, date, and math
- Device status and battery
- Notes, tasks, memory
- Timers, alarms, and reminders
- Opening apps and basic device actions

---

## Architecture

```
app/
  AndroidManifest.xml
  src/ai/evoxa/app/
    MainActivity.java      WebView shell, TTS, continuous STT, intents,
                           alarms/reminders, streaming HTTP, JS bridge
    VrmAvatarView.java     Transparent, hardware-accelerated avatar WebView
    AvatarController.java  Native → JS avatar control surface
    EmotionTagParser.java  Stream-safe [HAPPY]/[THINKING]/… tag parser
    TtsLipSync.java        Synthesize-to-WAV, AudioTrack playback and
                           Visualizer mouth frames
    ReminderReceiver.java   Notification receiver for reminders
    WhatsAppKit.java        Contact lookup, chat intents, scheduling,
                            boot/restore, notifications, auto-send records
    WhatsAppSendReceiver.java  Alarm receiver that fires a scheduled WhatsApp send
    WhatsAppBootReceiver.java  Re-arms schedules after reboot / app update
    WhatsAppLaunchActivity.java  Lock-screen full-screen delivery screen
    AppActions.java         Incognito, Google search, clock alarm/timer,
                            open-app and generic UI actions
    CommandNotifier.java    Persistent background typed-command notification
    EvoxaService.java       Foreground service for background wake/continuous voice
    EvoxaA11yService.java   Optional YouTube skip-ad + WhatsApp Send watchdog
                            + UI-step fallbacks
  res/                      Adaptive launcher icon, theme, strings
  assets/
    index.html              HUD layout
    css/app.css             Full visual system, responsive phone layout
    js/bridge.js            Native <-> web bridge + browser fallback
    js/markdown.js          Tiny safe Markdown renderer
    js/emotion.js           Stream-safe emotion tag parser and cues
    js/orb.js               Canvas voice reactor and visualizer fallback
    js/ai.js                Provider routing, SSE streaming, tool protocol,
                            web search, offline brain
    js/whatsapp.js          WhatsApp parser, contact resolution, scheduling UI
    js/app.js               App state, voice, memory, settings, camera, UI
    fonts/                  Bundled Orbitron + Space Grotesk
  src/main/assets/
    avatar.vrm              The attached rigged VRM (stored uncompressed)
    vrm_viewer/
      evoxa-vrm.js          Companion rig: bones, expressions, lip sync, gestures
      three-vrm.min.js      Bundled Three.js + three-vrm runtime
      CREDITS.txt           Model attribution and licence
tools/
  build.sh                  aapt2 -> javac -> d8 -> zip -> zipalign -> apksigner
  zipalign.py               4-byte alignment without Android build tools
  android.jar, r8.jar       Build dependencies
  uitest/                   jsdom smoke tests (boot, offline reply, tool calls)
```

**Design choices**

- One `Activity` + `WebView` keeps the APK tiny and the UI fast to iterate.
- The UI is served from `https://evoxa.local` through `shouldInterceptRequest`, so it is a secure origin (camera/mic APIs work) with no local web server.
- Network calls go through the native bridge (`HttpURLConnection`), which avoids WebView CORS restrictions and supports SSE line streaming.
- Tool protocol is plain text — `<tool name="...">{json}</tool>` — so it works with any chat model, including small free ones.
- No AndroidX, no Gradle, no third-party runtime dependencies.

---

## Build from source

Requirements: JDK 17, `aapt2`, `apksigner`, `zip`, `python3`, and the bundled `tools/android.jar` + `tools/r8.jar`.

```bash
cd evoxa
./tools/build.sh
# -> build/Evoxa.apk
```

The script compiles resources, links assets, compiles Java, dexes with D8, packages, aligns, and signs with `evoxa.keystore` (created on first build; password `evoxa-release`).

### Tests

```bash
cd tools/uitest
node run.cjs        # boot, onboarding, offline reply
node tooltest.cjs   # full tool-call round trip (note -> result -> answer)
node actiontest.cjs # "open YouTube and play Syahi" resolves a video URL
node voicetest.cjs  # mic tap, partials, reply, TTS, hands-free follow-up
node stoptest.cjs   # STOP aborts thinking (button, notification, voice barge)
node braintest.cjs  # keyless built-in provider + Groq reasoning request
node whatsapptest.cjs # WhatsApp sends, both prompt styles, ambiguity, scheduling
node appactiontest.cjs # incognito, Google search, alarm/timer, command bar
node avatarcheck.cjs  # VRM rig, emotions, actions, lip-sync and native wiring
node animationtest.cjs # offline dance/sleep/kiss/wave/stop commands and clean text
```

All tests run the real UI in jsdom with mocked speech/canvas/audio. The voice and stop tests drive native STT/TTS/HTTP events end to end. The companion is a WebGL/VRM pipeline, so `avatarcheck.cjs` validates the shipped model, rig, expressions, action clips, emotion parser, TTS analyser and native wiring instead of rasterising it in Node; the browser preview used during development is kept out of the repository.

---

## Permissions and why

| Permission | Purpose |
|---|---|
| `INTERNET` | Talk to free AI providers and fetch live web results |
| `RECORD_AUDIO` | Voice input and wake word |
| `CAMERA` | Vision and in-app camera preview |
| `POST_NOTIFICATIONS` | Reminders and alerts |
| `VIBRATE` | Haptic feedback |
| `READ_CONTACTS` | Resolve WhatsApp recipient names on-device (optional until you message someone) |
| `SET_ALARM` / `SCHEDULE_EXACT_ALARM` / `USE_EXACT_ALARM` | Alarms, timers and on-time scheduled WhatsApp sends |
| `RECEIVE_BOOT_COMPLETED` | Re-arms scheduled messages after a reboot |
| `USE_FULL_SCREEN_INTENT` | Shows a due scheduled message on the lock screen |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | Optional prompt so OEM battery savers do not cancel alarms |
| `MODIFY_AUDIO_SETTINGS` | Volume and media control |
| `QUERY_ALL_PACKAGES` | Find and launch installed apps by name |
| `WAKE_LOCK` | Keep the session alive during actions |
| `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MICROPHONE` | Keep wake-word and continuous voice sessions alive in the background |
| `SYSTEM_ALERT_WINDOW` | Optional “display over other apps” so a scheduled chat can open directly while Evoxa is backgrounded |
| `BIND_ACCESSIBILITY_SERVICE` (optional, user-enabled) | Tap YouTube's “Skip ad” button, type and tap Send in a WhatsApp chat Evoxa just opened, and use in-app UI fallbacks for incognito/Clock. Declared app-specific; it ignores other apps |

No SMS-reading, location, or background location access is requested. SMS opens the composer only. WhatsApp contacts are read only when you ask Evoxa to message someone and never leave the phone.

---

## Known limitations

- **Voice input** uses Android's `SpeechRecognizer` engine. Evoxa ranks available engines (Google app first, AIS last) and uses the phone's default language instead of forcing a locale tag, which caused the Android System Intelligence engine to answer "no match". If it still never returns words, open **Voice** and use **Copy voice log** or **Phone voice input**.
- **Phone voice input** opens a separate Android voice screen, so hands-free follow-up and wake word stay on the embedded engine (or are skipped while the screen is open).
- **Wake word** uses `SpeechRecognizer` in continuous restart mode. Battery use is noticeable; arm it when you need it. Recognition quality depends on the speech service installed on the phone.
- **Built-in brain** is free and keyless but rate-limited to roughly one reply every 45 seconds and 100 replies/day per network. Add a free provider key for instant replies. It is text-only, so vision needs Gemini or an OpenRouter vision model.
- **Vision** needs a vision-capable route (Gemini by default). A Groq-only setup with the default text model will decline image questions.
- **Free tiers** have rate limits and can change. Evoxa falls back automatically, but all providers can be exhausted at once.
- **Offline mode** is rule-based, not a local LLM — capable but not a full conversational model.
- **Scheduled WhatsApp delivery** does not need Evoxa to be open. At the scheduled time a system alarm fires and Evoxa opens WhatsApp through a system-launched activity (directly when unlocked with overlay permission). With Accessibility enabled Evoxa types and taps Send and keeps the alert until it confirms the send; without it the chat opens with the message ready. A secure lock screen cannot be bypassed by Android — the message opens after you unlock. Allow **Notifications**, **Alarms & reminders**, and (Android 14+) **Full-screen alerts**; on Xiaomi/Oppo/Vivo also allow autostart or “no battery restrictions”. Offline sends are queued by WhatsApp itself.
- **Incognito fallback** uses Accessibility when a browser ignores incognito intent extras. It is best-effort: a very slow cold start or an OEM-renamed overflow menu can miss the retry window; the intent path normally handles Chrome, Chromium, Brave and Firefox.
- **Clock alarms/timers** open your own Clock app, so weekday/label support depends on that app. Some OEM clocks ignore extras and create a one-shot alarm.
- **Background command bar** is a notification with inline reply, not an overlay. Android makes the app visible to process the command, so tapping the notification or **Talk** opens Evoxa; it cannot run while Evoxa is force-stopped.
- **No cloud sync.** Backups are manual (clipboard export/import).
- Tested via jsdom and static verification; it has not been run on a physical Android device in this environment.

---

## Privacy

- API keys never leave your device except in requests to the provider you selected.
- Chat history, memory, notes, and tasks are stored in the WebView's local storage.
- There is no analytics, telemetry, account system, or Evoxa backend.
- Clearing Evoxa's app data removes everything.

---

## Credits

- Companion model: **AvatarSample_A** by the VRoid Project, supplied by the
  user and stored byte-for-byte as `app/src/main/assets/avatar.vrm`. Its
  embedded VRM terms allow use by everyone, modification and redistribution.
  See `app/src/main/assets/vrm_viewer/CREDITS.txt`.
- Renderer: [three.js](https://threejs.org) and
  [@pixiv/three-vrm](https://github.com/pixiv/three-vrm), both MIT, bundled in
  `app/src/main/assets/vrm_viewer/three-vrm.min.js`.

---

Built for Android 8.0+ (API 26), targeting Android 14 (API 34).
