package ai.evoxa.app;

import android.app.SearchManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.AlarmClock;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Deep actions inside real apps: incognito browsing, in-app search, alarms and
 * timers in the user's clock app, launching a package, and explicit UI steps.
 *
 * Everything is intent-first. Only when an app exposes no public intent (Chrome
 * incognito is the notable one) do we ask the accessibility service to tap the
 * app's own menu, and only because Evoxa just opened that app itself.
 */
public final class AppActions {

    private static final String CHROME = "com.android.chrome";
    private static final String BRAVE = "com.brave.browser";
    private static final String EDGE = "com.microsoft.emmx";
    private static final String SAMSUNG = "com.sec.android.app.sbrowser";
    private static final String FIREFOX = "org.mozilla.firefox";
    private static final String GOOGLE = "com.google.android.googlequicksearchbox";

    private static final String[] CLOCKS = {
            "com.google.android.deskclock",
            "com.android.deskclock",
            "com.sec.android.app.clockpackage",
            "com.coloros.alarmclock",
            "com.oplus.alarmclock",
            "com.miui.clock",
            "com.oneplus.clock",
            "com.transsion.clock",
            "com.bbk.clock"
    };

    private AppActions() { }

    public static String handle(Context ctx, String raw) {
        JSONObject req;
        try {
            req = new JSONObject(raw == null || raw.trim().isEmpty() ? "{}" : raw);
        } catch (Exception e) {
            return err("bad-request");
        }
        String type = req.optString("type", "").toLowerCase(Locale.ROOT);
        try {
            if ("incognito".equals(type) || "private".equals(type)) return incognito(ctx, req);
            if ("search".equals(type) || "google".equals(type)) return search(ctx, req);
            if ("alarm".equals(type) || "set_alarm".equals(type)) return alarm(ctx, req);
            if ("timer".equals(type) || "set_timer".equals(type)) return timer(ctx, req);
            if ("open".equals(type) || "launch".equals(type)) return open(ctx, req);
            if ("clock".equals(type) || "alarms".equals(type)) return clock(ctx);
            if ("ui".equals(type) || "steps".equals(type)) return ui(ctx, req);
            return err("unknown-action");
        } catch (Exception e) {
            return err(String.valueOf(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        }
    }

    // ------------------------------------------------------------- incognito

    private static String incognito(Context ctx, JSONObject req) {
        String hint = req.optString("app", req.optString("browser", ""));
        String pkg = browserPackage(ctx, hint);
        String url = req.optString("url", "").trim();
        if (url.isEmpty()) url = "https://www.google.com/";
        if (!url.startsWith("http://") && !url.startsWith("https://")
                && !url.startsWith("about:") && !url.startsWith("chrome:")) {
            url = "https://" + url;
        }

        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        if (pkg != null) intent.setPackage(pkg);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        // Documented Chromium extras. Some builds require one spelling, some the
        // other, so set every known variant. Harmless to browsers that ignore it.
        intent.putExtra("com.google.android.apps.chrome.EXTRA_OPEN_NEW_INCOGNITO_TAB", true);
        intent.putExtra("com.android.chrome.EXTRA_OPEN_NEW_INCOGNITO_TAB", true);
        intent.putExtra("com.brave.browser.EXTRA_OPEN_NEW_INCOGNITO_TAB", true);
        intent.putExtra("org.mozilla.firefox.EXTRA_OPEN_NEW_PRIVATE_TAB", true);

        boolean started = false;
        try {
            ctx.startActivity(intent);
            started = true;
        } catch (Exception first) {
            try {
                Intent plain = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                if (pkg != null) plain.setPackage(pkg);
                plain.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(plain);
                started = true;
            } catch (Exception ignored) { }
        }
        if (!started) return err("no-browser");

        // Fallback for browsers that ignore third-party incognito extras: tap
        // their own overflow menu. Runs only in the browser we just opened.
        boolean assisted = EvoxaA11yService.openIncognitoTab();

        JSONObject out = ok("incognito");
        put(out, "package", pkg == null ? "" : pkg);
        put(out, "app", pkg == null ? "Browser" : appLabel(ctx, pkg));
        put(out, "url", url);
        put(out, "mode", assisted ? "intent+a11y" : "intent");
        return out.toString();
    }

    private static String browserPackage(Context ctx, String hint) {
        String h = hint == null ? "" : hint.toLowerCase(Locale.ROOT);
        if (h.contains("brave")) return installed(ctx, BRAVE) ? BRAVE : null;
        if (h.contains("edge")) return installed(ctx, EDGE) ? EDGE : null;
        if (h.contains("samsung") || h.contains("internet")) return installed(ctx, SAMSUNG) ? SAMSUNG : null;
        if (h.contains("firefox") || h.contains("mozilla")) return installed(ctx, FIREFOX) ? FIREFOX : null;
        if (h.contains("chrome")) return installed(ctx, CHROME) ? CHROME : null;
        if (installed(ctx, CHROME)) return CHROME;
        if (installed(ctx, BRAVE)) return BRAVE;
        if (installed(ctx, EDGE)) return EDGE;
        if (installed(ctx, SAMSUNG)) return SAMSUNG;
        if (installed(ctx, FIREFOX)) return FIREFOX;
        // Let Android choose the default browser.
        return null;
    }

    // ---------------------------------------------------------------- search

    private static String search(Context ctx, JSONObject req) {
        String query = req.optString("query", req.optString("q", "")).trim();
        if (query.isEmpty()) return err("empty-query");
        String hint = req.optString("app", "").toLowerCase(Locale.ROOT);
        boolean googleApp = installed(ctx, GOOGLE)
                && (hint.isEmpty() || hint.contains("google") || hint.contains("search"));

        if (googleApp) {
            try {
                Intent i = new Intent(Intent.ACTION_WEB_SEARCH);
                i.setPackage(GOOGLE);
                i.putExtra(SearchManager.QUERY, query);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
                JSONObject out = ok("search");
                put(out, "app", "Google");
                put(out, "mode", "google-app");
                put(out, "query", query);
                return out.toString();
            } catch (Exception ignored) { }
        }

        try {
            Intent i = new Intent(Intent.ACTION_WEB_SEARCH);
            i.putExtra(SearchManager.QUERY, query);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            JSONObject out = ok("search");
            put(out, "mode", "web-search");
            put(out, "query", query);
            return out.toString();
        } catch (Exception ignored) { }

        try {
            Intent i = new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://www.google.com/search?q=" + Uri.encode(query)));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            JSONObject out = ok("search");
            put(out, "mode", "browser");
            put(out, "query", query);
            return out.toString();
        } catch (Exception e) {
            return err("search-failed");
        }
    }

    // ------------------------------------------------------- alarms / timers

    private static String alarm(Context ctx, JSONObject req) {
        int hour = req.optInt("hour", -1);
        int minute = req.optInt("minute", 0);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return err("bad-time");
        String label = req.optString("label", "Evoxa");
        if (label.trim().isEmpty()) label = "Evoxa";

        Intent i = new Intent(AlarmClock.ACTION_SET_ALARM);
        i.putExtra(AlarmClock.EXTRA_HOUR, hour);
        i.putExtra(AlarmClock.EXTRA_MINUTES, minute);
        i.putExtra(AlarmClock.EXTRA_MESSAGE, label);
        i.putExtra(AlarmClock.EXTRA_SKIP_UI, req.optBoolean("skipUi", true));
        i.putExtra(AlarmClock.EXTRA_VIBRATE, true);

        JSONArray days = req.optJSONArray("days");
        ArrayList<Integer> list = new ArrayList<>();
        if (days != null) {
            for (int d = 0; d < days.length(); d++) {
                int day = days.optInt(d, -1);
                if (day >= 1 && day <= 7) list.add(day);
            }
        }
        if (!list.isEmpty()) {
            i.putExtra(AlarmClock.EXTRA_DAYS, list);
        }

        boolean started = start(ctx, i);
        if (!started) {
            // Some OEM clocks expose alarms only through their own activity.
            String pkg = clockPackage(ctx);
            Intent open = new Intent(AlarmClock.ACTION_SHOW_ALARMS);
            if (pkg != null) open.setPackage(pkg);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            started = start(ctx, open);
        }
        if (!started) return err("no-alarm-app");

        JSONObject out = ok("alarm");
        put(out, "hour", hour);
        put(out, "minute", minute);
        put(out, "label", label);
        put(out, "days", list);
        put(out, "package", clockPackage(ctx));
        put(out, "app", clockPackage(ctx) == null ? "Clock" : appLabel(ctx, clockPackage(ctx)));
        return out.toString();
    }

    private static String timer(Context ctx, JSONObject req) {
        int seconds = req.optInt("seconds", 0);
        if (seconds <= 0) return err("bad-duration");
        String label = req.optString("label", "Evoxa timer");
        if (label.trim().isEmpty()) label = "Evoxa timer";

        Intent i = new Intent(AlarmClock.ACTION_SET_TIMER);
        i.putExtra(AlarmClock.EXTRA_LENGTH, seconds);
        i.putExtra(AlarmClock.EXTRA_MESSAGE, label);
        i.putExtra(AlarmClock.EXTRA_SKIP_UI, req.optBoolean("skipUi", true));
        boolean started = start(ctx, i);
        if (!started) {
            String pkg = clockPackage(ctx);
            Intent open = new Intent(AlarmClock.ACTION_SHOW_TIMERS);
            if (pkg != null) open.setPackage(pkg);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            started = start(ctx, open);
        }
        if (!started) return err("no-timer-app");
        JSONObject out = ok("timer");
        put(out, "seconds", seconds);
        put(out, "label", label);
        put(out, "package", clockPackage(ctx));
        return out.toString();
    }

    private static String clock(Context ctx) {
        Intent i = new Intent(AlarmClock.ACTION_SHOW_ALARMS);
        String pkg = clockPackage(ctx);
        if (pkg != null) i.setPackage(pkg);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (!start(ctx, i)) return err("no-clock-app");
        JSONObject out = ok("clock");
        put(out, "package", pkg == null ? "" : pkg);
        put(out, "app", pkg == null ? "Clock" : appLabel(ctx, pkg));
        return out.toString();
    }

    // ----------------------------------------------------------- open / ui

    private static String open(Context ctx, JSONObject req) {
        String pkg = req.optString("package", "");
        if (pkg.isEmpty()) pkg = findAppPackage(ctx, req.optString("app", req.optString("query", "")));
        if (pkg == null || pkg.isEmpty()) return err("app-not-found");
        Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(pkg);
        if (launch == null) return err("not-launchable");
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (!start(ctx, launch)) return err("launch-failed");
        JSONObject out = ok("open");
        put(out, "package", pkg);
        put(out, "app", appLabel(ctx, pkg));
        return out.toString();
    }

    private static String ui(Context ctx, JSONObject req) {
        JSONArray steps = req.optJSONArray("steps");
        if (steps == null) return err("no-steps");
        long delay = req.optLong("delay", 700L);
        boolean ok = EvoxaA11yService.runSteps(steps.toString(), delay);
        if (!ok) return err("accessibility-off");
        JSONObject out = ok("ui");
        put(out, "steps", steps.length());
        return out.toString();
    }

    // ------------------------------------------------------------- helpers

    /** Runs an explicit incognito UI script, used by the AI tool as a fallback. */
    public static String incognitoTap() {
        boolean ok = EvoxaA11yService.openIncognitoTab();
        return ok ? ok("incognito-ui").toString() : err("accessibility-off");
    }

    private static boolean start(Context ctx, Intent i) {
        try {
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean installed(Context ctx, String pkg) {
        try {
            ctx.getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String clockPackage(Context ctx) {
        for (int i = 0; i < CLOCKS.length; i++) {
            if (installed(ctx, CLOCKS[i])) return CLOCKS[i];
        }
        return null;
    }

    private static String findAppPackage(Context ctx, String query) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return null;
        if (installed(ctx, q)) return q;
        String qq = q.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
        PackageManager pm = ctx.getPackageManager();
        Intent main = new Intent(Intent.ACTION_MAIN, null);
        main.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> apps = pm.queryIntentActivities(main, 0);
        String best = null;
        int bestScore = -1;
        for (ResolveInfo ri : apps) {
            String pkg = ri.activityInfo.applicationInfo.packageName;
            String label = String.valueOf(pm.getApplicationLabel(ri.activityInfo.applicationInfo))
                    .toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
            int score = -1;
            if (label.equals(qq) || pkg.equalsIgnoreCase(q)) score = 100;
            else if (label.startsWith(qq) || qq.startsWith(label)) score = 85;
            else if (label.contains(qq)) score = 70;
            else if (qq.contains(label) && label.length() > 2) score = 60;
            if (score > bestScore) {
                bestScore = score;
                best = pkg;
            }
        }
        return bestScore >= 50 ? best : null;
    }

    private static String appLabel(Context ctx, String pkg) {
        try {
            PackageManager pm = ctx.getPackageManager();
            return String.valueOf(pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)));
        } catch (Exception e) {
            return pkg;
        }
    }

    private static JSONObject ok(String type) {
        JSONObject o = new JSONObject();
        put(o, "ok", true);
        put(o, "type", type);
        return o;
    }

    private static String err(String error) {
        JSONObject o = new JSONObject();
        put(o, "ok", false);
        put(o, "error", error == null ? "failed" : error);
        return o.toString();
    }

    private static void put(JSONObject o, String key, Object value) {
        try { o.put(key, value); } catch (Exception ignored) { }
    }
}
