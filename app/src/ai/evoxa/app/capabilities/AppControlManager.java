package ai.evoxa.app.capabilities;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.provider.MediaStore;
import android.provider.Settings;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Module 1 — App control: fuzzy launch by name/alias, installed-app listing,
 * app-info settings page, and accessibility navigation (home/back/recents).
 * Independent of the legacy {@code AppActions.open} path, which stays intact.
 */
public final class AppControlManager {

    private static final Map<String, String> ALIASES = new LinkedHashMap<>();
    static {
        ALIASES.put("yt", "com.google.android.youtube");
        ALIASES.put("youtube", "com.google.android.youtube");
        ALIASES.put("wa", "com.whatsapp");
        ALIASES.put("whatsapp", "com.whatsapp");
        ALIASES.put("w abiz", "com.whatsapp.w4b");
        ALIASES.put("insta", "com.instagram.android");
        ALIASES.put("instagram", "com.instagram.android");
        ALIASES.put("fb", "com.facebook.katana");
        ALIASES.put("facebook", "com.facebook.katana");
        ALIASES.put("messenger", "com.facebook.orca");
        ALIASES.put("tg", "org.telegram.messenger");
        ALIASES.put("telegram", "org.telegram.messenger");
        ALIASES.put("x", "com.twitter.android");
        ALIASES.put("twitter", "com.twitter.android");
        ALIASES.put("gmail", "com.google.android.gm");
        ALIASES.put("mail", "com.google.android.gm");
        ALIASES.put("chrome", "com.android.chrome");
        ALIASES.put("maps", "com.google.android.apps.maps");
        ALIASES.put("gmaps", "com.google.android.apps.maps");
        ALIASES.put("playstore", "com.android.vending");
        ALIASES.put("play store", "com.android.vending");
        ALIASES.put("spotify", "com.spotify.music");
        ALIASES.put("files", "com.google.android.documentsui");
        ALIASES.put("drive", "com.google.android.apps.docs");
        ALIASES.put("gdrive", "com.google.android.apps.docs");
        ALIASES.put("photos", "com.google.android.apps.photos");
        ALIASES.put("clock", "com.google.android.deskclock");
        ALIASES.put("calculator", "com.google.android.calculator");
        ALIASES.put("youtube music", "com.google.android.apps.youtube.music");
        ALIASES.put("yt music", "com.google.android.apps.youtube.music");
        ALIASES.put("jiohotstar", "in.startv.hotstar");
        ALIASES.put("jio hotstar", "in.startv.hotstar");
        ALIASES.put("hotstar", "in.startv.hotstar");
        ALIASES.put("disney+ hotstar", "in.startv.hotstar");
        ALIASES.put("netflix", "com.netflix.mediaclient");
        ALIASES.put("prime video", "com.amazon.avod.thirdpartyclient");
        ALIASES.put("amazon prime", "com.amazon.avod.thirdpartyclient");
        ALIASES.put("messages", "com.google.android.apps.messaging");
        ALIASES.put("sms", "com.google.android.apps.messaging");
        ALIASES.put("contacts", "com.google.android.contacts");
        ALIASES.put("phone", "com.google.android.dialer");
    }

    private AppControlManager() { }

    public static CapabilityResult openApp(Context ctx, String query) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return CapabilityResult.failure("Which app should I open?");
        String key = normalize(q);

        if (key.equals("settings") || key.equals("system settings")) {
            if (start(ctx, new Intent(Settings.ACTION_SETTINGS))) {
                return CapabilityResult.success("Opened Settings.",
                        CapabilityResult.data("app", "Settings", "package", "android.settings"));
            }
            return CapabilityResult.failure("Could not open Settings.");
        }
        if (key.equals("camera")) {
            Intent capture = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            capture.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (start(ctx, capture)) {
                return CapabilityResult.success("Opened the camera.",
                        CapabilityResult.data("app", "Camera", "mode", "capture-intent"));
            }
            // Fall through to the fuzzy launcher match for the Camera app.
        }

        String aliasPkg = ALIASES.get(key);
        if (aliasPkg != null && installed(ctx, aliasPkg)) {
            return openVerified(ctx, aliasPkg, label(ctx, aliasPkg), "alias");
        }
        if ((aliasPkg == null || !installed(ctx, aliasPkg)) && "whatsapp".equals(key)
                && installed(ctx, "com.whatsapp.w4b")) {
            return openVerified(ctx, "com.whatsapp.w4b", "WhatsApp Business", "alias");
        }

