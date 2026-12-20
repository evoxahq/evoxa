package ai.evoxa.app;

import android.content.Context;
import android.os.SystemClock;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Multi-model, resumable, SHA-256 verified downloader for EVOXA Local Intelligence.
 * Supports Pause, Resume (HTTP Range), Cancel, Speed calculation, Safe Storage Pre-checks,
 * and post-download native model verification/initialization without affecting other installed models.
 */
public final class ModelDownloader {

    private static final String TAG = "EvoxaModel";
    private static final int CONNECT_TIMEOUT_MS = 20_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final long PROGRESS_INTERVAL_MS = 300L;
    private static final int BUFFER = 64 * 1024;

    public interface Listener {
        void onProgress(String modelId, long bytes, long total, int percent, long speedBps);
        void onState(String modelId, String state);
        void onError(String modelId, String code, String message);
    }

    public interface LegacyListener {
        void onProgress(long bytes, long total, int percent);
        void onState(String state);
        void onError(String code, String message);
    }

    private final Context app;
    private final ModelStore store;
    private final Listener listener;
    private volatile LlmEngine verifierEngine;

    private volatile boolean running = false;
    private volatile boolean pausedRequested = false;
    private volatile boolean cancelled = false;
    private volatile String activeId = "";
    private volatile String liveState = "";
    private volatile long liveBytes = 0L;
    private volatile long liveTotal = 0L;
    private volatile long liveSpeedBps = 0L;
    private volatile HttpURLConnection conn = null;
    private Thread worker = null;

    public ModelDownloader(Context ctx, ModelStore store, Listener listener) {
        this.app = ctx.getApplicationContext();
        this.store = store;
        this.listener = listener;
    }

    public ModelDownloader(Context ctx, ModelStore store, final LegacyListener legacy) {
        this(ctx, store, new Listener() {
            @Override
            public void onProgress(String modelId, long bytes, long total, int percent, long speedBps) {
                legacy.onProgress(bytes, total, percent);
            }

            @Override
            public void onState(String modelId, String state) {
                legacy.onState(state);
            }

            @Override
            public void onError(String modelId, String code, String message) {
                legacy.onError(code, message);
            }
        });
    }

    public void setVerifierEngine(LlmEngine engine) {
        this.verifierEngine = engine;
    }

    public boolean isRunning() { return running; }
    public String getActiveDownloadId() { return running ? activeId : ""; }
    public String getLiveState() { return liveState; }
    public long getLiveBytes() { return liveBytes; }
    public long getLiveTotal() { return liveTotal; }
    public long getLiveSpeedBps() { return liveSpeedBps; }

    public synchronized void start() {
        start(store.getActiveModelId());
    }

    public synchronized void start(final String modelId) {
        final ModelCatalog.Entry entry = ModelCatalog.find(modelId);
        if (entry == null) {
            listener.onError(modelId, "invalid", "Unknown model selected.");
            return;
        }
        if (running) {
            listener.onError(modelId, "busy", "Another model download is already active.");
            return;
        }
        pausedRequested = false;
        cancelled = false;
        running = true;
        activeId = entry.id;
        liveBytes = store.bytes(entry.id);
        liveTotal = entry.sizeBytes;
        liveSpeedBps = 0L;
        store.setPaused(entry.id, false);
        store.setInterrupted(entry.id, false);
        store.setLastError(entry.id, "");
        worker = new Thread(() -> run(entry), "evoxa-model-dl-" + entry.id);
        worker.start();
    }

    public void pause(String modelId) {
        if (!running || (modelId != null && !modelId.isEmpty() && !modelId.equals(activeId))) {
            if (modelId != null) store.setPaused(modelId, true);
            return;
        }
        pausedRequested = true;
        store.setPaused(activeId, true);
        HttpURLConnection c = conn;
        if (c != null) {
            try { c.disconnect(); } catch (Exception ignored) { }
        }
    }

    public void cancel() {
        cancel(activeId, false);
    }

