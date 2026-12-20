package ai.evoxa.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import ai.evoxa.app.hearing.EvoxaHearingEngine;
import ai.evoxa.app.voice.VoiceFloatingControls;

/**
 * Foreground service for EVOXA 9.0:
 * 1) Keeps Wake-Word listening ("Hey EVOXA") alive even when MainActivity is backgrounded or closed,
 *    and launches the standalone Assistant Overlay cleanly via EvoxaCore (without opening MainActivity).
 * 2) Provides an explicit Android 14+ foreground mediaProjection window while capturing a user-consented frame.
 */
public class EvoxaService extends Service {

    private static final String TAG = "EvoxaService";
    private static final String CHANNEL = "evoxa_wake";
    private static final int NOTIFICATION_ID = 0xE0A1;
    public static final String ACTION_FLOATING_START = "floating_start";
    public static final String ACTION_FLOATING_STOP = "floating_stop";
    public static final String ACTION_BG_VOICE_START = "voice_bg_start";
    public static final String ACTION_BG_VOICE_STOP = "voice_bg_stop";
    public static final String ACTION_BG_WAKE_START = "wake_bg_start";
    public static final String ACTION_BG_WAKE_STOP = "wake_bg_stop";
    public static final String ACTION_PROJECTION_START = "projection_start";
    public static final String ACTION_PROJECTION_STOP = "projection_stop";

    private static volatile Runnable sProjectionReady;
    private static volatile boolean sMainVisible = false;
    // Mirrors whether background wake-word listening is currently owned by this service.
    // MainActivity checks this before sending a disarm request so it never starts the
    // service with a stop action right before startForegroundService().
    private static volatile boolean sBgWakeArmed = false;
    // A Live voice session is preserved in the background under this service.
    private static volatile boolean sBgVoice = false;
    private static volatile boolean sFloatingPermanent = false;
    private static volatile Context sAppCtx = null;

    public static void setMainVisible(boolean visible) {
        sMainVisible = visible;
        if (sAppCtx == null) return;
        if (visible) {
            // Back in the app: floating background controls are no longer needed.
            VoiceFloatingControls.hide(sAppCtx);
        } else if (sBgVoice) {
            // Leaving the app with a preserved session: show the floating pill now.
            VoiceFloatingControls.show(sAppCtx);
        }
    }

    public static boolean isBackgroundVoiceActive() {
        return sBgVoice;
    }

    public static boolean isMainVisible() {
        return sMainVisible;
    }

    public static boolean isBackgroundWakeArmed() {
        return sBgWakeArmed;
    }

    public static void runWithProjectionService(Context ctx, Runnable onReady) {
        sProjectionReady = onReady;
        try {
            Intent i = new Intent(ctx, EvoxaService.class);
            i.setAction(ACTION_PROJECTION_START);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable t) {
            if (onReady != null) new Handler(Looper.getMainLooper()).post(onReady);
        }
    }

    public static void stopProjectionService(Context ctx) {
        sProjectionReady = null;
        try {
            Intent i = new Intent(ctx, EvoxaService.class);
            i.setAction(ACTION_PROJECTION_STOP);
            ctx.startService(i);
        } catch (Throwable ignored) { }
    }

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean continuous = false;
    private boolean wakeNotification = false;
    private boolean projectionActive = false;

