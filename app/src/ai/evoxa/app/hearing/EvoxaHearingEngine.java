package ai.evoxa.app.hearing;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import ai.evoxa.app.voice.SherpaHindiStt;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

/**
 * EVOXA 9.1 Unified Hearing Engine ("EvoxaHearingEngine").
 * Single shared audio capture, VAD, AudioQualityMetrics, RecognitionRouter,
 * language/Hinglish config, TTS echo protection, barge-in detection, and session lifecycle
 * used across Chat Composer, Dedicated Voice Page, Digital Assistant Overlay, and Wake Word.
 */
public final class EvoxaHearingEngine {

    public enum State {
        IDLE("idle"),
        REQUESTING_PERMISSION("requesting_permission"),
        CHECKING_LANGUAGE("checking_language"),
        INITIALIZING_MIC("initializing_mic"),
        MIC_READY("mic_ready"),
        LISTENING("listening"),
        SPEECH_DETECTED("speech_detected"),
        TRANSCRIBING("transcribing"),
        PROCESSING("processing"),
        FINAL_READY("final_ready"),
        BARGE_IN_PENDING("barge_in_pending"),
        BARGE_IN_REJECTED("barge_in_rejected"),
        BARGE_IN_CONFIRMED("barge_in_confirmed"),
        RECOVERING("recovering"),
        INTERRUPTED("interrupted"),
        MIC_UNAVAILABLE("mic_unavailable"),
        RECOGNITION_FAILED("recognition_failed"),
        COMPLETED("completed");

        public final String wire;
        State(String w) { this.wire = w; }
    }

    public interface Sink {
        void onState(State state, String uiSource, long sessionId, Bundle meta);
        void onPartial(String text, long sessionId, String detectedLang);
        void onFinal(JSONObject resultPayload);
        void onAudioLevel(float levelNorm, double dbFs, String vadState);
        void onQualityWarning(String code, String message);
        void onError(int code, String reason, String uiSource, long sessionId);
        void onWakeHeard(String fullText, String command);
        void onBargeIn(String uiSource);
    }

    private final Context appCtx;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AudioPreprocessor preproc = new AudioPreprocessor();
    private final AudioQualityMetrics metrics = new AudioQualityMetrics();
    private final ExecutorService bgPool = Executors.newCachedThreadPool();

    private final AtomicLong sessionSeq = new AtomicLong(0L);
    private volatile long activeSessionId = 0L;
    private volatile String activeUi = "chat_composer";
    private volatile State currentState = State.IDLE;
    private volatile Sink activeSink = null;

    // Config updated from JS Settings
    private volatile String engineMode = "auto";      // auto | on_device | cloud
    private volatile String languageMode = "auto";    // auto | explicit
    private volatile String preferredLang = "en-IN";  // e.g. en-IN, hi-IN, en-US
    private volatile String scriptPref = "mixed";     // mixed | original | hinglish
    private volatile String patienceMode = "balanced";// quick | balanced | patient
    private volatile boolean allowCloudFallback = true;
    private volatile boolean privacyLocalOnly = false;
    private volatile String groqKey = "";
    private volatile String whisperUrl = "";
    private volatile boolean handsFreeMode = false;
    private volatile boolean bargeInEnabled = true;
    private volatile boolean wakeMode = false;
    private volatile String wakePhrase = "Hey EVOXA";
    private final ArrayList<String> customVocab = new ArrayList<>();

    // Active native recognizer & capture pipe resources
    private SpeechRecognizer recognizer;
    private String selectedRecognizerEngine = "default";
    private volatile boolean capturing = false;
    private volatile boolean awaitingFinal = false;
    private volatile AudioRecord activeRecord;
    private volatile OutputStream pipeWriteStream;
    private Thread captureThread;
    private AudioFocusRequest focusReq;

    // Barge-in / TTS echo isolation state
    private volatile boolean ttsPlaying = false;
    private volatile boolean assistantBusy = false;
    private volatile long ttsEndedAtMs = 0L;
    private volatile boolean bargeActive = false;
    private volatile AudioRecord bargeRecord;
    private Thread bargeThread;
    private volatile Runnable preemptOtherMicOwnerHook;

    // Timing & telemetry (EVOXA 9.2 extended diagnostics)
    private volatile long sessionStartMs = 0L;
    private volatile long firstPartialMs = -1L;
    private volatile long finalResultMs = -1L;
    private volatile long lastPartialAtMs = 0L;
    private volatile long lastSpeechActivityMs = 0L;
    private volatile long recognitionEndpointMs = 0L;
    private volatile long ttsStartedAtMs = 0L;
    private volatile long bargeCandidateCount = 0L;
    private volatile long bargeConfirmedCount = 0L;
    private volatile String lastPartialText = "";
    private volatile String longestSubstantivePartial = "";
    private volatile String ttsCancelReason = "none";
    private volatile String lastDetectedLang = "";
    private volatile int lastErrorCode = 0;
    private volatile int retryCount = 0;
    private volatile int attemptIndex = 0;
    private volatile int recoveryAttempts = 0;
    // Bounded wake-word recovery: avoids the ~5s restart loop when the recognizer
    // keeps failing (service unavailable, busy mic, recurring ERROR_CLIENT).
    private static final int MAX_WAKE_FAILURE_STREAK = 5;
    private static final long WAKE_MAX_BACKOFF_MS = 30000L;
    private static final long WAKE_MIN_RESTART_GAP_MS = 700L;
    private volatile int wakeFailureStreak = 0;
    private volatile boolean wakeAutoStopped = false;
    private volatile int wakeRestartCount = 0;
    private Runnable scheduledWakeRestart = null;
    private long wakeRestartToken = 0L;
    private volatile long lastWakeSessionStartedAtMs = 0L;
    private volatile int staleCallbackRejects = 0;
    private volatile int falseInterruptionCount = 0;
    private volatile int missedInterruptionCount = 0;
    private volatile long vadEventsCount = 0L;
    private volatile long ttsStopLatencyMs = -1L;
    private volatile long lastBargeConfirmedAtMs = 0L;
    private volatile String bargeInDecision = "none";
    private volatile String bargeInReason = "";
    private volatile String lastTranscriptOriginal = "";
    private volatile boolean diagnosticCaptureRunning = false;
    private volatile boolean disablePipeForSession = false;
    private volatile boolean directCaptureViaSherpa = false;
    private volatile RecognitionCapabilityManager.SupportReport activeCapReport = new RecognitionCapabilityManager.SupportReport();
    private volatile byte[] pendingBargePreRoll = null;

    private static final String HEARING_PREFS = "evoxa_hearing_cfg";
    private static final String HEARING_CFG_KEY = "cfg_json_v1";

    public EvoxaHearingEngine(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        initDefaultVocab();
        // Restore last JS configure() snapshot so a restarted process (pill /
        // background start) uses the same engine, language and keys as the
        // in-app composer instead of defaults.
        try {
            String saved = appCtx.getSharedPreferences(HEARING_PREFS, Context.MODE_PRIVATE)
                    .getString(HEARING_CFG_KEY, "");
            if (saved != null && !saved.isEmpty()) {
                configure(new JSONObject(saved));
            }
        } catch (Throwable ignored) { }
    }

    private void initDefaultVocab() {
        String[] base = new String[] {
            "EVOXA", "Hey EVOXA", "Gemini", "Groq", "OpenRouter", "Mistral",
            "DeepSeek", "Qwen", "Qwen 3.5", "Gemma 3", "Gemma 4", "SmolLM2",
            "LiteRT", "AI Overview", "Web Intelligence", "VoiceInteractionService"
        };
        customVocab.clear();
        customVocab.addAll(Arrays.asList(base));
    }

    public synchronized void setSink(Sink sink) {
        this.activeSink = sink;
    }

    public void setPreemptOtherMicOwnerHook(Runnable hook) {
        this.preemptOtherMicOwnerHook = hook;
    }

    public void notifyBusyState(boolean busy) {
        this.assistantBusy = busy;
    }

    public boolean isBargeActive() {
        return bargeActive;
    }

    public void notifyTtsState(boolean playing) {
        this.ttsPlaying = playing;
        if (playing) {
            this.ttsStartedAtMs = SystemClock.elapsedRealtime();
            this.ttsCancelReason = "active";
        } else {
            this.ttsEndedAtMs = SystemClock.elapsedRealtime();
            if (lastBargeConfirmedAtMs > 0L) {
                long delta = SystemClock.elapsedRealtime() - lastBargeConfirmedAtMs;
                if (delta >= 0L && delta < 2000L) ttsStopLatencyMs = delta;
                lastBargeConfirmedAtMs = 0L;
            }
        }
    }

