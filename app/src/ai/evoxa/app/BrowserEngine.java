package ai.evoxa.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.InetAddress;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Dual-session native Android WebView engine for EVOXA 8.4:
 * 1) Multi-tab user-facing WebView inside {@link #manualHost}
 * 2) Isolated, zero-interface, ephemeral headless WebView for AI DOM inspection
 *    and Google AI Overview extraction when accessible.
 */
public final class BrowserEngine {

    public interface EventSink {
        void emitEvent(String type, String json);
    }

    private final Context activity;
    private final FrameLayout manualHost;
    private final FrameLayout offscreenAiHost;
    private final EventSink sink;
    private final Handler main = new Handler(Looper.getMainLooper());

    private final Map<String, WebView> tabs = new HashMap<>();
    private final Map<String, Boolean> tabDesktop = new HashMap<>();
    private String activeTabId = "";
    private String defaultMobileUa = "";

    private WebView aiWebView;
    private String activeAiReqId = "";
    private Runnable aiTimeoutTask = null;

    public BrowserEngine(Context activity, FrameLayout manualHost, FrameLayout offscreenAiHost, EventSink sink) {
        this.activity = activity;
        this.manualHost = manualHost;
        this.offscreenAiHost = offscreenAiHost;
        this.sink = sink;
    }

    private void runMain(Runnable r) {
        if (Looper.myLooper() == Looper.getMainLooper()) r.run();
        else main.post(r);
    }

    private static boolean isHttpUrl(Uri u) {
        if (u == null) return false;
        String sch = u.getScheme();
        return "http".equalsIgnoreCase(sch) || "https".equalsIgnoreCase(sch);
    }

    public static boolean isPrivateOrUnsafeHost(String host) {
        if (host == null || host.trim().isEmpty()) return true;
        String h = host.toLowerCase(Locale.ROOT).trim();
        if ("localhost".equals(h) || h.endsWith(".local") || h.endsWith(".internal") || "evoxa.local".equals(h)) {
            return true;
        }
        try {
            InetAddress addr = InetAddress.getByName(h);
            return addr.isLoopbackAddress() || addr.isSiteLocalAddress()
                    || addr.isLinkLocalAddress() || addr.isAnyLocalAddress()
                    || addr.isMulticastAddress();
        } catch (Exception ignored) {
            return false;
        }
    }

