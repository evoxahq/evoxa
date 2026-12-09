package ai.evoxa.app;

import android.content.Context;
import android.graphics.Color;
import android.view.View;
import android.webkit.WebSettings;
import android.webkit.WebView;

/**
 * Hardware-accelerated, transparent WebView that hosts the local VRM viewer
 * together with the Evoxa HUD.
 *
 * <p>The page is served from {@code https://evoxa.local} by
 * MainActivity's asset interceptor, which is the platform-level equivalent of
 * WebViewAssetLoader (no {@code file://} URLs, no CORS, clean MIME types). The
 * WebView itself is transparent so the renderer's alpha canvas composites
 * over the native window background.</p>
 */
public class VrmAvatarView extends WebView {

    public VrmAvatarView(Context context) {
        super(context);
        setBackgroundColor(Color.TRANSPARENT);
        setLayerType(View.LAYER_TYPE_HARDWARE, null);
        setKeepScreenOn(true);

        WebSettings s = getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " Evoxa/1.0");
    }
}
