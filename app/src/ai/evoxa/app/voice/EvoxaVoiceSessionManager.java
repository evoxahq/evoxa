package ai.evoxa.app.voice;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicLong;

import ai.evoxa.app.EvoxaService;
import ai.evoxa.app.hearing.AudioQualityMetrics;
import ai.evoxa.app.hearing.CloudWhisperRecognizer;
import ai.evoxa.app.hearing.RecognitionCapabilityManager;

/**
 * Authoritative lifecycle coordinator for EVOXA continuous voice conversations.
 *
 * <p>Owns the 15-state {@link VoiceSessionState} machine, single-microphone ownership through
 * {@link AudioInputController}, model compatibility validation via {@link LiveModelRegistry}, the
 * native {@link GeminiLiveClient} BidiGenerateContent transport, and truthful error / fallback
 * reporting to the WebView UI.</p>
 */
public final class EvoxaVoiceSessionManager {

    private static final String PREFS_VOICE = "evoxa_voice_102";
    private static final String K_CFG_JSON = "cfg_json_v1";
    private static final String K_VOICE_MODE = "voice_mode";
    private static final String K_LIVE_MODEL = "live_model";
    private static final String K_LIVE_VOICE = "live_voice";
    private static final String K_AUTO_USE_LIVE = "auto_use_live";

    /** Bounded automatic recovery attempts after an established Live session drops. */
    private static final int MAX_LIVE_RECONNECT_ATTEMPTS = 2;

    /** Structured event sink forwarding updates to WebView hosts without owning state independently. */
    public interface EventSink {
        void onSessionEvent(String eventName, JSONObject payload);
    }

    private final Context appCtx;
    private final SharedPreferences prefs;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();

    private final AudioInputController inputController;
    private final SileroVadEngine sileroVad = new SileroVadEngine();
    private final AudioProcessingPipeline processingPipeline;
    private final SpeechTurnManager turnManager;
    private final ResponseAudioController responseAudio;
    private final GeminiLiveClient liveClient;
    private final AudioQualityMetrics metrics = new AudioQualityMetrics();

    private final AtomicLong sessionSeq = new AtomicLong(1L);
    private final AtomicLong turnSeq = new AtomicLong(1L);

    private final CopyOnWriteArrayList<EventSink> eventSinks = new CopyOnWriteArrayList<>();
    private volatile Runnable preemptLegacyHearingHook;
    private volatile long activeSessionId = 0L;
    private volatile long activeTurnId = 0L;
    private volatile long activeMicLeaseId = 0L;
    private volatile long activeLiveConnId = 0L;
    private volatile long activePlaybackGenId = 0L;

    private volatile VoiceMode voiceMode = VoiceMode.AUTO;
    private volatile VoiceSessionState state = VoiceSessionState.IDLE;
    private volatile RecognitionOrLiveAudioRouter.AudioTransport activeTransport =
            RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
    private volatile String activeUiSource = "voice_page";
    private volatile String activeProvider = "none";
    private volatile String activeModel = "";
    private volatile String configuredTextProvider = "evoxa";

    private volatile String liveModelId = LiveModelRegistry.getDefaultModelId();
    private volatile String liveRuntimeModelId = "";
    private volatile String liveModelMigratedFrom = "";
    private volatile String liveVoiceName = "Aoede";
    private volatile boolean autoUseLiveWhenReady = true;
    private volatile boolean setupAckReceived = false;
    private volatile String liveApiVersion = LiveModelRegistry.API_VERSION;
    private volatile String liveTransport = LiveModelRegistry.getTransport();
    private volatile String liveConnectionMethod = LiveModelRegistry.getConnectionMethod();
    private volatile int liveReconnectAttempts = 0;

    private volatile boolean privacyLocalOnly = false;
    private volatile String geminiApiKey = "";
    private volatile String groqApiKey = "";
    private volatile String preferredLang = "auto";
    private volatile String scriptPref = "mixed";
    private volatile SpeechTurnManager.PatiencePreset patiencePreset = SpeechTurnManager.PatiencePreset.NORMAL;
    private volatile String systemInstruction = "";
    private volatile JSONArray liveToolDeclarations = new JSONArray();

    private volatile boolean continuousFollowUpRequested = false;
    private volatile boolean muted = false;
    private volatile boolean userSpeechDuringPlayback = false;
    private volatile double userSpeechMarginDb = -90.0;
    private volatile long userSpeechDetectedAtMs = 0L;
    private volatile boolean bargeInEnabled = true;
    private volatile long sessionStartedAtMs = 0L;
    private volatile long sessionEndedAtMs = 0L;
    private volatile long lastSpeechActivityAtMs = 0L;
    private volatile int ecoEmptySilenceStreak = 0;

    // Structured last-error metadata (never contains API keys or audio data).
    private volatile String lastErrorCategoryId = "";
    private volatile String lastErrorTitle = "";
    private volatile String lastErrorMessage = "";
    private volatile String lastErrorSuggestion = "";
    private volatile boolean lastErrorRetryable = false;
    private volatile long lastErrorAtMs = 0L;
    private volatile boolean awaitingMicPermission = false;

    // Transparent AUTO fallback metadata.
    private volatile boolean fallbackActive = false;
    private volatile String fallbackFrom = "";
    private volatile String fallbackReason = "";
    private volatile String fallbackCategory = "";
    private volatile long fallbackAtMs = 0L;

    private final StringBuilder currentAssistantResponse = new StringBuilder();
    private volatile String lastStatusReason = "";
    private Runnable pendingFinalizeCheck;
    private Runnable pendingLiveReconnect;

    public EvoxaVoiceSessionManager(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.prefs = appCtx.getSharedPreferences(PREFS_VOICE, Context.MODE_PRIVATE);
        this.voiceMode = VoiceMode.fromString(prefs.getString(K_VOICE_MODE, "auto"));
        String storedModel = prefs.getString(K_LIVE_MODEL, "");
        String normalizedStored = LiveModelRegistry.normalizeModelId(storedModel);
        String migrated = LiveModelRegistry.migrateRetiredAlias(storedModel);
        if (!normalizedStored.isEmpty() && !migrated.equals(normalizedStored)) {
            this.liveModelMigratedFrom = normalizedStored;
        }
        this.liveModelId = migrated;
        if (!storedModel.equals(migrated)) {
            prefs.edit().putString(K_LIVE_MODEL, migrated).apply();
        }
        this.liveVoiceName = prefs.getString(K_LIVE_VOICE, "Aoede");
        this.autoUseLiveWhenReady = prefs.getBoolean(K_AUTO_USE_LIVE, true);
        // Restore the FULL last JS configure() snapshot: keys and routing flags
        // below were previously memory-only, so after a process restart (e.g.
        // Recents clear + watchdog) Auto fell back to the device recognizer
        // instead of the same Live/Eco pipeline the composer uses.
        try {
            String savedCfg = prefs.getString(K_CFG_JSON, "");
            if (savedCfg != null && !savedCfg.isEmpty()) {
                JSONObject cfg = new JSONObject(savedCfg);
                if (cfg.has("privacyLocalOnly")) privacyLocalOnly = cfg.optBoolean("privacyLocalOnly", privacyLocalOnly);
                if (cfg.has("geminiApiKey")) geminiApiKey = cfg.optString("geminiApiKey", geminiApiKey).trim();
                if (cfg.has("groqKey")) groqApiKey = cfg.optString("groqKey", groqApiKey).trim();
                if (cfg.has("preferredLang")) preferredLang = cfg.optString("preferredLang", preferredLang).trim();
                if (cfg.has("scriptPref")) scriptPref = cfg.optString("scriptPref", scriptPref).trim();
                if (cfg.has("activeProvider")) configuredTextProvider = cfg.optString("activeProvider", configuredTextProvider).trim();
                if (cfg.has("bargeIn")) bargeInEnabled = cfg.optBoolean("bargeIn", bargeInEnabled);
                if (cfg.has("systemInstruction")) systemInstruction = cfg.optString("systemInstruction", systemInstruction);
                if (cfg.has("liveTools") && cfg.optJSONArray("liveTools") != null) {
                    liveToolDeclarations = cfg.optJSONArray("liveTools");
                }
                String pat = cfg.optString("patienceMode", "");
                if ("fast".equalsIgnoreCase(pat)) patiencePreset = SpeechTurnManager.PatiencePreset.FAST;
                else if ("patient".equalsIgnoreCase(pat) || "long_explanation".equalsIgnoreCase(pat)) {
                    patiencePreset = SpeechTurnManager.PatiencePreset.PATIENT;
                } else if (!pat.isEmpty()) {
                    patiencePreset = SpeechTurnManager.PatiencePreset.NORMAL;
                }
            }
        } catch (Throwable ignored) { }

        this.inputController = new AudioInputController(appCtx);
        this.processingPipeline = new AudioProcessingPipeline();
        this.turnManager = new SpeechTurnManager();
        this.responseAudio = new ResponseAudioController(appCtx);
        this.liveClient = new GeminiLiveClient();
    }

    public void setEventSink(EventSink sink) {
        eventSinks.clear();
        if (sink != null) eventSinks.add(sink);
    }

    public void addEventSink(EventSink sink) {
        if (sink != null) eventSinks.addIfAbsent(sink);
    }

    public void removeEventSink(EventSink sink) {
        if (sink != null) eventSinks.remove(sink);
    }

    public boolean hasAnySink() {
        return !eventSinks.isEmpty();
    }

    public boolean hasOtherSinks(EventSink self) {
        for (EventSink s : eventSinks) {
            if (s != self) return true;
        }
        return false;
    }

    public void setPreemptLegacyHearingHook(Runnable hook) {
        this.preemptLegacyHearingHook = hook;
    }

    public ResponseAudioController responseAudio() {
        return responseAudio;
    }

    public AudioInputController audioInput() {
        return inputController;
    }

    public SpeechTurnManager turns() {
        return turnManager;
    }

    public VoiceMode getVoiceMode() {
        return voiceMode;
    }

    public VoiceSessionState getState() {
        return state;
    }

    public long getActiveSessionId() {
        return activeSessionId;
    }

    public long getActiveTurnId() {
        return activeTurnId;
    }

    public boolean isAwaitingMicPermission() {
        return awaitingMicPermission;
    }

    public String getLiveModelConfigured() {
        return liveModelId;
    }

    /** Pushes the current truthful status to every attached UI sink (e.g., on foreground resume). */
    public void emitStatusToSinks() {
        emitEvent("voiceSessionState", getStatusJson());
    }

    /** Updates runtime preferences (API keys, privacy lock, language, patience, Live model) cleanly. */
    public JSONObject configure(JSONObject cfg) {
        boolean modeChanged = false;
        VoiceMode requested = voiceMode;

        synchronized (lock) {
            if (cfg != null) {
                if (cfg.has("voiceMode")) {
                    requested = VoiceMode.fromString(cfg.optString("voiceMode", voiceMode.id()));
                    modeChanged = requested != voiceMode;
                }
                if (cfg.has("privacyLocalOnly")) privacyLocalOnly = cfg.optBoolean("privacyLocalOnly", privacyLocalOnly);
                if (cfg.has("geminiApiKey")) geminiApiKey = cfg.optString("geminiApiKey", geminiApiKey).trim();
                if (cfg.has("groqKey")) groqApiKey = cfg.optString("groqKey", groqApiKey).trim();
                if (cfg.has("preferredLang")) preferredLang = cfg.optString("preferredLang", preferredLang).trim();
                if (cfg.has("scriptPref")) scriptPref = cfg.optString("scriptPref", scriptPref).trim();
                if (cfg.has("activeProvider")) configuredTextProvider = cfg.optString("activeProvider", configuredTextProvider).trim();
                if (cfg.has("activeModel")) {
                    String am = cfg.optString("activeModel", "").trim();
                    // Only mirror as runtime model when no Live session is active.
                    if (activeLiveConnId <= 0L) activeModel = am;
                }
                if (cfg.has("liveModel")) {
                    String raw = LiveModelRegistry.normalizeModelId(cfg.optString("liveModel", ""));
                    String migrated = LiveModelRegistry.migrateRetiredAlias(raw);
                    if (!raw.isEmpty() && !migrated.equals(raw)) {
                        liveModelMigratedFrom = raw;
                    } else if (!migrated.equals(liveModelId)) {
                        liveModelMigratedFrom = "";
                    }
                    liveModelId = migrated;
                }
                if (cfg.has("liveVoice")) {
                    String v = cfg.optString("liveVoice", "").trim();
                    if (!v.isEmpty()) liveVoiceName = v;
                }
                if (cfg.has("autoUseLive")) autoUseLiveWhenReady = cfg.optBoolean("autoUseLive", autoUseLiveWhenReady);
                if (cfg.has("bargeIn")) bargeInEnabled = cfg.optBoolean("bargeIn", bargeInEnabled);
                if (cfg.has("systemInstruction")) systemInstruction = cfg.optString("systemInstruction", systemInstruction);
                if (cfg.has("liveTools") && cfg.optJSONArray("liveTools") != null) {
                    liveToolDeclarations = cfg.optJSONArray("liveTools");
                }
                String pat = cfg.optString("patienceMode", "");
                if ("fast".equalsIgnoreCase(pat)) patiencePreset = SpeechTurnManager.PatiencePreset.FAST;
                else if ("patient".equalsIgnoreCase(pat) || "long_explanation".equalsIgnoreCase(pat)) {
                    patiencePreset = SpeechTurnManager.PatiencePreset.PATIENT;
                } else if (!pat.isEmpty()) {
                    patiencePreset = SpeechTurnManager.PatiencePreset.NORMAL;
                }

                JSONObject mergedCfg;
                try {
                    String previous = prefs.getString(K_CFG_JSON, "");
                    mergedCfg = previous != null && !previous.isEmpty() ? new JSONObject(previous) : new JSONObject();
                } catch (Throwable ignored) {
                    mergedCfg = new JSONObject();
                }
                try {
                    java.util.Iterator<String> kit = cfg.keys();
                    while (kit.hasNext()) {
                        String k = kit.next();
                        mergedCfg.put(k, cfg.get(k));
                    }
                } catch (Throwable ignored) { }
                prefs.edit()
                        .putString(K_VOICE_MODE, requested.id())
                        .putString(K_LIVE_MODEL, liveModelId)
                        .putString(K_LIVE_VOICE, liveVoiceName)
                        .putBoolean(K_AUTO_USE_LIVE, autoUseLiveWhenReady)
                        .putString(K_CFG_JSON, mergedCfg.toString())
                        .apply();
            }
        }

        if (modeChanged) {
            switchMode(requested, false);
        }
        return getStatusJson();
    }

