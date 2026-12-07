package ai.evoxa.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import org.json.JSONObject;

/**
 * Fires at the time the user scheduled a WhatsApp message.
 *
 * Android 10+ blocks a plain BroadcastReceiver from starting an activity in the
 * background, so delivery goes through a high-priority notification whose
 * PendingIntent is launched by the system (the allowed path). While the phone
 * is locked or the screen is off, the notification is also a full-screen
 * intent, which wakes the screen and opens WhatsAppLaunchActivity. With
 * Accessibility enabled that activity opens the chat and taps Send for the
 * user; without it the chat opens with the message ready.
 */
public class WhatsAppSendReceiver extends BroadcastReceiver {

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();

        if (WhatsAppKit.ACTION_WA_CANCEL.equals(action)) {
            String id = intent.getStringExtra("id");
            if (id != null) {
                WhatsAppKit.cancelSchedule(context, id);
                WhatsAppKit.clearPending(context, id);
                WhatsAppKit.cancelNotification(context, id);
            }
            return;
        }
        if (action != null && !WhatsAppKit.ACTION_WA_SEND.equals(action)) return;

        String id = intent.getStringExtra("id");
        String number = intent.getStringExtra("number");
        String name = intent.getStringExtra("name");
        String message = intent.getStringExtra("message");
        boolean autoSend = intent.getBooleanExtra("autoSend", true);

        try {
            JSONObject o = new JSONObject();
            o.put("id", id == null ? "" : id);
            o.put("number", number == null ? "" : number);
            o.put("name", name == null ? "" : name);
            o.put("message", message == null ? "" : message);
            o.put("autoSend", autoSend);
            WhatsAppKit.fireScheduled(context, o);
        } catch (Exception ignored) { }
    }
}
