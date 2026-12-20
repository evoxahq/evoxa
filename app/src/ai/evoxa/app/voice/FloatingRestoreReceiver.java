package ai.evoxa.app.voice;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;

import ai.evoxa.app.EvoxaService;

/**
 * Watchdog receiver for the permanent floating pill. AlarmManager survives
 * process death (including clearing the app from Recents), so when the
 * alarm fires we restart the foreground service, which re-shows the pill,
 * and re-arm the next watchdog tick.
 */
public final class FloatingRestoreReceiver extends BroadcastReceiver {

    private static final String TAG = "FloatingRestore";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (ctx == null || !VoiceFloatingControls.isPermanentEnabled(ctx)) return;
        boolean started = false;
        try {
            Intent i = new Intent(ctx, EvoxaService.class);
            i.setAction(EvoxaService.ACTION_FLOATING_START);
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
            started = true;
        } catch (Throwable t) {
            Log.w(TAG, "restore startForegroundService failed, trying startService", t);
            try {
                Intent i = new Intent(ctx, EvoxaService.class);
                i.setAction(EvoxaService.ACTION_FLOATING_START);
                ctx.startService(i);
                started = true;
            } catch (Throwable ignored) { }
        }
        // Even if the FGS start was blocked, this process is alive right now:
        // show the pill directly so it is at least visible, then retry fast
        // until the service really is back (exact-alarm exemption permitting).
        try { VoiceFloatingControls.show(ctx); } catch (Throwable ignored) { }
        VoiceFloatingControls.noteState(started ? "watchdog-restored" : "watchdog-retry");
        VoiceFloatingControls.scheduleWatchdog(ctx, started ? 60_000L : 5_000L);
    }
}
