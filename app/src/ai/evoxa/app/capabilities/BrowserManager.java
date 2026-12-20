package ai.evoxa.app.capabilities;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.net.Uri;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Module 2 — Browser: open URLs, web searches on several engines, and a
 * Custom-Tab-capable tab launch. Custom Tabs are resolved through the
 * framework service intent (no AndroidX dependency in this build), and the
 * result says honestly whether a Custom-Tab provider was used or the
 * default browser simply opened the page.
 */
public final class BrowserManager {

    private BrowserManager() { }

    public static String normalizeUrl(String url) {
        String u = url == null ? "" : url.trim();
        if (u.isEmpty()) return "";
        String low = u.toLowerCase(Locale.ROOT);
        if (low.startsWith("http://") || low.startsWith("https://")
                || low.startsWith("about:") || low.startsWith("chrome:")
                || low.startsWith("file:")) {
            return u;
        }
        return "https://" + u;
    }

    public static CapabilityResult openUrl(Context ctx, String url) {
        String u = normalizeUrl(url);
        if (u.isEmpty()) return CapabilityResult.failure("Which link should I open?");
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(intent);
            return CapabilityResult.success("Opened " + u + ".",
                    CapabilityResult.data("url", u, "mode", "browser"));
        } catch (Exception e) {
            return CapabilityResult.failure("No browser could open that link.");
        }
    }

    public static CapabilityResult webSearch(Context ctx, String query, String engine) {
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return CapabilityResult.failure("What should I search for?");
        String eng = engine == null || engine.trim().isEmpty()
                ? "google" : engine.trim().toLowerCase(Locale.ROOT);
        String base;
        if (eng.contains("youtube") || eng.contains("yt")) {
            base = "https://www.youtube.com/results?search_query=";
        } else if (eng.contains("duck") || eng.contains("ddg")) {
            base = "https://duckduckgo.com/?q=";
        } else if (eng.contains("wiki")) {
            base = "https://en.wikipedia.org/w/index.php?search=";
        } else if (eng.contains("bing")) {
            base = "https://www.bing.com/search?q=";
        } else {
            eng = "google";
            base = "https://www.google.com/search?q=";
        }
        String url = base + Uri.encode(q);
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(intent);
            return CapabilityResult.success("Searching " + eng + " for \"" + q + "\".",
                    CapabilityResult.data("url", url, "engine", eng, "query", q, "mode", "browser"));
        } catch (Exception e) {
            return CapabilityResult.failure("No browser could open that search.");
        }
    }

    /**
     * Opens the page in a Custom-Tab-capable browser when one is installed.
     * Resolution uses the public Custom Tabs service action; without a
     * provider it falls back to the default browser (still a new tab).
     */
    public static CapabilityResult openCustomTab(Context ctx, String url) {
        String u = normalizeUrl(url);
        if (u.isEmpty()) return CapabilityResult.failure("Which link should I open?");
        String pkg = customTabPackage(ctx);
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.putExtra("android.support.customtabs.extra.TITLE", u);
        if (pkg != null) intent.setPackage(pkg);
        try {
            ctx.startActivity(intent);
            if (pkg != null) {
                return CapabilityResult.success("Opened a tab for " + u + ".",
                        CapabilityResult.data("url", u, "mode", "custom-tab", "package", pkg));
            }
            return CapabilityResult.success("Opened " + u + " in your browser.",
                    CapabilityResult.data("url", u, "mode", "browser-fallback"));
        } catch (Exception e) {
            try {
                Intent plain = new Intent(Intent.ACTION_VIEW, Uri.parse(u));
                plain.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(plain);
                return CapabilityResult.success("Opened " + u + " in your browser.",
                        CapabilityResult.data("url", u, "mode", "browser-fallback"));
            } catch (Exception ignored) {
                return CapabilityResult.failure("No browser could open that link.");
            }
        }
    }

    private static String customTabPackage(Context ctx) {
        try {
            Intent svc = new Intent("android.support.customtabs.action.CustomTabsService");
            List<ResolveInfo> services = ctx.getPackageManager().queryIntentServices(svc, 0);
            List<String> pkgs = new ArrayList<>();
            if (services != null) {
                for (ResolveInfo ri : services) {
                    try {
                        if (ri.serviceInfo != null && ri.serviceInfo.packageName != null
                                && !pkgs.contains(ri.serviceInfo.packageName)) {
                            pkgs.add(ri.serviceInfo.packageName);
                        }
                    } catch (Exception ignored) { }
                }
            }
            if (pkgs.isEmpty()) return null;
            // Prefer Chrome, then Brave, then the first provider found.
            for (String p : pkgs) if ("com.android.chrome".equals(p)) return p;
            for (String p : pkgs) if ("com.brave.browser".equals(p)) return p;
            return pkgs.get(0);
        } catch (Exception e) {
            return null;
        }
    }
}