    private WebView createManualWebView(final String tabId) {
        WebView wv = new WebView(activity);
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportZoom(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        if (defaultMobileUa.isEmpty()) defaultMobileUa = s.getUserAgentString();

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request != null ? request.getUrl() : null;
                if (u == null) return true;
                if (isHttpUrl(u)) return false;
                try {
                    Intent viewIntent = new Intent(Intent.ACTION_VIEW, u);
                    if (!(activity instanceof Activity)) viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(viewIntent);
                } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                emitManualState(tabId, view, "start", true, null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                emitManualState(tabId, view, "finish", false, null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && !request.isForMainFrame()) return;
                String msg = (error != null && error.getDescription() != null)
                        ? String.valueOf(error.getDescription()) : "Page load failed";
                emitManualState(tabId, view, "error", false, msg);
            }
        });

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("tabId", tabId);
                    o.put("event", "progress");
                    o.put("progress", newProgress);
                    sink.emitEvent("browser", o.toString());
                } catch (Exception ignored) { }
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                emitManualState(tabId, view, "title", false, null);
            }

            @Override
            public void onReceivedIcon(WebView view, Bitmap icon) {
                if (icon == null) return;
                try {
                    Bitmap scaled = Bitmap.createScaledBitmap(icon, 32, 32, true);
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    scaled.compress(Bitmap.CompressFormat.PNG, 90, baos);
                    String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
                    JSONObject o = new JSONObject();
                    o.put("tabId", tabId);
                    o.put("event", "favicon");
                    o.put("favicon", "data:image/png;base64," + b64);
                    sink.emitEvent("browser", o.toString());
                } catch (Exception ignored) { }
            }
        });

        return wv;
    }

    private void emitManualState(String tabId, WebView wv, String event, boolean loading, String err) {
        try {
            JSONObject o = new JSONObject();
            o.put("tabId", tabId);
            o.put("event", event);
            o.put("url", wv.getUrl() != null ? wv.getUrl() : "");
            o.put("title", wv.getTitle() != null ? wv.getTitle() : "");
            o.put("loading", loading);
            o.put("canGoBack", wv.canGoBack());
            o.put("canGoForward", wv.canGoForward());
            if (err != null) o.put("error", err);
            sink.emitEvent("browser", o.toString());
        } catch (Exception ignored) { }
    }

    public void setViewport(final int leftCss, final int topCss, final int widthCss, final int heightCss, final boolean visible) {
        runMain(() -> {
            if (manualHost == null) return;
            if (!visible || widthCss <= 0 || heightCss <= 0) {
                manualHost.setVisibility(View.GONE);
                return;
            }
            float d = activity.getResources().getDisplayMetrics().density;
            if (d <= 0f) d = 1f;
            FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                    Math.max(1, Math.round(widthCss * d)),
                    Math.max(1, Math.round(heightCss * d))
            );
            lp.leftMargin = Math.max(0, Math.round(leftCss * d));
            lp.topMargin = Math.max(0, Math.round(topCss * d));
            manualHost.setLayoutParams(lp);
            manualHost.setVisibility(View.VISIBLE);
        });
    }

    public void createOrSelectTab(final String tabId, final String initialUrl) {
        runMain(() -> {
            WebView target = tabs.get(tabId);
            if (target == null) {
                target = createManualWebView(tabId);
                tabs.put(tabId, target);
                manualHost.addView(target, new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            }
            activeTabId = tabId;
            for (Map.Entry<String, WebView> e : tabs.entrySet()) {
                e.getValue().setVisibility(tabId.equals(e.getKey()) ? View.VISIBLE : View.GONE);
            }
            if (initialUrl != null && !initialUrl.isEmpty() && target.getUrl() == null) {
                Uri u = Uri.parse(initialUrl);
                if (isHttpUrl(u)) target.loadUrl(initialUrl);
            }
            emitManualState(tabId, target, "select", false, null);
        });
    }

    public void navigate(final String tabId, final String rawUrl) {
        runMain(() -> {
            WebView wv = tabs.get(tabId);
            if (wv == null) {
                createOrSelectTab(tabId, "");
                wv = tabs.get(tabId);
            }
            activeTabId = tabId;
            for (Map.Entry<String, WebView> e : tabs.entrySet()) {
                e.getValue().setVisibility(tabId.equals(e.getKey()) ? View.VISIBLE : View.GONE);
            }
            Uri u = Uri.parse(rawUrl == null ? "" : rawUrl.trim());
            if (isHttpUrl(u)) {
                wv.loadUrl(u.toString());
            }
        });
    }

    public void closeTab(final String tabId) {
        runMain(() -> {
            WebView wv = tabs.remove(tabId);
            tabDesktop.remove(tabId);
            if (wv != null) {
                manualHost.removeView(wv);
                wv.stopLoading();
                wv.destroy();
            }
        });
    }

    public void goBack(final String tabId) {
        runMain(() -> {
            WebView wv = tabs.get(tabId);
            if (wv != null && wv.canGoBack()) wv.goBack();
        });
    }

    public void goForward(final String tabId) {
        runMain(() -> {
            WebView wv = tabs.get(tabId);
            if (wv != null && wv.canGoForward()) wv.goForward();
        });
    }

    public void reload(final String tabId) {
        runMain(() -> {
            WebView wv = tabs.get(tabId);
            if (wv != null) wv.reload();
        });
    }

    public void stop(final String tabId) {
        runMain(() -> {
            WebView wv = tabs.get(tabId);
            if (wv != null) wv.stopLoading();
        });
    }

    public void setDesktopMode(final String tabId, final boolean desktop) {
        runMain(() -> {
            WebView wv = tabs.get(tabId);
            if (wv == null) return;
            tabDesktop.put(tabId, desktop);
            WebSettings s = wv.getSettings();
            if (defaultMobileUa.isEmpty()) defaultMobileUa = s.getUserAgentString();
            if (desktop) {
                s.setUserAgentString("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36");
            } else {
                s.setUserAgentString(defaultMobileUa);
            }
            if (wv.getUrl() != null && !wv.getUrl().isEmpty()) wv.reload();
        });
    }

    public void clearManualData() {
        runMain(() -> {
            for (WebView wv : tabs.values()) {
                wv.clearCache(true);
                wv.clearFormData();
                wv.clearHistory();
            }
            try { CookieManager.getInstance().removeSessionCookies(null); } catch (Exception ignored) { }
        });
    }

    // ----------------------------------- Isolated Stateless AI Research WebView

    private WebView ensureAiWebView() {
        if (aiWebView != null) return aiWebView;
        aiWebView = new WebView(activity);
        // Keep VISIBLE with tiny alpha inside offscreenAiHost so Chromium runs JS timers & IntersectionObserver normally
        aiWebView.setVisibility(View.VISIBLE);
        aiWebView.setAlpha(0.01f);
        aiWebView.setFocusable(false);
        aiWebView.setClickable(false);
        WebSettings s = aiWebView.getSettings();
        s.setJavaScriptEnabled(true);
        // Enable DOM storage + viewport layout so Google Search AI Overview hydrates cleanly (cleared per session)
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(false);
        s.setSaveFormData(false);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
        try { CookieManager.getInstance().setAcceptCookie(true); } catch (Exception ignored) { }

        if (offscreenAiHost != null) {
            offscreenAiHost.addView(aiWebView, new FrameLayout.LayoutParams(1080, 1920));
        }
        return aiWebView;
    }

    public void aiAbort(final String reqId) {
        runMain(() -> {
            if (reqId == null || reqId.isEmpty() || reqId.equals(activeAiReqId)) {
                activeAiReqId = "";
                if (aiTimeoutTask != null) {
                    main.removeCallbacks(aiTimeoutTask);
                    aiTimeoutTask = null;
                }
                if (aiWebView != null) aiWebView.stopLoading();
            }
        });
    }

    public void aiInspect(final String reqId, final String urlStr, final boolean isGoogleSearch, final int timeoutMs) {
        runMain(() -> {
            Uri u = null;
            try { u = Uri.parse(urlStr == null ? "" : urlStr.trim()); } catch (Exception ignored) { }
            if (u == null || !isHttpUrl(u)) {
                emitAiError(reqId, urlStr, "Blocked invalid or non-HTTP URL");
                return;
            }
            final String host = u.getHost();
            new Thread(() -> {
                if (isPrivateOrUnsafeHost(host)) {
                    runMain(() -> emitAiError(reqId, urlStr, "Blocked local/private network target"));
                    return;
                }
                runMain(() -> startAiLoad(reqId, urlStr, isGoogleSearch, Math.max(4000, Math.min(20000, timeoutMs))));
            }).start();
        });
    }

    private void startAiLoad(final String reqId, final String urlStr, final boolean isGoogleSearch, final int timeoutMs) {
        if (aiTimeoutTask != null) main.removeCallbacks(aiTimeoutTask);
        activeAiReqId = reqId;
        final WebView wv = ensureAiWebView();
        wv.stopLoading();
        wv.clearHistory();
        wv.clearFormData();
        wv.clearCache(true);

        final boolean[] settled = new boolean[]{false};
        aiTimeoutTask = () -> {
            if (!settled[0] && reqId.equals(activeAiReqId)) {
                settled[0] = true;
                wv.stopLoading();
                emitAiError(reqId, urlStr, "Browser inspection timed out");
            }
        };
        main.postDelayed(aiTimeoutTask, timeoutMs);

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri nu = request != null ? request.getUrl() : null;
                return !isHttpUrl(nu);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && !request.isForMainFrame()) return;
                if (settled[0] || !reqId.equals(activeAiReqId)) return;
                settled[0] = true;
                if (aiTimeoutTask != null) main.removeCallbacks(aiTimeoutTask);
                String msg = (error != null && error.getDescription() != null)
                        ? String.valueOf(error.getDescription()) : "Page load error";
                emitAiError(reqId, urlStr, msg);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (settled[0] || !reqId.equals(activeAiReqId)) return;
                if (!isGoogleSearch) {
                    main.postDelayed(() -> {
                        if (settled[0] || !reqId.equals(activeAiReqId)) return;
                        extractAiDom(wv, reqId, url, false, true, settled);
                    }, 700);
                    return;
                }
                // Google Search AI Overview often hydrates asynchronously 1-4s after onPageFinished
                final int[] delays = new int[]{950, 1850, 2950, 4200};
                for (int idx = 0; idx < delays.length; idx++) {
                    final boolean isFinalPoll = (idx == delays.length - 1);
                    main.postDelayed(() -> {
                        if (settled[0] || !reqId.equals(activeAiReqId)) return;
                        extractAiDom(wv, reqId, url, true, isFinalPoll, settled);
                    }, delays[idx]);
                }
            }
        });
        wv.loadUrl(urlStr);
    }

    private void extractAiDom(WebView wv, String reqId, String url, boolean isGoogle, boolean isFinalPoll, boolean[] settled) {
        String js = "(function(){"
                + "try{"
                + "var u=location.href;"
                + "var bodyTxt=(document.body?document.body.innerText:'').slice(0,8000).toLowerCase();"
                + "var hasChallenge=!!document.querySelector('#captcha-form,form[action*=\"sorry\"],iframe[src*=\"recaptcha\"],iframe[src*=\"turnstile\"],iframe[src*=\"hcaptcha\"]');"
                + "var blocked=hasChallenge||u.toLowerCase().indexOf('/sorry/')>=0||/unusual traffic from your computer|verify you are human|checking your browser before accessing|enable javascript and cookies to continue/.test(bodyTxt);"
                + "var pubEl=document.querySelector('meta[property=\"article:published_time\"],meta[name=\"pubdate\"],meta[name=\"date\"],time[datetime]');"
                + "var pub=(pubEl&&(pubEl.getAttribute('content')||pubEl.getAttribute('datetime')))||'';"
                + "var updEl=document.querySelector('meta[property=\"article:modified_time\"]');"
                + "var upd=(updEl&&updEl.getAttribute('content'))||'';"
                + "var aiOv={present:false,status:'NOT_SHOWN',summary:'',citations:[],citedSources:[],loading:false};"
                + (isGoogle ? (
                "var cand=[];"
                + "document.querySelectorAll('[data-attrid*=\"SGE\" i],[data-al],[aria-label*=\"AI Overview\" i],[data-hveid] [role=\"heading\"],[data-hveid] h2,[data-hveid] h3,[data-hveid] strong,[data-hveid] span').forEach(function(el){"
                + "var lt=(el.innerText||'').trim();"
                + "if(lt==='AI Overview'||lt==='AI overview'||/^AI Overview\\b/i.test(lt)&&lt.length<40){"
                + "var box=el.closest('[data-attrid*=\"SGE\" i],[data-al],[data-hveid].M8OgIe,[data-hveid],.bzXtMb')||el.parentElement;"
                + "if(box&&cand.indexOf(box)<0)cand.push(box);"
                + "}"
                + "});"
                + "if(!cand.length){"
                + "cand=Array.prototype.slice.call(document.querySelectorAll('[data-al],[data-attrid=\"wa:/description\"],[data-hveid]')).filter(function(el){"
                + "var t=(el.innerText||'').trim(); return /^AI Overview\\b/i.test(t)&&t.length>40&&t.length<4500;"
                + "});"
                + "}"
                + "if(cand.length){"
                + "cand.sort(function(a,b){return (b.innerText||'').length-(a.innerText||'').length;});"
                + "var box=cand[0];"
                + "var moreBtn=Array.prototype.slice.call(box.querySelectorAll('button,[role=\"button\"]')).find(function(b){return /show more|read more|view more|expand/i.test(b.innerText||'');});"
                + "if(moreBtn){try{moreBtn.click();}catch(_){}}"
                + "var ovTxt=(box.innerText||'').replace(/^AI Overview\\s*/i,'').trim();"
                + "var stillLoading=/^(thinking|generating|searching|creating an overview)/i.test(ovTxt)||ovTxt.length<36;"
                + "var cits=[],seen={};"
                + "box.querySelectorAll('a[href^=\"http\"]').forEach(function(a){"
                + "if(a.href.indexOf('google.com')<0&&!seen[a.href]&&cits.length<8){seen[a.href]=1;cits.push({title:(a.innerText||a.hostname).trim().slice(0,120),url:a.href});}"
                + "});"
                + "aiOv={present:!stillLoading,status:stillLoading?'PARTIAL':(cits.length?'EXTRACTED':'PARTIALLY_EXTRACTED'),summary:ovTxt.slice(0,2500),citations:cits,citedSources:cits,loading:stillLoading};"
                + "}"
                ) : "")
                + "var org=[],seenO={};"
                + (isGoogle ? (
                "document.querySelectorAll('#search a h3,#rso a h3,a h3').forEach(function(h3){"
                + "var a=h3.closest('a'); if(!a||!/^https?:\\/\\//.test(a.href)||a.href.indexOf('google.com')>=0||seenO[a.href]||org.length>=8)return;"
                + "seenO[a.href]=1; var c=a.closest('.g,[data-hveid]')||a.parentElement;"
                + "var sn=c?(c.innerText||'').replace(h3.innerText,'').trim().slice(0,320):'';"
                + "org.push({title:h3.innerText.trim(),url:a.href,snippet:sn});"
                + "});"
                ) : "")
                + "var root=document.querySelector('article,main,[role=\"main\"]')||document.body;"
                + "var cl=root?root.cloneNode(true):null;"
                + "if(cl){cl.querySelectorAll('script,style,noscript,nav,footer,header,aside,iframe').forEach(function(x){x.remove();});}"
                + "var txt=cl?String(cl.innerText||'').replace(/\\s+/g,' ').trim().slice(0,5500):'';"
                + "var links=[],seenL={};"
                + "document.querySelectorAll('a[href^=\"http\"]').forEach(function(a){"
                + "if(links.length<10&&!seenL[a.href]&&(a.innerText||'').trim().length>=8){seenL[a.href]=1;links.push({title:a.innerText.trim().slice(0,120),url:a.href});}"
                + "});"
                + "return JSON.stringify({ok:!blocked,captcha:blocked,blocked:blocked,url:u,title:document.title||'',publishedAt:pub,updatedAt:upd,aiOverview:aiOv,organicResults:org,text:txt,links:links,retrievedAt:new Date().toISOString()});"
                + "}catch(e){return JSON.stringify({ok:false,error:String(e)});}"
                + "})()";

        wv.evaluateJavascript(js, value -> {
            if (settled[0] || !reqId.equals(activeAiReqId)) return;
            try {
                // evaluateJavascript returns a JSON-encoded string literal
                String unquoted = new JSONObject("{\"v\":" + value + "}").optString("v", "{}");
                JSONObject res = new JSONObject(unquoted);
                JSONObject ov = res.optJSONObject("aiOverview");
                boolean ovReady = ov != null && ov.optBoolean("present", false) && !ov.optBoolean("loading", false);
                boolean blocked = res.optBoolean("blocked", false);
                if (!isFinalPoll && !blocked && isGoogle && !ovReady) {
                    // Wait for next poll so async Google AI Overview finishes rendering
                    return;
                }
                settled[0] = true;
                if (aiTimeoutTask != null) main.removeCallbacks(aiTimeoutTask);
                res.put("id", reqId);
                sink.emitEvent("browserAi", res.toString());
            } catch (Exception e) {
                if (isFinalPoll) {
                    settled[0] = true;
                    if (aiTimeoutTask != null) main.removeCallbacks(aiTimeoutTask);
                    emitAiError(reqId, url, "Failed to parse DOM result");
                }
            }
        });
    }

    private void emitAiError(String reqId, String url, String err) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", reqId);
            o.put("ok", false);
            o.put("url", url != null ? url : "");
            o.put("error", err != null ? err : "Unknown error");
            sink.emitEvent("browserAi", o.toString());
        } catch (Exception ignored) { }
    }

    public void destroy() {
        runMain(() -> {
            if (aiTimeoutTask != null) main.removeCallbacks(aiTimeoutTask);
            if (aiWebView != null) {
                if (offscreenAiHost != null) offscreenAiHost.removeView(aiWebView);
                aiWebView.stopLoading();
                aiWebView.destroy();
                aiWebView = null;
            }
            for (WebView wv : tabs.values()) {
                manualHost.removeView(wv);
                wv.stopLoading();
                wv.destroy();
            }
            tabs.clear();
        });
    }
}
