package ai.evoxa.app;

import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import org.json.JSONObject;

/**
 * Native → WebView control surface for the 3D companion.
 *
 * <p>The WebView owns the actual renderer, but the assistant lifecycle (TTS,
 * emotion tags, screen touches) lives in Java. This controller is the single
 * place that translates those native events into calls on
 * {@code window.EvoxaAvatarAPI}. It also exposes {@link #notifyReady()} to JS
 * so the page can tell native when the VRM has finished loading.</p>
 */
public final class AvatarController {

    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean ready = false;
    private volatile String lastState = "idle";
    private volatile String lastEmotion = "neutral";
    private volatile String lastAction = "";
    private volatile long lastActionAt = 0L;

    public AvatarController(WebView web) {
        this.web = web;
    }

    /** Called from JS once the VRM and renderer are ready. */
    @JavascriptInterface
    public void notifyReady() {
        ready = true;
        // Replay the last state so a controller call that happened during load
        // is not lost.
        setState(lastState);
        setEmotion(lastEmotion);
    }

    public boolean isReady() {
        return ready;
    }

    public void setState(String state) {
        if (state == null) return;
        lastState = state.toLowerCase();
        call("setState", JSONObject.quote(lastState));
    }

    public void setEmotion(String emotion) {
        if (emotion == null) return;
        lastEmotion = emotion.toLowerCase();
        call("setEmotion", JSONObject.quote(lastEmotion));
    }

    public void lookAt(float normalizedX, float normalizedY) {
        call("lookAt", Float.toString(normalizedX), Float.toString(normalizedY));
    }

    public void speak(String text) {
        if (text == null) return;
        call("speak", JSONObject.quote(text));
    }

    public void stopSpeak() {
        call("stopSpeak");
    }

    public void gesture(String name) {
        if (name == null) return;
        call("gesture", JSONObject.quote(name));
    }

    /** Run a full-body procedural performance by name (dance, sleep, kiss…). */
    public void doAction(String name) {
        if (name == null) return;
        String n = EmotionTagParser.normalizeAction(name);
        if (n.isEmpty()) return;
        long now = System.currentTimeMillis();
        // The stream and the TTS pass can both observe the same tag; only one
        // performance should start.
        if (n.equals(lastAction) && now - lastActionAt < 5000L) return;
        lastAction = n;
        lastActionAt = now;
        if ("idle".equals(n) || "stop".equals(n) || "reset".equals(n)) lastAction = "";
        call("doAction", JSONObject.quote(n));
    }

    /**
     * A single TTS analysis frame. rms/low/mid/high are normalised to 0..1.
     * Called from the Visualizer thread; {@link WebView#post} moves the JS
     * call to the UI thread.
     */
    private volatile long lastAudioSentAt = 0L;

    public void audioFrame(float rms, float low, float mid, float high) {
        // TTS analysis runs at 50 fps; forwarding every frame queues hundreds
        // of evaluateJavascript calls on the WebView thread. 30 fps lip-sync
        // is visually identical (viseme attack is ~55ms) at half the cost.
        long now = System.currentTimeMillis();
        if (now - lastAudioSentAt < 33L) return;
        lastAudioSentAt = now;
        call("audioFrame", Float.toString(clamp(rms)), Float.toString(clamp(low)),
                Float.toString(clamp(mid)), Float.toString(clamp(high)));
    }

    private static float clamp(float v) {
        if (Float.isNaN(v) || v < 0f) return 0f;
        return v > 1f ? 1f : v;
    }

    private void call(String method, String... args) {
        if (web == null) return;
        StringBuilder js = new StringBuilder("(function(){var a=window.EvoxaAvatarAPI;if(!a)return;");
        js.append("a.").append(method).append('(');
        for (int i = 0; i < args.length; i++) {
            if (i > 0) js.append(',');
            js.append(args[i]);
        }
        js.append(");})()");
        final String script = js.toString();
        main.post(new Runnable() {
            @Override public void run() {
                try {
                    web.evaluateJavascript(script, null);
                } catch (Exception ignored) { }
            }
        });
    }
}
