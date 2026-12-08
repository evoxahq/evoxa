package ai.evoxa.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Optional screen helper with three narrow jobs:
 *  - YouTube: tap the visible "Skip ad" button.
 *  - WhatsApp: after Evoxa opens a chat with a prefilled message, tap Send and
 *    only report "sent" once the composer actually clears.
 *  - App skills: a tiny, explicit step runner (tap by label/id, type, back) used
 *    for deep actions such as Chrome's "New Incognito tab". Steps only run when
 *    Evoxa itself asked for them.
 *
 * It never reads or uploads screen content.
 */
public class EvoxaA11yService extends AccessibilityService {

    private static final String YOUTUBE = "com.google.android.youtube";
    private static final String WHATSAPP = "com.whatsapp";
    private static final String WHATSAPP_BUSINESS = "com.whatsapp.w4b";

    /** How long to keep hunting for the composer/Send button after a send. */
    private static final long SEND_WINDOW_MS = 45000L;

    private static volatile EvoxaA11yService instance = null;

    public static boolean isConnected() {
        return instance != null;
    }

    /**
     * Opens the chat for the currently armed auto-send. Accessibility services
     * are bound by the system, which exempts them from background-activity-launch
     * restrictions, so this works with Evoxa closed and no overlay permission.
     * Returns true only when the launch was issued.
     */
    public static boolean launchPendingChat(Context ctx) {
        EvoxaA11yService svc = instance;
        if (svc == null) return false;
        return svc.launchPendingChat();
    }

    private long lastClickAt = 0L;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable pendingRetry = null;
    private long attemptStartedAt = 0L;
    private long clickedAt = 0L;
    private String attemptId = "";
    private String launchedId = "";
    private long launchedAt = 0L;
    private boolean tickScheduled = false;
    private BroadcastReceiver armedRx = null;

