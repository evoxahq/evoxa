package ai.evoxa.app.voice;

import android.content.Context;
import android.util.Log;

import com.k2fsa.sherpa.onnx.OfflineRecognizer;
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OfflineStream;

import java.io.IOException;
import java.io.InputStream;

/**
 * sherpa-onnx offline Hindi STT (IndicConformer CTC int8, AI4Bharat weights,
 * NeMo CTC export): fully on-device, ₹0, unlimited. Loads lazily on a
 * background thread; every failure path returns "" and callers fall back to
 * the Android/cloud recognizers, so a missing model or native-load failure
 * can never crash hearing.
 */
public final class SherpaHindiStt {

    public static final String MODEL_ASSET = "sherpa-hi/model.int8.onnx";
    public static final String TOKENS_ASSET = "sherpa-hi/tokens.txt";
    public static final String PROVIDER_TAG = "sherpa-onnx (offline Hindi)";

    private static final String TAG = "SherpaHindiStt";
    private static volatile Boolean assetsCache = null;
    private static volatile OfflineRecognizer recognizer = null;
    private static volatile boolean loadTried = false;
    private static volatile String loadError = "";

    private SherpaHindiStt() { }

    public static boolean assetsPresent(Context ctx) {
        Boolean cached = assetsCache;
        if (cached != null) return cached;
        boolean ok = assetExists(ctx, MODEL_ASSET) && assetExists(ctx, TOKENS_ASSET);
        assetsCache = ok;
        return ok;
    }

    private static boolean assetExists(Context ctx, String path) {
        InputStream in = null;
        try {
            in = ctx.getAssets().open(path);
            return in != null;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { }
            }
        }
    }

    public static String loadError() {
        return loadError;
    }

    public static boolean isLoaded() {
        return recognizer != null;
    }

    private static synchronized OfflineRecognizer ensureLoaded(Context ctx) {
        if (recognizer != null) return recognizer;
        if (loadTried) return null;
        loadTried = true;
        if (!assetsPresent(ctx)) {
            loadError = "sherpa-hi model assets missing";
            return null;
        }
        try {
            OfflineRecognizerConfig cfg = new OfflineRecognizerConfig();
            cfg.getFeatConfig().setSampleRate(16000);
            cfg.getFeatConfig().setFeatureDim(80);
            cfg.getModelConfig().getNemo().setModel(MODEL_ASSET);
            cfg.getModelConfig().setTokens(TOKENS_ASSET);
            cfg.getModelConfig().setNumThreads(2);
            cfg.getModelConfig().setProvider("cpu");
            cfg.getModelConfig().setDebug(false);
            recognizer = new OfflineRecognizer(ctx.getAssets(), cfg);
            loadError = "";
            Log.i(TAG, "sherpa-onnx Hindi recognizer ready");
            return recognizer;
        } catch (Throwable t) {
            recognizer = null;
            loadError = String.valueOf(t);
            Log.w(TAG, "sherpa-onnx Hindi recognizer unavailable", t);
            return null;
        }
    }

    /** Transcribes mono PCM16 @16kHz. Returns "" on any failure (caller falls back). */
    public static String transcribePcm16(Context ctx, short[] pcm, int len) {
        if (pcm == null || len <= 0) return "";
        OfflineRecognizer rec = ensureLoaded(ctx);
        if (rec == null) return "";
        float[] samples = new float[len];
        for (int i = 0; i < len; i++) {
            samples[i] = pcm[i] / 32768f;
        }
        return decode(rec, samples);
    }

    /** Transcribes a WAV byte array (canonical 44-byte header from buildSessionWav). */
    public static String transcribeWav(Context ctx, byte[] wav) {
        if (wav == null || wav.length <= 44) return "";
        int dataStart = -1;
        int dataLen = wav.length - 44;
        for (int i = 12; i + 8 <= wav.length; i++) {
            if (wav[i] == 'd' && wav[i + 1] == 'a' && wav[i + 2] == 't' && wav[i + 3] == 'a') {
                dataStart = i + 8;
                int declared = (wav[i + 4] & 0xFF) | ((wav[i + 5] & 0xFF) << 8)
                        | ((wav[i + 6] & 0xFF) << 16) | ((wav[i + 7] & 0xFF) << 24);
                if (declared > 0) dataLen = Math.min(declared, wav.length - dataStart);
                break;
            }
        }
        if (dataStart < 0) dataStart = 44;
        int samples = Math.max(0, Math.min(dataLen, wav.length - dataStart) / 2);
        short[] pcm = new short[samples];
        for (int i = 0; i < samples; i++) {
            int off = dataStart + i * 2;
            pcm[i] = (short) ((wav[off] & 0xFF) | ((wav[off + 1] & 0xFF) << 8));
        }
        return transcribePcm16(ctx, pcm, samples);
    }

    private static String decode(OfflineRecognizer rec, float[] samples) {
        OfflineStream stream = null;
        try {
            stream = rec.createStream();
            stream.acceptWaveform(samples, 16000);
            rec.decode(stream);
            String text = rec.getResult(stream).getText();
            return text == null ? "" : text.trim();
        } catch (Throwable t) {
            loadError = String.valueOf(t);
            Log.w(TAG, "sherpa decode failed", t);
            return "";
        } finally {
            if (stream != null) {
                try { stream.release(); } catch (Throwable ignored) { }
            }
        }
    }
}
