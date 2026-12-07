package ai.evoxa.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONObject;

import java.util.ArrayList;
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

    /** How long to keep hunting for the composer/Send button after a send. */
    private static final long SEND_WINDOW_MS = 30000L;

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

        if (isWhatsApp(pkg)) {
            scheduleSendAttempt(200);
        }
    }

    private static boolean isWhatsApp(String pkg) {
        return WHATSAPP.equals(pkg) || WHATSAPP_BUSINESS.equals(pkg);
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
        if (age < 400L) {
            scheduleSendAttempt(250);
            return;
        }

        String message = pending.optString("message", "");
        List<AccessibilityNodeInfo> roots = waRoots();
        AccessibilityNodeInfo field = null;
        for (int i = 0; i < roots.size() && field == null; i++) {
            field = findMessageField(roots.get(i), message);
        }
        if (field == null) {
            retryOrGiveUp(pending);
            return;
        }

        // The chat intent already inserts the text on every supported WhatsApp
        // build, so wait for it rather than re-typing it. Re-typing risks
        // sending a duplicate if the user taps Send first.
        String have = textOf(field);
        if (!containsMessage(have, message)) {
            retryOrGiveUp(pending);
            return;
        }

        AccessibilityNodeInfo send = null;
        for (int i = 0; i < roots.size() && send == null; i++) {
            send = findSend(roots.get(i));
        }
        if (send != null && clickNode(send)) {
            WhatsAppKit.clearPending(this, pending.optString("id", ""));
            WhatsAppKit.result(this, pending.optString("id", ""), "sent",
                    pending.optString("name", ""));
            attemptStartedAt = 0L;
            return;
        }

        retryOrGiveUp(pending);
    }

    private void retryOrGiveUp(JSONObject pending) {
        long now = System.currentTimeMillis();
        long started = attemptStartedAt == 0L ? now : attemptStartedAt;
        if (now - started < SEND_WINDOW_MS) {
            scheduleSendAttempt(300);
        } else {
            WhatsAppKit.clearPending(this, pending.optString("id", ""));
            WhatsAppKit.result(this, pending.optString("id", ""), "timeout",
                    pending.optString("name", ""));
            attemptStartedAt = 0L;
        }
    }

    /** Roots of every visible WhatsApp window, active window first. */
    private List<AccessibilityNodeInfo> waRoots() {
        List<AccessibilityNodeInfo> out = new ArrayList<>();
        try {
            AccessibilityNodeInfo active = getRootInActiveWindow();
            if (active != null && isWhatsApp(pkgOf(active))) out.add(active);
        } catch (Exception ignored) { }
        try {
            List<AccessibilityWindowInfo> windows = getWindows();
            for (int i = 0; i < windows.size() && out.size() < 4; i++) {
                AccessibilityNodeInfo r = windows.get(i).getRoot();
                if (r != null && isWhatsApp(pkgOf(r))) out.add(r);
            }
        } catch (Exception ignored) { }
        return out;
    }

    private static String pkgOf(AccessibilityNodeInfo node) {
        try {
            CharSequence p = node.getPackageName();
            return p == null ? "" : p.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static String textOf(AccessibilityNodeInfo node) {
        try {
            CharSequence t = node.getText();
            return t == null ? "" : t.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static String norm(String s) {
        if (s == null) return "";
        return s.replace('\u00A0', ' ').replaceAll("\\s+", " ").trim();
    }

    private static boolean containsMessage(String have, String message) {
        String h = norm(have);
        String m = norm(message);
        if (h.isEmpty() || m.isEmpty()) return false;
        return h.equals(m) || h.contains(m);
    }

    /**
     * Finds the composer. WhatsApp's composer is an editable at the bottom of
     * the chat; this also rejects a search box if one is on screen.
     */
    private AccessibilityNodeInfo findMessageField(AccessibilityNodeInfo root, String message) {
        if (root == null) return null;
        List<AccessibilityNodeInfo> all = new ArrayList<>();
        collectEditable(root, 0, all);
        AccessibilityNodeInfo best = null;
        int bestScore = Integer.MIN_VALUE;
        Rect screen = new Rect();
        try { root.getBoundsInScreen(screen); } catch (Exception ignored) { }

        for (int i = 0; i < all.size(); i++) {
            AccessibilityNodeInfo n = all.get(i);
            int score = 0;
            String id = idOf(n).toLowerCase();
            if (containsMessage(textOf(n), message)) score += 120;
            if (id.endsWith(":id/entry") || id.endsWith("/entry")) score += 60;
            if (id.contains("search")) score -= 200;
            if (id.contains("caption")) score -= 40;
            try {
                if (n.isFocused()) score += 15;
                if (n.isVisibleToUser()) score += 10; else score -= 100;
                Rect r = new Rect();
                n.getBoundsInScreen(r);
                if (screen.height() > 0 && r.bottom > screen.top + (screen.height() * 55 / 100)) {
                    score += 25;
                }
            } catch (Exception ignored) { }
            if (score > bestScore) {
                bestScore = score;
                best = n;
            }
        }
        return best;
    }

    private void collectEditable(AccessibilityNodeInfo node, int depth,
                                 List<AccessibilityNodeInfo> out) {
        if (node == null || depth > 30 || out.size() > 40) return;
        try {
            CharSequence cls = node.getClassName();
            String c = cls == null ? "" : cls.toString();
            if (node.isEditable() || c.endsWith("EditText")) out.add(node);
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                collectEditable(node.getChild(i), depth + 1, out);
            }
        } catch (Exception ignored) { }
    }

    private static String idOf(AccessibilityNodeInfo node) {
        try {
            String id = node.getViewIdResourceName();
            return id == null ? "" : id;
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * Finds WhatsApp's Send button. Tries the known view ids first, then the
     * "Send" label, then a recursive scan.
     */
    private AccessibilityNodeInfo findSend(AccessibilityNodeInfo root) {
        if (root == null) return null;
        String[] ids = {
                "com.whatsapp:id/send",
                "com.whatsapp:id/send_button",
                "com.whatsapp:id/send_btn",
                "com.whatsapp:id/sendButton"
        };
        for (int i = 0; i < ids.length; i++) {
            try {
                List<AccessibilityNodeInfo> hits = root.findAccessibilityNodeInfosByViewId(ids[i]);
                if (hits == null) continue;
                for (int j = 0; j < hits.size(); j++) {
                    if (isUsable(hits.get(j))) return hits.get(j);
                }
            } catch (Exception ignored) { }
        }

        try {
            List<AccessibilityNodeInfo> hits = root.findAccessibilityNodeInfosByText("send");
            if (hits != null) {
                for (int i = 0; i < hits.size(); i++) {
                    AccessibilityNodeInfo n = hits.get(i);
                    if (!isUsable(n)) continue;
                    String label = (textOf(n) + " " + descOf(n)).trim().toLowerCase();
                    if (label.equals("send")
                            || label.equals("send message")
                            || label.startsWith("send message")
                            || label.equals("send voice message")) {
                        return n;
                    }
                }
            }
        } catch (Exception ignored) { }

        return scanSend(root, 0);
    }

    private AccessibilityNodeInfo scanSend(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 30) return null;
        try {
            String id = idOf(node).toLowerCase();
            String label = (textOf(node) + " " + descOf(node)).trim().toLowerCase();
            boolean byId = id.endsWith(":id/send") || id.endsWith("/send")
                    || id.endsWith(":id/send_button") || id.endsWith("/send_button")
                    || id.endsWith(":id/send_btn") || id.endsWith("/send_btn");
            boolean byLabel = label.equals("send") || label.equals("send message")
                    || label.startsWith("send message");
            if ((byId || byLabel) && isUsable(node)) return node;

            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                AccessibilityNodeInfo hit = scanSend(node.getChild(i), depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private static String descOf(AccessibilityNodeInfo node) {
        try {
            CharSequence d = node.getContentDescription();
            return d == null ? "" : d.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static boolean isUsable(AccessibilityNodeInfo node) {
        if (node == null) return false;
        try {
            if (!node.isVisibleToUser() || !node.isEnabled()) return false;
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            return r.width() > 0 && r.height() > 0;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Clicks the node, or its nearest clickable ancestor, and falls back to a
     * real tap at the node's on-screen centre when WhatsApp does not expose a
     * clickable node.
     */
    private boolean clickNode(AccessibilityNodeInfo node) {
        if (node == null) return false;
        try {
            AccessibilityNodeInfo target = node;
            for (int i = 0; target != null && i < 6; i++) {
                if (target.isVisibleToUser() && target.isEnabled() && target.isClickable()
                        && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return true;
                }
                target = target.getParent();
            }
        } catch (Exception ignored) { }

        Rect r = new Rect();
        try { node.getBoundsInScreen(r); } catch (Exception e) { return false; }
        if (r.width() <= 0 || r.height() <= 0) return false;
        return tap(r.centerX(), r.centerY());
    }

    private boolean tap(int x, int y) {
        if (Build.VERSION.SDK_INT < 24) return false;
        try {
            Path path = new Path();
            path.moveTo(x, y);
            GestureDescription gesture = new GestureDescription.Builder()
                    .addStroke(new GestureDescription.StrokeDescription(path, 0, 60L))
                    .build();
            return dispatchGesture(gesture, null, null);
        } catch (Exception e) {
            return false;
        }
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
                info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                        | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
                info.notificationTimeout = 80;
                setServiceInfo(info);
            }
        } catch (Exception ignored) { }
        // A send may have been armed while the service was starting.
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