        Match match = bestMatch(ctx, q);
        if (match == null) {
            return CapabilityResult.failure("I could not find an app called \"" + q + "\" on this device.");
        }
        if (match.ambiguous != null) {
            return CapabilityResult.success(
                    "Did you mean " + match.ambiguous + "? Say the full name and I will open it.",
                    CapabilityResult.data("ambiguous", true, "candidates", match.candidates));
        }
        return openVerified(ctx, match.pkg, match.label, "fuzzy");
    }

    public static CapabilityResult listInstalledApps(Context ctx, String filter, int limit) {
        String f = filter == null ? "" : normalize(filter);
        int lim = limit <= 0 ? 100 : Math.min(limit, 250);
        PackageManager pm = ctx.getPackageManager();
        List<ResolveInfo> activities = launcherActivities(ctx);
        Map<String, String> byPackage = new LinkedHashMap<>();
        for (ResolveInfo ri : activities) {
            try {
                String pkg = ri.activityInfo.applicationInfo.packageName;
                if (pkg == null || byPackage.containsKey(pkg)) continue;
                String name = String.valueOf(pm.getApplicationLabel(ri.activityInfo.applicationInfo));
                if (!f.isEmpty() && !name.toLowerCase(Locale.ROOT).contains(f)
                        && !pkg.toLowerCase(Locale.ROOT).contains(f)) continue;
                byPackage.put(pkg, name);
            } catch (Exception ignored) { }
        }
        List<Map.Entry<String, String>> entries = new ArrayList<>(byPackage.entrySet());
        Collections.sort(entries, new Comparator<Map.Entry<String, String>>() {
            @Override public int compare(Map.Entry<String, String> a, Map.Entry<String, String> b) {
                return String.CASE_INSENSITIVE_ORDER.compare(a.getValue(), b.getValue());
            }
        });
        JSONArray apps = new JSONArray();
        int shown = Math.min(lim, entries.size());
        for (int i = 0; i < shown; i++) {
            JSONObject o = new JSONObject();
            CapabilityResult.put(o, "name", entries.get(i).getValue());
            CapabilityResult.put(o, "package", entries.get(i).getKey());
            apps.put(o);
        }
        String message = entries.isEmpty()
                ? "No launchable apps matched."
                : "Found " + entries.size() + " installed app" + (entries.size() == 1 ? "" : "s")
                + (shown < entries.size() ? " (showing first " + shown + ")" : "") + ".";
        return CapabilityResult.success(message, CapabilityResult.data(
                "count", entries.size(), "shown", shown, "apps", apps));
    }

    public static CapabilityResult openAppInfo(Context ctx, String query) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return CapabilityResult.failure("Which app's info should I open?");
        String pkg = resolvePackage(ctx, q);
        if (pkg == null) {
            return CapabilityResult.failure("I could not find an app called \"" + q + "\".");
        }
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + pkg));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (!start(ctx, intent)) {
            return CapabilityResult.failure("Could not open app info for " + label(ctx, pkg) + ".");
        }
        return CapabilityResult.success("Opened app info for " + label(ctx, pkg) + ".",
                CapabilityResult.data("app", label(ctx, pkg), "package", pkg));
    }

    /** Navigation through the Accessibility service; needs-permission when off. */
    public static CapabilityResult navigate(Context ctx, String action) {
        String a = action == null ? "" : action.trim().toLowerCase(Locale.ROOT);
        String global;
        String spoken;
        if (a.equals("home") || a.isEmpty()) { global = "home"; spoken = "Went home."; }
        else if (a.equals("back")) { global = "back"; spoken = "Went back."; }
        else if (a.equals("recents") || a.equals("recent") || a.equals("overview")) {
            global = "recents"; spoken = "Opened recent apps.";
        } else if (a.equals("notifications")) { global = "notifications"; spoken = "Opened notifications."; }
        else { return CapabilityResult.failure("Unknown navigation action: " + action); }

        boolean connected = ai.evoxa.app.EvoxaA11yService.isConnected();
        ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot navBefore =
                connected ? ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen() : null;
        if (ai.evoxa.app.EvoxaA11yService.performGlobalActionByName(global)) {
            if (!connected || navBefore == null) {
                return CapabilityResult.success(spoken, CapabilityResult.data("action", global, "verified", false));
            }
            // Verify on screen: a first Back often only dismisses keyboard/search
            // focus without leaving the screen — dispatch again until it changes.
            for (int attempt = 0; attempt < 2; attempt++) {
                try { Thread.sleep(350L); } catch (InterruptedException ie) { Thread.currentThread().interrupt(); break; }
                ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot after =
                        ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen();
                if (after == null) {
                    return CapabilityResult.success(spoken, CapabilityResult.data("action", global, "verified", false));
                }
                boolean changed = (after.foregroundPackage != null
                        && !after.foregroundPackage.equals(navBefore.foregroundPackage))
                        || (after.screenHash != null && navBefore.screenHash != null
                        && !after.screenHash.equals(navBefore.screenHash));
                if (changed) {
                    return CapabilityResult.success(spoken, CapabilityResult.data("action", global, "verified", true));
                }
                if (attempt == 0
                        && !ai.evoxa.app.EvoxaA11yService.performGlobalActionByName(global)) {
                    break;
                }
            }
            return CapabilityResult.failure("The " + global + " action did not change the screen. Please try again or do it manually.");
        }
        if (!CapabilityPermissionsChecker.isAccessibilityReady()) {
            return CapabilityResult.permissionRequired("ACCESSIBILITY",
                    Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "Navigation needs Evoxa's Accessibility service. Enable it in Accessibility settings, then ask again.");
        }
        return CapabilityResult.failure("The Accessibility service refused the " + global + " action.");
    }

    // ------------------------------------------------------------- matching

    private static final class Match {
        String pkg;
        String label;
        int score;
        String ambiguous;
        JSONArray candidates;
    }

    private static Match bestMatch(Context ctx, String query) {
        String qq = normalize(query);
        if (qq.isEmpty()) return null;
        if (installed(ctx, query.trim())) {
            Match m = new Match();
            m.pkg = query.trim();
            m.label = label(ctx, m.pkg);
            m.score = 100;
            return m;
        }
        PackageManager pm = ctx.getPackageManager();
        List<Match> scored = new ArrayList<>();
        Map<String, String> seen = new HashMap<>();
        for (ResolveInfo ri : launcherActivities(ctx)) {
            try {
                String pkg = ri.activityInfo.applicationInfo.packageName;
                if (pkg == null || seen.containsKey(pkg)) continue;
                String name = String.valueOf(pm.getApplicationLabel(ri.activityInfo.applicationInfo));
                seen.put(pkg, name);
                String nl = normalize(name);
                int score = -1;
                if (nl.equals(qq) || pkg.equalsIgnoreCase(query.trim())) score = 100;
                else if (nl.startsWith(qq)) score = 85;
                else if (nl.contains(qq)) score = 70;
                else if (qq.contains(nl) && nl.length() > 2) score = 60;
                else if (levenshtein(nl, qq) <= Math.max(1, qq.length() / 4)) score = 55;
                if (score >= 50) {
                    Match m = new Match();
                    m.pkg = pkg; m.label = name; m.score = score;
                    scored.add(m);
                }
            } catch (Exception ignored) { }
        }
        if (scored.isEmpty()) return null;
        Collections.sort(scored, new Comparator<Match>() {
            @Override public int compare(Match a, Match b) { return b.score - a.score; }
        });
        Match best = scored.get(0);
        JSONArray cands = new JSONArray();
        for (int i = 0; i < Math.min(4, scored.size()); i++) {
            JSONObject o = new JSONObject();
            CapabilityResult.put(o, "name", scored.get(i).label);
            CapabilityResult.put(o, "package", scored.get(i).pkg);
            cands.put(o);
        }
        if (scored.size() > 1 && scored.get(1).score >= best.score - 4
                && !scored.get(1).pkg.equals(best.pkg)) {
            best.ambiguous = scored.get(0).label + " or " + scored.get(1).label;
            best.candidates = cands;
        }
        return best;
    }

    private static String resolvePackage(Context ctx, String query) {
        String key = normalize(query);
        String alias = ALIASES.get(key);
        if (alias != null && installed(ctx, alias)) return alias;
        if (installed(ctx, query.trim())) return query.trim();
        Match m = bestMatch(ctx, query);
        return m == null ? null : m.pkg;
    }

    private static List<ResolveInfo> launcherActivities(Context ctx) {
        try {
            Intent main = new Intent(Intent.ACTION_MAIN);
            main.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> list = ctx.getPackageManager().queryIntentActivities(main, 0);
            return list == null ? new ArrayList<ResolveInfo>() : list;
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    private static boolean launchPackage(Context ctx, String pkg) {
        try {
            Intent launch = ctx.getPackageManager().getLaunchIntentForPackage(pkg);
            if (launch == null) return false;
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            return start(ctx, launch);
        } catch (Exception e) {
            return false;
        }
    }

    /** Launches and VERIFIES the app actually reached the foreground (via the
     *  accessibility window tree when available). Retries once on failure and
     *  reports honestly instead of claiming success for a dead launch. */
    private static CapabilityResult openVerified(Context ctx, String pkg, String labelText, String mode) {
        String label = labelText == null || labelText.isEmpty() ? pkg : labelText;
        if (!launchPackage(ctx, pkg)) {
            return CapabilityResult.failure("\"" + label + "\" has no launchable screen.");
        }
        boolean connected = ai.evoxa.app.EvoxaA11yService.isConnected();
        if (!connected) {
            return CapabilityResult.success("Opened " + label + ".",
                    CapabilityResult.data("app", label, "package", pkg, "mode", mode, "verified", false));
        }
        if (verifyForeground(ctx, pkg, 2500L)) {
            return CapabilityResult.success("Opened " + label + ".",
                    CapabilityResult.data("app", label, "package", pkg, "mode", mode, "verified", true));
        }
        // Cold-start race / OEM launch hiccup: one fresh retry before failing.
        if (launchPackage(ctx, pkg) && verifyForeground(ctx, pkg, 1800L)) {
            return CapabilityResult.success("Opened " + label + ".",
                    CapabilityResult.data("app", label, "package", pkg, "mode", mode + "-retry", "verified", true));
        }
        return CapabilityResult.failure("I tried to open " + label
                + " but it did not come to the foreground. Please try again.");
    }

    private static boolean verifyForeground(Context ctx, String pkg, long timeoutMs) {
        long deadline = android.os.SystemClock.elapsedRealtime() + timeoutMs;
        while (android.os.SystemClock.elapsedRealtime() < deadline) {
            try {
                ai.evoxa.app.computeruse.EvoxaUIHierarchyInspector.ScreenSnapshot snap =
                        ai.evoxa.app.EvoxaA11yService.inspectCurrentScreen();
                String fg = snap == null ? null : snap.foregroundPackage;
                if (fg != null && (fg.equals(pkg) || fg.startsWith(pkg + "."))) return true;
            } catch (Throwable ignored) { }
            try {
                Thread.sleep(120L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return false;
            }
        }
        return false;
    }

    static boolean installed(Context ctx, String pkg) {
        try {
            ctx.getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    static String label(Context ctx, String pkg) {
        try {
            return String.valueOf(ctx.getPackageManager().getApplicationLabel(
                    ctx.getPackageManager().getApplicationInfo(pkg, 0)));
        } catch (Exception e) {
            return pkg;
        }
    }

    private static boolean start(Context ctx, Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String normalize(String s) {
        return s == null ? "" : s.toLowerCase(Locale.ROOT)
                .replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
    }

    private static int levenshtein(String a, String b) {
        if (a == null || b == null) return 999;
        int[] prev = new int[b.length() + 1];
        int[] cur = new int[b.length() + 1];
        for (int j = 0; j <= b.length(); j++) prev[j] = j;
        for (int i = 1; i <= a.length(); i++) {
            cur[0] = i;
            for (int j = 1; j <= b.length(); j++) {
                int cost = a.charAt(i - 1) == b.charAt(j - 1) ? 0 : 1;
                cur[j] = Math.min(Math.min(cur[j - 1] + 1, prev[j] + 1), prev[j - 1] + cost);
            }
            int[] tmp = prev; prev = cur; cur = tmp;
        }
        return prev[b.length()];
    }
}