    public void cancel(String modelId, boolean deletePart) {
        if (modelId == null || modelId.isEmpty()) modelId = activeId;
        if (running && modelId.equals(activeId)) {
            cancelled = true;
            pausedRequested = false;
            HttpURLConnection c = conn;
            if (c != null) {
                try { c.disconnect(); } catch (Exception ignored) { }
            }
        }
        if (deletePart && modelId != null && !modelId.isEmpty()) {
            store.clearPartOnly(modelId);
        }
    }

    private void run(ModelCatalog.Entry entry) {
        final String id = entry.id;
        final File part = store.partFile(id);
        try {
            File dir = store.dir();
            if (!dir.isDirectory() && !dir.mkdirs()) {
                fail(id, "io", "Could not create the model storage folder.");
                return;
            }

            if (store.isModelReady(id)) {
                emitState(id, ModelStore.READY);
                return;
            }

            DeviceCapability.Snapshot snap = DeviceCapability.inspect(app, dir, LlamaCppEngine.isNativeAvailable());
            long existing = part.isFile() ? part.length() : 0L;
            String compat = DeviceCapability.compatibilityStatus(entry, snap, existing);
            if ("incompatible".equals(compat)) {
                String reason = DeviceCapability.compatibilityReason(entry, snap, existing);
                emitState(id, ModelStore.INCOMPATIBLE);
                fail(id, "compat", reason);
                return;
            }

            long needed = Math.max(0L, entry.sizeBytes - existing) + (96L * 1024L * 1024L);
            long free = dir.getUsableSpace();
            if (free > 0 && free < needed) {
                fail(id, "storage", String.format(Locale.US, "Not enough internal storage (need %.2f GB free).", needed / (1024.0 * 1024.0 * 1024.0)));
                return;
            }

            emitState(id, ModelStore.DOWNLOADING);

            HttpURLConnection c = (HttpURLConnection) new URL(entry.url).openConnection();
            conn = c;
            c.setConnectTimeout(CONNECT_TIMEOUT_MS);
            c.setReadTimeout(READ_TIMEOUT_MS);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("User-Agent", "Evoxa/8.5 (Android)");
            c.setRequestProperty("Accept-Encoding", "identity");
            if (existing > 0) {
                c.setRequestProperty("Range", "bytes=" + existing + "-");
            }

            int code = c.getResponseCode();
            boolean append;
            if (code == HttpURLConnection.HTTP_PARTIAL) {
                append = true;
            } else if (code == HttpURLConnection.HTTP_OK) {
                append = false;
                existing = 0L;
            } else if (code == 416 && existing >= entry.sizeBytes) {
                append = true;
            } else {
                fail(id, "http", "Download server returned HTTP " + code + ".");
                return;
            }

            long contentLength = c.getContentLengthLong();
            long total = contentLength > 0 ? existing + contentLength : entry.sizeBytes;
            liveTotal = total;

            long done = existing;
            long lastEmit = SystemClock.elapsedRealtime();
            long lastBytes = done;

            if (code != 416) {
                try (RandomAccessFile raf = new RandomAccessFile(part, "rw")) {
                    if (!append) raf.setLength(0L);
                    raf.seek(existing);

                    InputStream raw = c.getInputStream();
                    BufferedInputStream in = new BufferedInputStream(raw, BUFFER);
                    byte[] buf = new byte[BUFFER];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        if (pausedRequested) {
                            liveBytes = done;
                            liveSpeedBps = 0L;
                            store.setPaused(id, true);
                            emitState(id, ModelStore.PAUSED);
                            return;
                        }
                        if (cancelled) {
                            store.clearPartOnly(id);
                            emitState(id, ModelStore.AVAILABLE);
                            fail(id, "cancelled", "Download cancelled.");
                            return;
                        }
                        raf.write(buf, 0, n);
                        done += n;
                        long now = SystemClock.elapsedRealtime();
                        long dt = now - lastEmit;
                        if (dt >= PROGRESS_INTERVAL_MS) {
                            long speed = dt > 0 ? ((done - lastBytes) * 1000L / dt) : 0L;
                            lastEmit = now;
                            lastBytes = done;
                            emitProgress(id, done, total, speed);
                        }
                    }
                    emitProgress(id, done, total, 0L);
                } finally {
                    try { c.disconnect(); } catch (Exception ignored) { }
                    conn = null;
                }
            }

            if (pausedRequested) {
                store.setPaused(id, true);
                emitState(id, ModelStore.PAUSED);
                return;
            }
            if (cancelled) {
                store.clearPartOnly(id);
                emitState(id, ModelStore.AVAILABLE);
                fail(id, "cancelled", "Download cancelled.");
                return;
            }

            // Stage 7: Verify SHA-256 checksum before replacing/installing
            emitState(id, ModelStore.VERIFYING);
            String actual = sha256(part);
            if (!entry.sha256.equalsIgnoreCase(actual)) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                store.markCorrupt(id, "Downloaded checksum mismatch.");
                emitState(id, ModelStore.FAILED);
                fail(id, "checksum", "Downloaded file integrity check failed.");
                return;
            }

