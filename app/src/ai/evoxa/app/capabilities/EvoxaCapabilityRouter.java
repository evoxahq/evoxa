package ai.evoxa.app.capabilities;

import android.content.Context;

import org.json.JSONObject;

/**
 * Central dispatcher for the 8 native capabilities. The JS bridge calls
 * {@code capability(toolName, jsonArgs)}; this router maps the tool name to
 * the matching manager and always returns a {@link CapabilityResult} JSON
 * string — it never throws, so a bad tool call can never crash a turn.
 *
 * <p>Tool names are stable: the JS system prompt teaches exactly these
 * (see TOOL_HELP in ai.js), and execTool forwards them unchanged.</p>
 */
public final class EvoxaCapabilityRouter {

    private EvoxaCapabilityRouter() { }

    public static String handle(Context ctx, String toolName, JSONObject args) {
        try {
            CapabilityResult result = dispatch(ctx, toolName == null ? "" : toolName.trim(), args);
            if (result == null) return CapabilityResult.failure("unknown capability").toJson();
            return result.toJson();
        } catch (Throwable t) {
            String m = t.getMessage();
            return CapabilityResult.failure("capability failed: "
                    + (m == null || m.isEmpty() ? t.getClass().getSimpleName() : m)).toJson();
        }
    }

    private static CapabilityResult dispatch(Context ctx, String tool, JSONObject args) {
        JSONObject a = args == null ? new JSONObject() : args;
        switch (tool) {
            // Module 1 — apps & navigation
            case "app_open":
                return AppControlManager.openApp(ctx, arg(a, "q", "query", "app", "name"));
            case "app_list":
                return AppControlManager.listInstalledApps(ctx, arg(a, "filter", "q", "query"),
                        intArg(a, "limit", 100));
            case "app_info":
                return AppControlManager.openAppInfo(ctx, arg(a, "q", "query", "app", "name"));
            case "nav":
                return AppControlManager.navigate(ctx, arg(a, "action", "direction"));
            case "nav_home":
                return AppControlManager.navigate(ctx, "home");
            case "nav_back":
                return AppControlManager.navigate(ctx, "back");
            case "nav_recents":
                return AppControlManager.navigate(ctx, "recents");

            // Module 2 — browser
            case "browser_open_url":
            case "browser_open":
                return BrowserManager.openUrl(ctx, arg(a, "url", "link"));
            case "browser_search":
            case "web_search_open":
                return BrowserManager.webSearch(ctx, arg(a, "query", "q"),
                        arg(a, "engine", "provider"));
            case "browser_custom_tab":
            case "browser_tab":
                return BrowserManager.openCustomTab(ctx, arg(a, "url", "link"));

            // Module 3 — volume
            case "volume_status":
                return VolumeManagerHelper.getVolumeStatus(ctx);
            case "volume_set":
                return VolumeManagerHelper.setVolume(ctx, arg(a, "stream", "type"),
                        intArg(a, "percent", intArg(a, "levelPercent", 50)),
                        boolArg(a, "showUi", true));
            case "volume_adjust":
                return VolumeManagerHelper.adjustVolume(ctx, arg(a, "stream", "type"),
                        arg(a, "direction", "action"));

            // Module 4 — brightness
            case "brightness_get":
                return BrightnessManagerHelper.getBrightness(ctx);
            case "brightness_set":
                return BrightnessManagerHelper.setBrightness(ctx,
                        intArg(a, "percent", intArg(a, "level", 50)));
            case "brightness_auto":
                return BrightnessManagerHelper.setAutoBrightness(ctx, boolArg(a, "on", boolArg(a, "enabled", true)));
            case "brightness_adjust":
                return BrightnessManagerHelper.adjustBrightness(ctx, arg(a, "direction", "action"));

            // Module 5 — power
            case "power_status":
                return PowerManagerHelper.getBatteryAndPowerStatus(ctx);
            case "power_lock":
            case "lock_screen":
                return PowerManagerHelper.lockScreen(ctx);
            case "power_dialog":
                return PowerManagerHelper.openPowerDialog(ctx);
            case "power_battery_saver":
            case "battery_saver_settings":
                return PowerManagerHelper.openBatterySaverSettings(ctx);

            // Module 6 — files & storage
            case "files_storage":
            case "storage_summary":
                return FileManagerHelper.getStorageSummary(ctx);
            case "files_search":
                return FileManagerHelper.searchFiles(ctx, arg(a, "query", "q", "name"),
                        arg(a, "category", "type"), intArg(a, "limit", 15));
            case "files_recent":
                return FileManagerHelper.getRecentFiles(ctx, intArg(a, "limit", 10));
            case "files_open":
            case "file_open":
                return FileManagerHelper.openFile(ctx, arg(a, "uri", "url", "path"));

            // Module 7 — screenshot
            case "screenshot_capture":
            case "screenshot":
            case "take_screenshot":
                return ScreenshotManagerHelper.capture(ctx, boolArg(a, "analyze", boolArg(a, "analyse", false)));

            // Module 8 — clipboard
            case "clipboard_copy":
                return ClipboardManagerHelper.copyToClipboard(ctx,
                        arg(a, "text", "value"), arg(a, "label"));
            case "clipboard_read":
                return ClipboardManagerHelper.readClipboard(ctx);
            case "clipboard_clear":
                return ClipboardManagerHelper.clearClipboard(ctx);

            // Permissions status / settings
            case "capabilities_status":
                return CapabilityPermissionsChecker.status(ctx);
            case "capability_settings":
            case "open_capability_settings":
                boolean opened = CapabilityPermissionsChecker.openSettings(ctx,
                        arg(a, "permission", "name", "capability"));
                return opened
                        ? CapabilityResult.success("Opened the settings screen for that permission.")
                        : CapabilityResult.failure("Could not open that settings screen.");

            // Module 9 — EVOXA 10.0 Computer Use & Skydive Live Mode
            case "cu_configure":
            case "cu_status":
            case "cu_inspect":
            case "cu_find":
            case "cu_execute":
            case "cu_lock_task":
            case "cu_unlock_task":
            case "cu_stop":
            case "cu_pause":
            case "cu_resume":
            case "cu_approve_confirm":
            case "cu_annotate":
            case "cu_clear_annotations":
            case "cu_hud_update":
            case "cu_start_projection":
            case "cu_stop_projection":
            case "cu_screen_frame":
                return ai.evoxa.app.computeruse.EvoxaComputerUseEngine.dispatch(ctx, tool, a);

            case "brain_list_status":
            case "brain_configure":
            case "brain_disconnect":
            case "brain_test":
            case "brain_start_turn":
            case "brain_poll_turn":
            case "brain_cancel_turn":
                return ai.evoxa.app.brains.EvoxaAgentBrainHub.get().dispatch(ctx, tool, a);

            default:
                return CapabilityResult.failure("unknown capability: " + tool);
        }
    }

    private static String arg(JSONObject a, String... keys) {
        for (String key : keys) {
            try {
                if (a.has(key) && !a.isNull(key)) {
                    String v = a.optString(key, "");
                    if (v != null && !v.trim().isEmpty()) return v;
                }
            } catch (Exception ignored) { }
        }
        return "";
    }

    private static int intArg(JSONObject a, String key, int fallback) {
        try {
            if (a.has(key)) return a.optInt(key, fallback);
        } catch (Exception ignored) { }
        return fallback;
    }

    private static boolean boolArg(JSONObject a, String key, boolean fallback) {
        try {
            if (a.has(key)) return a.optBoolean(key, fallback);
        } catch (Exception ignored) { }
        return fallback;
    }
}
