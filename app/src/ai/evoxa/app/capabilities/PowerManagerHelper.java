package ai.evoxa.app.capabilities;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.BatteryManager;
import android.os.PowerManager;
import android.provider.Settings;

import ai.evoxa.app.EvoxaA11yService;

/**
 * Module 5 — Power: battery/charging/health/temperature status from the
 * sticky BATTERY_CHANGED broadcast, lock screen and power dialog through
 * the Accessibility service (no device-admin privileges), and the system
 * Battery Saver settings screen.
 */
public final class PowerManagerHelper {

    private PowerManagerHelper() { }

    public static CapabilityResult getBatteryAndPowerStatus(Context ctx) {
        try {
            Intent sticky = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (sticky == null) return CapabilityResult.failure("Battery information is unavailable.");
            int level = sticky.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = sticky.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            int percent = (level < 0 || scale <= 0) ? -1 : Math.round(level * 100f / scale);
            int plugged = sticky.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
            int status = sticky.getIntExtra(BatteryManager.EXTRA_STATUS, BatteryManager.BATTERY_STATUS_UNKNOWN);
            int health = sticky.getIntExtra(BatteryManager.EXTRA_HEALTH, BatteryManager.BATTERY_HEALTH_UNKNOWN);
            int tempTenths = sticky.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Integer.MIN_VALUE);
            boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                    || status == BatteryManager.BATTERY_STATUS_FULL;
            String source;
            if (plugged == 0) source = "discharging";
            else if ((plugged & BatteryManager.BATTERY_PLUGGED_AC) != 0) source = "AC power";
            else if ((plugged & BatteryManager.BATTERY_PLUGGED_USB) != 0) source = "USB";
            else if ((plugged & BatteryManager.BATTERY_PLUGGED_WIRELESS) != 0) source = "wireless charging";
            else if ((plugged & BatteryManager.BATTERY_PLUGGED_DOCK) != 0) source = "dock";
            else source = "plugged in";
            boolean saver = false;
            String saverState = "unknown";
            try {
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    saver = pm.isPowerSaveMode();
                    saverState = saver ? "on" : "off";
                }
            } catch (Throwable ignored) { }
            double tempC = tempTenths == Integer.MIN_VALUE ? Double.NaN : tempTenths / 10.0;
            StringBuilder spoken = new StringBuilder("Battery ");
            if (percent < 0) spoken.append("level unknown");
            else spoken.append("is ").append(percent).append("%");
            if (status == BatteryManager.BATTERY_STATUS_FULL) spoken.append(" and fully charged");
            else if (charging) spoken.append(" and charging");
            else spoken.append(" (").append(source).append(")");
            spoken.append(", health ").append(healthName(health));
            if (!Double.isNaN(tempC)) spoken.append(", temperature ").append(tempC).append(" degrees");
            spoken.append(", battery saver ").append(saverState).append(".");

            return CapabilityResult.success(spoken.toString(), CapabilityResult.data(
                    "percent", percent,
                    "charging", charging,
                    "plugged", source,
                    "health", healthName(health),
                    "temperatureC", Double.isNaN(tempC) ? null : tempC,
                    "batterySaver", saverState));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not read the battery status.");
        }
    }

    public static CapabilityResult lockScreen(Context ctx) {
        if (EvoxaA11yService.performGlobalActionByName("lock_screen")) {
            // The screen is about to go dark; keep the spoken line short.
            return CapabilityResult.success("Locking now.",
                    CapabilityResult.data("action", "lock_screen"));
        }
        return a11yBlocked("lock the screen");
    }

    public static CapabilityResult openPowerDialog(Context ctx) {
        if (EvoxaA11yService.performGlobalActionByName("power_dialog")) {
            return CapabilityResult.success("Power menu opened.",
                    CapabilityResult.data("action", "power_dialog"));
        }
        return a11yBlocked("open the power menu");
    }

    public static CapabilityResult openBatterySaverSettings(Context ctx) {
        String[] actions = {
                Settings.ACTION_BATTERY_SAVER_SETTINGS,
                Intent.ACTION_POWER_USAGE_SUMMARY
        };
        for (String action : actions) {
            try {
                Intent intent = new Intent(action);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                return CapabilityResult.success("Opened battery settings.",
                        CapabilityResult.data("action", action));
            } catch (Exception ignored) { }
        }
        return CapabilityResult.failure("Could not open battery settings.");
    }

    private static CapabilityResult a11yBlocked(String action) {
        if (!CapabilityPermissionsChecker.isAccessibilityReady()) {
            return CapabilityResult.permissionRequired("ACCESSIBILITY",
                    Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "I need Evoxa's Accessibility service to " + action
                            + ". Enable \"Evoxa\" in Accessibility settings, then ask again.");
        }
        return CapabilityResult.failure(
                "The Accessibility service refused to " + action + " (some phones block this action).");
    }

    private static String healthName(int health) {
        switch (health) {
            case BatteryManager.BATTERY_HEALTH_GOOD: return "good";
            case BatteryManager.BATTERY_HEALTH_OVERHEAT: return "overheated";
            case BatteryManager.BATTERY_HEALTH_DEAD: return "dead";
            case BatteryManager.BATTERY_HEALTH_OVER_VOLTAGE: return "over voltage";
            case BatteryManager.BATTERY_HEALTH_UNSPECIFIED_FAILURE: return "failure";
            case BatteryManager.BATTERY_HEALTH_COLD: return "cold";
            default: return "unknown";
        }
    }
}