    @Override
    public void onCreate() {
        super.onCreate();
        sAppCtx = getApplicationContext();
        sFloatingPermanent = VoiceFloatingControls.isPermanentEnabled(this);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Evoxa wake word",
                    NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Keeps wake-word listening alive in the background");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if ("stop".equals(action)) {
            sBgWakeArmed = false;
            sBgVoice = false;
            sFloatingPermanent = false;
            try {
                getSharedPreferences(VoiceFloatingControls.PREFS, MODE_PRIVATE)
                        .edit().putBoolean(VoiceFloatingControls.KEY_ENABLED, false).apply();
            } catch (Exception ignored) { }
            VoiceFloatingControls.hide(this);
            wakeNotification = false;
            projectionActive = false;
            stopBgRecognizer();
            try {
                EvoxaCore.get(this).updatePrefs(new org.json.JSONObject().put("wakeEnabled", false));
            } catch (Exception ignored) { }
            try {
                Intent stop = new Intent(MainActivity.ACTION_STOP);
                stop.setPackage(getPackageName());
                sendBroadcast(stop);
            } catch (Exception ignored) { }
            stopForeground(true);
            stopSelfResult(startId);
            return START_NOT_STICKY;
        }
        if (ACTION_FLOATING_START.equals(action)) {
            sFloatingPermanent = true;
            updateForegroundNotification();
            VoiceFloatingControls.show(this);
            VoiceFloatingControls.scheduleWatchdog(this, 60_000L);
            return START_STICKY;
        }
        if (ACTION_FLOATING_STOP.equals(action)) {
            sFloatingPermanent = false;
            VoiceFloatingControls.hide(this);
            if (!wakeNotification && !sBgWakeArmed && !sBgVoice && !projectionActive) {
                stopForeground(true);
                stopSelfResult(startId);
                return START_NOT_STICKY;
            }
            updateForegroundNotification();
            return START_STICKY;
        }
        if (ACTION_BG_VOICE_START.equals(action)) {
            sBgVoice = true;
            updateForegroundNotification();
            VoiceFloatingControls.show(this);
            return START_STICKY;
        }
        if (ACTION_BG_VOICE_STOP.equals(action)) {
            sBgVoice = false;
            if (!sFloatingPermanent) VoiceFloatingControls.hide(this);
            if (!wakeNotification && !sBgWakeArmed && !sFloatingPermanent && !projectionActive) {
                stopForeground(true);
                stopSelfResult(startId);
                return START_NOT_STICKY;
            }
            updateForegroundNotification();
            return START_STICKY;
        }
        if (ACTION_PROJECTION_START.equals(action)) {
            projectionActive = true;
            updateForegroundNotification();
            Runnable cb = sProjectionReady;
            sProjectionReady = null;
            if (cb != null) handler.post(cb);
            return START_NOT_STICKY;
        }
        if (ACTION_PROJECTION_STOP.equals(action)) {
            projectionActive = false;
            if (wakeNotification || sBgWakeArmed || sBgVoice || sFloatingPermanent) {
                updateForegroundNotification();
                return START_STICKY;
            }
            stopForeground(true);
            stopSelfResult(startId);
            return START_NOT_STICKY;
        }
        if (ACTION_BG_WAKE_STOP.equals(action)) {
            sBgWakeArmed = false;
            stopBgRecognizer();
            if (!wakeNotification && !sBgVoice && !sFloatingPermanent && !projectionActive) {
                stopForeground(true);
                stopSelfResult(startId);
                return START_NOT_STICKY;
            }
            updateForegroundNotification();
            return START_STICKY;
        }
        if (ACTION_BG_WAKE_START.equals(action)) {
            sBgWakeArmed = true;
            wakeNotification = true;
            updateForegroundNotification();
            scheduleBgWakeStart(150);
            return START_STICKY;
        }
        if (intent != null) {
            continuous = intent.getBooleanExtra("continuous", false);
            wakeNotification = true;
            if (intent.getBooleanExtra("backgroundWake", false)) {
                sBgWakeArmed = true;
            }
        } else {
            wakeNotification = EvoxaCore.get(this).isWakeEnabled();
            sBgWakeArmed = wakeNotification && !sMainVisible;
        }
        if (VoiceFloatingControls.isPermanentEnabled(this)) {
            // Restarted (or generically started) with permanent pill on: restore it.
            sFloatingPermanent = true;
            VoiceFloatingControls.show(this);
            updateForegroundNotification();
            return START_STICKY;
        }
        updateForegroundNotification();
        if (sBgWakeArmed && !sMainVisible) {
            scheduleBgWakeStart(250);
        }
        return wakeNotification ? START_STICKY : START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        // User cleared us from Recents: keep the permanent pill alive by
        // scheduling a watchdog alarm that restarts this service in seconds.
        if (VoiceFloatingControls.isPermanentEnabled(this)) {
            // Re-assert the FGS + pill while this process is still alive.
            try {
                Intent restart = new Intent(this, EvoxaService.class);
                restart.setAction(ACTION_FLOATING_START);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(restart);
                else startService(restart);
            } catch (Throwable ignored) { }
            VoiceFloatingControls.show(this);
            VoiceFloatingControls.scheduleWatchdog(this, 3000L);
            VoiceFloatingControls.scheduleWatchdog(this, 20_000L, 0xF11A);
            VoiceFloatingControls.scheduleWatchdog(this, 90_000L, 0xF12A);
        }
    }

    private void updateForegroundNotification() {
        Intent open = new Intent(this, AssistTriggerActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        open.putExtra("source", "notification");
        open.putExtra("autoListen", true);
        PendingIntent pi = PendingIntent.getActivity(this, 7, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent stopIntent = new Intent(this, EvoxaService.class);
        stopIntent.setAction("stop");
        PendingIntent stopPi = PendingIntent.getService(this, 8, stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL)
                : new Notification.Builder(this);
        String phrase = EvoxaCore.get(this).getWakePhrase();
        String title = sFloatingPermanent && !sBgVoice && !projectionActive
                ? "Evoxa floating controls"
                : (sBgVoice
                ? "Evoxa voice session active"
                : (projectionActive && !wakeNotification
                ? "Evoxa screen capture"
                : (continuous ? "Evoxa is listening" : "Evoxa Assistant ready")));
        String text = sFloatingPermanent && !sBgVoice && !projectionActive
                ? "Always-on-top voice controls · tap to open"
                : (sBgVoice
                ? "Listening in background · tap to open"
                : (projectionActive && !wakeNotification
                ? "Capturing screen with your permission"
                : (continuous ? "Hands-free session · tap Stop to end" : "Say \"" + phrase + "\" or tap to ask")));
        b.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(pi)
                .setOngoing(true)
                .setShowWhen(false);
        try {
            Notification.Action stopAction = new Notification.Action.Builder(
                    Icon.createWithResource(this, R.drawable.ic_notification),
                    "Stop", stopPi).build();
            b.addAction(stopAction);
        } catch (Exception ignored) { }
        try {
            Notification notification = b.build();
            if (Build.VERSION.SDK_INT >= 29) {
                int types = 0;
                boolean micGranted = checkSelfPermission(Manifest.permission.RECORD_AUDIO)
                        == PackageManager.PERMISSION_GRANTED;
                if ((wakeNotification || sBgVoice || sBgWakeArmed) && micGranted) {
                    types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                if (projectionActive) {
                    types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION;
                }
                if (types == 0 && sFloatingPermanent && Build.VERSION.SDK_INT >= 34) {
                    types = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
                } else if (types == 0) {
                    types = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
                startForeground(NOTIFICATION_ID, notification, types);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Throwable t) {
            Log.w(TAG, "startForeground failed", t);
        }
    }

    private void scheduleBgWakeStart(long delayMs) {
        handler.removeCallbacks(bgWakeStarter);
        handler.postDelayed(bgWakeStarter, delayMs);
    }

    private final Runnable bgWakeStarter = new Runnable() {
        @Override public void run() {
            startBgRecognizer();
        }
    };

    private void startBgRecognizer() {
        if (!sBgWakeArmed || sMainVisible) return;
        EvoxaCore core = EvoxaCore.get(this);
        if (core.getActiveSession() != null) {
            scheduleBgWakeStart(1500);
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return;
        stopBgRecognizer();
        core.hearing().startSession("wake_word", true, false, new EvoxaHearingEngine.Sink() {
            @Override public void onState(EvoxaHearingEngine.State st, String ui, long sid, android.os.Bundle meta) { }
            @Override public void onPartial(String text, long sid, String dl) { }
            @Override public void onFinal(org.json.JSONObject res) { }
            @Override public void onAudioLevel(float lvl, double db, String vad) { }
            @Override public void onQualityWarning(String c, String m) { }
            @Override public void onError(int code, String r, String ui, long sid) { }
            @Override public void onBargeIn(String ui) { }
            @Override public void onWakeHeard(String fullText, String command) {
                stopBgRecognizer();
                core.invokeAssistantOverlay("wake_word", command, command == null || command.isEmpty());
                if (sBgWakeArmed && !sMainVisible) scheduleBgWakeStart(4500);
            }
        });
    }

    private void stopBgRecognizer() {
        handler.removeCallbacks(bgWakeStarter);
        if (!sMainVisible) {
            EvoxaCore.get(this).hearing().stopSession(false);
        }
    }

    @Override
    public void onDestroy() {
        sBgWakeArmed = false;
        sBgVoice = false;
        VoiceFloatingControls.hide(this);
        wakeNotification = false;
        projectionActive = false;
        stopBgRecognizer();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