    /**
     * Switches {@link VoiceMode} strictly following the teardown protocol:
     * stop capture, release mic, cancel requests, close Live socket, confirm teardown, optionally start.
     */
    public JSONObject switchMode(VoiceMode newMode, boolean startImmediately) {
        VoiceMode target = newMode != null ? newMode : VoiceMode.AUTO;
        String ui = activeUiSource;
        boolean followUp = continuousFollowUpRequested;
        endSession("mode_switch_to_" + target.id());
        synchronized (lock) {
            voiceMode = target;
            if (activeSessionId <= 0L) {
                state = VoiceSessionState.IDLE;
                lastStatusReason = "Voice mode: " + target.displayName();
            }
            clearErrorFieldsLocked();
            clearFallbackFieldsLocked();
            prefs.edit().putString(K_VOICE_MODE, target.id()).apply();
        }
        emitEvent("voiceModeChanged", getStatusJson());
        emitEvent("voiceSessionState", getStatusJson());
        if (startImmediately) {
            return startSession(ui, followUp);
        }
        return getStatusJson();
    }

    /** Starts a fresh authoritative voice session under a single session ID & exclusive mic lease. */
    public JSONObject startSession(String uiSource, boolean allowContinuousFollowUp) {
        endSession("superseded_by_new_session");
        Runnable ph = this.preemptLegacyHearingHook;
        if (ph != null) {
            try { ph.run(); } catch (Throwable ignored) { }
        }

        long sid = sessionSeq.incrementAndGet();
        long tid = turnSeq.incrementAndGet();
        synchronized (lock) {
            activeSessionId = sid;
            activeTurnId = tid;
            activeUiSource = (uiSource != null && !uiSource.trim().isEmpty()) ? uiSource.trim() : "voice_page";
            continuousFollowUpRequested = allowContinuousFollowUp;
            muted = false;
            ecoEmptySilenceStreak = 0;
            sessionStartedAtMs = System.currentTimeMillis();
            sessionEndedAtMs = 0L;
            setupAckReceived = false;
            liveRuntimeModelId = "";
            liveReconnectAttempts = 0;
            awaitingMicPermission = false;
            fallbackActive = false;
            fallbackFrom = "";
            fallbackReason = "";
            fallbackCategory = "";
            fallbackAtMs = 0L;
            clearErrorFieldsLocked();
            activeProvider = "none";
            activeModel = "";
            currentAssistantResponse.setLength(0);
            turnManager.beginTurn(sid, tid, preferredLang, patiencePreset, sessionStartedAtMs);
        }

        RecognitionOrLiveAudioRouter.RouteDecision route = resolveRouteForCurrentSettings();
        if (route.blocked) {
            activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.BLOCKED;
            if ("permission_required".equals(route.blockCode)) {
                VoiceErrorCategory cat = VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED;
                awaitingMicPermission = !inputController.hasMicPermission();
                setErrorFields(cat, route.reason, false);
                transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, route.reason);
                emitAudioLevel(sid, 0f, -90.0, "IDLE");
                emitVoiceError(sid, cat, route.reason, false, false);
                return getStatusJson();
            }
            VoiceErrorCategory cat;
            boolean retry = false;
            if ("gemini_key_missing".equals(route.blockCode)) {
                cat = VoiceErrorCategory.AUTHENTICATION_FAILED;
            } else if ("network_offline".equals(route.blockCode)) {
                cat = VoiceErrorCategory.NETWORK_FAILURE;
                retry = true;
            } else {
                cat = VoiceErrorCategory.SESSION_INITIALIZATION_FAILED;
            }
            String msg = route.reason != null && !route.reason.isEmpty()
                    ? route.reason : "Selected voice mode is unavailable on this device.";
            setErrorFields(cat, msg, retry);
            transitionLocked(sid, VoiceSessionState.CONNECTION_FAILED, msg);
            emitAudioLevel(sid, 0f, -90.0, "IDLE");
            emitVoiceError(sid, cat, msg, retry, false);
            return getStatusJson();
        }

        activeTransport = route.transport;
        // Upgrade the foreground service to microphone type BEFORE any capture
        // starts. Without this, starting voice from the background pill (idle
        // specialUse FGS) leaves Android muting the mic: nothing is heard.
        promoteBackgroundVoiceFgs();
        transitionLocked(sid, VoiceSessionState.INITIALIZING, route.reason);

