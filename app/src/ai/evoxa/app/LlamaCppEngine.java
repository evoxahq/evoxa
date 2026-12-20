package ai.evoxa.app;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/**
 * Native llama.cpp JNI runner implementing {@link LlmEngine} across all
 * downloaded 4-bit GGUF models in {@link ModelCatalog}.
 */
public final class LlamaCppEngine implements LlmEngine {

    private static final String TAG = "EvoxaLlamaEngine";
    private static volatile boolean sLibraryTried = false;
    private static volatile boolean sLibraryAvailable = false;

    static {
        try {
            System.loadLibrary("c++_shared");
        } catch (Throwable ignored) { }
        try {
            System.loadLibrary("evoxa_llama");
            sLibraryAvailable = true;
        } catch (Throwable t) {
            Log.w(TAG, "libevoxa_llama.so not loaded: " + t.getMessage());
            sLibraryAvailable = false;
        }
        sLibraryTried = true;
    }

    public static boolean isNativeAvailable() {
        return sLibraryTried && sLibraryAvailable;
    }

    private static native void nativeInitBackend(String nativeLibDir);
    private static native boolean nativeProbeModel(String modelPath);
    private static native long nativeLoadModel(String modelPath, int nCtx, int nThreads);
    private static native void nativeUnloadModel(long handle);
    private static native void nativeCancel();
    private static native String nativeFormatChat(long handle, String[] roles, String[] contents, String hint);
    private static native int nativeGenerate(long handle, String formattedPrompt, int maxTokens, float temperature, NativeStreamSink sink);

    private interface NativeStreamSink {
        void onNativeToken(String token);
        void onNativeStats(int tokens, long firstTokenMs, double tokensPerSec);
    }

    private final Context appCtx;
    private final ModelStore store;
    private final Object lock = new Object();

    private long handle = 0L;
    private String loadedModelId = "";
    private int loadedCtx = 0;
    private double lastTokensPerSec = 0.0;
    private long lastFirstTokenMs = 0L;
    private volatile boolean generating = false;

    public LlamaCppEngine(Context ctx, ModelStore store) {
        this.appCtx = ctx.getApplicationContext();
        this.store = store;
        if (isNativeAvailable()) {
            String libDir = "";
            try {
                libDir = appCtx.getApplicationInfo().nativeLibraryDir;
            } catch (Exception ignored) { }
            nativeInitBackend(libDir);
        }
    }

    @Override
    public String id() {
        return isNativeAvailable() ? "llama.cpp" : "stub";
    }

    @Override
    public boolean isReady() {
        return isNativeAvailable() && handle != 0L && store.isModelReady(loadedModelId);
    }

    public String getLoadedModelId() {
        return handle != 0L ? loadedModelId : "";
    }

    public double getLastTokensPerSec() {
        return lastTokensPerSec;
    }

    public long getLastFirstTokenMs() {
        return lastFirstTokenMs;
    }

    public boolean probeModelFile(File f) {
        if (!isNativeAvailable() || f == null || !f.isFile()) return false;
        return nativeProbeModel(f.getAbsolutePath());
    }

    @Override
    public void load() throws Exception {
        String activeId = store.getActiveModelId();
        loadModel(activeId, store.getPreferredContext(), store.getPreferredThreads());
    }

    public void loadModel(String modelId, int preferredCtx, int preferredThreads) throws Exception {
        if (!isNativeAvailable()) {
            throw new IllegalStateException("Native llama.cpp library unavailable on this device ABI.");
        }
        ModelCatalog.Entry entry = ModelCatalog.find(modelId);
        if (entry == null) {
            throw new IllegalArgumentException("Unknown model: " + modelId);
        }
        File f = store.modelFile(modelId);
        if (!f.isFile() || !store.isModelReady(modelId)) {
            throw new IllegalStateException("Model " + entry.name + " is not installed yet.");
        }
        DeviceCapability.Snapshot snap = DeviceCapability.inspect(appCtx, store.dir(), true);
        int safeCtx = DeviceCapability.safeContextLength(entry, snap, preferredCtx);
        int safeThreads = preferredThreads > 0 ? Math.min(8, preferredThreads) : DeviceCapability.recommendedThreads(snap);

        synchronized (lock) {
            if (handle != 0L && modelId.equals(loadedModelId) && loadedCtx == safeCtx) {
                return;
            }
            if (handle != 0L) {
                nativeUnloadModel(handle);
                handle = 0L;
                loadedModelId = "";
                loadedCtx = 0;
            }
            long h = nativeLoadModel(f.getAbsolutePath(), safeCtx, safeThreads);
            if (h == 0L) {
                throw new IllegalStateException("Failed to initialize " + entry.name + " (check free RAM).");
            }
            handle = h;
            loadedModelId = modelId;
            loadedCtx = safeCtx;
        }
    }