    // ------------------------------------------------------------ lifecycle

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
            scheduleSendAttempt(120);
        }
    }

    private static boolean isWhatsApp(String pkg) {
        return WHATSAPP.equals(pkg) || WHATSAPP_BUSINESS.equals(pkg);
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        try {
            AccessibilityServiceInfo info = getServiceInfo();
            if (info != null) {
                info.eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                        | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
                        | AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED;
                info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC;
                info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                        | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
                info.notificationTimeout = 60;
                setServiceInfo(info);
            }
        } catch (Exception ignored) { }

        try {
            armedRx = new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent intent) {
                    scheduleSendAttempt(180);
                }
            };
            IntentFilter f = new IntentFilter(WhatsAppKit.ACTION_WA_ARMED);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(armedRx, f, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(armedRx, f);
            }
        } catch (Exception ignored) { }

        // A send may have been armed while the service was starting.
        handler.postDelayed(new Runnable() {
            @Override public void run() { scheduleSendAttempt(250); }
        }, 350);
    }

    @Override
    public void onInterrupt() { }

    @Override
    public void onDestroy() {
        if (armedRx != null) {
            try { unregisterReceiver(armedRx); } catch (Exception ignored) { }
            armedRx = null;
        }
        instance = null;
        handler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    // ------------------------------------------------------ send watchdog

    /** Instance half of {@link #launchPendingChat(Context)}. */
    private boolean launchPendingChat() {
        JSONObject pending = WhatsAppKit.pending(this);
        if (pending == null) return false;
        if (!pending.optBoolean("autoLaunch", false)) return false;
        String id = pending.optString("id", "");
        if (id.isEmpty()) return false;
        long now = System.currentTimeMillis();
        if (id.equals(launchedId) && now - launchedAt < 15000L) return true;

        // A locked or sleeping phone cannot show WhatsApp; the alarm path uses
        // WhatsAppLaunchActivity (showWhenLocked) instead.
        try {
            KeyguardManager km = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) return false;
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) return false;
        } catch (Exception ignored) { }

        String number = pending.optString("number", pending.optString("digits", ""));
        Intent chat = WhatsAppKit.chatIntent(this, number, pending.optString("message", ""));
        if (chat == null) return false;
        try {
            startActivity(chat);
            launchedId = id;
            launchedAt = now;
            try {
                JSONObject d = new JSONObject();
                d.put("stage", "a11y-launch");
                d.put("note", "accessibility service opened the chat");
                d.put("id", id);
                d.put("name", pending.optString("name", ""));
                WhatsAppKit.recordDiag(this, d);
            } catch (Exception ignored) { }
            scheduleSendAttempt(900);
            return true;
        } catch (Exception e) {
            return false;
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
        handler.postDelayed(pendingRetry, Math.max(0L, delay));
        ensureTick();
    }

    /**
     * Keeps checking on a timer while a send is armed. Relying on WhatsApp's own
     * accessibility events alone is not enough: several builds open the chat
     * without emitting one, which made the old send silently expire.
     */
    private void ensureTick() {
        if (tickScheduled) return;
        tickScheduled = true;
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                tickScheduled = false;
                if (WhatsAppKit.pending(EvoxaA11yService.this) != null) {
                    scheduleSendAttempt(0);
                    ensureTick();
                }
            }
        }, 1100);
    }

    private void attemptSend() {
        JSONObject pending = WhatsAppKit.pending(this);
        if (pending == null) {
            attemptStartedAt = 0L;
            clickedAt = 0L;
            attemptId = "";
            return;
        }

        String id = pending.optString("id", "");
        if (!id.equals(attemptId)) {
            attemptId = id;
            attemptStartedAt = 0L;
            clickedAt = 0L;
            if (!id.equals(launchedId)) {
                launchedId = "";
                launchedAt = 0L;
            }
        }

        long now = System.currentTimeMillis();
        long armed = pending.optLong("armedAt", now);
        if (now - armed < 350L && clickedAt == 0L) {
            scheduleSendAttempt(220);
            return;
        }

        String message = pending.optString("message", "");

        // After tapping Send, WhatsApp clears the composer. Require that before
        // claiming success: a tap that missed otherwise cancelled the delivery
        // card and looked like a send.
        if (clickedAt > 0L) {
            if (now - clickedAt < 900L) {
                scheduleSendAttempt(260);
                return;
            }
            List<AccessibilityNodeInfo> roots = waRoots();
            AccessibilityNodeInfo field = firstField(roots, message);
            boolean stillThere = field != null && containsMessage(textOf(field), message);
            if (!stillThere) {
                succeed(pending, "composer cleared after Send");
                return;
            }
            clickedAt = 0L;
        }

        List<AccessibilityNodeInfo> roots = waRoots();
        if (roots.isEmpty()) {
            // Scheduled delivery with Evoxa closed: the service is bound by the
            // system, so it is allowed to launch the chat itself. This is the
            // reliable path when no activity was started by the alarm.
            if (pending.optBoolean("autoLaunch", false)
                    && now - armed >= 900L
                    && launchPendingChat()) {
                scheduleSendAttempt(1000);
                return;
            }
            retryOrGiveUp(pending, "no WhatsApp window");
            return;
        }

        AccessibilityNodeInfo field = null;
        for (int i = 0; i < roots.size() && field == null; i++) {
            field = findMessageField(roots.get(i), message);
        }
        if (field == null) {
            retryOrGiveUp(pending, "composer not found");
            return;
        }

        String have = textOf(field);
        if (!containsMessage(have, message)) {
            if (norm(have).isEmpty() && setText(field, message)) {
                diag("typed composer", roots, field, null, false);
                scheduleSendAttempt(650);
                return;
            }
            diag("composer text mismatch", roots, field, null, false);
            retryOrGiveUp(pending, "message not in composer");
            return;
        }

        AccessibilityNodeInfo send = null;
        for (int i = 0; i < roots.size() && send == null; i++) {
            send = findSend(roots.get(i));
        }
        if (send == null) {
            diag("Send button not found", roots, field, null, false);
            retryOrGiveUp(pending, "Send button not found");
            return;
        }

        boolean clicked = clickNode(send);
        diag(clicked ? "tapped Send" : "Send tap failed", roots, field, send, clicked);
        if (clicked) {
            clickedAt = now;
            scheduleSendAttempt(1200);
            return;
        }
        retryOrGiveUp(pending, "could not tap Send");
    }

    private void succeed(JSONObject pending, String why) {
        String id = pending.optString("id", "");
        WhatsAppKit.clearPending(this, id);
        diag("sent: " + why, null, null, null, true);
        WhatsAppKit.result(this, id, "sent", pending.optString("name", ""));
        attemptStartedAt = 0L;
        clickedAt = 0L;
        attemptId = "";
        launchedId = "";
        launchedAt = 0L;
    }

    private void retryOrGiveUp(JSONObject pending, String reason) {
        long now = System.currentTimeMillis();
        long started = attemptStartedAt == 0L ? now : attemptStartedAt;
        if (now - started < SEND_WINDOW_MS) {
            scheduleSendAttempt(360);
        } else {
            String id = pending.optString("id", "");
            diag("timed out: " + reason, null, null, null, false);
            WhatsAppKit.clearPending(this, id);
            WhatsAppKit.result(this, id, "timeout", pending.optString("name", ""));
            attemptStartedAt = 0L;
            clickedAt = 0L;
            attemptId = "";
            launchedId = "";
            launchedAt = 0L;
        }
    }

    private AccessibilityNodeInfo firstField(List<AccessibilityNodeInfo> roots, String message) {
        for (int i = 0; i < roots.size(); i++) {
            AccessibilityNodeInfo f = findMessageField(roots.get(i), message);
            if (f != null) return f;
        }
        return null;
    }

    private boolean setText(AccessibilityNodeInfo node, String text) {
        try {
            Bundle b = new Bundle();
            b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    text == null ? "" : text);
            if (node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)) return true;
        } catch (Exception ignored) { }
        try {
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            Bundle b = new Bundle();
            b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                    text == null ? "" : text);
            return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b);
        } catch (Exception ignored) {
            return false;
        }
    }

    // ------------------------------------------------------- window helpers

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
                if (r != null && isWhatsApp(pkgOf(r)) && !out.contains(r)) out.add(r);
            }
        } catch (Exception ignored) { }
        return out;
    }

    /** Roots of every visible window, active first. Used by UI steps. */
    private List<AccessibilityNodeInfo> allRoots() {
        List<AccessibilityNodeInfo> out = new ArrayList<>();
        try {
            AccessibilityNodeInfo active = getRootInActiveWindow();
            if (active != null) out.add(active);
        } catch (Exception ignored) { }
        try {
            List<AccessibilityWindowInfo> windows = getWindows();
            for (int i = 0; i < windows.size() && out.size() < 6; i++) {
                AccessibilityNodeInfo r = windows.get(i).getRoot();
                if (r != null && !out.contains(r)) out.add(r);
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
        // Anything below this is more likely a search box or a stray edit field
        // than WhatsApp's composer. Acting on it sent nothing and wasted 45s.
        return bestScore >= 25 ? best : null;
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
                    || id.endsWith(":id/send_btn") || id.endsWith("/send_btn")
                    || id.endsWith(":id/sendbutton") || id.endsWith("/sendbutton");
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

    private void diag(String note, List<AccessibilityNodeInfo> roots,
                      AccessibilityNodeInfo field, AccessibilityNodeInfo send,
                      boolean clicked) {
        try {
            JSONObject o = new JSONObject();
            o.put("stage", "a11y");
            o.put("note", note == null ? "" : note);
            o.put("roots", roots == null ? -1 : roots.size());
            if (field != null) {
                o.put("fieldId", idOf(field));
                String t = textOf(field);
                o.put("fieldText", t.length() > 80 ? t.substring(0, 80) : t);
            }
            if (send != null) {
                o.put("sendId", idOf(send));
                o.put("sendDesc", descOf(send));
            }
            o.put("clicked", clicked);
            WhatsAppKit.recordDiag(this, o);
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------- generic app skills

    /** Runs an explicit list of steps supplied by {@link AppActions}. */
    public static boolean runSteps(final String jsonSteps, final long delayMs) {
        final EvoxaA11yService s = instance;
        if (s == null) return false;
        s.handler.postDelayed(new Runnable() {
            @Override public void run() {
                try {
                    JSONArray arr = new JSONArray(jsonSteps == null ? "[]" : jsonSteps);
                    s.runStep(arr, 0);
                } catch (Exception ignored) { }
            }
        }, Math.max(0L, delayMs));
        return true;
    }

    private void runStep(final JSONArray steps, final int index) {
        if (steps == null || index >= steps.length()) return;
        JSONObject step;
        try { step = steps.getJSONObject(index); } catch (Exception e) { return; }

        long wait = step.optLong("wait", 0L);
        if (wait > 0L) {
            handler.postDelayed(new Runnable() {
                @Override public void run() { runStep(steps, index + 1); }
            }, Math.min(wait, 15000L));
            return;
        }

        boolean ok = false;
        try {
            if (step.has("tap")) ok = clickByText(step.optString("tap"), false);
            else if (step.has("tapDesc")) ok = clickByText(step.optString("tapDesc"), true);
            else if (step.has("tapId")) ok = clickByIdContains(step.optString("tapId"));
            else if (step.has("type")) ok = typeIntoFocused(step.optString("type"));
            else if (step.optBoolean("back", false)) ok = performGlobalAction(GLOBAL_ACTION_BACK);
        } catch (Exception ignored) { }

        // Labels can appear a beat after the screen changes; give each step a
        // couple of short retries before moving on. The retry re-runs this same
        // index (not a copy) so the remaining steps still execute afterwards.
        int tries = step.optInt("tries", 6);
        if (!ok && !step.optBoolean("optional", false) && tries > 0) {
            try { step.put("tries", tries - 1); } catch (Exception ignored) { }
            final long retryMs = Math.min(step.optLong("retryMs", 420L), 5000L);
            handler.postDelayed(new Runnable() {
                @Override public void run() { runStep(steps, index); }
            }, retryMs);
            return;
        }
        handler.postDelayed(new Runnable() {
            @Override public void run() { runStep(steps, index + 1); }
        }, step.optLong("after", 350L));
    }

    private boolean clickByText(String text, boolean description) {
        String want = norm(text).toLowerCase();
        if (want.isEmpty()) return false;
        List<AccessibilityNodeInfo> roots = allRoots();
        for (int i = 0; i < roots.size(); i++) {
            AccessibilityNodeInfo hit = findByLabel(roots.get(i), want, description, 0);
            if (hit != null && clickNode(hit)) return true;
        }
        return false;
    }

    private AccessibilityNodeInfo findByLabel(AccessibilityNodeInfo node, String want,
                                              boolean description, int depth) {
        if (node == null || depth > 30) return null;
        try {
            String label = description ? descOf(node) : textOf(node);
            String both = (textOf(node) + " " + descOf(node)).toLowerCase();
            String l = norm(label).toLowerCase();
            if (!l.isEmpty() && (l.equals(want) || l.contains(want))) {
                if (isUsable(node)) return node;
            }
            if (!description && l.isEmpty() && both.contains(want) && isUsable(node)) return node;
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                AccessibilityNodeInfo hit = findByLabel(node.getChild(i), want, description, depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private boolean clickByIdContains(String idPart) {
        String want = norm(idPart).toLowerCase();
        if (want.isEmpty()) return false;
        List<AccessibilityNodeInfo> roots = allRoots();
        for (int i = 0; i < roots.size(); i++) {
            AccessibilityNodeInfo hit = findByIdContains(roots.get(i), want, 0);
            if (hit != null && clickNode(hit)) return true;
        }
        return false;
    }

    private AccessibilityNodeInfo findByIdContains(AccessibilityNodeInfo node, String want, int depth) {
        if (node == null || depth > 30) return null;
        try {
            String id = idOf(node).toLowerCase();
            if (!id.isEmpty() && id.contains(want) && isUsable(node)) return node;
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                AccessibilityNodeInfo hit = findByIdContains(node.getChild(i), want, depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private boolean typeIntoFocused(String text) {
        try {
            AccessibilityNodeInfo focused = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (focused == null) {
                List<AccessibilityNodeInfo> roots = allRoots();
                for (int i = 0; i < roots.size() && focused == null; i++) {
                    List<AccessibilityNodeInfo> all = new ArrayList<>();
                    collectEditable(roots.get(i), 0, all);
                    if (!all.isEmpty()) focused = all.get(0);
                }
            }
            return focused != null && setText(focused, text);
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Best-effort fallback for browsers that ignore the incognito intent extra:
     * opens the overflow menu and taps "New Incognito tab" / "New private tab".
     */
    public static boolean openIncognitoTab() {
        final EvoxaA11yService s = instance;
        if (s == null) return false;
        // Cold starts can take a few seconds before the overflow menu exists, so
        // try the direct label, open the menu, then try the label twice more.
        s.handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (s.looksIncognito() || s.tryIncognitoItem()) return;
                boolean menu = s.clickByText("more options", true)
                        || s.clickByText("more options", false)
                        || s.clickByText("menu", true);
                if (!menu) s.clickMenuCorner();
                s.handler.postDelayed(new Runnable() {
                    @Override public void run() {
                        if (s.looksIncognito() || s.tryIncognitoItem()) return;
                        s.handler.postDelayed(new Runnable() {
                            @Override public void run() { s.tryIncognitoItem(); }
                        }, 1400);
                    }
                }, 1000);
            }
        }, 1600);
        return true;
    }

    private boolean tryIncognitoItem() {
        return clickByText("new incognito tab", false)
                || clickByText("new private tab", false)
                || clickByText("incognito", false)
                || clickByText("private", false);
    }

    /** Last-resort tap on the browser's top-right overflow control. */
    private boolean clickMenuCorner() {
        try {
            android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
            int x = dm.widthPixels - Math.round(26 * dm.density);
            int y = Math.round(88 * dm.density);
            return tap(x, y);
        } catch (Exception e) {
            return false;
        }
    }

    private boolean looksIncognito() {        List<AccessibilityNodeInfo> roots = allRoots();
        for (int i = 0; i < roots.size(); i++) {
            if (containsLabel(roots.get(i), "incognito", 0)
                    || containsLabel(roots.get(i), "private browsing", 0)
                    || containsLabel(roots.get(i), "close incognito", 0)) {
                return true;
            }
        }
        return false;
    }

    private boolean containsLabel(AccessibilityNodeInfo node, String want, int depth) {
        if (node == null || depth > 25) return false;
        try {
            String both = (textOf(node) + " " + descOf(node)).toLowerCase();
            if (both.contains(want)) return true;
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                if (containsLabel(node.getChild(i), want, depth + 1)) return true;
            }
        } catch (Exception ignored) { }
        return false;
    }

    // ------------------------------------------------------------ YouTube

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
}
