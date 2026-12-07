package ai.evoxa.app;

import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Fires at the time the user scheduled a WhatsApp message.
 *
 * Android 10+ blocks a plain BroadcastReceiver from starting an activity in the
 * background. With Accessibility enabled Evoxa has a background-launch
 * exemption, so the chat can open and the accessibility service can tap Send.
 * Otherwise (or while the phone is locked) this posts a high-priority
 * notification whose tap opens the prefilled chat directly.
 */
public class WhatsAppSendReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (action != null && !WhatsAppKit.ACTION_WA_SEND.equals(action)) return;

        String id = intent.getStringExtra("id");
        String number = intent.getStringExtra("number");
        String name = intent.getStringExtra("name");
        String message = intent.getStringExtra("message");
        boolean autoSend = intent.getBooleanExtra("autoSend", true);
        if (message == null) message = "";

        // Remove the schedule before doing anything; it must fire at most once.
        if (id != null) WhatsAppKit.cancelSchedule(context, id);

        boolean a11y = autoSend && WhatsAppKit.isAccessibilityEnabled(context);
        boolean locked = false;
        try {
            KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            locked = km != null && km.isKeyguardLocked();
        } catch (Exception ignored) { }

        boolean opened = false;
        String status = "queued";
        if (a11y && !locked) {
            String res = WhatsAppKit.send(context, number, name, message, true,
                    id == null ? "scheduled" : id);
            opened = res != null && res.contains("\"ok\":true");
            status = opened ? "opened" : "failed";
        } else if (a11y) {
            // Keep the auto-send record alive long enough for the user to tap
            // the notification after unlocking.
            WhatsAppKit.armPending(context, id, number, name, message, 10 * 60 * 1000L);
        }

        WhatsAppKit.notifyScheduled(context, id, number, name, message, opened);
        WhatsAppKit.result(context, id, status, name);
    }
}