    public void unload() {
        synchronized (lock) {
            if (handle != 0L) {
                nativeUnloadModel(handle);
                handle = 0L;
                loadedModelId = "";
                loadedCtx = 0;
            }
        }
    }

    @Override
    public void generate(String prompt, int maxTokens, Callback callback) {
        generateChat(store.getActiveModelId(), "", "[]", prompt, maxTokens, 0.7f, callback);
    }

    public void generateChat(
            String modelId,
            String systemPrompt,
            String messagesJson,
            String userPrompt,
            int maxTokens,
            float temperature,
            Callback callback
    ) {
        if (callback == null) return;
        try {
            if (!isNativeAvailable()) {
                callback.onError("native", "On-device inference library is unavailable on this CPU.");
                return;
            }
            String targetId = (modelId != null && !modelId.isEmpty()) ? modelId : store.getActiveModelId();
            if (!store.isModelReady(targetId)) {
                callback.onError("not_ready", "No local model is ready. Install one under Settings -> AI & Models.");
                return;
            }
            loadModel(targetId, store.getPreferredContext(), store.getPreferredThreads());
            ModelCatalog.Entry entry = ModelCatalog.find(targetId);

            // Build native chat role/content arrays
            java.util.List<String> roles = new java.util.ArrayList<>();
            java.util.List<String> contents = new java.util.ArrayList<>();
            if (systemPrompt != null && !systemPrompt.trim().isEmpty()) {
                roles.add("system");
                contents.add(systemPrompt.trim());
            }
            if (messagesJson != null && !messagesJson.isEmpty()) {
                try {
                    JSONArray arr = new JSONArray(messagesJson);
                    for (int i = 0; i < arr.length(); i++) {
                        JSONObject m = arr.optJSONObject(i);
                        if (m == null) continue;
                        String r = m.optString("role", "user");
                        String c = m.optString("content", "");
                        if (!c.isEmpty()) {
                            roles.add("model".equals(r) ? "assistant" : r);
                            contents.add(c);
                        }
                    }
                } catch (Exception ignored) { }
            }
            if (userPrompt != null && !userPrompt.trim().isEmpty()) {
                roles.add("user");
                contents.add(userPrompt);
            }
            if (roles.isEmpty()) {
                callback.onError("not_ready", "Empty prompt.");
                return;
            }

            long activeHandle;
            synchronized (lock) {
                activeHandle = handle;
            }
            if (activeHandle == 0L) {
                callback.onError("not_ready", "Model session is not initialized.");
                return;
            }

            String formatted = nativeFormatChat(
                    activeHandle,
                    roles.toArray(new String[0]),
                    contents.toArray(new String[0]),
                    entry != null ? entry.promptTemplateHint : "chatml"
            );

            final StringBuilder full = new StringBuilder();
            final int[] tokenCount = new int[]{0};
            final long[] firstMs = new long[]{0L};
            final long started = SystemClock.elapsedRealtime();
            generating = true;

            int rc = nativeGenerate(
                    activeHandle,
                    formatted,
                    Math.max(16, Math.min(2048, maxTokens)),
                    Math.max(0f, Math.min(1.5f, temperature)),
                    new NativeStreamSink() {
                        @Override
                        public void onNativeToken(String token) {
                            if (token == null || token.isEmpty()) return;
                            full.append(token);
                            tokenCount[0]++;
                            callback.onToken(token);
                        }

                        @Override
                        public void onNativeStats(int tokens, long ftMs, double tps) {
                            tokenCount[0] = tokens;
                            firstMs[0] = ftMs > 0 ? ftMs : (SystemClock.elapsedRealtime() - started);
                            lastFirstTokenMs = firstMs[0];
                            lastTokensPerSec = tps;
                        }
                    }
            );
            generating = false;

            if (rc == 1) {
                callback.onError("cancelled", "Generation cancelled.");
            } else if (rc < 0) {
                callback.onError("native", "Local inference error code " + rc);
            } else {
                callback.onDone(full.toString(), tokenCount[0], firstMs[0]);
            }
        } catch (OutOfMemoryError oom) {
            generating = false;
            unload();
            callback.onError("oom", "Not enough free memory to run this model. Unload or close background apps.");
        } catch (Throwable t) {
            generating = false;
            callback.onError("native", t.getMessage() != null ? t.getMessage() : "Local inference failed.");
        }
    }

    @Override
    public void cancel() {
        if (generating && isNativeAvailable()) {
            nativeCancel();
        }
    }

    @Override
    public void close() {
        cancel();
        unload();
    }
}