    public void configure(JSONObject cfg) {
        if (cfg == null) return;
        if (cfg.has("engineMode")) engineMode = cfg.optString("engineMode", "auto");
        if (cfg.has("languageMode")) languageMode = cfg.optString("languageMode", "auto");
        if (cfg.has("preferredLang")) preferredLang = cfg.optString("preferredLang", "en-IN");
        if (cfg.has("scriptPref")) scriptPref = cfg.optString("scriptPref", "mixed");
        if (cfg.has("patienceMode")) patienceMode = cfg.optString("patienceMode", "balanced");
        if (cfg.has("allowCloudFallback")) allowCloudFallback = cfg.optBoolean("allowCloudFallback", true);
        if (cfg.has("privacyLocalOnly")) privacyLocalOnly = cfg.optBoolean("privacyLocalOnly", false);
        if (cfg.has("groqKey")) groqKey = cfg.optString("groqKey", "");
        if (cfg.has("whisperUrl")) whisperUrl = cfg.optString("whisperUrl", "");
        if (cfg.has("bargeIn")) bargeInEnabled = cfg.optBoolean("bargeIn", true);
        if (cfg.has("wakePhrase")) wakePhrase = cfg.optString("wakePhrase", "Hey EVOXA");
        if (cfg.has("vocab")) {
            JSONArray va = cfg.optJSONArray("vocab");
            initDefaultVocab();
            if (va != null) {
                for (int i = 0; i < va.length() && i < 32; i++) {
                    String s = va.optString(i, "").trim();
                    if (!s.isEmpty() && !customVocab.contains(s)) customVocab.add(s);
                }
            }
        }
        persistHearingCfg(cfg);
    }

    private void persistHearingCfg(JSONObject cfg) {
        try {
            JSONObject merged;
            android.content.SharedPreferences sp = appCtx.getSharedPreferences(HEARING_PREFS, Context.MODE_PRIVATE);
            String previous = sp.getString(HEARING_CFG_KEY, "");
            try {
                merged = previous != null && !previous.isEmpty() ? new JSONObject(previous) : new JSONObject();
            } catch (Throwable ignored2) {
                merged = new JSONObject();
            }
            java.util.Iterator<String> kit = cfg.keys();
            while (kit.hasNext()) {
                String k = kit.next();
                merged.put(k, cfg.get(k));
            }
            sp.edit().putString(HEARING_CFG_KEY, merged.toString()).apply();
        } catch (Throwable ignored) { }
    }

    public long getActiveSessionId() { return activeSessionId; }
    public State getState() { return currentState; }
    public boolean isCapturing() { return capturing; }

    public synchronized void startSession(String uiSource, boolean wake, boolean handsFree, Sink sink) {
        startSessionInternal(uiSource, wake, handsFree, sink, false);
    }

