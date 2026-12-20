package ai.evoxa.app.capabilities;

import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import ai.evoxa.app.EvoxaA11yService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/**
 * Reports, per capability, whether it is READY or NEEDS_PERMISSION, and can
 * launch the exact Android Settings screen that grants a missing permission.
 * Nothing here throws: every probe is guarded so the status screen (and the
 * LLM tool that reads it) always gets a clean answer.
 */
public final class CapabilityPermissionsChecker {

    private CapabilityPermissionsChecker() { }

    public static boolean canWriteSettings(Context ctx) {
        try {
            return Settings.System.canWrite(ctx);
        } catch (Throwable e) {
            return false;
        }
    }

    public static boolean isAccessibilityReady() {
        try {
            return EvoxaA11yService.isConnected();
        } catch (Throwable e) {
            return false;
        }
    }

    public static boolean isNotificationPolicyGranted(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.isNotificationPolicyAccessGranted();
        } catch (Throwable e) {
            return false;
        }
    }

    /** Media/files access for MediaStore searches on this Android version. */
    public static boolean hasMediaFilesAccess(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                return granted(ctx, android.Manifest.permission.READ_MEDIA_IMAGES)
                        || granted(ctx, android.Manifest.permission.READ_MEDIA_VIDEO)
                        || granted(ctx, android.Manifest.permission.READ_MEDIA_AUDIO);
            }
            if (Build.VERSION.SDK_INT >= 29) {
                // Scoped storage already exposes media (and downloads the user
                // reaches through MediaStore) without a runtime grant.
                return true;
            }
            return granted(ctx, android.Manifest.permission.READ_EXTERNAL_STORAGE);
        } catch (Throwable e) {
            return false;
        }
    }

    private static boolean granted(Context ctx, String permission) {
        try {
            return ctx.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable e) {
            return false;
        }
    }

    public static CapabilityResult status(Context ctx) {
        JSONArray caps = new JSONArray();
        int ready = 0;
        ready += add(caps, "volume", true, "", "",
                "Media/ring/alarm/notification/call volumes");
        boolean write = canWriteSettings(ctx);
        ready += add(caps, "brightness", write, "WRITE_SETTINGS",
                Settings.ACTION_MANAGE_WRITE_SETTINGS,
                "Set screen brightness and auto-brightness");
        boolean a11y = isAccessibilityReady();
        ready += add(caps, "accessibility", a11y, "ACCESSIBILITY",
                Settings.ACTION_ACCESSIBILITY_SETTINGS,
                "Navigation actions, lock screen, power dialog, screenshots");
        ready += add(caps, "screenshot", a11y, "ACCESSIBILITY",
                Settings.ACTION_ACCESSIBILITY_SETTINGS,
                "Capture the screen through the Accessibility service");
        boolean files = hasMediaFilesAccess(ctx);
        ready += add(caps, "files", files, "MEDIA_FILES",
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                "Search and open files in Downloads/Documents/media");
        boolean notif = notificationsEnabled(ctx);
        ready += add(caps, "notifications", notif, "POST_NOTIFICATIONS",
                Settings.ACTION_APP_NOTIFICATION_SETTINGS,
                "Post notifications");
        boolean dnd = isNotificationPolicyGranted(ctx);
        ready += add(caps, "do_not_disturb", dnd, "NOTIFICATION_POLICY",
                Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS,
                "Adjust ringer/notification behaviour under Do Not Disturb");
        ready += add(caps, "apps", true, "", "", "Open, list and inspect installed apps");
        ready += add(caps, "browser", true, "", "", "Open URLs and web searches");
        ready += add(caps, "clipboard", true, "", "",
                "Copy text; reading works while Evoxa is in the foreground");
        ready += add(caps, "battery_info", true, "", "", "Battery and power status");

        int total = caps.length();
        int needs = total - ready;
        String message = needs == 0
                ? "All " + total + " capabilities are ready."
                : ready + " of " + total + " capabilities ready; " + needs + " need a permission.";
        return CapabilityResult.success(message, CapabilityResult.data(
                "capabilities", caps,
                "readyCount", ready,
                "needsPermissionCount", needs));
    }

    public static String statusJson(Context ctx) {
        try {
            return status(ctx).toJson();
        } catch (Throwable e) {
            return CapabilityResult.failure("permission check failed").toJson();
        }
    }

    private static boolean notificationsEnabled(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm != null && nm.areNotificationsEnabled();
        } catch (Throwable e) {
            return false;
        }
    }

    private static int add(JSONArray caps, String name, boolean isReady,
                           String permission, String settingsAction, String hint) {
        JSONObject o = new JSONObject();
        CapabilityResult.put(o, "capability", name);
        CapabilityResult.put(o, "status", isReady ? "READY" : "NEEDS_PERMISSION");
        CapabilityResult.put(o, "ready", isReady);
        CapabilityResult.put(o, "permission", permission);
        CapabilityResult.put(o, "settingsAction", settingsAction);
        CapabilityResult.put(o, "hint", hint);
        caps.put(o);
        return isReady ? 1 : 0;
    }

    /**
     * Opens the exact Settings screen for a named permission. Accepts
     * brightness/write_settings, accessibility, notifications, dnd/files
     * aliases. Returns false only when no screen could be launched at all.
     */
    public static boolean openSettings(Context ctx, String name) {
        String n = name == null ? "" : name.trim().toLowerCase(Locale.ROOT);
        Intent intent = null;
        try {
            if (n.contains("bright") || n.contains("write")) {
                intent = new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS,
                        Uri.parse("package:" + ctx.getPackageName()));
            } else if (n.contains("accessib") || n.contains("screenshot") || n.contains("lock")) {
                intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            } else if (n.contains("dnd") || n.contains("policy") || n.contains("disturb")) {
                intent = new Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS);
            } else if (n.contains("notif")) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else if (n.contains("batter")) {
                intent = new Intent(Settings.ACTION_BATTERY_SAVER_SETTINGS);
            } else if (n.contains("file") || n.contains("media") || n.contains("storage")) {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + ctx.getPackageName()));
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + ctx.getPackageName()));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            return true;
        } catch (Throwable e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + ctx.getPackageName()));
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
                return true;
            } catch (Throwable ignored) {
                return false;
            }
        }
    }
}
