package ai.evoxa.app;

import android.Manifest;
import android.app.Activity;
import android.app.role.RoleManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.service.voice.VoiceInteractionService;

import org.json.JSONObject;

import ai.evoxa.app.hearing.EvoxaHearingEngine;
import ai.evoxa.app.voice.EvoxaVoiceSessionManager;
import ai.evoxa.app.voice.ResponseAudioController;

/**
 * Shared application-context singleton for EVOXA 9.0.
 * Allows both MainActivity AND background VoiceInteractionSession / AssistTriggerActivity
 * to share one loaded LlamaCppEngine, ModelStore, ModelDownloader, assistant preferences,
 * and role diagnostics without duplicating local models in RAM or launching MainActivity.
 */
public final class EvoxaCore {

    public static final String PREFS_ASSISTANT = "evoxa_assistant_90";
    public static final String KEY_WAKE_ENABLED = "wake_enabled";
    public static final String KEY_WAKE_PHRASE = "wake_phrase";
    public static final String KEY_AUTO_SPEAK = "assistant_auto_speak";
    public static final String KEY_ALLOW_SCREEN = "assistant_allow_screen";
    public static final String KEY_ALLOW_CAMERA = "assistant_allow_camera";

    private static EvoxaCore sInstance;

    private final Context appCtx;
    private final ModelStore modelStore;
    private final LlmEngine llmEngine;
    private final EvoxaHearingEngine hearingEngine;
    private final EvoxaVoiceSessionManager voiceSessionManager;
    private ModelDownloader downloader;

    private volatile ModelDownloader.Listener activityDownloadListener;
    private volatile EvoxaVoiceInteractionService activeVoiceService;
    private volatile EvoxaVoiceInteractionSession activeSession;
    private volatile AssistTriggerActivity activeAssistActivity;

    private EvoxaCore(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.modelStore = new ModelStore(this.appCtx);
        this.llmEngine = EngineFactory.create(this.appCtx, this.modelStore);
        this.hearingEngine = new EvoxaHearingEngine(this.appCtx);
        this.voiceSessionManager = new EvoxaVoiceSessionManager(this.appCtx);
        ai.evoxa.app.voice.PillConversationJournal.install(this.appCtx, this.voiceSessionManager);
        // Exclusive mutual mic ownership fence across legacy HearingEngine & EVOXA 10.2 VoiceSessionManager
        this.hearingEngine.setPreemptOtherMicOwnerHook(() -> {
            if (voiceSessionManager.getActiveSessionId() > 0L) {
                voiceSessionManager.endSession("preempted_by_hearing_engine");
            }
        });
        this.voiceSessionManager.setPreemptLegacyHearingHook(() -> {
            hearingEngine.stopBargeMonitor();
            hearingEngine.stopSession(true);
        });
    }

    public static synchronized EvoxaCore get(Context ctx) {
        if (sInstance == null) {
            sInstance = new EvoxaCore(ctx);
        }
        return sInstance;
    }

    public Context app() { return appCtx; }
    public ModelStore models() { return modelStore; }
    public LlmEngine llm() { return llmEngine; }
    public EvoxaHearingEngine hearing() { return hearingEngine; }
    public EvoxaVoiceSessionManager voiceSession() { return voiceSessionManager; }
    public ResponseAudioController audio() { return voiceSessionManager.responseAudio(); }

    public synchronized ModelDownloader downloader(ModelDownloader.Listener listener) {
        if (listener != null) this.activityDownloadListener = listener;
        if (downloader == null) {
            downloader = new ModelDownloader(appCtx, modelStore, new ModelDownloader.Listener() {
                @Override public void onProgress(String modelId, long bytes, long total, int percent, long speedBps) {
                    ModelDownloader.Listener l = activityDownloadListener;
                    if (l != null) l.onProgress(modelId, bytes, total, percent, speedBps);
                }
                @Override public void onState(String modelId, String state) {
                    ModelDownloader.Listener l = activityDownloadListener;
                    if (l != null) l.onState(modelId, state);
                }
                @Override public void onError(String modelId, String code, String message) {
                    ModelDownloader.Listener l = activityDownloadListener;
                    if (l != null) l.onError(modelId, code, message);
                }
            });
            downloader.setVerifierEngine(llmEngine);
        }
        return downloader;
    }

