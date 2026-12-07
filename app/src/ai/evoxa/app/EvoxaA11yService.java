package ai.evoxa.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONObject;

import java.util.List;

/**
 * Optional screen helper. It does two narrow jobs:
 *  - YouTube: tap the visible "Skip ad" button.
 *  - WhatsApp: after Evoxa opens a chat with a prefilled message, tap Send.
 *
 * It only looks at those two apps, only acts on a request Evoxa just started,
 * and never reads or sends screen content anywhere.
 */
public class EvoxaA11yService extends AccessibilityService {

    private static final String YOUTUBE = "com.google.android.youtube";
    private static final String WHATSAPP = "com.whatsapp";
    private static final String WHATSAPP_BUSINESS = "com.whatsapp.w4b";

    private long lastClickAt = 0L;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable pendingRetry = null;
    private long attemptStartedAt = 0L;

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        CharSequence pkgCs = event.getPackageName();
        if (pkgCs == null) return;
        String pkg = pkgCs.toString();

        if (YOUTUBE.equals(pkg)) {
            if (System.currentTimeMillis() - lastClickAt < 900L) return;
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root != null) {
                if (clickSkip(root)) lastClickAt = System.currentTimeMillis();
                return;
            }
            try {
                List<AccessibilityWindowInfo> windows = getWindows();
                for (int i = 0; i < windows.size(); i++) {
                    AccessibilityNodeInfo r = windows.get(i).getRoot();
                    if (r != null && clickSkip(r)) {
                        lastClickAt = System.currentTimeMillis();
                        return;
                    }
                }
            } catch (Exception ignored) { }
            return;
        }

        if (WHATSAPP.equals(pkg) || WHATSAPP_BUSINESS.equals(pkg)) {
            scheduleSendAttempt(250);
        }
    }

    private void scheduleSendAttempt(long delay) {
        if (pendingRetry != null) return;
        if (WhatsAppKit.pending(this) == null) return;
        if (attemptStartedAt == 0L) attemptStartedAt = System.currentTimeMillis();
        pendingRetry = new Runnable() {
            @Override public void run() {
                pendingRetry = null;
                attemptSend();
            }
        };
        handler.postDelayed(pendingRetry, delay);
    }

    private void attemptSend() {
        JSONObject pending = WhatsAppKit.pending(this);
        if (pending == null) {
            attemptStartedAt = 0L;
            return;
        }
        long now = System.currentTimeMillis();
        long armed = pending.optLong("armedAt", now);
        long age = now - armed;
        if (age < 500L) {
            scheduleSendAttempt(300);
            return;
        }

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            retryOrGiveUp(pending, age);
            return;
        }

        String message = pending.optString("message", "");
        AccessibilityNodeInfo field = findEditable(root, 0);
        boolean textReady = false;

        if (field != null) {
            CharSequence current = field.getText();
            String have = current == null ? "" : current.toString();
            String probe = message.length() > 24 ? message.substring(0, 24) : message;
            if (have.contains(probe) || have.trim().equals(message.trim())) {
                textReady = true;
            } else if (have.trim().isEmpty() || age > 1200L) {
                // The intent text can be dropped by WhatsApp on some versions.
                textReady = setText(field, message);
            }
        }

        AccessibilityNodeInfo send = textReady ? findSend(root, 0) : null;
        if (send != null) {
            boolean clicked = false;
            try {
                AccessibilityNodeInfo target = send;
                for (int i = 0; target != null && i < 5; i++) {
                    if (target.isClickable() && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                        clicked = true;
                        break;
                    }
                    target = target.getParent();
                }
                if (!clicked) clicked = send.performAction(AccessibilityNodeInfo.ACTION_CLICK);
            } catch (Exception ignored) { }

            if (clicked) {
                WhatsAppKit.clearPending(this, pending.optString("id", ""));
                WhatsAppKit.result(this, pending.optString("id", ""), "sent",
                        pending.optString("name", ""));
                attemptStartedAt = 0L;
                return;
            }
        }

        retryOrGiveUp(pending, age);
    }

    private void retryOrGiveUp(JSONObject pending, long age) {
        // Measure the retry window from the first WhatsApp event, not from when
        // the request was armed: a queued notification may be opened minutes
        // later.
        long started = attemptStartedAt == 0L ? System.currentTimeMillis() : attemptStartedAt;
        if (System.currentTimeMillis() - started < 15000L) {
            scheduleSendAttempt(350);
        } else {
            WhatsAppKit.clearPending(this, pending.optString("id", ""));
            WhatsAppKit.result(this, pending.optString("id", ""), "timeout",
                    pending.optString("name", ""));
            attemptStartedAt = 0L;
        }
    }

    private boolean setText(AccessibilityNodeInfo field, String message) {
        try {
            field.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            Bundle args = new Bundle();
            args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    message == null ? "" : message);
            return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
        } catch (Exception e) {
            return false;
        }
    }

    private AccessibilityNodeInfo findEditable(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 25) return null;
        try {
            CharSequence cls = node.getClassName();
            String c = cls == null ? "" : cls.toString();
            if (node.isEditable() || c.endsWith("EditText")) return node;
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                AccessibilityNodeInfo hit = findEditable(node.getChild(i), depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private AccessibilityNodeInfo findSend(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 25) return null;
        try {
            String id = node.getViewIdResourceName();
            String idl = id == null ? "" : id.toLowerCase();
            String text = node.getText() == null ? "" : node.getText().toString();
            String desc = node.getContentDescription() == null ? ""
                    : node.getContentDescription().toString();
            String label = (text + " " + desc).toLowerCase();

            boolean looksLikeSend = idl.endsWith(":id/send")
                    || idl.endsWith("/send")
                    || label.trim().equals("send")
                    || label.contains("send message")
                    || label.contains("send voice")
                    || (desc.toLowerCase().contains("send") && !desc.toLowerCase().contains("sent"));
            if (looksLikeSend) return node;

            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                AccessibilityNodeInfo hit = findSend(node.getChild(i), depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private boolean clickSkip(AccessibilityNodeInfo node) {
        if (node == null) return false;

        String text = node.getText() == null ? "" : node.getText().toString();
        String desc = node.getContentDescription() == null ? "" : node.getContentDescription().toString();
        String label = (text + " " + desc).toLowerCase();

        boolean looksLikeSkip = label.contains("skip ad")
                || label.contains("skip ads")
                || label.contains("skip advertisement")
                || label.contains("skip video")
                || label.trim().equals("skip");

        if (looksLikeSkip) {
            AccessibilityNodeInfo target = node;
            for (int depth = 0; target != null && depth < 6; depth++) {
                if (target.isClickable()) {
                    if (target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
                }
                target = target.getParent();
            }
        }

        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null && clickSkip(child)) return true;
        }
        return false;
    }

    @Override
    public void onInterrupt() { }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        try {
            AccessibilityServiceInfo info = getServiceInfo();
            if (info != null) {
                info.eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                        | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED;
                info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC;
                info.notificationTimeout = 120;
            }
        } catch (Exception ignored) { }
        // A scheduled message may have opened WhatsApp just before the service
        // connected; pick up an armed request.
        handler.postDelayed(new Runnable() {
            @Override public void run() { scheduleSendAttempt(300); }
        }, 400);
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }
}
