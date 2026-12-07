package ai.evoxa.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;

/**
 * Test hooks for Tester. Debug builds only: a release build ignores every
 * broadcast, so this cannot be used to tamper with a shipped app.
 *
 * Usage (debug build):
 *   adb shell am broadcast -a ai.evoxa.app.DIAG --es state corrupt
 *   adb shell am broadcast -a ai.evoxa.app.DIAG --es state missing
 *   adb shell am broadcast -a ai.evoxa.app.DIAG --es state clear
 *   adb shell am broadcast -a ai.evoxa.app.DIAG --ei ramMb 2048
 *   adb shell am broadcast -a ai.evoxa.app.DIAG --ez cloudOffline true
 *
 * Forcing a model state prevents a 1.12 GB download per scenario.
 */
public final class DiagReceiver extends BroadcastReceiver {

    public static final String ACTION = "ai.evoxa.app.DIAG";
    public static final String ACTION_CHANGED = "ai.evoxa.app.DIAG.CHANGED";

    public static final String PREFS = "evoxa_diag";
    public static final String K_RAM_MB = "ram_mb";
    public static final String K_CLOUD_OFFLINE = "cloud_offline";

    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (!isDebuggable(ctx)) return;
        if (intent == null || !ACTION.equals(intent.getAction())) return;

        Context app = ctx.getApplicationContext();
        ModelStore store = new ModelStore(app);

        if (intent.hasExtra("state")) {
            String state = intent.getStringExtra("state");
            String clean = (state == null || "clear".equalsIgnoreCase(state)) ? null : state;
            store.setDiagState(clean);
        }

        SharedPreferences prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor e = prefs.edit();
        if (intent.hasExtra("ramMb")) e.putInt(K_RAM_MB, intent.getIntExtra("ramMb", 0));
        if (intent.hasExtra("cloudOffline")) {
            e.putBoolean(K_CLOUD_OFFLINE, intent.getBooleanExtra("cloudOffline", false));
        }
        if (intent.getBooleanExtra("clearAll", false)) {
            store.setDiagState(null);
            e.clear();
        }
        e.apply();

        Intent changed = new Intent(ACTION_CHANGED);
        changed.setPackage(app.getPackageName());
        app.sendBroadcast(changed);
    }

    public static boolean isDebuggable(Context ctx) {
        return (ctx.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    public static int forcedRamMb(Context ctx) {
        return ctx.getApplicationContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getInt(K_RAM_MB, 0);
    }

    public static boolean cloudForcedOffline(Context ctx) {
        return ctx.getApplicationContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean(K_CLOUD_OFFLINE, false);
    }
}