    public SharedPreferences prefs() {
        return appCtx.getSharedPreferences(PREFS_ASSISTANT, Context.MODE_PRIVATE);
    }

    public boolean isWakeEnabled() {
        return prefs().getBoolean(KEY_WAKE_ENABLED, false);
    }

    public String getWakePhrase() {
        return prefs().getString(KEY_WAKE_PHRASE, "Hey EVOXA");
    }

    public boolean isAutoSpeak() {
        return prefs().getBoolean(KEY_AUTO_SPEAK, true);
    }

    public boolean isAllowScreenContext() {
        return prefs().getBoolean(KEY_ALLOW_SCREEN, true);
    }

    public boolean isAllowCamera() {
        return prefs().getBoolean(KEY_ALLOW_CAMERA, true);
    }

    public void updatePrefs(JSONObject o) {
        if (o == null) return;
        SharedPreferences.Editor ed = prefs().edit();
        if (o.has("wakeEnabled")) ed.putBoolean(KEY_WAKE_ENABLED, o.optBoolean("wakeEnabled"));
        if (o.has("wakePhrase")) ed.putString(KEY_WAKE_PHRASE, o.optString("wakePhrase", "Hey EVOXA"));
        if (o.has("autoSpeak")) ed.putBoolean(KEY_AUTO_SPEAK, o.optBoolean("autoSpeak", true));
        if (o.has("allowScreen")) ed.putBoolean(KEY_ALLOW_SCREEN, o.optBoolean("allowScreen", true));
        if (o.has("allowCamera")) ed.putBoolean(KEY_ALLOW_CAMERA, o.optBoolean("allowCamera", true));
        ed.apply();
        hearingEngine.configure(o);
    }

    public void setVoiceService(EvoxaVoiceInteractionService svc) {
        this.activeVoiceService = svc;
    }

    public void setActiveSession(EvoxaVoiceInteractionSession sess) {
        this.activeSession = sess;
    }

    public void setActiveAssistActivity(AssistTriggerActivity act) {
        this.activeAssistActivity = act;
    }

    public EvoxaVoiceInteractionService getVoiceService() { return activeVoiceService; }
    public EvoxaVoiceInteractionSession getActiveSession() { return activeSession; }

