package ai.evoxa.app;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.List;

/**
 * Optional YouTube helper. It only watches YouTube and taps the visible
 * "Skip ad" button, so it keeps working while Evoxa is in the background.
 * It never reads or sends screen content anywhere.
 */
public class EvoxaA11yService extends AccessibilityService {

    private static final String YOUTUBE = "com.google.android.youtube";
    private long lastClickAt = 0L;

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        CharSequence pkg = event.getPackageName();
        if (pkg == null || !YOUTUBE.contentEquals(pkg)) return;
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
    }
}
