package ai.evoxa.app;

import ai.evoxa.app.computeruse.ComputerUseProtocol;
import ai.evoxa.app.computeruse.EvoxaElementMatcher;
import ai.evoxa.app.computeruse.EvoxaScreenCaptureEngine;
import ai.evoxa.app.computeruse.EvoxaTaskOrchestrator;
import ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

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
        // Android disables a service as "malfunctioning" if its callbacks keep
        // throwing. Never let an event-processing hiccup kill the service.
        try {
            onAccessibilityEventGuarded(event);
        } catch (Throwable ignored) { }
    }

    private void onAccessibilityEventGuarded(AccessibilityEvent event) {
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

        if (event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                && !"ai.evoxa.app".equals(pkg)
                && !"com.android.systemui".equals(pkg)
                && !pkg.contains("inputmethod")) {
            EvoxaTaskOrchestrator.get().getState().latestForegroundPkg = pkg;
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
            onServiceConnectedGuarded();
        } catch (Throwable ignored) {
            // Stay bound even if part of setup fails: a throwing
            // onServiceConnected makes Android flag the service malfunctioning.
        }
    }

    private void onServiceConnectedGuarded() {
        try {
            AccessibilityServiceInfo info = getServiceInfo();
            if (info != null) {
                info.eventTypes = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                        | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
                        | AccessibilityEvent.TYPE_VIEW_FOCUSED
                        | AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED;
                info.feedbackType = AccessibilityServiceInfo.FEEDBACK_GENERIC;
                info.packageNames = null; // Full-device perception across JioHotstar, WhatsApp, Chrome, Settings, etc.
                info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                        | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
                        | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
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
            for (int i = 0; target != null && i < 12; i++) {
                if (target.isVisibleToUser() && target.isEnabled() && target.isClickable()
                        && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    lastDispatchMethod = "ACTION_CLICK";
                    return true;
                }
                target = target.getParent();
            }
            // Some custom views only react to focus+click.
            try {
                if (node.isVisibleToUser() && node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                        && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return true;
                }
            } catch (Exception ignored) { }
        } catch (Exception ignored) { }

        Rect r = new Rect();
        try { node.getBoundsInScreen(r); } catch (Exception e) { return false; }
        if (r.width() <= 0 || r.height() <= 0) return false;
        // Sibling/overlap rescue: some surfaces expose the clickable node separately
        // from the labeled child. Click the smallest clickable node covering the point.
        AccessibilityNodeInfo overlap = smallestClickableAt(r.centerX(), r.centerY());
        if (overlap != null && overlap != node) {
            try {
                if (overlap.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
            } catch (Exception ignored) { }
        }
        return tapSync(r.centerX(), r.centerY());
    }

    private AccessibilityNodeInfo smallestClickableAt(int x, int y) {
        List<AccessibilityNodeInfo> roots = allRoots();
        final List<AccessibilityNodeInfo> hits = new ArrayList<>();
        final Rect scratch = new Rect();
        for (int i = 0; i < roots.size(); i++) {
            collectClickableAt(roots.get(i), x, y, scratch, hits, 0);
        }
        AccessibilityNodeInfo best = null;
        long bestArea = Long.MAX_VALUE;
        for (int i = 0; i < hits.size(); i++) {
            AccessibilityNodeInfo n = hits.get(i);
            Rect r = new Rect();
            try { n.getBoundsInScreen(r); } catch (Exception ignored) { continue; }
            long area = (long) r.width() * r.height();
            if (area > 0 && area < bestArea) { bestArea = area; best = n; }
        }
        return best;
    }

    private void collectClickableAt(AccessibilityNodeInfo node, int x, int y, Rect scratch,
                                    List<AccessibilityNodeInfo> out, int depth) {
        if (node == null || depth > 40 || out.size() >= 24) return;
        try {
            if (node.isClickable() && node.isVisibleToUser() && node.isEnabled()) {
                node.getBoundsInScreen(scratch);
                if (scratch.contains(x, y)) out.add(node);
            }
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                collectClickableAt(node.getChild(i), x, y, scratch, out, depth + 1);
            }
        } catch (Exception ignored) { }
    }

    private static volatile Handler sGestureHandler = null;

    private Handler ensureGestureHandler() {
        if (sGestureHandler == null) {
            synchronized (EvoxaA11yService.class) {
                if (sGestureHandler == null) {
                    HandlerThread ht = new HandlerThread("EvoxaCuGesture");
                    ht.start();
                    sGestureHandler = new Handler(ht.getLooper());
                }
            }
        }
        return sGestureHandler;
    }

    private boolean tap(int x, int y) {
        return tapSync(x, y);
    }

    /** Reason of the last failed gesture dispatch, surfaced in action errors. */
    public static volatile String lastGestureError = "";
    /** How the last successful action landed: ACTION_CLICK | DISPATCH_GESTURE | GLOBAL_ACTION_BACK. */
    public static volatile String lastDispatchMethod = "";

    private boolean tapSync(int x, int y) {
        long[] durations = {75L, 170L, 280L};
        for (int i = 0; i < durations.length; i++) {
            if (tapSyncOnce(x, y, durations[i])) {
                lastDispatchMethod = "DISPATCH_GESTURE";
                return true;
            }
            try { Thread.sleep(130L); } catch (InterruptedException e) { Thread.currentThread().interrupt(); return false; }
        }
        return false;
    }

    private boolean tapSyncOnce(int x, int y, long durationMs) {
        if (Build.VERSION.SDK_INT < 24) return false;
        try {
            Path path = new Path();
            path.moveTo(x, y);
            // GestureDescription rejects zero-length strokes on many devices:
            // a tap needs a real segment (this was why coordinate taps failed
            // while swipes worked).
            path.lineTo(x, y);
            GestureDescription gesture = new GestureDescription.Builder()
                    .addStroke(new GestureDescription.StrokeDescription(path, 0, durationMs))
                    .build();
            if (Looper.myLooper() == Looper.getMainLooper()) {
                return dispatchGesture(gesture, null, null);
            }
            final boolean[] done = {false};
            final CountDownLatch latch = new CountDownLatch(1);
            ai.evoxa.app.voice.VoiceFloatingControls.setOverlayTouchable(false);
            try {
                Thread.sleep(80L);
                boolean queued = dispatchGesture(gesture, new GestureResultCallback() {
                    @Override public void onCompleted(GestureDescription g) { done[0] = true; latch.countDown(); }
                    @Override public void onCancelled(GestureDescription g) { done[0] = false; latch.countDown(); }
                }, ensureGestureHandler());
                if (!queued) { lastGestureError = "dispatch rejected"; return false; }
                boolean finished = latch.await(900L, TimeUnit.MILLISECONDS);
                if (!finished) lastGestureError = "timeout";
                else if (!done[0]) lastGestureError = "cancelled";
                return done[0];
            } finally {
                ai.evoxa.app.voice.VoiceFloatingControls.setOverlayTouchable(true);
            }
        } catch (Exception e) {
            lastGestureError = String.valueOf(e.getMessage());
            return false;
        }
    }

    private static boolean isCloseLikeTarget(String target) {
        if (target == null) return false;
        String t = target.toLowerCase(Locale.ROOT);
        return t.contains("close") || t.contains("cross") || t.contains("dismiss")
                || t.contains("cancel") || t.contains("✕") || t.contains("×");
    }

    /** Last-resort layer: BACK with screen-change verification (close/dismiss targets). */
    private boolean backFallbackVerified() {
        try {
            EvoxaUIHierarchyInspector.ScreenSnapshot before = inspectCurrentScreen();
            if (!performGlobalAction(GLOBAL_ACTION_BACK)) return false;
            Thread.sleep(450L);
            EvoxaUIHierarchyInspector.ScreenSnapshot after = inspectCurrentScreen();
            boolean changed = before == null || after == null
                    || before.screenHash == null || after.screenHash == null
                    || !before.screenHash.equals(after.screenHash);
            if (changed) lastDispatchMethod = "GLOBAL_ACTION_BACK";
            return changed;
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            return false;
        } catch (Throwable t) {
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
        // Semantic matcher first (exact > contains, icon/tab/position aware,
        // editable fields penalized) on a FRESH snapshot; scored DFS fallback.
        try {
            EvoxaUIHierarchyInspector.ScreenSnapshot snap = inspectCurrentScreen();
            if (snap != null) {
                EvoxaElementMatcher.MatchResult m =
                        EvoxaElementMatcher.findBest(snap, text, false, false);
                if (m != null && m.found && m.best != null && m.best.liveNode != null) {
                    if (clickNode(m.best.liveNode)) return true;
                }
            }
        } catch (Throwable ignored) { }
        List<AccessibilityNodeInfo> roots = allRoots();
        for (int i = 0; i < roots.size(); i++) {
            AccessibilityNodeInfo hit = findByLabel(roots.get(i), want, description, 0);
            if (hit != null && clickNode(hit)) return true;
        }
        return false;
    }

    private AccessibilityNodeInfo findByLabel(AccessibilityNodeInfo node, String want,
                                              boolean description, int depth) {
        AccessibilityNodeInfo[] best = new AccessibilityNodeInfo[1];
        int[] bestScore = {Integer.MIN_VALUE};
        collectByLabel(node, want, description, depth, best, bestScore);
        return best[0];
    }

    /** Scores every usable node (exact &gt; prefix &gt; contains; clickable/button
     *  bonus; editable editors heavily penalized so e.g. "call" taps the call
     *  icon, never the search field; containers via descendant text rank last). */
    private void collectByLabel(AccessibilityNodeInfo node, String want, boolean description,
                                int depth, AccessibilityNodeInfo[] best, int[] bestScore) {
        if (node == null || depth > 30) return;
        try {
            if (isUsable(node)) {
                String label = description ? descOf(node) : textOf(node);
                String both = (textOf(node) + " " + descOf(node)).toLowerCase();
                String l = norm(label).toLowerCase();
                int score = -1;
                if (!l.isEmpty()) {
                    if (l.equals(want)) score = 100;
                    else if (l.startsWith(want)) score = 60;
                    else if (l.contains(want)) score = 30;
                    else if (both.contains(want)) score = 5;
                } else if (both.contains(want)) {
                    score = 5;
                }
                if (score >= 0) {
                    if (node.isClickable()) score += 25;
                    String cn = node.getClassName() == null ? "" : node.getClassName().toString();
                    if (cn.contains("Button") || cn.contains("ImageButton") || cn.contains("ImageView")) score += 15;
                    if (node.isEditable()) score -= 80;
                    android.graphics.Rect r = new android.graphics.Rect();
                    node.getBoundsInScreen(r);
                    int area = Math.max(0, r.width()) * Math.max(0, r.height());
                    score -= Math.min(20, area / 200000);
                    score -= depth;
                    if (score > bestScore[0]) {
                        bestScore[0] = score;
                        best[0] = node;
                    }
                }
            }
            int count = node.getChildCount();
            for (int i = 0; i < count; i++) {
                collectByLabel(node.getChild(i), want, description, depth + 1, best, bestScore);
            }
        } catch (Exception ignored) { }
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

    // ------------------------------------------- global actions + screenshot
    // Additive capability surface (3.3): navigation, lock screen, power
    // dialog, framework screenshot (API 28+) and the API 30+ screenshot
    // callback. All entry points are static, guarded, and never throw into
    // the caller — a refused action simply returns false.

    /** Performs a named global action. Returns false when unconnected/refused. */
    public static boolean performGlobalActionByName(String name) {
        EvoxaA11yService s = instance;
        if (s == null || name == null) return false;
        String n = name.trim().toLowerCase(Locale.ROOT);
        int action = -1;
        try {
            if (n.equals("home")) action = GLOBAL_ACTION_HOME;
            else if (n.equals("back")) action = GLOBAL_ACTION_BACK;
            else if (n.equals("recents") || n.equals("recent") || n.equals("overview")) {
                action = GLOBAL_ACTION_RECENTS;
            } else if (n.equals("notifications")) action = GLOBAL_ACTION_NOTIFICATIONS;
            else if (n.equals("quick_settings")) action = GLOBAL_ACTION_QUICK_SETTINGS;
            else if (n.equals("lock_screen") || n.equals("lock")) {
                if (Build.VERSION.SDK_INT < 28) return false;
                action = GLOBAL_ACTION_LOCK_SCREEN;
            } else if (n.equals("power_dialog") || n.equals("power")) {
                if (Build.VERSION.SDK_INT < 28) return false;
                action = GLOBAL_ACTION_POWER_DIALOG;
            } else if (n.equals("take_screenshot") || n.equals("screenshot")) {
                if (Build.VERSION.SDK_INT < 28) return false;
                action = GLOBAL_ACTION_TAKE_SCREENSHOT;
            }
        } catch (Throwable ignored) {
            return false;
        }
        if (action < 0) return false;
        try {
            return s.performGlobalAction(action);
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * API 30+ screenshot through the AccessibilityService callback (the
     * default display). The callback parameter is typed as Object and
     * invoked reflectively so this service class never references the
     * API-30-only TakeScreenshotCallback type in its signatures — on older
     * Android versions that alone can fail class loading at bind time and
     * get the service marked malfunctioning. Returns false when the
     * service is offline or the platform is too old.
     */
    public static boolean captureScreenshot(Executor executor, Object callback) {
        EvoxaA11yService s = instance;
        if (s == null || executor == null || callback == null) return false;
        if (Build.VERSION.SDK_INT < 30) return false;
        try {
            java.lang.reflect.Method m = AccessibilityService.class.getMethod(
                    "takeScreenshot", int.class, Executor.class, TakeScreenshotCallback.class);
            m.invoke(s, Display.DEFAULT_DISPLAY, executor, callback);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    // ----------------------------------------- EVOXA 10.0 Computer Use API

    private static final Executor CU_SHOT_EXEC = Executors.newSingleThreadExecutor();

    public static EvoxaUIHierarchyInspector.ScreenSnapshot inspectCurrentScreen() {
        EvoxaA11yService s = instance;
        if (s == null) return null;
        try {
            DisplayMetrics dm = s.getResources().getDisplayMetrics();
            int sw = dm != null ? Math.max(360, dm.widthPixels) : 1080;
            int sh = dm != null ? Math.max(640, dm.heightPixels) : 2400;
            List<AccessibilityWindowInfo> wins = null;
            try { wins = s.getWindows(); } catch (Exception ignored) { }
            AccessibilityNodeInfo activeRoot = null;
            try { activeRoot = s.getRootInActiveWindow(); } catch (Exception ignored) { }
            return EvoxaUIHierarchyInspector.captureFromWindows(wins, activeRoot, sw, sh);
        } catch (Throwable t) {
            return null;
        }
    }

    public static void emergencyCancelAllGestures() {
        EvoxaA11yService s = instance;
        if (s == null) return;
        try {
            s.handler.removeCallbacksAndMessages(null);
            s.pendingRetry = null;
        } catch (Throwable ignored) { }
    }

    public static boolean executeComputerUseAction(
            ComputerUseProtocol.ActionCommand cmd,
            EvoxaUIHierarchyInspector.UiNodeSnapshot targetNode,
            EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        EvoxaA11yService s = instance;
        if (s == null || cmd == null) return false;
        DisplayMetrics dm = s.getResources().getDisplayMetrics();
        int sw = dm != null ? Math.max(360, dm.widthPixels) : 1080;
        int sh = dm != null ? Math.max(640, dm.heightPixels) : 2400;

        String c = cmd.command;
        if ("go_back".equals(c)) return s.performGlobalAction(GLOBAL_ACTION_BACK);
        if ("go_home".equals(c)) return s.performGlobalAction(GLOBAL_ACTION_HOME);
        if ("open_recents".equals(c)) return s.performGlobalAction(GLOBAL_ACTION_RECENTS);

        if ("click_element".equals(c)) {
            lastDispatchMethod = "";
            String closeTarget = cmd.args.optString("target", "");
            if (targetNode != null && targetNode.liveNode != null) {
                try { targetNode.liveNode.refresh(); } catch (Exception ignored) { }
                int ncx = clamp(targetNode.centerX(), 8, sw - 8);
                int ncy = clamp(targetNode.centerY(), 8, sh - 8);
                // Live cursor: glide the arrow onto the element, dwell, then act.
                ai.evoxa.app.voice.VisualCursor.animateTo(s, ncx, ncy);
                boolean clicked = s.clickNode(targetNode.liveNode) || s.tapSync(ncx, ncy)
                        || s.swipePx(ncx, ncy, ncx, ncy, 260L);
                if (!clicked && isCloseLikeTarget(closeTarget)) {
                    clicked = s.backFallbackVerified();
                }
                ai.evoxa.app.voice.VisualCursor.hideSoon(s);
                return clicked;
            }
            if (cmd.args.has("x") && cmd.args.has("y")) {
                boolean norm = cmd.args.optBoolean("normalized", true);
                int x = norm ? ComputerUseProtocol.normToPx(cmd.args.optInt("x", 500), sw) : cmd.args.optInt("x", sw / 2);
                int y = norm ? ComputerUseProtocol.normToPx(cmd.args.optInt("y", 500), sh) : cmd.args.optInt("y", sh / 2);
                int cxp = clamp(x, 4, sw - 4);
                int cyp = clamp(y, 4, sh - 4);
                ai.evoxa.app.voice.VisualCursor.animateTo(s, cxp, cyp);
                boolean ok = s.tapSync(cxp, cyp);
                if (!ok && isCloseLikeTarget(closeTarget)) {
                    ok = s.backFallbackVerified();
                }
                ai.evoxa.app.voice.VisualCursor.hideSoon(s);
                return ok;
            }
            String tgt = cmd.args.optString("target", "");
            return !tgt.isEmpty() && (s.clickByText(tgt, false) || s.clickByText(tgt, true));
        }

        if ("focus_element".equals(c)) {
            AccessibilityNodeInfo fn = targetNode != null ? s.resolveLiveEditable(targetNode) : null;
            if (fn != null) {
                return s.ensureNodeFocused(fn, targetNode);
            }
            if (targetNode != null && targetNode.liveNode != null) {
                boolean ok = false;
                try { ok = targetNode.liveNode.performAction(AccessibilityNodeInfo.ACTION_FOCUS); } catch (Exception ignored) { }
                if (!ok) ok = s.clickNode(targetNode.liveNode);
                return ok;
            }
            return false;
        }

        if ("enter_text".equals(c)) {
            String text = cmd.args.optString("text", "");
            boolean submit = cmd.args.optBoolean("submit", false);
            if (targetNode != null) {
                ai.evoxa.app.voice.VisualCursor.animateTo(s,
                        clamp(targetNode.centerX(), 8, sw - 8), clamp(targetNode.centerY(), 8, sh - 8));
            }
            boolean entered = s.enterTextReliable(targetNode, text, submit, snap);
            ai.evoxa.app.voice.VisualCursor.hideSoon(s);
            return entered;
        }

        if ("submit_search".equals(c)) {
            AccessibilityNodeInfo node = targetNode != null ? targetNode.liveNode : null;
            if (node == null) {
                try { node = s.findFocus(AccessibilityNodeInfo.FOCUS_INPUT); } catch (Exception ignored) { }
            }
            return s.triggerImeOrSearchButton(node, snap);
        }

        if ("scroll".equals(c)) {
            String dir = cmd.args.optString("direction", "down").toLowerCase(Locale.ROOT);
            boolean forward = !dir.contains("up") && !dir.contains("left");
            int sx = sw / 2;
            int sy1 = forward ? Math.round(sh * 0.72f) : Math.round(sh * 0.30f);
            int sy2 = forward ? Math.round(sh * 0.28f) : Math.round(sh * 0.74f);
            // Live cursor: travel to the swipe start, then ride the swipe.
            ai.evoxa.app.voice.VisualCursor.animateTo(s, sx, sy1);
            ai.evoxa.app.voice.VisualCursor.followPath(s, sx, sy1, sx, sy2, 320L);
            List<AccessibilityNodeInfo> roots = s.allRoots();
            for (int i = 0; i < roots.size(); i++) {
                AccessibilityNodeInfo sc = s.findScrollable(roots.get(i), 0);
                if (sc != null && sc.performAction(forward
                        ? AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
                        : AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)) {
                    ai.evoxa.app.voice.VisualCursor.hideSoon(s);
                    return true;
                }
            }
            boolean swiped = s.swipePx(sx, sy1, sx, sy2, 320L);
            ai.evoxa.app.voice.VisualCursor.hideSoon(s);
            return swiped;
        }

        if ("swipe".equals(c)) {
            boolean norm = cmd.args.optBoolean("normalized", true);
            int x1 = norm ? ComputerUseProtocol.normToPx(cmd.args.optInt("x1", 500), sw) : cmd.args.optInt("x1", sw / 2);
            int y1 = norm ? ComputerUseProtocol.normToPx(cmd.args.optInt("y1", 700), sh) : cmd.args.optInt("y1", sh * 2 / 3);
            int x2 = norm ? ComputerUseProtocol.normToPx(cmd.args.optInt("x2", 500), sw) : cmd.args.optInt("x2", sw / 2);
            int y2 = norm ? ComputerUseProtocol.normToPx(cmd.args.optInt("y2", 300), sh) : cmd.args.optInt("y2", sh / 3);
            int gx1 = clamp(x1, 4, sw - 4);
            int gy1 = clamp(y1, 4, sh - 4);
            int gx2 = clamp(x2, 4, sw - 4);
            int gy2 = clamp(y2, 4, sh - 4);
            ai.evoxa.app.voice.VisualCursor.animateTo(s, gx1, gy1);
            ai.evoxa.app.voice.VisualCursor.followPath(s, gx1, gy1, gx2, gy2, 340L);
            boolean swiped = s.swipePx(gx1, gy1, gx2, gy2, 340L);
            ai.evoxa.app.voice.VisualCursor.hideSoon(s);
            return swiped;
        }

        return false;
    }

    private boolean triggerImeOrSearchButton(AccessibilityNodeInfo inputNode,
                                             EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        if (inputNode != null && Build.VERSION.SDK_INT >= 30) {
            try {
                if (inputNode.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) {
                    return true;
                }
            } catch (Throwable ignored) { }
        }
        if (snap != null) {
            String[] labels = {"search button", "search", "submit", "go", "done"};
            for (int i = 0; i < labels.length; i++) {
                ai.evoxa.app.computeruse.EvoxaElementMatcher.MatchResult m =
                        ai.evoxa.app.computeruse.EvoxaElementMatcher.findBest(snap, labels[i], false, true);
                if (m.found && m.best != null && !m.best.editable && m.best.liveNode != null) {
                    if (clickNode(m.best.liveNode)) return true;
                }
            }
        }
        return false;
    }

    private AccessibilityNodeInfo findScrollable(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 24) return null;
        try {
            if (node.isVisibleToUser() && node.isScrollable()) return node;
            int n = node.getChildCount();
            for (int i = 0; i < n; i++) {
                AccessibilityNodeInfo hit = findScrollable(node.getChild(i), depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private boolean swipePx(int x1, int y1, int x2, int y2, long durMs) {
        if (Build.VERSION.SDK_INT < 24) return false;
        try {
            Path p = new Path();
            p.moveTo(x1, y1);
            p.lineTo(x2, y2);
            GestureDescription g = new GestureDescription.Builder()
                    .addStroke(new GestureDescription.StrokeDescription(p, 0, Math.max(120L, durMs)))
                    .build();
            if (Looper.myLooper() == Looper.getMainLooper()) {
                return dispatchGesture(g, null, null);
            }
            final boolean[] done = {false};
            final CountDownLatch latch = new CountDownLatch(1);
            ai.evoxa.app.voice.VoiceFloatingControls.setOverlayTouchable(false);
            try {
                Thread.sleep(80L);
                boolean queued = dispatchGesture(g, new GestureResultCallback() {
                    @Override public void onCompleted(GestureDescription gd) { done[0] = true; latch.countDown(); }
                    @Override public void onCancelled(GestureDescription gd) { done[0] = false; latch.countDown(); }
                }, ensureGestureHandler());
                if (!queued) return false;
                latch.await(1100L, TimeUnit.MILLISECONDS);
                return done[0];
            } finally {
                ai.evoxa.app.voice.VoiceFloatingControls.setOverlayTouchable(true);
            }
        } catch (Exception e) {
            return false;
        }
    }

    /** Re-acquires an actual live editable EditText node (drilling into wrappers & focused input). */
    private AccessibilityNodeInfo resolveLiveEditable(EvoxaUIHierarchyInspector.UiNodeSnapshot targetNode) {
        try {
            AccessibilityNodeInfo focused = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (focused != null && isUsable(focused) && (focused.isEditable() || isEditClass(focused))) {
                return focused;
            }
        } catch (Exception ignored) { }

        if (targetNode != null && targetNode.liveNode != null) {
            AccessibilityNodeInfo n = targetNode.liveNode;
            try { n.refresh(); } catch (Exception ignored) { }
            if (n.isEditable() || isEditClass(n)) return n;
            AccessibilityNodeInfo nested = findFirstEditableDescendant(n, 0);
            if (nested != null) return nested;
        }

        List<AccessibilityNodeInfo> roots = allRoots();
        for (int i = 0; i < roots.size(); i++) {
            AccessibilityNodeInfo ed = findFirstEditableDescendant(roots.get(i), 0);
            if (ed != null) return ed;
        }
        return targetNode != null ? targetNode.liveNode : null;
    }

    private AccessibilityNodeInfo findFirstEditableDescendant(AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 24) return null;
        try {
            if (n.isVisibleToUser() && n.isEnabled() && (n.isEditable() || isEditClass(n))) return n;
            int cnt = n.getChildCount();
            for (int i = 0; i < cnt; i++) {
                AccessibilityNodeInfo hit = findFirstEditableDescendant(n.getChild(i), depth + 1);
                if (hit != null) return hit;
            }
        } catch (Exception ignored) { }
        return null;
    }

    private static boolean isEditClass(AccessibilityNodeInfo n) {
        CharSequence cls = n.getClassName();
        String s = cls == null ? "" : cls.toString().toLowerCase(Locale.ROOT);
        return s.endsWith("edittext") || s.contains("autocompletetextview") || s.contains("search");
    }

    private boolean ensureNodeFocused(AccessibilityNodeInfo node, EvoxaUIHierarchyInspector.UiNodeSnapshot snap) {
        if (node == null) return false;
        try { node.refresh(); } catch (Exception ignored) { }
        if (node.isFocused()) return true;
        boolean clicked = clickNode(node);
        sleepQuiet(150);
        try { node.refresh(); } catch (Exception ignored) { }
        if (node.isFocused()) return true;
        try { node.performAction(AccessibilityNodeInfo.ACTION_FOCUS); } catch (Exception ignored) { }
        sleepQuiet(140);
        try { node.refresh(); } catch (Exception ignored) { }
        if (node.isFocused()) return true;
        if (snap != null && snap.width() > 0 && snap.height() > 0) {
            tapSync(snap.centerX(), snap.centerY());
            sleepQuiet(160);
            try { node.refresh(); } catch (Exception ignored) { }
        }
        return clicked || node.isFocused();
    }

    private boolean enterTextReliable(EvoxaUIHierarchyInspector.UiNodeSnapshot targetNode,
                                      String text, boolean submit,
                                      EvoxaUIHierarchyInspector.ScreenSnapshot snap) {
        AccessibilityNodeInfo node = resolveLiveEditable(targetNode);
        if (node == null) return false;
        ensureNodeFocused(node, targetNode);

        // Strategy 1: Standard ACTION_SET_TEXT with real readback verification (!isShowingHintText)
        if (setText(node, text)) {
            sleepQuiet(220);
            if (verifyNodeTextContains(node, text)) {
                if (submit) {
                    sleepQuiet(120);
                    triggerImeOrSearchButton(node, inspectCurrentScreen());
                }
                return true;
            }
        }

        // Strategy 2: Re-acquire fresh focused input after click (handles WhatsApp/JioHotstar wrappers) & retry SET_TEXT
        node = resolveLiveEditable(null);
        if (node != null) {
            ensureNodeFocused(node, null);
            if (setText(node, text)) {
                sleepQuiet(220);
                if (verifyNodeTextContains(node, text)) {
                    if (submit) triggerImeOrSearchButton(node, inspectCurrentScreen());
                    return true;
                }
            }

            // Strategy 3: Clipboard + ACTION_PASTE fallback (handles Jetpack Compose / custom inputs)
            if (pasteViaClipboard(node, text)) {
                sleepQuiet(220);
                if (verifyNodeTextContains(node, text)) {
                    if (submit) triggerImeOrSearchButton(node, inspectCurrentScreen());
                    return true;
                }
            }
        }
        return false;
    }

    private boolean verifyNodeTextContains(AccessibilityNodeInfo node, String expected) {
        if (node == null) return false;
        try {
            node.refresh();
            if (Build.VERSION.SDK_INT >= 26 && node.isShowingHintText()) return false;
            String actual = norm(textOf(node)).toLowerCase(Locale.ROOT);
            String want = norm(expected).toLowerCase(Locale.ROOT);
            return !want.isEmpty() && actual.contains(want);
        } catch (Exception e) {
            return false;
        }
    }

    private boolean pasteViaClipboard(AccessibilityNodeInfo node, String text) {
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm == null) return false;
            ClipData prev = cm.hasPrimaryClip() ? cm.getPrimaryClip() : null;
            cm.setPrimaryClip(ClipData.newPlainText("evoxa_input", text == null ? "" : text));
            node.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
            Bundle sel = new Bundle();
            sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0);
            sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT,
                    Math.max(0, textOf(node).length()));
            node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel);
            boolean pasted = node.performAction(AccessibilityNodeInfo.ACTION_PASTE);
            if (prev != null) {
                handler.postDelayed(() -> {
                    try { cm.setPrimaryClip(prev); } catch (Exception ignored) { }
                }, 400L);
            }
            return pasted;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void sleepQuiet(long ms) {
        try { Thread.sleep(Math.max(40L, ms)); } catch (InterruptedException ignored) { }
    }

    public static String captureMaskedBitmapBase64(final List<Rect> secureMasks, final int maxEdge) {
        final EvoxaA11yService s = instance;
        if (s == null || Build.VERSION.SDK_INT < 30) return "";
        return Api30ShotHelper.capture(s, CU_SHOT_EXEC, secureMasks, maxEdge);
    }

    private static final class Api30ShotHelper {
        static String capture(AccessibilityService s, Executor exec, final List<Rect> secureMasks, final int maxEdge) {
            final String[] holder = {""};
            final CountDownLatch latch = new CountDownLatch(1);
            try {
                DisplayMetrics dm = s.getResources().getDisplayMetrics();
                final int sw = dm != null ? Math.max(360, dm.widthPixels) : 1080;
                final int sh = dm != null ? Math.max(640, dm.heightPixels) : 2400;
                TakeScreenshotCallback cb = new TakeScreenshotCallback() {
                    @Override
                    public void onSuccess(ScreenshotResult sr) {
                        Bitmap raw = null;
                        Bitmap masked = null;
                        try {
                            raw = Bitmap.wrapHardwareBuffer(sr.getHardwareBuffer(), sr.getColorSpace());
                            if (raw != null) {
                                Bitmap soft = raw.copy(Bitmap.Config.ARGB_8888, false);
                                raw.recycle();
                                if (soft != null) {
                                    masked = EvoxaScreenCaptureEngine.downscaleAndMask(soft, maxEdge, secureMasks, sw, sh);
                                    soft.recycle();
                                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                                    masked.compress(Bitmap.CompressFormat.JPEG, 68, baos);
                                    holder[0] = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                                }
                            }
                        } catch (Throwable ignored) {
                        } finally {
                            if (masked != null && !masked.isRecycled()) masked.recycle();
                            try { sr.getHardwareBuffer().close(); } catch (Exception ignored) { }
                            latch.countDown();
                        }
                    }
                    @Override
                    public void onFailure(int errorCode) {
                        latch.countDown();
                    }
                };
                s.takeScreenshot(Display.DEFAULT_DISPLAY, exec, cb);
                latch.await(1200L, TimeUnit.MILLISECONDS);
            } catch (Throwable ignored) { }
            return holder[0];
        }
    }

    private static int clamp(int v, int lo, int hi) {
        return Math.max(lo, Math.min(hi, v));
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
