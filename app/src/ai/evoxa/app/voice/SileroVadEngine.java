package ai.evoxa.app.voice;

import android.content.Context;
import android.util.Log;

import com.k2fsa.sherpa.onnx.SileroVadModelConfig;
import com.k2fsa.sherpa.onnx.Vad;
import com.k2fsa.sherpa.onnx.VadModelConfig;

import java.io.IOException;
import java.io.InputStream;

/**
 * Silero VAD (sherpa-onnx) over 16 kHz PCM16: 512-sample windows (32 ms).
 * Used for instant local barge-in during Live playback: the first window in
 * which speech is detected is the trigger, so the caller can flush the
 * AudioTrack (pause+flush) immediately instead of staged heuristic checks.
 * Falls back cleanly (available == false) if the model/runtime cannot load;
 * callers then use the legacy heuristic VoiceActivityDetector path.
 */
public final class SileroVadEngine {

    public static final String MODEL_ASSET = "models/silero_vad.onnx";
    public static final int WINDOW_SAMPLES = 512;

    private static final String TAG = "SileroVad";
    private static volatile Boolean assetsPresentCache = null;

    private Vad vad;
    private volatile boolean available = false;
    private volatile String loadError = "";
    private final float[] window = new float[WINDOW_SAMPLES];
    private int windowFill = 0;
    private boolean speechActive = false;

    public static boolean assetsPresent(Context ctx) {
        Boolean cached = assetsPresentCache;
        if (cached != null) return cached;
        boolean ok = false;
        InputStream in = null;
        try {
            in = ctx.getAssets().open(MODEL_ASSET);
            ok = in != null;
        } catch (Throwable ignored) {
            ok = false;
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { }
            }
        }
        assetsPresentCache = ok;
        return ok;
    }

    public synchronized boolean init(Context ctx) {
        if (available && vad != null) return true;
        if (!assetsPresent(ctx)) {
            loadError = "silero_vad.onnx asset missing";
            available = false;
            return false;
        }
        try {
            SileroVadModelConfig silero = new SileroVadModelConfig();
            silero.setModel(MODEL_ASSET);
            silero.setThreshold(0.5f);
            silero.setMinSilenceDuration(0.5f);
            silero.setMinSpeechDuration(0.08f);
            silero.setWindowSize(WINDOW_SAMPLES);
            VadModelConfig cfg = new VadModelConfig();
            cfg.setSileroVadModelConfig(silero);
            cfg.setSampleRate(16000);
            cfg.setNumThreads(1);
            cfg.setProvider("cpu");
            vad = new Vad(ctx.getAssets(), cfg);
            available = true;
            loadError = "";
            windowFill = 0;
            speechActive = false;
            Log.i(TAG, "Silero VAD ready (sherpa-onnx)");
            return true;
        } catch (Throwable t) {
            available = false;
            vad = null;
            loadError = String.valueOf(t);
            Log.w(TAG, "Silero VAD unavailable, heuristic fallback", t);
            return false;
        }
    }

    public boolean isAvailable() {
        return available && vad != null;
    }

    public String loadError() {
        return loadError;
    }

    public synchronized boolean isSpeechActive() {
        return speechActive;
    }

    /**
     * Feeds a PCM16 frame (any length). Returns true only on the exact window
     * where speech starts (false→true edge) — the instant barge-in trigger.
     */
    public synchronized boolean acceptPcm16(short[] pcm, int len) {
        if (!isAvailable() || pcm == null || len <= 0) return false;
        boolean started = false;
        int safeLen = Math.min(pcm.length, len);
        for (int i = 0; i < safeLen; i++) {
            window[windowFill++] = pcm[i] / 32768f;
            if (windowFill == WINDOW_SAMPLES) {
                windowFill = 0;
                try {
                    vad.acceptWaveform(window);
                    boolean now = vad.isSpeechDetected();
                    if (now && !speechActive) started = true;
                    speechActive = now;
                    while (!vad.empty()) {
                        vad.pop();
                    }
                } catch (Throwable t) {
                    available = false;
                    loadError = String.valueOf(t);
                    Log.w(TAG, "Silero VAD inference failed, disabling", t);
                    return false;
                }
            }
        }
        return started;
    }

    public synchronized void reset() {
        windowFill = 0;
        speechActive = false;
        if (vad != null) {
            try { vad.reset(); } catch (Throwable ignored) { }
        }
    }

    public synchronized void release() {
        if (vad != null) {
            try { vad.release(); } catch (Throwable ignored) { }
            vad = null;
        }
        available = false;
        windowFill = 0;
        speechActive = false;
    }
}
