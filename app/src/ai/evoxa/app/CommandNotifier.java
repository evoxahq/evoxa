package ai.evoxa.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.drawable.Icon;
import android.os.Build;

/**
 * The only Android-legal way to type a command from outside the app while it is
 * closed: a persistent notification with an inline reply field. The reply is
 * delivered straight into MainActivity and run through the normal command
 * pipeline, so it supports every skill voice supports.
 */
public final class CommandNotifier {

    public static final String EXTRA_COMMAND = "evoxa_command";
    public static final String EXTRA_MIC = "evoxa_start_voice";
    public static final String REPLY_KEY = "evoxa_command_reply";

    private static final String PREFS = "evoxa_command_bar";
    private static final String K_ON = "on";
    private static final int ID = 0x45564f58;

    private CommandNotifier() { }

    public static boolean enabled(Context ctx) {
        return prefs(ctx).getBoolean(K_ON, true);
    }

    public static void setEnabled(Context ctx, boolean on) {
        prefs(ctx).edit().putBoolean(K_ON, on).apply();
        if (on) ensure(ctx); else hide(ctx);
    }

    public static void ensureIfEnabled(Context ctx) {
        if (enabled(ctx)) ensure(ctx);
    }

    public static void ensure(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel("evoxa_cmd",
                        "Type commands", NotificationManager.IMPORTANCE_LOW);
                ch.setDescription("Type a command for Evoxa from anywhere");
                ch.setShowBadge(false);
                ch.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                nm.createNotificationChannel(ch);
            }

            Intent open = new Intent(ctx, MainActivity.class);
            open.setAction(Intent.ACTION_MAIN);
            open.addCategory(Intent.CATEGORY_LAUNCHER);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent openPi = PendingIntent.getActivity(ctx, 51, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            Intent mic = new Intent(ctx, MainActivity.class);
            mic.setAction(Intent.ACTION_MAIN);
            mic.addCategory(Intent.CATEGORY_LAUNCHER);
            mic.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            mic.putExtra(EXTRA_MIC, true);
            PendingIntent micPi = PendingIntent.getActivity(ctx, 52, mic,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            RemoteInput reply = new RemoteInput.Builder(REPLY_KEY)
                    .setLabel("Type a command for Evoxa…")
                    .build();
            Intent replyIntent = new Intent(ctx, MainActivity.class);
            replyIntent.setAction(Intent.ACTION_MAIN);
            replyIntent.addCategory(Intent.CATEGORY_LAUNCHER);
            replyIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP
                    | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent replyPi = PendingIntent.getActivity(ctx, 53, replyIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);

            Notification.Action typeAction = new Notification.Action.Builder(
                    Icon.createWithResource(ctx, R.drawable.ic_notification),
                    "Type a command", replyPi)
                    .addRemoteInput(reply)
                    .build();
            Notification.Action micAction = new Notification.Action.Builder(
                    Icon.createWithResource(ctx, R.drawable.ic_notification),
                    "Talk", micPi)
                    .build();

            Notification.Builder b = new Notification.Builder(ctx, "evoxa_cmd")
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle("Evoxa is ready")
                    .setContentText("Type a command, or tap Talk")
                    .setStyle(new Notification.BigTextStyle().bigText(
                            "Type a command from anywhere without opening the app. Tap Talk to use voice."))
                    .setContentIntent(openPi)
                    .setCategory(Notification.CATEGORY_SERVICE)
                    .setVisibility(Notification.VISIBILITY_PRIVATE)
                    .setOngoing(true)
                    .setOnlyAlertOnce(true)
                    .setShowWhen(false)
                    .addAction(typeAction)
                    .addAction(micAction);
            if (Build.VERSION.SDK_INT >= 31) {
                b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
            }
            nm.notify(ID, b.build());
        } catch (Exception ignored) { }
    }

    public static void hide(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(ID);
        } catch (Exception ignored) { }
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