            // Stage 8: Installing
            emitState(id, ModelStore.INSTALLING);
            File target = store.modelFile(id);
            if (target.isFile() && !target.delete()) {
                fail(id, "io", "Could not overwrite old model file.");
                return;
            }
            if (!part.renameTo(target)) {
                fail(id, "io", "Could not move model into private storage.");
                return;
            }

            // Stage 9: Optimizing & native probe / self-check
            emitState(id, ModelStore.OPTIMIZING);
            if (verifierEngine instanceof LlamaCppEngine) {
                LlamaCppEngine llama = (LlamaCppEngine) verifierEngine;
                if (LlamaCppEngine.isNativeAvailable() && !llama.probeModelFile(target)) {
                    store.markCorrupt(id, "Model file failed GGUF native header validation.");
                    // Do not leave broken weights claiming Ready
                    emitState(id, ModelStore.FAILED);
                    fail(id, "runtime", "Downloaded GGUF failed native runtime probe.");
                    return;
                }
            }

            store.markVerified(id);
            store.setActiveModelId(id);
            emitState(id, ModelStore.READY);
        } catch (IOException e) {
            if (pausedRequested) {
                store.setPaused(id, true);
                emitState(id, ModelStore.PAUSED);
            } else if (cancelled) {
                store.clearPartOnly(id);
                emitState(id, ModelStore.AVAILABLE);
                fail(id, "cancelled", "Download cancelled.");
            } else {
                Log.w(TAG, "download interrupted", e);
                store.setInterrupted(id, true);
                emitState(id, ModelStore.INTERRUPTED);
                fail(id, "offline", "Download interrupted — tap Resume to continue from where it stopped.");
            }
        } catch (Exception e) {
            Log.w(TAG, "download error", e);
            store.setInterrupted(id, true);
            emitState(id, ModelStore.FAILED);
            fail(id, "io", String.valueOf(e.getMessage()));
        } finally {
            running = false;
            conn = null;
            liveSpeedBps = 0L;
            if (!ModelStore.PAUSED.equals(liveState) && !ModelStore.INTERRUPTED.equals(liveState)) {
                liveState = "";
            }
        }
    }

    private void emitProgress(String id, long done, long total, long speedBps) {
        liveBytes = done;
        liveTotal = total;
        liveSpeedBps = speedBps;
        long safeTotal = total > 0 ? total : 1L;
        int percent = (int) Math.min(100L, Math.max(0L, done * 100L / safeTotal));
        listener.onProgress(id, done, total, percent, speedBps);
    }

    private void emitState(String id, String state) {
        liveState = state;
        listener.onState(id, state);
    }

    private void fail(String id, String code, String message) {
        store.setLastError(id, message);
        listener.onError(id, code, message);
    }

    public static String sha256(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[BUFFER];
            int n;
            while ((n = in.read(buf)) != -1) {
                md.update(buf, 0, n);
            }
        }
        StringBuilder sb = new StringBuilder(64);
        for (byte b : md.digest()) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }
}