    public boolean isDefaultAssistant() {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                RoleManager rm = (RoleManager) appCtx.getSystemService(Context.ROLE_SERVICE);
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT) && rm.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
                    return true;
                }
            }
        } catch (Throwable ignored) { }
        try {
            ComponentName cn = new ComponentName(appCtx, EvoxaVoiceInteractionService.class);
            if (VoiceInteractionService.isActiveService(appCtx, cn)) return true;
        } catch (Throwable ignored) { }
        try {
            String assist = Settings.Secure.getString(appCtx.getContentResolver(), "assistant");
            if (assist != null && assist.contains(appCtx.getPackageName())) return true;
        } catch (Throwable ignored) { }
        return false;
    }

    public String currentDefaultAssistantName() {
        if (isDefaultAssistant()) return "EVOXA";
        try {
            String assist = Settings.Secure.getString(appCtx.getContentResolver(), "assistant");
            if (assist != null && !assist.trim().isEmpty()) {
                int slash = assist.indexOf('/');
                String pkg = slash > 0 ? assist.substring(0, slash) : assist;
                PackageManager pm = appCtx.getPackageManager();
                return String.valueOf(pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)));
            }
        } catch (Throwable ignored) { }
        return "System Default / Other";
    }

    public boolean isRoleAssistantAvailable() {
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                RoleManager rm = (RoleManager) appCtx.getSystemService(Context.ROLE_SERVICE);
                return rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT);
            } catch (Throwable ignored) { }
        }
        return false;
    }

    public boolean launchAssistantRolePicker(Activity host, int reqCode) {
        if (host == null) return false;
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                RoleManager rm = (RoleManager) host.getSystemService(Context.ROLE_SERVICE);
                if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) {
                    Intent i = rm.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT);
                    host.startActivityForResult(i, reqCode);
                    return true;
                }
            } catch (Throwable ignored) { }
        }
        return openSystemAssistantSettings(host);
    }

    public boolean openSystemAssistantSettings(Context ctx) {
        Context c = ctx != null ? ctx : appCtx;
        String[] actions = new String[] {
                Settings.ACTION_VOICE_INPUT_SETTINGS,
                "android.settings.ASSIST_SETTINGS",
                Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS
        };
        for (String act : actions) {
            try {
                Intent i = new Intent(act);
                if (!(c instanceof Activity)) i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i);
                return true;
            } catch (Throwable ignored) { }
        }
        return false;
    }

    /**
     * Launch the standalone Assistant UI in background (overlaying the current app, NEVER opening MainActivity).
     * Prefers VoiceInteractionService.showSession when EVOXA is the active VoiceInteractionService,
     * falling back cleanly to translucent AssistTriggerActivity for wake word / preview / shortcuts.
     */
    public void invokeAssistantOverlay(String source, String initialPrompt, boolean autoListen) {
        EvoxaVoiceInteractionService vis = activeVoiceService;
        if (vis != null && isDefaultAssistant()) {
            try {
                Bundle args = new Bundle();
                args.putString("source", source != null ? source : "trigger");
                if (initialPrompt != null && !initialPrompt.isEmpty()) args.putString("prompt", initialPrompt);
                args.putBoolean("autoListen", autoListen);
                vis.showSession(args, android.service.voice.VoiceInteractionSession.SHOW_WITH_ASSIST
                        | android.service.voice.VoiceInteractionSession.SHOW_WITH_SCREENSHOT);
                return;
            } catch (Throwable ignored) { }
        }
        try {
            Intent i = new Intent(appCtx, AssistTriggerActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            i.putExtra("source", source != null ? source : "trigger");
            if (initialPrompt != null) i.putExtra("prompt", initialPrompt);
            i.putExtra("autoListen", autoListen);
            appCtx.startActivity(i);
        } catch (Throwable ignored) { }
    }

    public JSONObject assistantStatusJson() {
        JSONObject o = new JSONObject();
        try {
            boolean isDef = isDefaultAssistant();
            boolean micOk = appCtx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
            boolean camOk = appCtx.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
            boolean batteryIgnored = false;
            try {
                PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
                if (pm != null && Build.VERSION.SDK_INT >= 23) {
                    batteryIgnored = pm.isIgnoringBatteryOptimizations(appCtx.getPackageName());
                }
            } catch (Throwable ignored) { }

            o.put("isDefaultAssistant", isDef);
            o.put("roleAvailable", isRoleAssistantAvailable());
            o.put("currentDefaultLabel", currentDefaultAssistantName());
            o.put("voiceInteractionServiceBound", activeVoiceService != null);
            o.put("sessionActive", activeSession != null || activeAssistActivity != null);
            o.put("micGranted", micOk);
            o.put("cameraGranted", camOk);
            o.put("screenContextSupported", Build.VERSION.SDK_INT >= 23);
            o.put("screenAssistReady", isDef && isAllowScreenContext());
            o.put("wakeEnabled", isWakeEnabled());
            o.put("wakePhrase", getWakePhrase());
            o.put("autoSpeak", isAutoSpeak());
            o.put("allowScreen", isAllowScreenContext());
            o.put("allowCamera", isAllowCamera());
            o.put("batteryOptimizationIgnored", batteryIgnored);
            o.put("hotwordLimitationNote", "On Android, third-party assistants cannot use hardware DSP always-on hotword unless OEM-privileged; EVOXA uses an explicit Foreground Service when Wake Word is armed.");
        } catch (Exception ignored) { }
        return o;
    }
}
