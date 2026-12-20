package ai.evoxa.app.capabilities;

import android.content.Context;
import android.provider.Settings;

import java.util.Locale;

/**
 * Module 4 — Screen brightness. Reading is always allowed; writing needs
 * the special "Modify system settings" grant, checked with
 * {@link Settings.System#canWrite} and reported as PermissionRequired with
 * the exact settings action instead of crashing or silently failing.
 */
public final class BrightnessManagerHelper {

    private BrightnessManagerHelper() { }

    public static CapabilityResult getBrightness(Context ctx) {
        try {
            int raw = Settings.System.getInt(ctx.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS);
            int mode = Settings.System.getInt(ctx.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS_MODE);
            int pct = Math.round(Math.max(0, Math.min(255, raw)) * 100f / 255f);
            boolean auto = mode == Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC;
            return CapabilityResult.success(
                    "Brightness is " + pct + "%" + (auto ? " (auto-brightness on)." : "."),
                    CapabilityResult.data("percent", pct, "raw", raw, "auto", auto,
                            "canWrite", CapabilityPermissionsChecker.canWriteSettings(ctx)));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not read the brightness.");
        }
    }

    public static CapabilityResult setBrightness(Context ctx, int percent) {
        CapabilityResult denied = writePermission(ctx, "set the brightness");
        if (denied != null) return denied;
        int pct = Math.max(0, Math.min(100, percent));
        int raw = Math.round(pct * 255f / 100f);
        try {
            Settings.System.putInt(ctx.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
            boolean ok = Settings.System.putInt(ctx.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS, raw);
            if (!ok) return CapabilityResult.failure("The system refused the brightness change.");
            return CapabilityResult.success("Brightness set to " + pct + "%.",
                    CapabilityResult.data("percent", pct, "raw", raw, "auto", false));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not set the brightness.");
        }
    }

    public static CapabilityResult setAutoBrightness(Context ctx, boolean enabled) {
        CapabilityResult denied = writePermission(ctx, enabled
                ? "turn on auto-brightness" : "turn off auto-brightness");
        if (denied != null) return denied;
        try {
            boolean ok = Settings.System.putInt(ctx.getContentResolver(),
                    Settings.System.SCREEN_BRIGHTNESS_MODE,
                    enabled ? Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
                            : Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL);
            if (!ok) return CapabilityResult.failure("The system refused the auto-brightness change.");
            return CapabilityResult.success(enabled ? "Auto-brightness on." : "Auto-brightness off.",
                    CapabilityResult.data("auto", enabled));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not change auto-brightness.");
        }
    }

    public static CapabilityResult adjustBrightness(Context ctx, String direction) {
        CapabilityResult denied = writePermission(ctx, "change the brightness");
        if (denied != null) return denied;
        try {
            int raw = Settings.System.getInt(ctx.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS);
            int pct = Math.round(Math.max(0, Math.min(255, raw)) * 100f / 255f);
            String d = direction == null ? "" : direction.trim().toLowerCase(Locale.ROOT);
            int next;
            if (d.equals("up") || d.equals("increase") || d.equals("brighter")) {
                next = Math.min(100, pct + 10);
            } else if (d.equals("down") || d.equals("decrease") || d.equals("dimmer")) {
                next = Math.max(0, pct - 10);
            } else {
                return CapabilityResult.failure("Direction must be up or down.");
            }
            return setBrightness(ctx, next);
        } catch (Exception e) {
            return CapabilityResult.failure("Could not adjust the brightness.");
        }
    }

    private static CapabilityResult writePermission(Context ctx, String action) {
        if (CapabilityPermissionsChecker.canWriteSettings(ctx)) return null;
        return CapabilityResult.permissionRequired("WRITE_SETTINGS",
                Settings.ACTION_MANAGE_WRITE_SETTINGS,
                "To " + action + ", I need the \"Modify system settings\" permission. "
                        + "Open Settings → Apps → Evoxa → Modify system settings and allow it, then ask again.");
    }
}