        if (route.transport == RecognitionOrLiveAudioRouter.AudioTransport.LIVE_AUDIO_BIDI) {
            startGeminiLivePipeline(sid, tid, "");
        } else if (route.transport == RecognitionOrLiveAudioRouter.AudioTransport.ON_DEVICE_OFFLINE_STT
                || route.transport == RecognitionOrLiveAudioRouter.AudioTransport.SINGLE_UTTERANCE_STT) {
            startSingleUtteranceSpeechRecognizer(sid, tid,
                    route.transport == RecognitionOrLiveAudioRouter.AudioTransport.ON_DEVICE_OFFLINE_STT);
        } else if (route.transport == RecognitionOrLiveAudioRouter.AudioTransport.CLOUD_WHISPER_PCM) {
            startBufferedWhisperCapture(sid, tid);
        }
        return getStatusJson();
    }

    /** Mutes/unmutes microphone input cleanly without tearing down Live conversation metadata. */
    public void setMuted(boolean isMuted) {
        long sid = activeSessionId;
        this.muted = isMuted;
        if (sid <= 0L) {
            emitEvent("voiceSessionState", getStatusJson());
            return;
        }
        if (isMuted) {
            activeMicLeaseId = 0L;
            inputController.releaseAllAndConfirmTeardown("muted");
            emitAudioLevel(sid, 0f, -90.0, "IDLE");
            if (activeLiveConnId > 0L && setupAckReceived) {
                liveClient.sendAudioStreamEnd(activeLiveConnId);
            }
            if (state == VoiceSessionState.LISTENING || state == VoiceSessionState.MICROPHONE_STARTING) {
                transitionLocked(sid, VoiceSessionState.LIVE_CONNECTED, "Live session ready · microphone muted");
            }
            emitEvent("voiceSessionState", getStatusJson());
            return;
        }
        // Unmute: only enter LISTENING once a fresh microphone lease is genuinely acquired.
        if (activeLiveConnId > 0L && setupAckReceived && activeSessionId == sid
                && (state == VoiceSessionState.LIVE_CONNECTED || state == VoiceSessionState.SPEAKING
                || state == VoiceSessionState.THINKING || state == VoiceSessionState.INTERRUPTED)) {
            beginContinuousLiveMicCapture(sid, activeLiveConnId, activePlaybackGenId);
        } else {
            emitEvent("voiceSessionState", getStatusJson());
        }
    }

    /** Called by Android host when the user denies microphone permission. */
    public void onMicPermissionDenied(String message) {
        long sid = activeSessionId;
        awaitingMicPermission = false;
        VoiceErrorCategory cat = VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED;
        String msg = (message == null || message.trim().isEmpty())
                ? "Microphone permission was denied." : message.trim();
        setErrorFields(cat, msg, false);
        activeMicLeaseId = 0L;
        inputController.releaseAllAndConfirmTeardown("mic_permission_denied");
        if (activeLiveConnId > 0L) {
            liveClient.disconnect("mic_permission_denied");
            activeLiveConnId = 0L;
            setupAckReceived = false;
            activePlaybackGenId = 0L;
            responseAudio.stopAndCancelAll("mic_permission_denied");
            activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
            activeModel = "";
        }
        if (sid > 0L) {
            emitAudioLevel(sid, 0f, -90.0, "IDLE");
            transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, msg);
        } else {
            state = VoiceSessionState.MICROPHONE_FAILED;
        }
        emitVoiceError(sid, cat, msg, false, false);
        emitEvent("voiceSessionState", getStatusJson());
    }

    /** User-requested explicit interruption (e.g., Tap-to-Interrupt button). */
    public void requestManualInterrupt(String reason) {
        long sid = activeSessionId;
        if (sid <= 0L) return;
        confirmInterruptionStageC(sid, reason != null ? reason : "manual_interrupt", null);
    }

    /** Closes active Live/STT/Capture/TTS pipelines and releases all hardware cleanly. */
    private void promoteBackgroundVoiceFgs() {
        try {
            Intent i = new Intent(appCtx, EvoxaService.class);
            i.setAction(EvoxaService.ACTION_BG_VOICE_START);
            if (Build.VERSION.SDK_INT >= 26) appCtx.startForegroundService(i);
            else appCtx.startService(i);
        } catch (Throwable t) {
            try {
                Intent i = new Intent(appCtx, EvoxaService.class);
                i.setAction(EvoxaService.ACTION_BG_VOICE_START);
                appCtx.startService(i);
            } catch (Throwable ignored) { }
        }
    }

    private void demoteBackgroundVoiceFgs() {
        try {
            Intent i = new Intent(appCtx, EvoxaService.class);
            i.setAction(EvoxaService.ACTION_BG_VOICE_STOP);
            appCtx.startService(i);
        } catch (Throwable t) {
            try {
                Intent i = new Intent(appCtx, EvoxaService.class);
                i.setAction(EvoxaService.ACTION_BG_VOICE_STOP);
                if (Build.VERSION.SDK_INT >= 26) appCtx.startForegroundService(i);
            } catch (Throwable ignored) { }
        }
    }

    public void endSession(String reason) {
        demoteBackgroundVoiceFgs();
        cancelTimers();
        long oldSid;
        String why = reason != null ? reason : "session_ended";
        synchronized (lock) {
            oldSid = activeSessionId;
            activeSessionId = 0L;
            activeTurnId = 0L;
            activeMicLeaseId = 0L;
            activeLiveConnId = 0L;
            activePlaybackGenId = 0L;
            setupAckReceived = false;
            sessionEndedAtMs = System.currentTimeMillis();
            awaitingMicPermission = false;
            muted = false;
        }
        liveClient.disconnect(why);
        inputController.releaseAllAndConfirmTeardown(why);
        responseAudio.stopAndCancelAll(why);
        processingPipeline.resetForNewSession();
        activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
        activeProvider = "none";
        activeModel = "";
        liveReconnectAttempts = 0;
        if (oldSid > 0L) {
            state = VoiceSessionState.CLOSED;
            lastStatusReason = why;
            try {
                emitEvent("rms", new JSONObject()
                        .put("sessionId", oldSid).put("level", 0).put("v", 0)
                        .put("dbFs", -90).put("vad", "IDLE").put("micActive", false));
            } catch (Exception ignored) { }
            emitEvent("voiceSessionState", getStatusJson());
        }
    }

    /** Sends an optional follow-up text turn directly into an open Gemini Live session. */
    public boolean sendTextToLiveIfActive(String text) {
        if (activeLiveConnId <= 0L || !setupAckReceived || !liveClient.isConnectedAndReady()) return false;
        liveClient.sendUserTextTurn(activeLiveConnId, text);
        return true;
    }

    /** Receives verified tool results from JS broker to forward back over an active Gemini Live socket. */
    public void deliverLiveToolResult(long sessionId, String callId, String name, String resultJson) {
        if (sessionId != activeSessionId || activeLiveConnId <= 0L
                || !setupAckReceived || !liveClient.isConnectedAndReady()) return;
        try {
            JSONObject respObj;
            try {
                respObj = new JSONObject(resultJson == null ? "{}" : resultJson);
            } catch (Exception e) {
                respObj = new JSONObject().put("result", String.valueOf(resultJson));
            }
            JSONObject entry = new JSONObject();
            if (callId != null && !callId.isEmpty()) entry.put("id", callId);
            entry.put("name", name != null ? name : "");
            entry.put("response", respObj);
            liveClient.sendToolResponses(activeLiveConnId, new JSONArray().put(entry));
        } catch (Exception ignored) { }
    }

    // --------------------------------------------------------- Mode 2: Gemini Live Pipeline

    private void startGeminiLivePipeline(final long sid, final long tid, final String resumptionHandle) {
        // Strict pre-connection validation: no socket, playback stream or mic is opened on failure.
        LiveModelRegistry.ValidationResult vr = LiveModelRegistry.validateForBidi(liveModelId);
        liveApiVersion = vr.apiVersion;
        liveTransport = vr.transport;
        liveConnectionMethod = vr.connectionMethod;
        if (!vr.ok) {
            setupAckReceived = false;
            liveRuntimeModelId = "";
            activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
            activeModel = "";
            VoiceErrorCategory cat = VoiceErrorCategory.fromId(vr.categoryId);
            String msg = vr.message + (vr.replacementModelId == null || vr.replacementModelId.isEmpty()
                    ? "" : " Use " + vr.replacementModelId + " instead.");
            boolean allowAutoFallback = voiceMode == VoiceMode.AUTO;
            failLiveSession(sid, tid, cat, msg, false, allowAutoFallback);
            return;
        }
        if (geminiApiKey == null || geminiApiKey.trim().isEmpty()) {
            failLiveSession(sid, tid, VoiceErrorCategory.AUTHENTICATION_FAILED,
                    "Gemini API key is required for Live Conversation mode.", false, true);
            return;
        }
        if (!isNetworkOnline()) {
            failLiveSession(sid, tid, VoiceErrorCategory.NETWORK_FAILURE,
                    "Live Conversation requires an active internet connection.", true, true);
            return;
        }

        final String runtimeModel = vr.modelId;
        liveRuntimeModelId = runtimeModel;
        activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.LIVE_AUDIO_BIDI;
        setupAckReceived = false;
        activeProvider = "gemini";
        activeModel = "";
        boolean isReconnect = resumptionHandle != null && !resumptionHandle.isEmpty();
        if (isReconnect) {
            if (state.canTransitionTo(VoiceSessionState.CONNECTING)) {
                transitionLocked(sid, VoiceSessionState.CONNECTING,
                        "Reconnecting to Gemini Live (" + runtimeModel + " · " + vr.connectionMethod + " · " + vr.apiVersion + ")");
            }
        } else {
            transitionLocked(sid, VoiceSessionState.CONNECTING,
                    "Connecting to Gemini Live (" + runtimeModel + " · " + vr.connectionMethod + " · " + vr.apiVersion + ")");
        }

        final long connId = sessionSeq.incrementAndGet();
        final long livePlayGen = responseAudio.openLiveAudioStream(new ResponseAudioController.PlaybackListener() {
            @Override
            public void onPlaybackStarted(long playbackGenId, String utteranceId) {
                if (activeSessionId != sid) return;
                // Never clear the transcript here: outputTranscription chunks often
                // arrive BEFORE the first audio frame, and wiping here loses the
                // reply head (persisted chat showed only the tail, e.g. "care!").
                sileroVad.reset();
                userSpeechDuringPlayback = false;
                userSpeechDetectedAtMs = 0L;
                transitionLocked(sid, VoiceSessionState.SPEAKING, "Gemini Live speaking");
            }

            @Override
            public void onPlaybackLevel(long playbackGenId, float levelNorm, double rmsDb) {
                if (activeSessionId != sid) return;
                emitAudioLevel(sid, levelNorm, rmsDb, "PLAYBACK");
            }

            @Override
            public void onPlaybackCompleted(long playbackGenId, String utteranceId) {
                if (activeSessionId != sid) return;
                flushBufferedUserSpeechIfAny(sid);
                if (state != VoiceSessionState.CLOSED && state != VoiceSessionState.CONNECTION_FAILED
                        && state != VoiceSessionState.MICROPHONE_FAILED) {
                    if (muted || activeMicLeaseId <= 0L) {
                        transitionLocked(sid, VoiceSessionState.LIVE_CONNECTED,
                                muted ? "Live session ready · microphone muted" : "Live session ready · microphone off");
                    } else {
                        transitionLocked(sid, VoiceSessionState.LISTENING, "Listening");
                    }
                }
            }

            @Override
            public void onPlaybackInterrupted(long playbackGenId, String reason) {
                if (activeSessionId != sid) return;
                transitionLocked(sid, VoiceSessionState.INTERRUPTED, reason);
            }

            @Override
            public void onPlaybackError(long playbackGenId, String message) {
                if (activeSessionId != sid) return;
                VoiceErrorCategory cat = VoiceErrorCategory.LIVE_PLAYBACK_FAILED;
                setErrorFields(cat, message != null ? message : cat.description(), true);
                emitVoiceError(sid, cat, message != null ? message : cat.description(), true, false);
            }
        });
        this.activeLiveConnId = connId;
        this.activePlaybackGenId = livePlayGen;

        GeminiLiveClient.SessionConfig sc = new GeminiLiveClient.SessionConfig();
        sc.apiKey = geminiApiKey;
        sc.modelId = runtimeModel;
        sc.apiVersion = vr.apiVersion;
        sc.transport = vr.transport;
        sc.voiceName = liveVoiceName;
        sc.preferredLang = preferredLang;
        sc.vadSilenceDurationMs = patiencePreset == SpeechTurnManager.PatiencePreset.PATIENT ? 1500
                : (patiencePreset == SpeechTurnManager.PatiencePreset.FAST ? 650 : 950);
        sc.resumptionHandle = resumptionHandle != null ? resumptionHandle : "";
        sc.functionDeclarations = liveToolDeclarations;
        sc.systemInstruction = buildLiveSystemInstruction();

        liveClient.connect(connId, sc, new GeminiLiveClient.Listener() {
            @Override
            public void onAuthenticating(long liveConnId) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                transitionLocked(sid, VoiceSessionState.AUTHENTICATING,
                        "Authenticating Gemini API key (" + vr.connectionMethod + " · " + vr.apiVersion + ")");
            }

            @Override
            public void onSetupPending(long liveConnId) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                transitionLocked(sid, VoiceSessionState.LIVE_SETUP_PENDING,
                        "Waiting for Gemini Live setup acknowledgement");
            }

            @Override
            public void onSetupComplete(long liveConnId) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                setupAckReceived = true;
                liveRuntimeModelId = runtimeModel;
                liveReconnectAttempts = 0;
                activeProvider = "gemini";
                activeModel = runtimeModel;
                clearErrorFields();
                transitionLocked(sid, VoiceSessionState.LIVE_CONNECTED,
                        "Live session ready · setup acknowledged (" + runtimeModel + ")");
                emitAudioLevel(sid, 0f, -90.0, "IDLE");
                beginContinuousLiveMicCapture(sid, liveConnId, livePlayGen);
            }

            @Override
            public void onInputTranscript(long liveConnId, String text) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                String updated = turnManager.onPartial(sid, activeTurnId, text, System.currentTimeMillis());
                emitLiveTranscript(sid, activeTurnId, updated, false);
            }

            @Override
            public void onOutputTranscript(long liveConnId, String text) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                if (state != VoiceSessionState.SPEAKING) {
                    // Transcript may arrive just ahead of audio frames; stay THINKING until real
                    // 24 kHz playback actually starts so SPEAKING reflects audible output.
                    transitionLocked(sid, VoiceSessionState.THINKING, "Gemini Live responding");
                }
                synchronized (lock) {
                    currentAssistantResponse.append(text);
                }
                try {
                    emitEvent("liveAssistantChunk", new JSONObject()
                            .put("sessionId", sid)
                            .put("turnId", activeTurnId)
                            .put("delta", text)
                            .put("fullText", currentAssistantResponse.toString())
                            .put("runtimeModelId", liveRuntimeModelId));
                } catch (Exception ignored) { }
            }

            @Override
            public void onOutputAudioPcm24k(long liveConnId, byte[] pcm24kLe) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                responseAudio.enqueueLiveAudioChunk(livePlayGen, pcm24kLe);
            }

            @Override
            public void onServerInterrupted(long liveConnId) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                responseAudio.flushLiveTurnOutput(livePlayGen, "gemini_server_barge_in");
                emitAssistantFinalLocked(sid, true);
                long nextTid = turnSeq.incrementAndGet();
                activeTurnId = nextTid;
                turnManager.beginTurn(sid, nextTid, preferredLang, patiencePreset, System.currentTimeMillis());
                transitionLocked(sid, VoiceSessionState.INTERRUPTED, "Interrupted by server barge-in");
                if (hasActiveLiveMic()) {
                    transitionLocked(sid, VoiceSessionState.LISTENING, "Barge-in ready");
                } else {
                    transitionLocked(sid, VoiceSessionState.LIVE_CONNECTED,
                            muted ? "Live session ready · microphone muted" : "Live session ready · microphone off");
                }
            }

            @Override
            public void onTurnComplete(long liveConnId) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                String userCommitted = turnManager.commitUserTurn(sid, activeTurnId);
                if (!userCommitted.isEmpty()) {
                    emitLiveTranscript(sid, activeTurnId, userCommitted, true);
                }
                responseAudio.markLiveTurnAudioFinished(livePlayGen);
                flushBufferedUserSpeechIfAny(sid);
                emitAssistantFinalLocked(sid, false);
                long nextTid = turnSeq.incrementAndGet();
                activeTurnId = nextTid;
                turnManager.beginTurn(sid, nextTid, preferredLang, patiencePreset, System.currentTimeMillis());
                if (hasActiveLiveMic()) {
                    transitionLocked(sid, VoiceSessionState.LISTENING, "Listening");
                } else {
                    transitionLocked(sid, VoiceSessionState.LIVE_CONNECTED,
                            muted ? "Live session ready · microphone muted" : "Live session ready · microphone off");
                }
            }

            @Override
            public void onToolCallRequested(long liveConnId, JSONArray functionCalls) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                transitionLocked(sid, VoiceSessionState.THINKING, "Running EVOXA tool");
                try {
                    emitEvent("liveToolCall", new JSONObject()
                            .put("sessionId", sid)
                            .put("turnId", activeTurnId)
                            .put("calls", functionCalls)
                            .put("runtimeModelId", liveRuntimeModelId));
                } catch (Exception ignored) { }
                // No JS sink (app backgrounded/destroyed, pill-driven session):
                // execute natively so tasks like "open YouTube" still happen.
                // Consequential tools are declined here; JS confirms them when alive.
                if (!hasAnySink()) {
                    final long fSid = sid;
                    final JSONArray callsCopy = functionCalls;
                    new Thread(() -> {
                        for (int i = 0; i < callsCopy.length(); i++) {
                            JSONObject call = callsCopy.optJSONObject(i);
                            if (call == null) continue;
                            String callId = call.optString("id", "");
                            String name = call.optString("name", "");
                            JSONObject args = call.optJSONObject("args");
                            if (args == null) args = new JSONObject();
                            String result;
                            if (isConsequentialNativeTool(name)) {
                                result = toolJson(false, "Confirmation is unavailable in background. "
                                        + "Open Evoxa and ask again to approve this action.");
                            } else {
                                result = executeNativeLiveTool(name, args);
                            }
                            deliverLiveToolResult(fSid, callId, name, result);
                        }
                    }, "EvoxaNativeTools").start();
                }
            }

            @Override
            public void onSessionResumptionUpdate(long liveConnId, String newHandle, boolean resumable) {
                // Resumption token stored inside liveClient automatically.
            }

            @Override
            public void onGoAway(long liveConnId, String timeLeft) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                String h = liveClient.getLatestResumptionHandle();
                if (liveReconnectAttempts < MAX_LIVE_RECONNECT_ATTEMPTS && isNetworkOnline()) {
                    transitionLocked(sid, VoiceSessionState.RECOVERING,
                            "Gemini Live requested reconnect" + (timeLeft != null && !timeLeft.isEmpty() ? " (" + timeLeft + ")" : ""));
                    scheduleLiveReconnect(sid, h, 350L);
                } else {
                    failLiveSession(sid, activeTurnId, VoiceErrorCategory.WEBSOCKET_FAILURE,
                            "Gemini Live ended the session (goAway" + (timeLeft != null && !timeLeft.isEmpty() ? " " + timeLeft : "") + ").",
                            true, true);
                }
            }

            @Override
            public void onClosed(long liveConnId, int closeCode, String reason) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                if (closeCode == 1000) {
                    endSession("live_normal_close");
                } else {
                    handleLiveDisconnect(sid, closeCode, reason);
                }
            }

            @Override
            public void onError(long liveConnId, String categoryCode, String message, boolean retryable) {
                if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
                VoiceErrorCategory cat = VoiceErrorCategory.fromId(categoryCode);
                boolean canRetry = retryable && !cat.isPermanentConfigurationFailure();
                String h = liveClient.getLatestResumptionHandle();
                if (canRetry && setupAckReceived && !h.isEmpty() && isNetworkOnline()
                        && !muted && liveReconnectAttempts < MAX_LIVE_RECONNECT_ATTEMPTS) {
                    transitionLocked(sid, VoiceSessionState.RECOVERING, cat.title() + " — reconnecting");
                    scheduleLiveReconnect(sid, h, 900L);
                } else {
                    failLiveSession(sid, activeTurnId, cat, message, canRetry, true);
                }
            }
        });
    }

    private boolean hasActiveLiveMic() {
        return activeMicLeaseId > 0L && inputController.isMicActive()
                && inputController.getCurrentOwner() == AudioInputController.MicOwner.PCM_LIVE;
    }

    private void beginContinuousLiveMicCapture(final long sid, final long liveConnId, final long livePlayGen) {
        if (activeSessionId != sid || activeLiveConnId != liveConnId) return;
        if (muted) {
            // Never claim LISTENING while muted: stay explicitly LIVE_CONNECTED with Mic Muted.
            transitionLocked(sid, VoiceSessionState.LIVE_CONNECTED, "Live session ready · microphone muted");
            emitAudioLevel(sid, 0f, -90.0, "IDLE");
            return;
        }
        if (!inputController.hasMicPermission()) {
            awaitingMicPermission = true;
            failMicrophone(sid, VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED,
                    "Microphone permission is required before Live audio capture can start.", false);
            return;
        }
        awaitingMicPermission = false;
        sileroVad.init(appCtx);
        sileroVad.reset();
        transitionLocked(sid, VoiceSessionState.MICROPHONE_STARTING, "Starting microphone capture…");
        emitAudioLevel(sid, 0f, -90.0, "IDLE");

        long leaseId = inputController.acquirePcmLease(
                AudioInputController.MicOwner.PCM_LIVE,
                processingPipeline,
                metrics,
                true, // VOICE_COMMUNICATION + hardware AEC check
                false,
                new AudioInputController.PcmFrameListener() {
                    @Override
                    public void onPcmFrame(long leaseId, AudioProcessingPipeline.ProcessedFrame frame) {
                        if (activeSessionId != sid || activeMicLeaseId != leaseId) return;
                        if (muted) return;
                        boolean speaking = responseAudio.isPlaybackOrEchoWindowActive();
                        emitAudioLevel(sid, frame.vad.normalizedLevel, frame.vad.rmsDb,
                                frame.vad.speechDetected ? "SPEECH" : "SILENCE");

                        // PRIMARY instant barge-in: Silero VAD on the AEC-cleaned local
                        // stream. First speech window while speaking -> pause/flush the
                        // AudioTrack immediately (<20 ms path), persist the partial reply
                        // as Interrupted, preserve pre-roll, go straight to LISTENING
                        // (never RECOVERING). Loudspeaker without AEC/headset adds a
                        // single-window energy margin guard against pure TTS echo.
                        boolean sileroHandled = false;
                        if (speaking && bargeInEnabled && sileroVad.isAvailable()) {
                            sileroHandled = true;
                            boolean speechStarted = sileroVad.acceptPcm16(frame.processedMono, frame.sampleCount);
                            if (speechStarted && state == VoiceSessionState.SPEAKING) {
                                boolean headsetNow = inputController.isLastCheckHeadsetConnected();
                                boolean aecNow = processingPipeline.isAecVerifiedEnabled();
                                double marginDb = frame.vad.rmsDb - responseAudio.getCurrentPlaybackRmsDb();
                                if (!userSpeechDuringPlayback) {
                                    userSpeechDuringPlayback = true;
                                    userSpeechMarginDb = marginDb;
                                    userSpeechDetectedAtMs = System.currentTimeMillis();
                                }
                                if (headsetNow || aecNow || marginDb >= 6.0) {
                                    responseAudio.flushLiveTurnOutput(livePlayGen, "silero_barge_in");
                                    emitAssistantFinalLocked(sid, true);
                                    transitionLocked(sid, VoiceSessionState.INTERRUPTED, "Interrupted");
                                    sileroVad.reset();
                                    byte[] trailing = processingPipeline.snapshotTrailingAudioLeBytes();
                                    if (trailing.length > 0) {
                                        liveClient.sendPcm16Audio(liveConnId, trailing, true);
                                    }
                                }
                            }
                        }
                        if (!sileroHandled && (speaking || state == VoiceSessionState.THINKING)) {
                            if (bargeInEnabled) {
                                VoiceActivityDetector.InterruptionDecision dec =
                                        processingPipeline.evaluateInterruption(
                                                frame.vad,
                                                20,
                                                speaking,
                                                responseAudio.getCurrentPlaybackRmsDb(),
                                                inputController.isLastCheckHeadsetConnected(),
                                                !turnManager.getCurrentPartial().isEmpty()
                                        );
                                if (dec.confirmed) {
                                    responseAudio.flushLiveTurnOutput(livePlayGen, dec.reason);
                                    transitionLocked(sid, VoiceSessionState.INTERRUPTED, "Interrupted");
                                    byte[] trailing = processingPipeline.snapshotTrailingAudioLeBytes();
                                    if (trailing.length > 0) {
                                        liveClient.sendPcm16Audio(liveConnId, trailing, true);
                                    }
                                } else if (dec.candidateActive && state == VoiceSessionState.SPEAKING) {
                                    if (!userSpeechDuringPlayback) {
                                        userSpeechDuringPlayback = true;
                                        userSpeechMarginDb = dec.marginAbovePlaybackDb;
                                        userSpeechDetectedAtMs = System.currentTimeMillis();
                                    }
                                    transitionLocked(sid, VoiceSessionState.SPEAKING, "Checking interruption");
                                }
                            }
                        } else if (frame.vad.speechDetected) {
                            lastSpeechActivityAtMs = System.currentTimeMillis();
                            if (state == VoiceSessionState.LISTENING) {
                                transitionLocked(sid, VoiceSessionState.LISTENING, "Speech detected");
                            } else if (state == VoiceSessionState.INTERRUPTED) {
                                transitionLocked(sid, VoiceSessionState.LISTENING, "Listening");
                            }
                        }

                        // Gate loudspeaker echo locally when hardware AEC isn't verified and headset isn't plugged in.
                        boolean headset = inputController.isLastCheckHeadsetConnected();
                        boolean safeToStream = !speaking || headset || processingPipeline.isAecVerifiedEnabled()
                                || state == VoiceSessionState.INTERRUPTED;
                        if (safeToStream) {
                            liveClient.sendPcm16Audio(liveConnId, frame.pcm16Le, false);
                        }
                    }

                    @Override
                    public void onCaptureStopped(long leaseId, String reason) {
                        if (activeSessionId == sid && activeMicLeaseId == leaseId) {
                            activeMicLeaseId = 0L;
                            emitAudioLevel(sid, 0f, -90.0, "IDLE");
                            if (!muted && activeSessionId == sid
                                    && (state == VoiceSessionState.LISTENING
                                    || state == VoiceSessionState.MICROPHONE_STARTING)) {
                                failMicrophone(sid, VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                                        "Microphone capture stopped unexpectedly.", true);
                            }
                        }
                    }

                    @Override
                    public void onCaptureError(long leaseId, String errorCode, String message) {
                        if (activeSessionId != sid) return;
                        VoiceErrorCategory cat = ("permission".equals(errorCode) || !inputController.hasMicPermission())
                                ? VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED
                                : VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED;
                        boolean retry = cat.retryable() && !cat.isPermanentConfigurationFailure();
                        failMicrophone(sid, cat, message != null && !message.isEmpty() ? message : cat.description(), retry);
                    }
                }
        );
        if (leaseId > 0L) {
            if (activeSessionId != sid || activeLiveConnId != liveConnId) {
                activeMicLeaseId = 0L;
                inputController.releaseAllAndConfirmTeardown("stale_live_lease");
                return;
            }
            activeMicLeaseId = leaseId;
            if (!inputController.isMicActive()) {
                failMicrophone(sid, VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                        "Microphone capture did not become active.", true);
                return;
            }
            transitionLocked(sid, VoiceSessionState.LISTENING,
                    "Listening · " + (inputController.getCurrentOwner() == AudioInputController.MicOwner.PCM_LIVE
                            ? "live PCM microphone active" : "microphone active"));
        } else if (activeSessionId == sid && state == VoiceSessionState.MICROPHONE_STARTING) {
            boolean noPerm = !inputController.hasMicPermission();
            failMicrophone(sid,
                    noPerm ? VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED : VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                    noPerm ? "Microphone permission is required." : "Unable to start microphone capture.",
                    !noPerm);
        }
    }

    private void failMicrophone(long sid, VoiceErrorCategory cat, String message, boolean retryable) {
        activeMicLeaseId = 0L;
        inputController.releaseAllAndConfirmTeardown("microphone_failure");
        if (activeLiveConnId > 0L) {
            liveClient.disconnect("microphone_failure");
            activeLiveConnId = 0L;
        }
        setupAckReceived = false;
        activePlaybackGenId = 0L;
        responseAudio.stopAndCancelAll("microphone_failure");
        activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
        activeProvider = "none";
        activeModel = "";
        awaitingMicPermission = (cat == VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED)
                && !inputController.hasMicPermission();
        boolean retry = retryable && !cat.isPermanentConfigurationFailure();
        setErrorFields(cat, message, retry);
        emitAudioLevel(sid, 0f, -90.0, "IDLE");
        if (activeSessionId == sid) {
            transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, message);
        } else {
            state = VoiceSessionState.MICROPHONE_FAILED;
        }
        emitVoiceError(sid, cat, message, retry, false);
    }

    private void failLiveSession(final long sid, final long tid, VoiceErrorCategory cat,
                                 String message, boolean retryable, boolean allowAutoFallback) {
        boolean retry = retryable && !cat.isPermanentConfigurationFailure();
        String detail = message != null && !message.trim().isEmpty() ? message : cat.description();

        // Tear down all Live network / mic / playback resources before reporting failure.
        activeMicLeaseId = 0L;
        inputController.releaseAllAndConfirmTeardown("live_failed");
        liveClient.disconnect("live_failed");
        activeLiveConnId = 0L;
        activePlaybackGenId = 0L;
        setupAckReceived = false;
        responseAudio.stopAndCancelAll("live_failed");
        activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
        activeProvider = "none";
        activeModel = "";
        emitAudioLevel(sid, 0f, -90.0, "IDLE");

        boolean failStateIsMic = cat == VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED
                || cat == VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED;
        VoiceSessionState failState = failStateIsMic
                ? VoiceSessionState.MICROPHONE_FAILED : VoiceSessionState.CONNECTION_FAILED;
        awaitingMicPermission = (cat == VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED);

        boolean willFallback = allowAutoFallback
                && voiceMode == VoiceMode.AUTO
                && !privacyLocalOnly
                && !fallbackActive
                && !failStateIsMic
                && isEcoFallbackAvailable();

        boolean offlineOnly = false;
        if (willFallback) {
            fallbackActive = true;
            fallbackFrom = "gemini_live";
            fallbackReason = cat.title() + " — " + detail;
            fallbackCategory = cat.id();
            fallbackAtMs = System.currentTimeMillis();
            offlineOnly = !isNetworkOnline()
                    && Build.VERSION.SDK_INT >= 31
                    && SpeechRecognizer.isOnDeviceRecognitionAvailable(appCtx);
            activeTransport = offlineOnly
                    ? RecognitionOrLiveAudioRouter.AudioTransport.ON_DEVICE_OFFLINE_STT
                    : RecognitionOrLiveAudioRouter.AudioTransport.SINGLE_UTTERANCE_STT;
            activeProvider = offlineOnly ? "android_on_device" : "android_speech";
            activeModel = offlineOnly ? "on_device_speech_recognizer" : "speech_recognizer";
        }
        setErrorFields(cat, detail, retry);
        transitionLocked(sid, failState, detail);
        emitVoiceError(sid, cat, detail, retry, willFallback);

        if (willFallback) {
            // Start the fallback recognizer first so the status emitted to the UI already
            // carries the truthful active-engine label ("Auto fallback · Eco/Offline ...").
            startSingleUtteranceSpeechRecognizer(sid, tid, offlineOnly);
            emitEvent("voiceFallback", getStatusJson());
        }
    }

    private boolean isEcoFallbackAvailable() {
        try {
            if (SpeechRecognizer.isRecognitionAvailable(appCtx)) return true;
            return Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(appCtx);
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void handleLiveDisconnect(long sid, int closeCode, String reason) {
        String low = reason == null ? "" : reason.toLowerCase(Locale.ROOT);
        VoiceErrorCategory cat;
        if (low.contains("inactive") || low.contains("inactivity")) {
            cat = VoiceErrorCategory.SESSION_INITIALIZATION_FAILED;
        } else if (closeCode == 1006) {
            cat = isNetworkOnline() ? VoiceErrorCategory.WEBSOCKET_FAILURE : VoiceErrorCategory.NETWORK_FAILURE;
        } else {
            cat = VoiceErrorCategory.classifyClose(closeCode, reason, setupAckReceived);
            if (cat == VoiceErrorCategory.SESSION_INITIALIZATION_FAILED && setupAckReceived) {
                cat = VoiceErrorCategory.WEBSOCKET_FAILURE;
            }
        }
        String msg = (reason == null || reason.trim().isEmpty())
                ? ("Live connection closed (" + closeCode + ")") : reason.trim();
        String h = liveClient.getLatestResumptionHandle();
        if (cat.retryable() && !cat.isPermanentConfigurationFailure()
                && setupAckReceived && !muted && !h.isEmpty() && isNetworkOnline()
                && liveReconnectAttempts < MAX_LIVE_RECONNECT_ATTEMPTS) {
            transitionLocked(sid, VoiceSessionState.RECOVERING, cat.title() + " — reconnecting");
            scheduleLiveReconnect(sid, h, 900L);
        } else {
            failLiveSession(sid, activeTurnId, cat, msg, cat.retryable() && !cat.isPermanentConfigurationFailure(), true);
        }
    }

    // --------------------------------------------------------- Modes 3 & 4: Honest Single-Utterance STT

    private void startSingleUtteranceSpeechRecognizer(final long sid, final long tid, final boolean offlineOnly) {
        final String resolvedLang = resolveSafeSpeechLocale(preferredLang);
        activeProvider = offlineOnly ? "android_on_device" : "android_speech";
        activeModel = offlineOnly ? "on_device_speech_recognizer" : "speech_recognizer";
        transitionLocked(sid, VoiceSessionState.MICROPHONE_STARTING,
                fallbackActive ? "Starting Android SpeechRecognizer (Auto fallback)…" : "Starting speech recognition…");

        RecognitionListener rl = new RecognitionListener() {
            @Override
            public void onReadyForSpeech(Bundle params) {
                if (activeSessionId != sid) return;
                if (activeMicLeaseId <= 0L || !inputController.isMicActive()) {
                    failMicrophone(sid, VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                            "Speech recognizer became ready but microphone capture is not active.", true);
                    return;
                }
                transitionLocked(sid, VoiceSessionState.LISTENING, "Listening");
            }

            @Override
            public void onBeginningOfSpeech() {
                if (activeSessionId != sid) return;
                ecoEmptySilenceStreak = 0;
                lastSpeechActivityAtMs = System.currentTimeMillis();
                transitionLocked(sid, VoiceSessionState.LISTENING, "Speech detected");
            }

            @Override
            public void onRmsChanged(float rmsdB) {
                if (activeSessionId != sid) return;
                double db = Math.max(-90.0, Math.min(0.0, -55.0 + rmsdB * 3.5));
                float norm = (float) Math.max(0.0, Math.min(1.0, (rmsdB + 2f) / 12f));
                emitAudioLevel(sid, norm, db, rmsdB > 2.5f ? "SPEECH" : "SILENCE");
            }

            @Override public void onBufferReceived(byte[] buffer) { }

            @Override
            public void onEndOfSpeech() {
                if (activeSessionId != sid) return;
                transitionLocked(sid, VoiceSessionState.THINKING, "Transcribing");
            }

            @Override
            public void onError(int error) {
                if (activeSessionId != sid) return;
                activeMicLeaseId = 0L;
                inputController.releaseAllAndConfirmTeardown("eco_sr_error_" + error);
                emitAudioLevel(sid, 0f, -90.0, "IDLE");

                if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                    ecoEmptySilenceStreak++;
                    String pending = turnManager.currentDisplayTranscript();
                    if (!pending.isEmpty()) {
                        evaluateAndMaybeCommitEcoTurn(sid, tid);
                    } else {
                        transitionLocked(sid, VoiceSessionState.IDLE, "Tap to talk");
                        emitEvent("voiceNoSpeech", buildSimplePayload(sid, "No speech detected. Tap to talk."));
                    }
                    return;
                }

                RecognitionCapabilityManager.SupportReport rep = new RecognitionCapabilityManager.SupportReport();
                rep.selectedLocale = resolvedLang;
                rep.selectedEngine = offlineOnly ? "on_device_speech_recognizer" : "android_speech_recognizer";
                String errMsg = RecognitionCapabilityManager.describeError(error, rep);
                VoiceErrorCategory cat;
                boolean retry;
                if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    cat = VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED;
                    awaitingMicPermission = !inputController.hasMicPermission();
                    retry = false;
                    transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, errMsg);
                } else if (error == SpeechRecognizer.ERROR_NETWORK
                        || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                        || error == SpeechRecognizer.ERROR_SERVER
                        || error == SpeechRecognizer.ERROR_SERVER_DISCONNECTED) {
                    cat = VoiceErrorCategory.NETWORK_FAILURE;
                    retry = true;
                    transitionLocked(sid, VoiceSessionState.CONNECTION_FAILED, errMsg);
                } else if (error == SpeechRecognizer.ERROR_AUDIO
                        || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                    cat = VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED;
                    retry = true;
                    transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, errMsg);
                } else {
                    cat = VoiceErrorCategory.SPEECH_RECOGNIZER_FAILED;
                    retry = error != SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                            && error != SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE;
                    transitionLocked(sid, VoiceSessionState.CONNECTION_FAILED, errMsg);
                }
                setErrorFields(cat, errMsg, retry);
                emitVoiceError(sid, cat, errMsg, retry, false);
            }

            @Override
            public void onResults(Bundle results) {
                if (activeSessionId != sid) return;
                ArrayList<String> list = results != null
                        ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                String top = (list != null && !list.isEmpty()) ? list.get(0) : "";
                String rec = turnManager.onFinalSegment(sid, tid, top, "", System.currentTimeMillis());
                if (rec.isEmpty()) {
                    inputController.releaseAllAndConfirmTeardown("empty_result");
                    activeMicLeaseId = 0L;
                    transitionLocked(sid, VoiceSessionState.IDLE, "Tap to talk");
                    return;
                }
                evaluateAndMaybeCommitEcoTurn(sid, tid);
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
                if (activeSessionId != sid) return;
                ArrayList<String> list = partialResults != null
                        ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) : null;
                String top = (list != null && !list.isEmpty()) ? list.get(0) : "";
                String merged = turnManager.onPartial(sid, tid, top, System.currentTimeMillis());
                if (!merged.isEmpty()) {
                    emitLiveTranscript(sid, tid, merged, false);
                }
            }

            @Override public void onEvent(int eventType, Bundle params) { }
        };

        long leaseId = inputController.acquireSpeechRecognizerLease(() -> {
            if (offlineOnly && Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(appCtx)) {
                return SpeechRecognizer.createOnDeviceSpeechRecognizer(appCtx);
            }
            return SpeechRecognizer.createSpeechRecognizer(appCtx);
        }, rl);

        if (leaseId <= 0L) {
            boolean noPerm = !inputController.hasMicPermission();
            VoiceErrorCategory cat = noPerm
                    ? VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED
                    : VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED;
            String msg = noPerm ? "Microphone permission is required."
                    : "Unable to initialize SpeechRecognizer.";
            awaitingMicPermission = noPerm;
            activeMicLeaseId = 0L;
            activeTransport = RecognitionOrLiveAudioRouter.AudioTransport.IDLE;
            activeProvider = "none";
            activeModel = "";
            setErrorFields(cat, msg, false);
            transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, msg);
            emitVoiceError(sid, cat, msg, false, false);
            return;
        }
        this.activeMicLeaseId = leaseId;

        mainHandler.post(() -> {
            SpeechRecognizer sr = inputController.getRecognizerForLease(leaseId);
            if (sr == null || activeSessionId != sid) return;
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, resolvedLang);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS,
                    patiencePreset == SpeechTurnManager.PatiencePreset.PATIENT ? 2600L : 1700L);
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS,
                    patiencePreset == SpeechTurnManager.PatiencePreset.PATIENT ? 2000L : 1300L);
            if (offlineOnly) {
                intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            }
            try {
                sr.startListening(intent);
            } catch (Throwable t) {
                activeMicLeaseId = 0L;
                inputController.releaseAllAndConfirmTeardown("sr_start_failed");
                String msg = t.getMessage() != null ? t.getMessage() : "Unable to start speech recognition.";
                setErrorFields(VoiceErrorCategory.SPEECH_RECOGNIZER_FAILED, msg, true);
                transitionLocked(sid, VoiceSessionState.MICROPHONE_FAILED, msg);
                emitVoiceError(sid, VoiceErrorCategory.SPEECH_RECOGNIZER_FAILED, msg, true, false);
            }
        });
    }

    private void evaluateAndMaybeCommitEcoTurn(long sid, long tid) {
        long now = System.currentTimeMillis();
        long sil = lastSpeechActivityAtMs > 0L ? Math.max(0L, now - lastSpeechActivityAtMs) : 1200L;
        SpeechTurnManager.TurnCompletionResult res = turnManager.evaluateEndOfTurn(
                sid, tid, false, 15.0, sil, now);

        if (res.shouldCommit || res.holdMs <= 0L) {
            String committed = turnManager.commitUserTurn(sid, tid);
            activeMicLeaseId = 0L;
            inputController.releaseAllAndConfirmTeardown("turn_committed");
            if (!committed.isEmpty()) {
                transitionLocked(sid, VoiceSessionState.THINKING, "Thinking");
                emitLiveTranscript(sid, tid, committed, true);
            } else {
                transitionLocked(sid, VoiceSessionState.IDLE, "Tap to talk");
            }
        } else {
            transitionLocked(sid, VoiceSessionState.THINKING, "Waiting for user completion");
            cancelTimers();
            pendingFinalizeCheck = () -> {
                if (activeSessionId != sid || activeTurnId != tid) return;
                String committed = turnManager.commitUserTurn(sid, tid);
                activeMicLeaseId = 0L;
                inputController.releaseAllAndConfirmTeardown("pause_grace_elapsed");
                if (!committed.isEmpty()) {
                    transitionLocked(sid, VoiceSessionState.THINKING, "Thinking");
                    emitLiveTranscript(sid, tid, committed, true);
                } else {
                    transitionLocked(sid, VoiceSessionState.IDLE, "Tap to talk");
                }
            };
            mainHandler.postDelayed(pendingFinalizeCheck, res.holdMs);
        }
    }

    private void startBufferedWhisperCapture(final long sid, final long tid) {
        if (privacyLocalOnly || groqApiKey.isEmpty() || !isNetworkOnline()) {
            startSingleUtteranceSpeechRecognizer(sid, tid, privacyLocalOnly);
            return;
        }
        activeProvider = "groq";
        activeModel = "whisper-large-v3-turbo";
        transitionLocked(sid, VoiceSessionState.MICROPHONE_STARTING, "Starting microphone capture…");
        processingPipeline.resetForNewSession();
        long leaseId = inputController.acquirePcmLease(
                AudioInputController.MicOwner.PCM_CLOUD_WHISPER,
                processingPipeline,
                metrics,
                false,
                false,
                new AudioInputController.PcmFrameListener() {
                    private boolean sawSpeech = false;
                    private long lastVoiceMs = System.currentTimeMillis();

                    @Override
                    public void onPcmFrame(long leaseId, AudioProcessingPipeline.ProcessedFrame frame) {
                        if (activeSessionId != sid || activeMicLeaseId != leaseId) return;
                        emitAudioLevel(sid, frame.vad.normalizedLevel, frame.vad.rmsDb,
                                frame.vad.speechDetected ? "SPEECH" : "SILENCE");
                        if (frame.vad.speechDetected) {
                            sawSpeech = true;
                            lastVoiceMs = System.currentTimeMillis();
                            if (state == VoiceSessionState.LISTENING) {
                                transitionLocked(sid, VoiceSessionState.LISTENING, "Speech detected");
                            }
                        } else if (sawSpeech) {
                            long silMs = System.currentTimeMillis() - lastVoiceMs;
                            if (silMs >= 1350L) {
                                finishWhisperCaptureAndTranscribe(sid, tid);
                            }
                        }
                    }

                    @Override
                    public void onCaptureStopped(long leaseId, String reason) {
                        if (activeSessionId == sid && activeMicLeaseId == leaseId) {
                            activeMicLeaseId = 0L;
                            emitAudioLevel(sid, 0f, -90.0, "IDLE");
                            if (state == VoiceSessionState.LISTENING) {
                                failMicrophone(sid, VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                                        "Microphone capture stopped unexpectedly.", true);
                            }
                        }
                    }

                    @Override
                    public void onCaptureError(long leaseId, String errorCode, String message) {
                        if (activeSessionId != sid) return;
                        VoiceErrorCategory cat = ("permission".equals(errorCode) || !inputController.hasMicPermission())
                                ? VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED
                                : VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED;
                        failMicrophone(sid, cat, message != null ? message : cat.description(), cat.retryable());
                    }
                }
        );
        if (leaseId > 0L) {
            activeMicLeaseId = leaseId;
            if (inputController.isMicActive()) {
                transitionLocked(sid, VoiceSessionState.LISTENING, "Listening");
            } else {
                failMicrophone(sid, VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                        "Microphone capture did not become active.", true);
            }
        } else if (activeSessionId == sid && state == VoiceSessionState.MICROPHONE_STARTING) {
            boolean noPerm = !inputController.hasMicPermission();
            failMicrophone(sid,
                    noPerm ? VoiceErrorCategory.MICROPHONE_PERMISSION_DENIED : VoiceErrorCategory.MICROPHONE_CAPTURE_FAILED,
                    noPerm ? "Microphone permission is required." : "Unable to start microphone capture.", !noPerm);
        }
    }

    private void finishWhisperCaptureAndTranscribe(final long sid, final long tid) {
        activeMicLeaseId = 0L;
        inputController.releaseAllAndConfirmTeardown("whisper_flush");
        final byte[] wav = processingPipeline.preprocessor().buildSessionWav();
        processingPipeline.preprocessor().clearSessionBuffer();
        if (wav == null || wav.length <= 44) {
            transitionLocked(sid, VoiceSessionState.IDLE, "Tap to talk");
            return;
        }
        transitionLocked(sid, VoiceSessionState.THINKING, "Transcribing");
        new Thread(() -> {
            CloudWhisperRecognizer.Result r = CloudWhisperRecognizer.transcribeWav(
                    wav, "https://api.groq.com/openai/v1/audio/transcriptions",
                    "whisper-large-v3-turbo", groqApiKey, preferredLang, "");
            if (activeSessionId != sid || activeTurnId != tid) return;
            if (r.ok && !r.text.isEmpty()) {
                turnManager.onFinalSegment(sid, tid, r.text, "", System.currentTimeMillis());
                String committed = turnManager.commitUserTurn(sid, tid);
                transitionLocked(sid, VoiceSessionState.THINKING, "Thinking");
                emitLiveTranscript(sid, tid, committed, true);
            } else {
                VoiceErrorCategory cat = VoiceErrorCategory.NETWORK_FAILURE;
                String msg = r.error != null && !r.error.isEmpty() ? r.error : "Cloud transcription failed.";
                setErrorFields(cat, msg, true);
                transitionLocked(sid, VoiceSessionState.CONNECTION_FAILED, msg);
                emitVoiceError(sid, cat, msg, true, false);
            }
        }, "EvoxaWhisper-" + sid).start();
    }

    private void confirmInterruptionStageC(long sid, String reason, byte[] preRoll) {
        responseAudio.stopAndCancelAll(reason);
        if (activeLiveConnId > 0L && setupAckReceived) {
            liveClient.sendActivityMarker(activeLiveConnId, true);
        }
        long nextTid = turnSeq.incrementAndGet();
        activeTurnId = nextTid;
        turnManager.beginTurn(sid, nextTid, preferredLang, patiencePreset, System.currentTimeMillis());
        transitionLocked(sid, VoiceSessionState.INTERRUPTED, reason);
        if (preRoll != null && preRoll.length > 0 && activeLiveConnId > 0L
                && setupAckReceived && liveClient.isConnectedAndReady()) {
            liveClient.sendPcm16Audio(activeLiveConnId, preRoll, true);
        }
    }

    private void scheduleLiveReconnect(final long sid, final String handle, long delayMs) {
        if (liveReconnectAttempts >= MAX_LIVE_RECONNECT_ATTEMPTS) {
            failLiveSession(sid, activeTurnId, VoiceErrorCategory.WEBSOCKET_FAILURE,
                    "Live connection could not be recovered after " + MAX_LIVE_RECONNECT_ATTEMPTS + " attempts.",
                    true, true);
            return;
        }
        if (!isNetworkOnline()) {
            failLiveSession(sid, activeTurnId, VoiceErrorCategory.NETWORK_FAILURE,
                    "Network connection was lost while Gemini Live was active.", true, true);
            return;
        }
        liveReconnectAttempts++;
        cancelTimers();
        // Stop the old socket, mic and playback immediately while reconnecting.
        activeMicLeaseId = 0L;
        inputController.releaseAllAndConfirmTeardown("live_reconnecting");
        liveClient.disconnect("live_reconnecting");
        activeLiveConnId = 0L;
        activePlaybackGenId = 0L;
        setupAckReceived = false;
        responseAudio.stopAndCancelAll("live_reconnecting");
        emitAudioLevel(sid, 0f, -90.0, "IDLE");
        transitionLocked(sid, VoiceSessionState.RECOVERING,
                "Reconnecting to Gemini Live (attempt " + liveReconnectAttempts + "/" + MAX_LIVE_RECONNECT_ATTEMPTS + ")");

        pendingLiveReconnect = () -> {
            if (activeSessionId != sid || voiceMode == VoiceMode.OFFLINE || privacyLocalOnly) return;
            if (!isNetworkOnline()) {
                failLiveSession(sid, activeTurnId, VoiceErrorCategory.NETWORK_FAILURE,
                        "Network connection is still unavailable.", true, true);
                return;
            }
            long tid = turnSeq.incrementAndGet();
            activeTurnId = tid;
            startGeminiLivePipeline(sid, tid, handle);
        };
        mainHandler.postDelayed(pendingLiveReconnect, Math.max(250L, delayMs));
    }

    // --------------------------------------------------------- Helpers & Telemetry

    public RecognitionOrLiveAudioRouter.RouteDecision resolveRouteForCurrentSettings() {
        RecognitionOrLiveAudioRouter.PolicyInput pi = new RecognitionOrLiveAudioRouter.PolicyInput();
        pi.requestedMode = voiceMode;
        pi.hasMicPermission = inputController.hasMicPermission();
        pi.privacyLocalOnly = privacyLocalOnly;
        pi.networkOnline = isNetworkOnline();
        pi.geminiLiveEnabledInAuto = autoUseLiveWhenReady;
        pi.hasGeminiKey = !geminiApiKey.isEmpty();
        pi.hasGroqKey = !groqApiKey.isEmpty();
        pi.speechServiceAvailable = SpeechRecognizer.isRecognitionAvailable(appCtx);
        pi.onDeviceSpeechAvailable = Build.VERSION.SDK_INT >= 31
                && SpeechRecognizer.isOnDeviceRecognitionAvailable(appCtx);
        return RecognitionOrLiveAudioRouter.resolve(pi);
    }

    /** Returns authoritative JSON snapshot of session, state, model metadata, audio config & errors. */
    public JSONObject getStatusJson() {
        JSONObject o = new JSONObject();
        try {
            ResponseAudioController.OutputRoute outRoute = responseAudio.detectOutputRoute();
            boolean headset = outRoute.isHeadset() || inputController.isLastCheckHeadsetConnected();
            boolean aecVerified = processingPipeline.isAecVerifiedEnabled();
            boolean micActive = inputController.isMicActive();
            boolean liveConnected = setupAckReceived && liveClient.isConnectedAndReady();
            String engine = computeActiveEngine(liveConnected);
            String engineLabel = computeActiveEngineLabel(engine);
            String statusLabel = state.defaultLabel();
            if ((state == VoiceSessionState.CONNECTION_FAILED || state == VoiceSessionState.MICROPHONE_FAILED)
                    && !lastErrorTitle.isEmpty()) {
                statusLabel = lastErrorTitle;
            }
            o.put("sessionId", activeSessionId);
            o.put("turnId", activeTurnId);
            o.put("voiceMode", voiceMode.id());
            o.put("voiceModeLabel", voiceMode.displayName());
            o.put("selectedMode", voiceMode.id());
            o.put("state", state.name());
            o.put("legacyUiState", state.legacyUiState());
            o.put("statusLabel", statusLabel);
            o.put("statusReason", lastStatusReason);
            o.put("activeMicOwner", inputController.getCurrentOwner().id());
            o.put("micActive", micActive);
            o.put("micExpectedActive", state.isMicExpectedActive());
            o.put("microphoneReady", state == VoiceSessionState.LISTENING && micActive);
            o.put("awaitingMicPermission", awaitingMicPermission);
            o.put("muted", muted);
            o.put("activeTransport", activeTransport != null ? activeTransport.id() : "idle");
            o.put("activeEngine", engine);
            o.put("activeEngineLabel", engineLabel);
            o.put("activeProvider", activeProvider);
            o.put("activeModel", activeModel);
            o.put("textProvider", configuredTextProvider);
            o.put("playbackActive", responseAudio.isPlaybackActive());
            o.put("outputRoute", outRoute.id());
            o.put("headsetConnected", headset);
            o.put("sileroVadAvailable", sileroVad.isAvailable());
            o.put("sileroVadLoadError", sileroVad.loadError());
            o.put("sherpaHindiAvailable", SherpaHindiStt.assetsPresent(appCtx));
            o.put("floatingControls", VoiceFloatingControls.diagnostics());
            o.put("aecAvailable", processingPipeline.isAecAvailable());
            o.put("aecVerified", aecVerified);
            o.put("fullDuplexVerified", liveConnected
                    && activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.LIVE_AUDIO_BIDI
                    && (headset || aecVerified));
            o.put("duplexPolicy", (headset || aecVerified) ? "aec_full_duplex" : "half_duplex_guarded");

            // Live model + transport metadata (single source: LiveModelRegistry)
            o.put("liveModel", liveRuntimeModelId.isEmpty() ? liveModelId : liveRuntimeModelId);
            o.put("liveModelConfigured", liveModelId);
            o.put("liveModelRuntime", liveRuntimeModelId);
            o.put("liveRuntimeModelId", liveRuntimeModelId);
            o.put("liveModelMigratedFrom", liveModelMigratedFrom);
            o.put("defaultLiveModel", LiveModelRegistry.getDefaultModelId());
            o.put("liveVoice", liveVoiceName);
            o.put("liveApiVersion", liveApiVersion);
            o.put("apiVersion", liveApiVersion);
            o.put("liveTransport", liveTransport);
            o.put("transport", liveTransport);
            o.put("liveConnectionMethod", liveConnectionMethod);
            o.put("connectionMethod", liveConnectionMethod);
            o.put("setupAckReceived", setupAckReceived);
            o.put("liveConnected", liveConnected);
            o.put("liveReconnectAttempts", liveReconnectAttempts);
            o.put("liveModels", LiveModelRegistry.toJsonArray());
            o.put("privacyLocalOnly", privacyLocalOnly);
            o.put("currentPartial", turnManager.getCurrentPartial());
            o.put("finalizedTranscript", turnManager.getFinalizedTranscript());
            o.put("submittedUserTurn", turnManager.getSubmittedUserTurn());
            o.put("assistantResponse", currentAssistantResponse.toString());
            o.put("sessionStartedAtMs", sessionStartedAtMs);
            o.put("sessionEndedAtMs", sessionEndedAtMs);
            o.put("audioConfig", new JSONObject()
                    .put("inputSampleRateHz", LiveModelRegistry.INPUT_SAMPLE_RATE_HZ)
                    .put("outputSampleRateHz", activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.LIVE_AUDIO_BIDI
                            ? LiveModelRegistry.OUTPUT_SAMPLE_RATE_HZ : 0)
                    .put("channels", 1)
                    .put("encoding", "PCM_16BIT")
                    .put("inputFormat", LiveModelRegistry.INPUT_AUDIO_FORMAT)
                    .put("outputFormat", LiveModelRegistry.OUTPUT_AUDIO_FORMAT));

            o.put("errorCategory", lastErrorCategoryId);
            o.put("errorCode", lastErrorCategoryId);
            o.put("errorTitle", lastErrorTitle);
            o.put("errorMessage", lastErrorMessage);
            o.put("errorSuggestion", lastErrorSuggestion);
            o.put("errorRetryable", lastErrorRetryable);
            o.put("errorAtMs", lastErrorAtMs);
            if (!lastErrorCategoryId.isEmpty()) {
                o.put("error", new JSONObject()
                        .put("category", lastErrorCategoryId)
                        .put("code", lastErrorCategoryId)
                        .put("title", lastErrorTitle)
                        .put("message", lastErrorMessage)
                        .put("suggestion", lastErrorSuggestion)
                        .put("retryable", lastErrorRetryable)
                        .put("timestamp", lastErrorAtMs));
            }
            o.put("fallbackActive", fallbackActive);
            o.put("fallbackFrom", fallbackFrom);
            o.put("fallbackReason", fallbackReason);
            o.put("fallbackCategory", fallbackCategory);
            o.put("fallbackAtMs", fallbackAtMs);
            JSONArray fallbackOpts = new JSONArray();
            if (voiceMode != VoiceMode.ECO) fallbackOpts.put("eco");
            if (voiceMode != VoiceMode.OFFLINE) fallbackOpts.put("offline");
            o.put("fallbackOptions", fallbackOpts);
        } catch (Exception ignored) { }
        return o;
    }

    private String computeActiveEngine(boolean liveConnected) {
        if (state == VoiceSessionState.CONNECTION_FAILED || state == VoiceSessionState.MICROPHONE_FAILED
                || state == VoiceSessionState.CLOSED) {
            return "none";
        }
        if (activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.LIVE_AUDIO_BIDI) {
            return liveConnected ? "gemini_live" : "gemini_live_connecting";
        }
        if (activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.SINGLE_UTTERANCE_STT) {
            return fallbackActive ? "eco_fallback" : "eco_stt";
        }
        if (activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.ON_DEVICE_OFFLINE_STT) {
            return fallbackActive ? "offline_fallback" : "offline_stt";
        }
        if (activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.CLOUD_WHISPER_PCM) {
            return "cloud_whisper";
        }
        return "none";
    }

    private String computeActiveEngineLabel(String engine) {
        if ("gemini_live".equals(engine)) {
            return "Gemini Live · " + (liveRuntimeModelId.isEmpty() ? liveModelId : liveRuntimeModelId);
        }
        if ("gemini_live_connecting".equals(engine)) {
            return "Gemini Live connecting · " + (liveRuntimeModelId.isEmpty() ? liveModelId : liveRuntimeModelId);
        }
        if ("eco_fallback".equals(engine)) {
            return "Auto fallback · Eco (" + activeTransport.displayName() + ")";
        }
        if ("offline_fallback".equals(engine)) {
            return "Auto fallback · Offline (" + activeTransport.displayName() + ")";
        }
        if ("eco_stt".equals(engine)) {
            return "Eco · " + activeTransport.displayName();
        }
        if ("offline_stt".equals(engine)) {
            return "Offline · " + activeTransport.displayName();
        }
        if ("cloud_whisper".equals(engine)) {
            return "Eco · Cloud Whisper PCM";
        }
        return "No active engine";
    }

    private void setErrorFields(VoiceErrorCategory cat, String message, boolean retryable) {
        lastErrorCategoryId = cat.id();
        lastErrorTitle = cat.title();
        lastErrorMessage = message != null && !message.trim().isEmpty() ? message.trim() : cat.description();
        lastErrorSuggestion = cat.suggestion();
        lastErrorRetryable = retryable && !cat.isPermanentConfigurationFailure();
        lastErrorAtMs = System.currentTimeMillis();
    }

    private void clearErrorFields() {
        lastErrorCategoryId = "";
        lastErrorTitle = "";
        lastErrorMessage = "";
        lastErrorSuggestion = "";
        lastErrorRetryable = false;
        lastErrorAtMs = 0L;
    }

    private void clearErrorFieldsLocked() {
        clearErrorFields();
    }

    private void clearFallbackFieldsLocked() {
        fallbackActive = false;
        fallbackFrom = "";
        fallbackReason = "";
        fallbackCategory = "";
        fallbackAtMs = 0L;
    }

    private void transitionLocked(long sid, VoiceSessionState next, String reason) {
        if (sid != activeSessionId && activeSessionId != 0L) return;
        synchronized (lock) {
            if (next == null) return;
            VoiceSessionState current = state;
            if (current != next && !current.canTransitionTo(next)) return;
            state = next;
            if (reason != null && !reason.isEmpty()) lastStatusReason = reason;
        }
        emitEvent("voiceSessionState", getStatusJson());
    }

    private void emitAudioLevel(long sid, float levelNorm, double dbFs, String vadState) {
        try {
            boolean micActive = inputController.isMicActive();
            emitEvent("rms", new JSONObject()
                    .put("sessionId", sid)
                    .put("level", levelNorm)
                    .put("v", Math.min(10f, Math.max(0f, levelNorm * 10f)))
                    .put("dbFs", Math.round(dbFs))
                    .put("vad", vadState)
                    .put("state", state.name())
                    .put("micActive", micActive));
        } catch (Exception ignored) { }
    }

    /** Emits the completed assistant turn text (exactly once per turn) and resets the builder. */
    /**
     * Flushes locally buffered user speech that was spoken over playback but
     * not barged in (loudspeaker echo guard held). Without this the words are
     * simply dropped and the user must repeat themselves ("are you listening?").
     * Echo-only detections (margin far below playback at the mic) are suppressed.
     */
    private void flushBufferedUserSpeechIfAny(long sid) {
        if (!userSpeechDuringPlayback) return;
        userSpeechDuringPlayback = false;
        if (activeSessionId != sid || activeLiveConnId <= 0L || !setupAckReceived || muted) return;
        boolean headset = inputController.isLastCheckHeadsetConnected();
        boolean aec = processingPipeline.isAecVerifiedEnabled();
        if (!(headset || aec || userSpeechMarginDb >= 3.0)) return;
        long ago = userSpeechDetectedAtMs > 0L ? System.currentTimeMillis() - userSpeechDetectedAtMs : 0L;
        int wantMs = (int) Math.min(6000L, Math.max(480L, ago + 480L));
        byte[] trailing = processingPipeline.snapshotTrailingAudioLeBytes(wantMs);
        if (trailing.length > 0) {
            liveClient.sendPcm16Audio(activeLiveConnId, trailing, true);
        }
    }

    private void emitAssistantFinalLocked(long sid, boolean interrupted) {
        String text;
        long tid;
        synchronized (lock) {
            text = currentAssistantResponse.toString();
            tid = activeTurnId;
            currentAssistantResponse.setLength(0);
        }
        if (text.trim().isEmpty()) return;
        try {
            emitEvent("liveAssistantFinal", new JSONObject()
                    .put("sessionId", sid)
                    .put("turnId", tid)
                    .put("text", text)
                    .put("interrupted", interrupted)
                    .put("runtimeModelId", liveRuntimeModelId));
        } catch (Exception ignored) { }
    }

    private boolean isConsequentialNativeTool(String name) {
        String n = name == null ? "" : name.toLowerCase(java.util.Locale.ROOT);
        return n.contains("whatsapp_send") || n.equals("sms") || n.equals("send_sms")
                || n.equals("dial") || n.contains("dial") || n.equals("forget")
                || n.startsWith("delete") || n.contains("send_message") || n.equals("call_phone");
    }

    /** Executes a Live tool call natively (no JS). Always returns a JSON result string. */
    private String executeNativeLiveTool(String rawName, JSONObject args) {
        String name = rawName == null ? "" : rawName.trim().toLowerCase(java.util.Locale.ROOT);
        JSONObject a = args == null ? new JSONObject() : args;
        try {
            switch (name) {
                case "open_app": case "app_open": case "open": case "launch_app": case "launch": {
                    JSONObject routed = new JSONObject().put("q",
                            firstNonEmpty(a, "app", "name", "q", "query", "application"));
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "app_open", routed);
                }
                case "open_url": case "browser_open": case "browser_open_url": case "url":
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "browser_open_url", a);
                case "web_search": case "browser_search": case "search_web": case "search": {
                    JSONObject routed = new JSONObject().put("query", firstNonEmpty(a, "query", "q"));
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "browser_search", routed);
                }
                case "home": case "go_home": case "nav_home":
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "nav_home", a);
                case "back": case "go_back": case "nav_back":
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "nav_back", a);
                case "recents": case "nav_recents": case "open_recents": case "overview":
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "nav_recents", a);
                case "tap": case "click": case "click_element": case "tap_element": case "tap_text": case "click_text": {
                    if (!ai.evoxa.app.EvoxaA11yService.isConnected()) {
                        return toolJson(false, "Accessibility service is off. Enable Evoxa in Android Accessibility settings, then ask again.");
                    }
                    String targetText = firstNonEmpty(a, "text", "target", "label", "query");
                    ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot before =
                            ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen();
                    java.util.List<ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.UiNodeSnapshot> candidates =
                            new java.util.ArrayList<>();
                    if (!targetText.isEmpty() && before != null) {
                        ai.evoxa.app.computeruse.EvoxaElementMatcher.MatchResult m =
                                ai.evoxa.app.computeruse.EvoxaElementMatcher.findBest(before, targetText, false, false);
                        if (m != null) {
                            for (ai.evoxa.app.computeruse.EvoxaElementMatcher.MatchCandidate c : m.topCandidates) {
                                if (candidates.size() >= 3) break;
                                boolean dup = false;
                                for (ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.UiNodeSnapshot existing : candidates) {
                                    if (existing.elementId == c.node.elementId) { dup = true; break; }
                                }
                                if (!dup) candidates.add(c.node);
                            }
                        }
                    }
                    if (candidates.isEmpty()) candidates.add(null); // coords-only fallback
                    for (ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.UiNodeSnapshot node : candidates) {
                        ai.evoxa.app.computeruse.ComputerUseProtocol.ActionCommand cmd =
                                new ai.evoxa.app.computeruse.ComputerUseProtocol.ActionCommand();
                        cmd.command = "click_element";
                        JSONObject tapArgs = new JSONObject();
                        // Text resolution always wins over coordinates: hallucinated
                        // x/y must never bypass the fresh-screen matcher.
                        if (!targetText.isEmpty()) tapArgs.put("target", targetText);
                        if (node != null) tapArgs.put("elementId", node.elementId);
                        else {
                            if (a.has("x")) tapArgs.put("x", a.optInt("x", 500));
                            if (a.has("y")) tapArgs.put("y", a.optInt("y", 500));
                            tapArgs.put("normalized", a.optBoolean("normalized", true));
                        }
                        cmd.args = tapArgs;
                        boolean ok = ai.evoxa.app.EvoxaA11yService.executeComputerUseAction(cmd, node, before);
                        if (!ok) continue;
                        try { Thread.sleep(350L); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); }
                        ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot after =
                                ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen();
                        if (tapOutcomeOk(targetText, before, after)) {
                            String what = node != null ? node.labelOrDesc() : targetText;
                            return toolJson(true, "Tapped " + (what == null || what.isEmpty() ? targetText : what) + " (verified on screen).");
                        }
                        // Wrong landing (e.g. search field focused): back out, next candidate.
                        try { ai.evoxa.app.capabilities.AppControlManager.navigate(appCtx, "back"); } catch (Throwable ignored) { }
                        try { Thread.sleep(250L); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); }
                        before = ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen();
                    }
                    return toolJson(false, "I could not reliably tap \"" + targetText
                            + "\". The closest matches kept landing wrong. Ask with the exact on-screen label.");
                }
                case "type_text": case "enter_text": case "type": case "input_text": {
                    ai.evoxa.app.computeruse.ComputerUseProtocol.ActionCommand cmd =
                            new ai.evoxa.app.computeruse.ComputerUseProtocol.ActionCommand();
                    cmd.command = "enter_text";
                    cmd.args = a;
                    ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot snap =
                            ai.evoxa.app.EvoxaA11yService.isConnected()
                                    ? ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen() : null;
                    boolean ok = ai.evoxa.app.EvoxaA11yService.executeComputerUseAction(cmd, null, snap);
                    return toolJson(ok, ok ? "Text entered." : "Could not enter text (no focused field?).");
                }
                case "scroll": case "scroll_down": case "scroll_up": {
                    ai.evoxa.app.computeruse.ComputerUseProtocol.ActionCommand cmd =
                            new ai.evoxa.app.computeruse.ComputerUseProtocol.ActionCommand();
                    cmd.command = "scroll";
                    cmd.args = a;
                    if (cmd.args.optString("direction", "").isEmpty()) {
                        cmd.args.put("direction", name.contains("up") ? "up" : "down");
                    }
                    boolean ok = ai.evoxa.app.EvoxaA11yService.executeComputerUseAction(cmd, null, null);
                    return toolJson(ok, ok ? "Scrolled." : "Scroll failed.");
                }
                case "screenshot": case "see_screen": case "inspect_screen": case "screen_info":
                case "whats_on_screen": case "look_at_screen": {
                    if (ai.evoxa.app.EvoxaA11yService.isConnected()) {
                        ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot snap =
                                ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen();
                        return describeScreen(snap);
                    }
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "screenshot_capture", a);
                }
                case "flashlight": case "torch": case "set_torch": case "toggle_torch":
                    return nativeTorch(a);
                case "press_key": case "key": {
                    String key = firstNonEmpty(a, "key", "action", "name").toLowerCase(java.util.Locale.ROOT);
                    if (key.contains("home")) return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "nav_home", a);
                    if (key.contains("back")) return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "nav_back", a);
                    if (key.contains("recent") || key.contains("overview")) return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, "nav_recents", a);
                    return toolJson(false, "Unsupported key: " + key);
                }
                default:
                    return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(appCtx, name, a);
            }
        } catch (Throwable t) {
            return toolJson(false, "Tool failed: " + t.getMessage());
        }
    }

    private String firstNonEmpty(JSONObject a, String... keys) {
        for (String k : keys) {
            String v = a.optString(k, "");
            if (!v.trim().isEmpty()) return v.trim();
        }
        return "";
    }

    private String toolJson(boolean ok, String message) {
        try {
            return new JSONObject().put("ok", ok).put("message", message).toString();
        } catch (Throwable t) {
            return "{\"ok\":false}";
        }
    }

    private boolean isTabWord(String q) {
        String t = q == null ? "" : q.trim().toLowerCase(java.util.Locale.ROOT);
        if (t.endsWith(" tab")) t = t.substring(0, t.length() - 4).trim();
        return t.equals("chats") || t.equals("chat") || t.equals("updates") || t.equals("calls")
                || t.equals("call") || t.equals("communities") || t.equals("status") || t.equals("you");
    }

    /** Post-tap verification on a FRESH snapshot: wrong-focus and unselected-tab taps fail. */
    private boolean tapOutcomeOk(String query,
                                 ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot before,
                                 ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot after) {
        if (after == null) return false;
        String q = query == null ? "" : query.toLowerCase(java.util.Locale.ROOT);
        boolean searchRelated = q.contains("search") || q.contains("type") || q.contains("field") || q.contains("input");
        if (!searchRelated) {
            ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.UiNodeSnapshot fn = null;
            if (after.focusedElementRef != null && after.focusedElementRef.startsWith("#")) {
                try {
                    fn = after.findByElementId(Integer.parseInt(after.focusedElementRef.substring(1)));
                } catch (Exception ignored) { }
            }
            if (fn != null && fn.editable) {
                String identity = ((fn.labelOrDesc() == null ? "" : fn.labelOrDesc()) + " "
                        + (fn.hint == null ? "" : fn.hint) + " " + fn.shortId() + " "
                        + (fn.role == null ? "" : fn.role)).toLowerCase(java.util.Locale.ROOT);
                if (identity.contains("search")) return false;
            } else if (fn == null && after.focusedFieldText != null
                    && after.focusedFieldText.toLowerCase(java.util.Locale.ROOT).contains("search")) {
                return false;
            }
        }
        String tq = q.replaceAll("[^a-z ]", " ").trim();
        if (isTabWord(tq)) {
            boolean anyTab = false;
            for (ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.UiNodeSnapshot n : after.elements) {
                String lbl = n.labelOrDesc() == null ? "" : n.labelOrDesc().trim().toLowerCase(java.util.Locale.ROOT);
                if (lbl.equals(tq)) {
                    anyTab = true;
                    if (n.selected) return true;
                }
            }
            if (anyTab) return false;
        }
        if (before == null) return true;
        boolean changed = (after.screenHash == null || before.screenHash == null
                || !after.screenHash.equals(before.screenHash))
                || (after.foregroundPackage != null && !after.foregroundPackage.equals(before.foregroundPackage));
        return changed;
    }

    private String describeScreen(ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        try {
            if (snap == null) return toolJson(false, "Could not inspect the screen.");
            JSONArray els = new JSONArray();
            StringBuilder summary = new StringBuilder();
            int count = 0;
            for (ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.UiNodeSnapshot n : snap.elements) {
                String text = n.text == null ? "" : n.text.trim();
                String desc = n.contentDesc == null ? "" : n.contentDesc.trim();
                String shown = !text.isEmpty() ? text : desc;
                if (shown.isEmpty() || count >= 40) continue;
                JSONObject el = new JSONObject()
                        .put("text", text).put("desc", desc)
                        .put("id", n.shortId())
                        .put("cls", n.className == null ? "" : n.className)
                        .put("ref", "#" + n.elementId)
                        .put("centerX", n.normCenterX).put("centerY", n.normCenterY)
                        .put("clickable", n.clickable).put("editable", n.editable)
                        .put("selected", n.selected).put("focused", n.focused);
                els.put(el);
                if (summary.length() > 0) summary.append("; ");
                summary.append(shown);
                count++;
            }
            return new JSONObject()
                    .put("ok", true)
                    .put("package", snap.foregroundPackage)
                    .put("title", snap.windowTitle)
                    .put("elements", els)
                    .put("description", summary.toString())
                    .toString();
        } catch (Throwable t) {
            return toolJson(false, "Screen inspect failed: " + t.getMessage());
        }
    }

    private String nativeTorch(JSONObject a) {
        try {
            android.hardware.camera2.CameraManager cm =
                    (android.hardware.camera2.CameraManager) appCtx.getSystemService(Context.CAMERA_SERVICE);
            if (cm == null) return toolJson(false, "No camera service.");
            boolean on = a.optBoolean("on", a.optBoolean("state", true));
            for (String id : cm.getCameraIdList()) {
                android.hardware.camera2.CameraCharacteristics cc = cm.getCameraCharacteristics(id);
                Boolean flash = cc.get(android.hardware.camera2.CameraCharacteristics.FLASH_INFO_AVAILABLE);
                if (flash != null && flash) {
                    cm.setTorchMode(id, on);
                    return toolJson(true, on ? "Flashlight on." : "Flashlight off.");
                }
            }
            return toolJson(false, "No flashlight on this device.");
        } catch (Throwable t) {
            return toolJson(false, "Flashlight failed: " + t.getMessage());
        }
    }

    private void emitLiveTranscript(long sid, long tid, String text, boolean isFinal) {
        try {
            emitEvent("liveTranscript", new JSONObject()
                    .put("sessionId", sid)
                    .put("turnId", tid)
                    .put("text", text)
                    .put("final", isFinal)
                    .put("partial", turnManager.getCurrentPartial())
                    .put("finalized", turnManager.getFinalizedTranscript())
                    .put("activeTransport", activeTransport != null ? activeTransport.id() : "idle")
                    .put("activeEngine", computeActiveEngine(setupAckReceived && liveClient.isConnectedAndReady()))
                    .put("fallbackActive", fallbackActive)
                    .put("voiceMode", voiceMode.id()));
        } catch (Exception ignored) { }
    }

    private void emitVoiceError(long sid, VoiceErrorCategory cat, String message,
                                boolean retryable, boolean autoFallback) {
        try {
            boolean effectiveRetry = retryable && !cat.isPermanentConfigurationFailure();
            String detail = message != null && !message.trim().isEmpty() ? message : cat.description();
            JSONArray opts = new JSONArray();
            if (voiceMode != VoiceMode.ECO) opts.put("eco");
            if (voiceMode != VoiceMode.OFFLINE) opts.put("offline");
            JSONObject o = new JSONObject();
            o.put("sessionId", sid);
            o.put("code", cat.id());
            o.put("category", cat.id());
            o.put("title", cat.title());
            o.put("message", detail);
            o.put("suggestion", cat.suggestion());
            o.put("retryable", effectiveRetry);
            o.put("terminal", cat.isPermanentConfigurationFailure());
            o.put("voiceMode", voiceMode.id());
            o.put("liveModel", liveRuntimeModelId.isEmpty() ? liveModelId : liveRuntimeModelId);
            o.put("liveModelConfigured", liveModelId);
            o.put("liveRuntimeModelId", liveRuntimeModelId);
            o.put("apiVersion", liveApiVersion);
            o.put("transport", liveTransport);
            o.put("connectionMethod", liveConnectionMethod);
            o.put("autoFallback", autoFallback);
            o.put("fallbackEngine", autoFallback ? computeActiveEngineLabel(
                    activeTransport == RecognitionOrLiveAudioRouter.AudioTransport.ON_DEVICE_OFFLINE_STT
                            ? "offline_fallback" : "eco_fallback") : "");
            o.put("activeEngine", computeActiveEngine(setupAckReceived && liveClient.isConnectedAndReady()));
            o.put("activeEngineLabel", computeActiveEngineLabel(
                    computeActiveEngine(setupAckReceived && liveClient.isConnectedAndReady())));
            o.put("fallbackOptions", opts);
            o.put("statusReason", lastStatusReason);
            emitEvent("voiceError", o);
        } catch (Exception ignored) { }
    }

    private void emitEvent(String eventName, JSONObject payload) {
        if (payload == null) return;
        for (EventSink sink : eventSinks) {
            try { sink.onSessionEvent(eventName, payload); } catch (Throwable ignored) { }
        }
    }

    private String buildLiveSystemInstruction() {
        StringBuilder sb = new StringBuilder();
        if (systemInstruction != null && !systemInstruction.trim().isEmpty()) {
            sb.append(systemInstruction.trim()).append("\n\n");
        }
        sb.append("You are EVOXA, a helpful, concise voice assistant on Android. ");
        sb.append("Preserve the user's spoken language (English, Hindi, Hinglish, or Indian regional languages) cleanly without auto-translating Hinglish into formal English unless asked. ");
        if (preferredLang != null && !"auto".equalsIgnoreCase(preferredLang)) {
            sb.append("User preferred recognition/conversation locale: ").append(preferredLang).append(". ");
        }
        sb.append("Wait for complete thoughts and never claim a device action succeeded unless tool output confirms it.");
        sb.append(" You CAN control this Android device with your tools: open apps and URLs, go home, go back, open recents, tap elements by their visible text, type text, scroll, and inspect the screen. ");
        sb.append("When the user asks you to go home, go back, open recents, open an app or website, tap something, type something, scroll, or look at the screen, CALL the matching tool immediately and quietly first, then briefly confirm from its result. ");
        sb.append("Never say you cannot press buttons, cannot move around the device, or cannot control the screen - you can, through tools. ");
        sb.append("Verbs like choose, select, pick, or tap all mean tap that element: for 'choose the first profile' call tap_text for the first profile tile. ");
        sb.append("For ordinal requests like 'first profile' or 'second result', first look at the screen (see_screen) and tap by the exact visible label of the item in that position - profiles are labeled with their name, not the word 'profile'. ");
        sb.append("For sending messages, calling, or deleting things, still call the tool; the app will ask the user to confirm on screen.");
        sb.append(" Call tools silently without narrating before the tool result; speak only the final confirmation after the result. ");
        sb.append("Action Verification Rule: You MUST wait for the tool response before replying. NEVER say you tapped, opened, selected, or closed something unless the tool result reports success (ok/success true) with the screen verified as changed. If it failed, say the action failed and briefly state the reason - never pretend it worked. ");
        sb.append("When describing the screen from tool output, use the exact labels, descriptions and resource ids returned. For icon-only elements with no text or description, say an unlabeled icon is there (and where), instead of guessing it is search, cast, or another icon.");
        return sb.toString();
    }

    private boolean isNetworkOnline() {
        try {
            ConnectivityManager cm = (ConnectivityManager) appCtx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return true;
            Network nw = cm.getActiveNetwork();
            if (nw == null) return false;
            NetworkCapabilities nc = cm.getNetworkCapabilities(nw);
            return nc != null && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
        } catch (Throwable ignored) {
            return true;
        }
    }

    private void cancelTimers() {
        if (pendingFinalizeCheck != null) {
            mainHandler.removeCallbacks(pendingFinalizeCheck);
            pendingFinalizeCheck = null;
        }
        if (pendingLiveReconnect != null) {
            mainHandler.removeCallbacks(pendingLiveReconnect);
            pendingLiveReconnect = null;
        }
    }

    private static String resolveSafeSpeechLocale(String preferred) {
        if (preferred == null || preferred.trim().isEmpty() || "auto".equalsIgnoreCase(preferred)) {
            return "en-IN";
        }
        return "hinglish".equalsIgnoreCase(preferred.trim()) ? "hi-IN" : preferred.trim();
    }

    private static JSONObject buildSimplePayload(long sid, String msg) {
        try {
            return new JSONObject().put("sessionId", sid).put("message", msg);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }
}