    private synchronized void startSessionInternal(String uiSource, boolean wake, boolean handsFree, Sink sink, boolean autoWakeRestart) {
        if (sink != null) this.activeSink = sink;
        cancelScheduledWakeRestart();
        if (wake) {
            lastWakeSessionStartedAtMs = SystemClock.elapsedRealtime();
            if (!autoWakeRestart) {
                wakeFailureStreak = 0;
                wakeAutoStopped = false;
                wakeRestartCount = 0;
            } else {
                wakeRestartCount++;
            }
        }
        // Stop any EVOXA 10.2 voice session or legacy barge mic cleanly BEFORE acquiring mic
        Runnable ph = this.preemptOtherMicOwnerHook;
        if (ph != null) {
            try { ph.run(); } catch (Throwable ignored) { }
        }
        // Stop any previous barge-in or recognition mic cleanly BEFORE starting new session (zero hardware mic contention!)
        stopBargeMonitorAndJoin(280);
        stopSessionInternal(true, false);

        if (appCtx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            emitState(State.REQUESTING_PERMISSION, uiSource, 0L);
            return;
        }
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && am.isMicrophoneMute()) {
                emitState(State.MIC_UNAVAILABLE, uiSource, 0L);
                emitError(SpeechRecognizer.ERROR_AUDIO, "Microphone is muted by Android privacy switch.", uiSource, 0L);
                return;
            }
        } catch (Throwable ignored) { }

        final long sid = sessionSeq.incrementAndGet();
        this.activeSessionId = sid;
        this.activeUi = (uiSource != null && !uiSource.isEmpty()) ? uiSource : "chat_composer";
        this.wakeMode = wake;
        this.handsFreeMode = handsFree;
        this.retryCount = 0;
        this.recoveryAttempts = 0;
        this.attemptIndex = 0;
        this.lastErrorCode = 0;
        this.firstPartialMs = -1L;
        this.finalResultMs = -1L;
        this.lastPartialAtMs = 0L;
        this.lastSpeechActivityMs = 0L;
        this.recognitionEndpointMs = 0L;
        this.lastPartialText = "";
        this.longestSubstantivePartial = "";
        this.lastDetectedLang = "";
        this.disablePipeForSession = false;
        this.sessionStartMs = SystemClock.elapsedRealtime();

        long silMs = resolveSilenceCompleteMs(patienceMode, wake);
        preproc.setSilenceTimeoutMs(silMs);
        preproc.reset();

        emitState(State.CHECKING_LANGUAGE, activeUi, sid);

        bgPool.execute(() -> {
            if (sid != activeSessionId) return;
            RecognitionCapabilityManager.SupportReport cap = RecognitionCapabilityManager.inspectCapability(
                    appCtx, engineMode, languageMode, preferredLang, privacyLocalOnly, attemptIndex);
            activeCapReport = cap;
            if (sid != activeSessionId) return;

            emitState(State.INITIALIZING_MIC, activeUi, sid);

            // Cloud Whisper direct ONLY when user explicitly chose cloud & privacyLocalOnly is off
            boolean useCloudDirect = "cloud".equals(engineMode) && !privacyLocalOnly && !wake && !groqKey.isEmpty();
            // sherpa-onnx Hindi (offline, ₹0) direct capture: explicit sherpa/on_device,
            // or auto mode for Hindi/multilingual preferences. Wake keeps SpeechRecognizer.
            boolean useSherpaDirect = !wake && !useCloudDirect && SherpaHindiStt.assetsPresent(appCtx)
                    && ("sherpa".equals(engineMode) || "on_device".equals(engineMode)
                        || ("auto".equals(engineMode) && isHindiPreferred()));
            directCaptureViaSherpa = useSherpaDirect;
            // Pipe AudioRecord ONLY when post-barge pre-roll exists AND selected engine is NOT on-device API / AiAi
            boolean useBargePipe = Build.VERSION.SDK_INT >= 33 && !wake && !disablePipeForSession
                    && pendingBargePreRoll != null && cap != null && !cap.useOnDeviceApi && !"on_device".equals(engineMode);
            if (useCloudDirect || useSherpaDirect) {
                startDirectAudioCaptureOnly(sid);
            } else if (useBargePipe) {
                startPipeCaptureAndRecognizer(sid);
            } else {
                // Default for ALL standard voice sessions: let Android SpeechRecognizer own the mic natively!
                // Eliminates dual-AudioRecord mic contention, -90 dBFS silent buffers, and ERROR_CLIENT (5).
                pendingBargePreRoll = null;
                startStandardSpeechRecognizerWithPreflight(sid);
            }
        });
    }

    private void cancelScheduledWakeRestart() {
        wakeRestartToken++;
        Runnable r = scheduledWakeRestart;
        scheduledWakeRestart = null;
        if (r != null) main.removeCallbacks(r);
    }

    /**
     * Schedules a single, non-overlapping wake-word restart with a minimum gap between
     * attempts. Engine failures back off exponentially and stop after a bounded streak,
     * so a broken speech service can never trap the app in an endless ~5s restart loop.
     */
    private void scheduleWakeRestart(final String ui, final Sink sink, final long sid,
                                     long baseDelayMs, boolean failure) {
        if (sid != activeSessionId || !wakeMode) return;
        long delay = Math.max(0L, baseDelayMs);
        if (failure) {
            wakeFailureStreak++;
            if (wakeFailureStreak > MAX_WAKE_FAILURE_STREAK) {
                wakeAutoStopped = true;
                wakeMode = false;
                cancelScheduledWakeRestart();
                metrics.audioInputOwner = "none";
                emitState(State.RECOGNITION_FAILED, ui, sid);
                emitError(SpeechRecognizer.ERROR_CLIENT,
                        "Wake word listening stopped after repeated recognizer errors. Tap to retry or switch to On-Device.",
                        ui, sid);
                return;
            }
            delay = Math.min(WAKE_MAX_BACKOFF_MS, 800L * (1L << (wakeFailureStreak - 1)));
        }
        long sinceStart = SystemClock.elapsedRealtime() - lastWakeSessionStartedAtMs;
        if (sinceStart >= 0L && sinceStart + delay < WAKE_MIN_RESTART_GAP_MS) {
            delay = WAKE_MIN_RESTART_GAP_MS - sinceStart;
        }
        cancelScheduledWakeRestart();
        final long token = wakeRestartToken;
        final Runnable r = new Runnable() {
            @Override public void run() {
                if (token != wakeRestartToken) return;
                scheduledWakeRestart = null;
                if (sid != activeSessionId || !wakeMode) return;
                startSessionInternal(ui, true, false, sink, true);
            }
        };
        scheduledWakeRestart = r;
        main.postDelayed(r, delay);
    }

    public synchronized void stopSession(boolean userCancelled) {
        stopSessionInternal(true, userCancelled);
    }

    public void interruptForBargeOrUser() {
        notifyTtsState(false);
        stopBargeMonitor();
        stopSessionInternal(true, false);
        emitState(State.INTERRUPTED, activeUi, activeSessionId);
    }

    private synchronized void stopSessionInternal(boolean cancelRecognizerToo, boolean emitInterrupted) {
        cancelScheduledWakeRestart();
        capturing = false;
        awaitingFinal = false;
        activeSessionId = sessionSeq.incrementAndGet(); // invalidate in-flight async callbacks immediately

        if (captureThread != null) {
            captureThread.interrupt();
            captureThread = null;
        }
        closePipeSafely();
        releaseAudioRecordSafely();
        preproc.releaseHardwareEffects();
        abandonAudioFocus();

        if (cancelRecognizerToo) {
            main.post(() -> {
                if (recognizer != null) {
                    try { recognizer.cancel(); } catch (Exception ignored) { }
                    try { recognizer.destroy(); } catch (Exception ignored) { }
                    recognizer = null;
                }
            });
        }
        preproc.clearSessionBuffer();
        if (emitInterrupted) {
            emitState(State.INTERRUPTED, activeUi, activeSessionId);
        } else {
            emitState(State.IDLE, activeUi, activeSessionId);
        }
    }

    private String resolveInputRoute() {
        boolean bt = false;
        boolean wired = false;
        String label = "Built-in Mic";
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                AudioDeviceInfo[] devs = am.getDevices(AudioManager.GET_DEVICES_INPUTS);
                for (AudioDeviceInfo d : devs) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                        bt = true;
                        label = "Bluetooth Headset (" + d.getProductName() + ")";
                    } else if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_USB_HEADSET) {
                        wired = true;
                        label = "Wired/USB Mic";
                    }
                }
            }
        } catch (Throwable ignored) { }
        metrics.bluetoothConnected = bt;
        metrics.wiredHeadsetConnected = wired;
        metrics.outputRouteName = resolveOutputRoute();
        return label;
    }

    private String resolveOutputRoute() {
        String out = "Built-in Speaker";
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null) {
                AudioDeviceInfo[] devs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                for (AudioDeviceInfo d : devs) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                        metrics.bluetoothConnected = true;
                        return "Bluetooth Audio (" + d.getProductName() + ")";
                    } else if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || t == AudioDeviceInfo.TYPE_USB_HEADSET) {
                        metrics.wiredHeadsetConnected = true;
                        return "Wired Headset";
                    } else if (t == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) {
                        out = "Earpiece";
                    }
                }
            }
        } catch (Throwable ignored) { }
        return out;
    }

    private static long resolveSilenceCompleteMs(String profile, boolean wake) {
        if (wake) return 850L;
        if ("quick".equals(profile)) return 900L;
        if ("patient".equals(profile)) return 2400L;
        if ("long_explanation".equals(profile)) return 3200L;
        if ("slow".equals(profile)) return 2600L;
        if ("multilingual".equals(profile)) return 1900L;
        if ("noisy".equals(profile)) return 2000L;
        return 1500L; // balanced / normal conversation — responsive endpointing
    }

    private static long resolveSilencePossibleMs(String profile, boolean wake) {
        if (wake) return 550L;
        if ("quick".equals(profile)) return 650L;
        if ("patient".equals(profile)) return 1700L;
        if ("long_explanation".equals(profile)) return 2300L;
        if ("slow".equals(profile)) return 1900L;
        if ("multilingual".equals(profile)) return 1400L;
        if ("noisy".equals(profile)) return 1400L;
        return 1100L;
    }

    private void requestAudioFocusSafe() {
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null || Build.VERSION.SDK_INT < 26) return;
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
            focusReq = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
                    .setAudioAttributes(attrs)
                    .setWillPauseWhenDucked(false)
                    .build();
            am.requestAudioFocus(focusReq);
        } catch (Throwable ignored) { }
    }

    private void abandonAudioFocus() {
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && focusReq != null && Build.VERSION.SDK_INT >= 26) {
                am.abandonAudioFocusRequest(focusReq);
                focusReq = null;
            }
        } catch (Throwable ignored) { }
    }

    private void startPipeCaptureAndRecognizer(final long sid) {
        try {
            int rate = AudioPreprocessor.TARGET_SAMPLE_RATE;
            int minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            String fmtErr = AudioPreprocessor.validateFormat(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, minBuf);
            if (fmtErr != null) {
                startStandardSpeechRecognizerWithPreflight(sid);
                return;
            }
            int src = MediaRecorder.AudioSource.VOICE_RECOGNITION;
            int bufSize = Math.max(minBuf * 2, rate * 2 / 5);
            AudioRecord rec = new AudioRecord(src, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                rec = new AudioRecord(MediaRecorder.AudioSource.MIC, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
                src = MediaRecorder.AudioSource.MIC;
            }
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                startStandardSpeechRecognizerWithPreflight(sid);
                return;
            }

            final ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            final ParcelFileDescriptor readFd = pipe[0];
            final OutputStream writeStream = new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1]);

            activeRecord = rec;
            pipeWriteStream = writeStream;
            metrics.reset(rate, 1, bufSize,
                    src == MediaRecorder.AudioSource.VOICE_COMMUNICATION ? "VOICE_COMMUNICATION" : "VOICE_RECOGNITION",
                    resolveInputRoute());
            preproc.attachHardwareEffects(rec.getAudioSessionId(), src == MediaRecorder.AudioSource.VOICE_COMMUNICATION, metrics);

            rec.startRecording();
            if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                closePipeSafely();
                try { readFd.close(); } catch (Exception ignored) { }
                releaseAudioRecordSafely();
                startStandardSpeechRecognizerWithPreflight(sid);
                return;
            }

            requestAudioFocusSafe();
            capturing = true;
            awaitingFinal = true;
            emitState(State.MIC_READY, activeUi, sid);

            final AudioRecord captureRec = rec;
            captureThread = new Thread(() -> runPcmCaptureLoop(sid, captureRec, writeStream, true), "evoxa-hearing-pcm");
            captureThread.start();

            main.post(() -> {
                if (sid != activeSessionId || !capturing) {
                    try { readFd.close(); } catch (Exception ignored) { }
                    return;
                }
                Intent ri = buildRecognitionIntent(readFd);
                launchNativeSpeechRecognizer(sid, ri, readFd);
            });
        } catch (Throwable t) {
            startStandardSpeechRecognizerWithPreflight(sid);
        }
    }

    private void startDirectAudioCaptureOnly(final long sid) {
        try {
            int rate = AudioPreprocessor.TARGET_SAMPLE_RATE;
            int minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            int bufSize = Math.max(minBuf * 2, rate * 2 / 5);
            AudioRecord rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                rec.release();
                emitState(State.MIC_UNAVAILABLE, activeUi, sid);
                emitError(SpeechRecognizer.ERROR_AUDIO, "Unable to initialize microphone hardware.", activeUi, sid);
                return;
            }
            activeRecord = rec;
            metrics.reset(rate, 1, bufSize, "VOICE_RECOGNITION", resolveInputRoute());
            preproc.attachHardwareEffects(rec.getAudioSessionId(), false, metrics);
            rec.startRecording();
            if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                releaseAudioRecordSafely();
                emitState(State.MIC_UNAVAILABLE, activeUi, sid);
                emitError(SpeechRecognizer.ERROR_AUDIO, "Microphone hardware is busy with another app.", activeUi, sid);
                return;
            }
            requestAudioFocusSafe();
            capturing = true;
            awaitingFinal = true;
            emitState(State.MIC_READY, activeUi, sid);
            emitState(State.LISTENING, activeUi, sid);
            captureThread = new Thread(() -> runPcmCaptureLoop(sid, rec, null, false), "evoxa-hearing-cloud");
            captureThread.start();
        } catch (Throwable t) {
            emitState(State.MIC_UNAVAILABLE, activeUi, sid);
            emitError(SpeechRecognizer.ERROR_AUDIO, String.valueOf(t.getMessage()), activeUi, sid);
        }
    }

    private void startStandardSpeechRecognizerWithPreflight(final long sid) {
        releaseAudioRecordSafely();
        closePipeSafely();
        abandonAudioFocus();
        metrics.reset(16000, 1, 0, "SYSTEM_RECOGNIZER", resolveInputRoute());
        metrics.audioInputOwner = "android_speech_recognizer";
        metrics.captureStarted = true;
        capturing = true;
        awaitingFinal = true;
        main.post(() -> {
            if (sid != activeSessionId) return;
            Intent ri = buildRecognitionIntent(null);
            launchNativeSpeechRecognizer(sid, ri, null);
        });
    }

    private void runPcmCaptureLoop(long sid, AudioRecord rec, OutputStream pipeOut, boolean hasNativeRecognizer) {
        short[] chunk = new short[320]; // 20ms @ 16kHz
        boolean listeningEmitted = !hasNativeRecognizer;
        long lastLevelEmit = 0L;
        try {
            // Flush any opening words captured during two-stage barge-in confirmation FIRST so they are never lost!
            byte[] rollBytes = pendingBargePreRoll;
            pendingBargePreRoll = null;
            if (pipeOut != null && rollBytes != null && rollBytes.length > 0) {
                try {
                    pipeOut.write(rollBytes);
                } catch (Throwable ignored) { }
            }
            while (capturing && sid == activeSessionId) {
                int n = rec.read(chunk, 0, chunk.length);
                if (n < 0) {
                    emitError(SpeechRecognizer.ERROR_AUDIO, "Microphone read interrupted (" + n + ").", activeUi, sid);
                    break;
                }
                if (n == 0) continue;

                boolean guardTts = ttsPlaying || (SystemClock.elapsedRealtime() - ttsEndedAtMs < 220);
                AudioPreprocessor.FrameAnalysis fa = preproc.processFrame(chunk, n, metrics, guardTts);

                if (!listeningEmitted && !guardTts) {
                    listeningEmitted = true;
                    emitState(State.LISTENING, activeUi, sid);
                }
                if (!fa.warningCode.isEmpty()) {
                    Sink s = activeSink;
                    if (s != null) main.post(() -> s.onQualityWarning(fa.warningCode, fa.warningMessage));
                }
                if (fa.vadEvent == AudioPreprocessor.VadEvent.SPEECH_START) {
                    vadEventsCount++;
                    emitState(State.SPEECH_DETECTED, activeUi, sid);
                } else if (fa.vadEvent == AudioPreprocessor.VadEvent.END_OF_SPEECH) {
                    vadEventsCount++;
                }
                long now = SystemClock.elapsedRealtime();
                if (now - lastLevelEmit >= 75) {
                    lastLevelEmit = now;
                    Sink s = activeSink;
                    if (s != null) {
                        final float lvl = fa.levelNorm;
                        final double db = fa.dbFs;
                        final String vs = metrics.vadState;
                        main.post(() -> s.onAudioLevel(lvl, db, vs));
                    }
                }
                if (pipeOut != null && fa.processedLeBytes.length > 0) {
                    try {
                        pipeOut.write(fa.processedLeBytes);
                    } catch (Throwable pipeBroken) {
                        // Pipe consumer closed cleanly after final/endOfSpeech
                        break;
                    }
                }
                // In pure cloud mode OR diagnostic end-of-speech trigger
                if (!hasNativeRecognizer && fa.vadEvent == AudioPreprocessor.VadEvent.END_OF_SPEECH) {
                    capturing = false;
                    emitState(State.TRANSCRIBING, activeUi, sid);
                    byte[] wav = preproc.buildSessionWav();
                    if (directCaptureViaSherpa) {
                        runSherpaTranscription(sid, wav);
                    } else {
                        runCloudFallbackTranscription(sid, wav, "Cloud Whisper");
                    }
                    break;
                }
            }
        } catch (Throwable ignored) {
        } finally {
            closePipeSafely();
        }
    }

    private Intent buildRecognitionIntent(ParcelFileDescriptor audioPipeRead) {
        Intent ri = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        ri.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        ri.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        ri.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
        ri.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, appCtx.getPackageName());

        RecognitionCapabilityManager.SupportReport cap = activeCapReport;
        String langTag = (cap != null && cap.selectedLocale != null && !cap.selectedLocale.isEmpty())
                ? cap.selectedLocale
                : resolveRecognitionLanguageTag();
        ri.putExtra(RecognizerIntent.EXTRA_LANGUAGE, langTag);
        ri.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, langTag);

        boolean explicitOfflineOnly = "on_device".equals(engineMode);
        boolean minimalExtras = (cap != null && cap.preferMinimalExtras);
        if (explicitOfflineOnly) {
            ri.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
        }

        // Always keep adaptive endpointing patience across profiles so Android SpeechRecognizer
        // does not slice off pauses or trailing words mid-sentence.
        long completeSil = resolveSilenceCompleteMs(patienceMode, wakeMode);
        long posSil = resolveSilencePossibleMs(patienceMode, wakeMode);
        long minLen = wakeMode ? 550L : ("long_explanation".equals(patienceMode) ? 2400L : ("patient".equals(patienceMode) || "slow".equals(patienceMode) ? 1800L : 1400L));
        ri.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, completeSil);
        ri.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, posSil);
        ri.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, minLen);

        if (!minimalExtras && Build.VERSION.SDK_INT >= 33) {
            if (cap == null || !cap.useOnDeviceApi) {
                ri.putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY);
                if (!customVocab.isEmpty()) {
                    ri.putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, new ArrayList<>(customVocab));
                }
            }
            if (cap != null && cap.allowLangDetection && "auto".equals(languageMode) && attemptIndex == 0) {
                ri.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true);
                ArrayList<String> allowed = new ArrayList<>();
                allowed.add("en-IN");
                allowed.add("hi-IN");
                allowed.add("en-US");
                ri.putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES, allowed);
                if (Build.VERSION.SDK_INT >= 34 && cap.allowLangSwitch) {
                    ri.putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED);
                    ri.putStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES, allowed);
                }
            }
            if (audioPipeRead != null) {
                ri.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, audioPipeRead);
                ri.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1);
                ri.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT);
                ri.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, AudioPreprocessor.TARGET_SAMPLE_RATE);
            }
        }
        return ri;
    }

    private String resolveRecognitionLanguageTag() {
        if ("explicit".equals(languageMode) && preferredLang != null && !preferredLang.trim().isEmpty()) {
            return preferredLang.trim();
        }
        if (preferredLang != null && !preferredLang.trim().isEmpty() && !"auto".equals(preferredLang)) {
            return preferredLang.trim();
        }
        String sys = Locale.getDefault().toLanguageTag();
        if (sys == null || sys.isEmpty() || "und".equals(sys)) return "en-IN";
        return sys;
    }

    private ComponentName pickBestNativeRecognizer() {
        ComponentName best = null;
        int bestScore = -1;
        try {
            List<ResolveInfo> services = appCtx.getPackageManager().queryIntentServices(
                    new Intent(RecognitionService.SERVICE_INTERFACE), 0);
            for (ResolveInfo ri : services) {
                if (ri.serviceInfo == null || ri.serviceInfo.packageName == null) continue;
                String pkg = ri.serviceInfo.packageName;
                String name = ri.serviceInfo.name;
                if (name == null || appCtx.getPackageName().equals(pkg)) continue; // never bind self circularly
                int score = pkg.equals("com.google.android.googlequicksearchbox") ? 100
                        : pkg.equals("com.google.android.tts") ? 85
                        : (pkg.contains("google") && !pkg.equals("com.google.android.as")) ? 70
                        : (!pkg.contains("google")) ? 40 : 10;
                if (score > bestScore) {
                    bestScore = score;
                    best = new ComponentName(pkg, name);
                }
            }
        } catch (Throwable ignored) { }
        return best;
    }

    private void launchNativeSpeechRecognizer(final long sid, final Intent ri, final ParcelFileDescriptor readFdToClose) {
        if (sid != activeSessionId) {
            staleCallbackRejects++;
            if (readFdToClose != null) try { readFdToClose.close(); } catch (Exception ignored) { }
            return;
        }
        boolean explicitOnDevice = "on_device".equals(engineMode);
        RecognitionCapabilityManager.SupportReport cap = activeCapReport;
        boolean useOnDevice = explicitOnDevice || (cap != null && cap.useOnDeviceApi);
        try {
            if (recognizer != null) {
                try { recognizer.destroy(); } catch (Exception ignored) { }
                recognizer = null;
            }
            if (useOnDevice) {
                if (Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(appCtx)) {
                    recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(appCtx);
                    selectedRecognizerEngine = "android_on_device";
                } else {
                    emitState(State.RECOGNITION_FAILED, activeUi, sid);
                    emitError(SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE,
                            "On-device Android offline speech pack is unavailable on this device. Switch Engine to Automatic or download an offline pack.",
                            activeUi, sid);
                    if (readFdToClose != null) try { readFdToClose.close(); } catch (Exception ignored) { }
                    return;
                }
            } else {
                if (!SpeechRecognizer.isRecognitionAvailable(appCtx)) {
                    emitState(State.RECOGNITION_FAILED, activeUi, sid);
                    emitError(SpeechRecognizer.ERROR_CLIENT, "No speech recognition service is available on this device.", activeUi, sid);
                    if (readFdToClose != null) try { readFdToClose.close(); } catch (Exception ignored) { }
                    return;
                }
                ComponentName chosen = (cap != null) ? cap.selectedComponent : pickBestNativeRecognizer();
                recognizer = chosen != null
                        ? SpeechRecognizer.createSpeechRecognizer(appCtx, chosen)
                        : SpeechRecognizer.createSpeechRecognizer(appCtx);
                selectedRecognizerEngine = (chosen != null) ? chosen.flattenToShortString() : "system_default";
                if (cap != null) cap.selectedEngine = selectedRecognizerEngine;
            }

            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {
                    if (sid != activeSessionId) { staleCallbackRejects++; return; }
                    emitState(State.MIC_READY, activeUi, sid);
                    emitState(State.LISTENING, activeUi, sid);
                }

                @Override public void onBeginningOfSpeech() {
                    if (sid != activeSessionId) { staleCallbackRejects++; return; }
                    lastSpeechActivityMs = SystemClock.elapsedRealtime();
                    emitState(State.SPEECH_DETECTED, activeUi, sid);
                }

                @Override public void onRmsChanged(float rmsdB) {
                    if (sid != activeSessionId) return;
                    if (activeRecord == null) {
                        float lvl = Math.max(0f, Math.min(1f, (rmsdB + 2f) / 12f));
                        double estDb = Math.max(-90.0, Math.min(-2.0, -55.0 + rmsdB * 3.5));
                        metrics.captureStarted = true;
                        metrics.dbFs = Math.round(estDb * 10.0) / 10.0;
                        metrics.normalizedLevel = lvl;
                        metrics.vadState = lvl > 0.22f ? "SPEECH" : "SILENCE";
                        Sink s = activeSink;
                        if (s != null) s.onAudioLevel(lvl, metrics.dbFs, metrics.vadState);
                    }
                }

                @Override public void onBufferReceived(byte[] buffer) { }

                @Override public void onEndOfSpeech() {
                    if (sid != activeSessionId) { staleCallbackRejects++; return; }
                    capturing = false;
                    recognitionEndpointMs = SystemClock.elapsedRealtime();
                    emitState(State.TRANSCRIBING, activeUi, sid);
                }

                @Override public void onPartialResults(Bundle partialResults) {
                    if (sid != activeSessionId || !awaitingFinal || partialResults == null) {
                        if (sid != activeSessionId) staleCallbackRejects++;
                        return;
                    }
                    ArrayList<String> list = partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    String txt = (list != null && !list.isEmpty()) ? list.get(0) : "";
                    if (txt != null && !txt.trim().isEmpty()) {
                        String trimmed = txt.trim();
                        lastPartialAtMs = SystemClock.elapsedRealtime();
                        lastSpeechActivityMs = lastPartialAtMs;
                        lastPartialText = trimmed;
                        if (trimmed.split("\\s+").length >= longestSubstantivePartial.split("\\s+").length
                                || trimmed.length() > longestSubstantivePartial.length()) {
                            longestSubstantivePartial = trimmed;
                        }
                        if (firstPartialMs < 0) firstPartialMs = lastPartialAtMs - sessionStartMs;
                        String dl = partialResults.getString(SpeechRecognizer.DETECTED_LANGUAGE, "");
                        if (!dl.isEmpty()) lastDetectedLang = dl;
                        Sink s = activeSink;
                        if (s != null) s.onPartial(txt, sid, dl);
                    }
                }

                @Override public void onResults(Bundle results) {
                    if (sid != activeSessionId) { staleCallbackRejects++; return; }
                    awaitingFinal = false;
                    capturing = false;
                    metrics.audioInputOwner = "none";
                    releaseAudioRecordSafely();
                    closePipeSafely();
                    abandonAudioFocus();
                    finalResultMs = SystemClock.elapsedRealtime() - sessionStartMs;

                    ArrayList<String> alts = results != null ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                    float[] confs = results != null ? results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES) : null;
                    String dl = results != null ? results.getString(SpeechRecognizer.DETECTED_LANGUAGE, "") : "";
                    if (!dl.isEmpty()) lastDetectedLang = dl;

                    String rawTop = (alts != null && !alts.isEmpty()) ? alts.get(0) : "";
                    if (wakeMode) {
                        if (rawTop != null && matchesWake(rawTop)) {
                            wakeFailureStreak = 0;
                            wakeRestartCount = 0;
                            cancelScheduledWakeRestart();
                            String cmd = stripWake(rawTop);
                            Sink s = activeSink;
                            if (s != null) s.onWakeHeard(rawTop, cmd);
                        } else {
                            scheduleWakeRestart(activeUi, activeSink, sid, 550L, false);
                        }
                        return;
                    }

                    // Protect trailing words clipped between onPartialResults and onResults
                    String reconciledTop = AudioPreprocessor.reconcileFinalWithPartial(rawTop, longestSubstantivePartial);
                    if (reconciledTop != null && !reconciledTop.isEmpty() && alts != null && !alts.isEmpty()
                            && !reconciledTop.equals(rawTop)) {
                        alts.set(0, reconciledTop);
                    }
                    String top = (alts != null && !alts.isEmpty()) ? alts.get(0) : reconciledTop;

                    if (top == null || top.trim().isEmpty()) {
                        if (!longestSubstantivePartial.trim().isEmpty() && longestSubstantivePartial.trim().split("\\s+").length >= 2) {
                            ArrayList<String> recAlts = new ArrayList<>();
                            recAlts.add(longestSubstantivePartial.trim());
                            lastTranscriptOriginal = longestSubstantivePartial.trim();
                            emitState(State.PROCESSING, activeUi, sid);
                            JSONObject recPayload = buildResultPayload(sid, recAlts, null, lastDetectedLang, selectedRecognizerEngine + " (partial-protected)");
                            try { recPayload.put("partialRecovered", true); } catch (Exception ignored) { }
                            emitState(State.FINAL_READY, activeUi, sid);
                            Sink s = activeSink;
                            if (s != null) s.onFinal(recPayload);
                            preproc.clearSessionBuffer();
                            emitState(State.COMPLETED, activeUi, sid);
                            return;
                        }
                        handleEmptyOrFailedNative(sid, SpeechRecognizer.ERROR_NO_MATCH,
                                RecognitionCapabilityManager.describeError(SpeechRecognizer.ERROR_NO_MATCH, activeCapReport));
                        return;
                    }

                    lastTranscriptOriginal = top;
                    emitState(State.PROCESSING, activeUi, sid);
                    JSONObject payload = buildResultPayload(sid, alts, confs, dl, selectedRecognizerEngine);
                    emitState(State.FINAL_READY, activeUi, sid);
                    Sink s = activeSink;
                    if (s != null) s.onFinal(payload);
                    preproc.clearSessionBuffer();
                    emitState(State.COMPLETED, activeUi, sid);
                }

                @Override public void onError(int error) {
                    if (sid != activeSessionId) { staleCallbackRejects++; return; }
                    lastErrorCode = error;
                    capturing = false;
                    awaitingFinal = false;
                    releaseAudioRecordSafely();
                    closePipeSafely();
                    abandonAudioFocus();

                    if (wakeMode) {
                        if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                            emitState(State.REQUESTING_PERMISSION, activeUi, sid);
                            return;
                        }
                        // Normal silence/timeout in wake listening is expected: restart gently
                        // with a floor between attempts and do NOT count it as an engine failure.
                        if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                            scheduleWakeRestart(activeUi, activeSink, sid, 600L, false);
                            return;
                        }
                        scheduleWakeRestart(activeUi, activeSink, sid, 0L, true);
                        return;
                    }

                    if (!wakeMode && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) {
                        String recovered = longestSubstantivePartial != null ? longestSubstantivePartial.trim() : "";
                        if (!recovered.isEmpty() && recovered.split("\\s+").length >= 2) {
                            ArrayList<String> recAlts = new ArrayList<>();
                            recAlts.add(recovered);
                            lastTranscriptOriginal = recovered;
                            metrics.audioInputOwner = "none";
                            emitState(State.PROCESSING, activeUi, sid);
                            JSONObject recPayload = buildResultPayload(sid, recAlts, null, lastDetectedLang, selectedRecognizerEngine + " (timeout-partial-protected)");
                            try { recPayload.put("partialRecovered", true); } catch (Exception ignored) { }
                            emitState(State.FINAL_READY, activeUi, sid);
                            Sink s = activeSink;
                            if (s != null) s.onFinal(recPayload);
                            preproc.clearSessionBuffer();
                            emitState(State.COMPLETED, activeUi, sid);
                            return;
                        }
                    }

                    metrics.audioInputOwner = "none";
                    handleEmptyOrFailedNative(sid, error, RecognitionCapabilityManager.describeError(error, activeCapReport));
                }

                @Override public void onEvent(int eventType, Bundle params) { }
            });

            recognizer.startListening(ri);
        } catch (Throwable t) {
            emitState(State.RECOGNITION_FAILED, activeUi, sid);
            emitError(SpeechRecognizer.ERROR_CLIENT, String.valueOf(t.getMessage()), activeUi, sid);
        } finally {
            if (readFdToClose != null) try { readFdToClose.close(); } catch (Exception ignored) { }
        }
    }

    private void handleEmptyOrFailedNative(final long sid, final int error, final String msg) {
        if (sid != activeSessionId) { staleCallbackRejects++; return; }

        // 1) Bounded structured recovery for Error 12 (Unsupported Language), Error 13 (Language Unavailable),
        // Error 8 (Recognizer Busy), Error 11 (Server Disconnected), or pipe incompatibility (ERROR_CLIENT/ERROR_AUDIO)
        boolean isLangErr = (error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                || error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE);
        boolean isRecoverableEngineErr = isLangErr
                || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                || error == SpeechRecognizer.ERROR_SERVER_DISCONNECTED
                || error == SpeechRecognizer.ERROR_CLIENT
                || error == SpeechRecognizer.ERROR_AUDIO;

        if (retryCount < 3 && isRecoverableEngineErr) {
            retryCount++;
            recoveryAttempts++;
            attemptIndex++;
            disablePipeForSession = true;
            pendingBargePreRoll = null;
            if (captureThread != null) {
                captureThread.interrupt();
                captureThread = null;
            }
            closePipeSafely();
            releaseAudioRecordSafely();
            abandonAudioFocus();
            emitState(State.RECOVERING, activeUi, sid);

            main.post(() -> {
                if (recognizer != null) {
                    try { recognizer.cancel(); } catch (Exception ignored) { }
                    try { recognizer.destroy(); } catch (Exception ignored) { }
                    recognizer = null;
                }
            });

            bgPool.execute(() -> {
                if (sid != activeSessionId) return;
                RecognitionCapabilityManager.SupportReport nextCap = RecognitionCapabilityManager.inspectCapability(
                        appCtx, engineMode, languageMode, preferredLang, privacyLocalOnly, attemptIndex);
                if (isLangErr && "auto".equals(languageMode) && retryCount >= 2 && !"en-US".equals(nextCap.selectedLocale)) {
                    nextCap.selectedLocale = "en-US";
                    nextCap.languageSupportStatus = "fallback_auto_locale";
                }
                nextCap.allowLangDetection = false;
                nextCap.allowLangSwitch = false;
                nextCap.preferMinimalExtras = true;
                activeCapReport = nextCap;
                main.postDelayed(() -> {
                    if (sid != activeSessionId) return;
                    startStandardSpeechRecognizerWithPreflight(sid);
                }, 140L);
            });
            return;
        }

        // 2) Privacy-gated Cloud Whisper retry (ONLY in auto mode when key present & privacyLocalOnly OFF)
        byte[] wav = preproc.buildSessionWav();
        boolean canCloudFallback = "auto".equals(engineMode) && allowCloudFallback && !privacyLocalOnly
                && !groqKey.isEmpty() && wav.length > 3200
                && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                || isLangErr || error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_CLIENT);
        if (canCloudFallback) {
            retryCount++;
            emitState(State.TRANSCRIBING, activeUi, sid);
            runCloudFallbackTranscription(sid, wav, "Groq Whisper Fallback");
            return;
        }

        preproc.clearSessionBuffer();
        pendingBargePreRoll = null;
        emitState(State.RECOGNITION_FAILED, activeUi, sid);
        emitError(error, msg, activeUi, sid);
    }

    private boolean isHindiPreferred() {
        String pref = preferredLang == null ? "" : preferredLang.toLowerCase(Locale.US);
        if (pref.startsWith("hi") || pref.contains("hinglish")) return true;
        if ("auto".equals(pref)) {
            String sys = Locale.getDefault().toLanguageTag();
            return sys != null && sys.toLowerCase(Locale.US).startsWith("hi");
        }
        return false;
    }

    private void runSherpaTranscription(final long sid, final byte[] wav) {
        bgPool.execute(() -> {
            if (sid != activeSessionId) {
                if (wav != null) Arrays.fill(wav, (byte) 0);
                return;
            }
            String text = SherpaHindiStt.transcribeWav(appCtx, wav);
            main.post(() -> {
                if (sid != activeSessionId) return;
                preproc.clearSessionBuffer();
                if (text == null || text.trim().isEmpty()) {
                    emitState(State.RECOGNITION_FAILED, activeUi, sid);
                    emitError(SpeechRecognizer.ERROR_NO_MATCH,
                            "sherpa-onnx (offline Hindi) heard no words. Speak clearly and retry, or switch Recognition Engine to Automatic.",
                            activeUi, sid);
                    return;
                }
                finalResultMs = SystemClock.elapsedRealtime() - sessionStartMs;
                lastTranscriptOriginal = text;
                lastDetectedLang = "hi";
                ArrayList<String> alts = new ArrayList<>();
                alts.add(text);
                JSONObject payload = buildResultPayload(sid, alts, null, lastDetectedLang, SherpaHindiStt.PROVIDER_TAG);
                emitState(State.FINAL_READY, activeUi, sid);
                Sink sk = activeSink;
                if (sk != null) sk.onFinal(payload);
                emitState(State.COMPLETED, activeUi, sid);
            });
        });
    }

    private void runCloudFallbackTranscription(final long sid, final byte[] wav, final String providerTag) {
        bgPool.execute(() -> {
            if (sid != activeSessionId) {
                if (wav != null) Arrays.fill(wav, (byte) 0);
                return;
            }
            String bias = String.join(", ", customVocab);
            CloudWhisperRecognizer.Result r = CloudWhisperRecognizer.transcribeWav(
                    wav, whisperUrl, groqKey, "whisper-large-v3-turbo",
                    "explicit".equals(languageMode) ? preferredLang : "", bias);
            main.post(() -> {
                if (sid != activeSessionId) return;
                preproc.clearSessionBuffer();
                if (!r.ok || r.text.isEmpty()) {
                    emitState(State.RECOGNITION_FAILED, activeUi, sid);
                    emitError(SpeechRecognizer.ERROR_NO_MATCH,
                            r.error.isEmpty() ? "Could not transcribe captured speech." : r.error,
                            activeUi, sid);
                    return;
                }
                finalResultMs = SystemClock.elapsedRealtime() - sessionStartMs;
                lastTranscriptOriginal = r.text;
                if (!r.detectedLanguage.isEmpty()) lastDetectedLang = r.detectedLanguage;
                ArrayList<String> alts = new ArrayList<>();
                alts.add(r.text);
                float[] conf = r.confidence >= 0f ? new float[] { r.confidence } : null;
                JSONObject payload = buildResultPayload(sid, alts, conf, lastDetectedLang, providerTag);
                emitState(State.FINAL_READY, activeUi, sid);
                Sink s = activeSink;
                if (s != null) s.onFinal(payload);
                emitState(State.COMPLETED, activeUi, sid);
            });
        });
    }

    private JSONObject buildResultPayload(long sid, ArrayList<String> alts, float[] confs, String detectedLang, String providerLabel) {
        JSONObject o = new JSONObject();
        try {
            o.put("sessionId", sid);
            o.put("uiSource", activeUi);
            o.put("provider", providerLabel);
            o.put("text", (alts != null && !alts.isEmpty()) ? alts.get(0) : "");
            o.put("detectedLang", detectedLang != null ? detectedLang : "");
            o.put("scriptPref", scriptPref);
            o.put("latencyMs", finalResultMs);
            o.put("firstPartialMs", firstPartialMs);
            JSONArray altArr = new JSONArray();
            if (alts != null) {
                for (int i = 0; i < alts.size(); i++) {
                    JSONObject item = new JSONObject();
                    item.put("text", alts.get(i));
                    if (confs != null && i < confs.length && confs[i] >= 0f) {
                        item.put("confidence", Math.round(confs[i] * 1000.0) / 1000.0);
                    }
                    altArr.put(item);
                }
            }
            o.put("alternatives", altArr);
            o.put("hasConfidence", confs != null && confs.length > 0 && confs[0] > 0.01f);
            o.put("confidence", (confs != null && confs.length > 0 && confs[0] > 0.01f) ? confs[0] : -1f);
            o.put("quality", metrics.toJson());
        } catch (Exception ignored) { }
        return o;
    }

    public synchronized void startBargeMonitor(final String uiSource) {
        if (!bargeInEnabled || bargeActive || (!ttsPlaying && !assistantBusy)) return;
        if (appCtx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return;
        Runnable ph = this.preemptOtherMicOwnerHook;
        if (ph != null) {
            try { ph.run(); } catch (Throwable ignored) { }
        }
        bargeActive = true;
        preproc.clearBargePreRoll();
        resolveInputRoute();
        bargeThread = new Thread(() -> {
            final int rate = 16000;
            AudioRecord rec = null;
            String prevOwner = metrics.audioInputOwner;
            try {
                int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                int buf = Math.max(min, rate / 5 * 2);
                for (int i = 0; i < 12 && bargeActive && (ttsPlaying || assistantBusy); i++) {
                    try {
                        rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                                rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, buf);
                        if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                            rec.startRecording();
                            if (rec.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) break;
                        }
                    } catch (Exception ignored) { }
                    if (rec != null) { try { rec.release(); } catch (Exception ignored) { } rec = null; }
                    Thread.sleep(120);
                }
                if (rec == null || rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) return;
                bargeRecord = rec;
                metrics.audioInputOwner = "evoxa_barge_monitor";
                boolean hasHeadsetOrBt = metrics.wiredHeadsetConnected || metrics.bluetoothConnected;
                preproc.attachHardwareEffects(rec.getAudioSessionId(), !hasHeadsetOrBt, metrics);

                // Strictly separate echo-isolated playback (verified AEC / headset / BT) from uncancelled loudspeaker playback!
                final boolean currentlyPlayingTts = ttsPlaying;
                boolean echoIsolated = !currentlyPlayingTts || metrics.aecActive || hasHeadsetOrBt;
                metrics.duplexMode = (metrics.aecActive || hasHeadsetOrBt) ? "aec_full_duplex" : "half_duplex_guarded";
                final long settleMs = !currentlyPlayingTts ? 120L : (echoIsolated ? 280L : 950L);
                final int winLen = echoIsolated ? 7 : 10;
                final int confirmVotesNeeded = !currentlyPlayingTts ? 4 : (echoIsolated ? 5 : 8);

                short[] frame = new short[800];
                double quietFloor = 0.0;
                int quietFrames = 0;
                double ttsEchoEnvelope = 0.0;
                boolean[] speechHist = new boolean[winLen];
                int histPos = 0;
                int pendingTicks = 0;
                long pendingStartedMs = 0L;
                long started = SystemClock.elapsedRealtime();

                while (bargeActive && (ttsPlaying || assistantBusy)) {
                    int n = rec.read(frame, 0, frame.length);
                    if (n <= 0) { Thread.sleep(20); continue; }
                    preproc.recordBargeAudio(frame, n);

                    AudioPreprocessor.BargeSpeechAssessment a = AudioPreprocessor.assessBargeFrame(
                            frame, n, quietFloor, ttsEchoEnvelope, metrics.aecActive, hasHeadsetOrBt);

                    long elapsed = SystemClock.elapsedRealtime() - started;
                    if (quietFrames < 3) {
                        quietFloor = (quietFloor * quietFrames + a.rms) / (++quietFrames);
                        continue;
                    }
                    // Calibrate REAL loudspeaker TTS bleed envelope during early TTS speech window BEFORE enabling barge triggers!
                    if (elapsed < settleMs) {
                        if (a.rms > ttsEchoEnvelope) ttsEchoEnvelope = a.rms;
                        else ttsEchoEnvelope = ttsEchoEnvelope * 0.92 + a.rms * 0.08;
                        metrics.activeEchoFloorDb = ttsEchoEnvelope > 0.5 ? (20.0 * Math.log10(ttsEchoEnvelope / 32767.0)) : -90.0;
                        continue;
                    }
                    // If loud speakerphone with AEC=OFF saturates close to the mic, protect TTS instead of self-cancelling; manual Interrupt stays ready.
                    if (!echoIsolated && ttsEchoEnvelope > 8800.0) {
                        bargeInDecision = "guarded_echo_saturation";
                        bargeInReason = "uncancelled_speaker_echo_protected";
                        preproc.clearBargePreRoll();
                        continue;
                    }

                    speechHist[histPos] = a.candidateSpeech;
                    histPos = (histPos + 1) % winLen;
                    int votes = 0;
                    for (int k = 0; k < winLen; k++) if (speechHist[k]) votes++;

                    if (votes >= 2 && pendingTicks == 0) {
                        pendingTicks = 1;
                        pendingStartedMs = SystemClock.elapsedRealtime();
                        bargeCandidateCount++;
                        bargeInDecision = "pending";
                        bargeInReason = a.reason + " (p=" + Math.round(a.probability * 100) + "%)";
                        emitState(State.BARGE_IN_PENDING, uiSource, activeSessionId);
                    } else if (pendingTicks > 0 && (votes == 0 || (SystemClock.elapsedRealtime() - pendingStartedMs) > 1350L)) {
                        // Candidate did not sustain dominant user speech -> reject cleanly and resume ASSISTANT_SPEAKING!
                        pendingTicks = 0;
                        falseInterruptionCount++;
                        bargeInDecision = "rejected_noise";
                        bargeInReason = "transient_or_echo_decayed";
                        preproc.clearBargePreRoll();
                        emitState(State.BARGE_IN_REJECTED, uiSource, activeSessionId);
                    }

                    if (votes >= confirmVotesNeeded && a.probability >= (echoIsolated ? 0.72f : 0.80f)) {
                        bargeActive = false;
                        bargeConfirmedCount++;
                        lastBargeConfirmedAtMs = SystemClock.elapsedRealtime();
                        bargeInDecision = "confirmed";
                        ttsCancelReason = "barge_in_confirmed";
                        bargeInReason = echoIsolated ? "verified_aec_or_headset_speech" : "dominant_near_field_over_echo";
                        pendingBargePreRoll = preproc.consumeBargePreRollLeBytes();
                        emitState(State.BARGE_IN_CONFIRMED, uiSource, activeSessionId);
                        Sink s = activeSink;
                        if (s != null) main.post(() -> s.onBargeIn(uiSource));
                        return;
                    }

                    // Keep echo envelope tracking loudspeaker speech peaks slowly when no user barge-in is pending
                    if (votes <= 1) {
                        if (a.rms > ttsEchoEnvelope) ttsEchoEnvelope = ttsEchoEnvelope * 0.65 + a.rms * 0.35;
                        else ttsEchoEnvelope = ttsEchoEnvelope * 0.97 + a.rms * 0.03;
                        metrics.activeEchoFloorDb = ttsEchoEnvelope > 0.5 ? (20.0 * Math.log10(ttsEchoEnvelope / 32767.0)) : -90.0;
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                if (rec != null) {
                    try { rec.stop(); } catch (Exception ignored) { }
                    try { rec.release(); } catch (Exception ignored) { }
                }
                bargeRecord = null;
                bargeActive = false;
                metrics.audioInputOwner = "none".equals(prevOwner) ? "none" : prevOwner;
            }
        }, "evoxa-hearing-barge");
        bargeThread.setDaemon(true);
        bargeThread.start();
    }

    public synchronized void stopBargeMonitor() {
        bargeActive = false;
        AudioRecord rec = bargeRecord;
        if (rec != null) {
            try { rec.stop(); } catch (Exception ignored) { }
        }
    }

    private void stopBargeMonitorAndJoin(long waitMs) {
        Thread bt;
        synchronized (this) {
            bargeActive = false;
            AudioRecord rec = bargeRecord;
            if (rec != null) {
                try { rec.stop(); } catch (Exception ignored) { }
            }
            bt = bargeThread;
        }
        if (bt != null && bt.isAlive() && bt != Thread.currentThread()) {
            try { bt.join(Math.max(50L, waitMs)); } catch (InterruptedException ignored) { }
        }
    }

    /** User-approved short diagnostic capture self-test (no audio stored to disk or logged). */
    public void runDiagnosticSampleTest(final Sink callbackSink) {
        if (diagnosticCaptureRunning) return;
        if (appCtx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            emitState(State.REQUESTING_PERMISSION, "diagnostic_test", activeSessionId);
            return;
        }
        stopBargeMonitorAndJoin(200);
        stopSessionInternal(true, false);
        diagnosticCaptureRunning = true;
        bgPool.execute(() -> {
            AudioRecord rec = null;
            try {
                int rate = 16000;
                int min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                int buf = Math.max(min * 2, 6400);
                rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,
                        rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, buf);
                metrics.reset(rate, 1, buf, "DIAGNOSTIC_1S", resolveInputRoute());
                if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                    rec.startRecording();
                    short[] frame = new short[320];
                    long end = SystemClock.elapsedRealtime() + 1200;
                    while (SystemClock.elapsedRealtime() < end) {
                        int n = rec.read(frame, 0, frame.length);
                        if (n > 0) preproc.processFrame(frame, n, metrics, false);
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                if (rec != null) {
                    try { rec.stop(); } catch (Exception ignored) { }
                    try { rec.release(); } catch (Exception ignored) { }
                }
                preproc.clearSessionBuffer();
                diagnosticCaptureRunning = false;
                if (callbackSink != null) {
                    main.post(() -> callbackSink.onState(State.COMPLETED, "diagnostic_test", activeSessionId, null));
                }
            }
        });
    }

    public JSONObject getDiagnosticsJson() {
        JSONObject o = new JSONObject();
        try {
            boolean micOk = appCtx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
            boolean recAvail = SpeechRecognizer.isRecognitionAvailable(appCtx);
            boolean onDevAvail = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(appCtx);
            o.put("micPermission", micOk);
            o.put("speechServiceAvailable", recAvail);
            o.put("onDeviceSpeechAvailable", onDevAvail);
            o.put("sessionId", activeSessionId);
            o.put("uiSource", activeUi);
            o.put("state", currentState.wire);
            o.put("engineMode", engineMode);
            o.put("selectedProvider", selectedRecognizerEngine);
            o.put("languageMode", languageMode);
            o.put("preferredLang", preferredLang);
            o.put("scriptPref", scriptPref);
            o.put("patienceMode", patienceMode);
            RecognitionCapabilityManager.SupportReport cap = activeCapReport;
            o.put("requestedLocale", cap != null ? cap.requestedLocale : preferredLang);
            o.put("selectedLocale", cap != null ? cap.selectedLocale : preferredLang);
            o.put("languageSupportStatus", cap != null ? cap.languageSupportStatus : "unknown");
            o.put("capabilityReport", cap != null ? cap.toJson() : new JSONObject());
            o.put("detectedLanguage", lastDetectedLang);
            o.put("sessionStartMs", sessionStartMs);
            o.put("lastPartialAtMs", lastPartialAtMs);
            o.put("lastSpeechActivityMs", lastSpeechActivityMs);
            o.put("recognitionEndpointMs", recognitionEndpointMs);
            o.put("ttsStartedAtMs", ttsStartedAtMs);
            o.put("ttsEndedAtMs", ttsEndedAtMs);
            o.put("firstPartialLatencyMs", firstPartialMs);
            o.put("finalLatencyMs", finalResultMs);
            o.put("ttsStopLatencyMs", ttsStopLatencyMs);
            o.put("lastErrorCode", lastErrorCode);
            o.put("retryCount", retryCount);
            o.put("recoveryAttempts", recoveryAttempts);
            o.put("wakeFailureStreak", wakeFailureStreak);
            o.put("wakeAutoStopped", wakeAutoStopped);
            o.put("wakeRestartCount", wakeRestartCount);
            o.put("wakeRestartScheduled", scheduledWakeRestart != null);
            o.put("staleCallbackRejects", staleCallbackRejects);
            o.put("vadEventsCount", vadEventsCount);
            o.put("bargeCandidateCount", bargeCandidateCount);
            o.put("bargeConfirmedCount", bargeConfirmedCount);
            o.put("bargeInDecision", bargeInDecision);
            o.put("bargeInReason", bargeInReason);
            o.put("ttsCancelReason", ttsCancelReason);
            o.put("falseInterruptionCount", falseInterruptionCount);
            o.put("missedInterruptionCount", missedInterruptionCount);
            o.put("privacyLocalOnly", privacyLocalOnly);
            o.put("sherpaHindiAvailable", SherpaHindiStt.assetsPresent(appCtx));
            o.put("sherpaLoaded", SherpaHindiStt.isLoaded());
            o.put("sherpaLoadError", SherpaHindiStt.loadError());
            o.put("cloudWhisperConfigured", !groqKey.isEmpty() && !privacyLocalOnly);
            o.put("lastTranscriptPreview", lastTranscriptOriginal.length() > 64
                    ? lastTranscriptOriginal.substring(0, 64) + "..." : lastTranscriptOriginal);
            o.put("audio", metrics.toJson());
        } catch (Exception ignored) { }
        return o;
    }

    private void closePipeSafely() {
        OutputStream os = pipeWriteStream;
        pipeWriteStream = null;
        if (os != null) {
            try { os.flush(); } catch (Exception ignored) { }
            try { os.close(); } catch (Exception ignored) { }
        }
    }

    private void releaseAudioRecordSafely() {
        AudioRecord rec = activeRecord;
        activeRecord = null;
        if (rec != null) {
            try { rec.stop(); } catch (Exception ignored) { }
            try { rec.release(); } catch (Exception ignored) { }
        }
    }

    private void emitState(State st, String ui, long sid) {
        this.currentState = st;
        Sink s = activeSink;
        if (s != null) main.post(() -> s.onState(st, ui, sid, null));
    }

    private void emitError(int code, String msg, String ui, long sid) {
        this.lastErrorCode = code;
        Sink s = activeSink;
        if (s != null) main.post(() -> s.onError(code, msg, ui, sid));
    }

    private boolean matchesWake(String raw) {
        if (raw == null) return false;
        String lower = raw.toLowerCase(Locale.US).replaceAll("[^a-z0-9 ]", " ").trim();
        return lower.contains("evoxa") || lower.startsWith("hey ev")
                || lower.contains("evoksa") || lower.contains("ivoxa");
    }

    private String stripWake(String raw) {
        if (raw == null) return "";
        return raw.replaceAll("(?i)^(?:hey|ok|hi|hello)?\\s*(?:evoxa|evoksa|ivoxa)[,:\\s]*", "").trim();
    }

    private static String describeRecognizerError(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_AUDIO: return "Microphone audio capture failed. Check if another app holds the mic.";
            case SpeechRecognizer.ERROR_CLIENT: return "Speech service client interrupted or busy.";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "Microphone permission is required for EVOXA to listen.";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "Speech network unavailable — check internet or switch to On-Device mode.";
            case SpeechRecognizer.ERROR_NO_MATCH: return "No clear words matched — tap mic and speak clearly.";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "Speech recognizer is busy — retrying cleanly.";
            case SpeechRecognizer.ERROR_SERVER: return "Speech recognition service had a server error.";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "I did not hear speech in time — tap mic to speak.";
            default: return "Speech recognition error (" + code + ").";
        }
    }
}
