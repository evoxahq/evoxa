package ai.evoxa.app;

import android.content.Context;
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
 * Resumable, checksum-verified model download.
 *
 * Invariants:
 *  - Bytes land in "<id>.gguf.part" and are only renamed to "<id>.gguf" after
 *    the SHA256 matches. A half-written file can never be loaded.
 *  - Resumes with an HTTP Range request; a server that ignores Range (200)
 *    restarts from byte 0 instead of appending garbage.
 *  - Progress/state callbacks come from one worker thread; the caller is
 *    responsible for hopping to the UI thread.
 */
public final class ModelDownloader {

    private static final String TAG = "EvoxaModel";
    private static final int CONNECT_TIMEOUT_MS = 20_000;
    private static final int READ_TIMEOUT_MS = 30_000;
    private static final long PROGRESS_INTERVAL_MS = 250L;
    private static final int BUFFER = 64 * 1024;

    public interface Listener {
        void onProgress(long bytes, long total, int percent);

        /** state: downloading | verifying | ready | corrupt | missing */
        void onState(String state);

        /** code: offline | http | storage | checksum | io | busy | cancelled */
        void onError(String code, String message);
    }

    private final Context app;
    private final ModelStore store;
    private final Listener listener;

    private volatile boolean running = false;
    private volatile boolean cancelled = false;
    private volatile HttpURLConnection conn = null;
    private Thread worker = null;

    public ModelDownloader(Context ctx, ModelStore store, Listener listener) {
        this.app = ctx.getApplicationContext();
        this.store = store;
        this.listener = listener;
    }

    public boolean isRunning() {
        return running;
    }

    public synchronized void start() {
        if (running) {
            listener.onError("busy", "A download is already running.");
            return;
        }
        cancelled = false;
        running = true;
        worker = new Thread(this::run, "evoxa-model-download");
        worker.start();
    }

    public void cancel() {
        cancelled = true;
        HttpURLConnection c = conn;
        if (c != null) {
            try {
                c.disconnect();
            } catch (Exception ignored) {
            }
        }
    }

    private void run() {
        File part = store.partFile();
        try {
            File dir = store.dir();
            if (!dir.isDirectory() && !dir.mkdirs()) {
                fail("io", "Could not create the model folder.");
                return;
            }

            if (store.realState().equals(ModelStore.READY)) {
                listener.onState(ModelStore.READY);
                return;
            }

            long existing = part.isFile() ? part.length() : 0L;
            long needed = Math.max(0L, ModelSpec.SIZE - existing) + ModelSpec.SPACE_MARGIN;
            long free = dir.getUsableSpace();
            if (free > 0 && free < needed) {
                fail("storage", "Not enough storage for the model.");
                return;
            }

            listener.onState(ModelStore.DOWNLOADING);

            HttpURLConnection c = (HttpURLConnection) new URL(ModelSpec.URL).openConnection();
            conn = c;
            c.setConnectTimeout(CONNECT_TIMEOUT_MS);
            c.setReadTimeout(READ_TIMEOUT_MS);
            c.setInstanceFollowRedirects(true);
            c.setRequestProperty("User-Agent", "Evoxa/1.0 (Android)");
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
            } else {
                fail("http", "Server returned HTTP " + code + ".");
                return;
            }

            long contentLength = c.getContentLengthLong();
            long total = contentLength > 0 ? existing + contentLength : ModelSpec.SIZE;

            long done = existing;
            long lastEmit = 0L;
            try (RandomAccessFile raf = new RandomAccessFile(part, "rw")) {
                if (!append) {
                    raf.setLength(0L);
                }
                raf.seek(existing);

                InputStream raw = c.getInputStream();
                BufferedInputStream in = new BufferedInputStream(raw, BUFFER);
                byte[] buf = new byte[BUFFER];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (cancelled) {
                        fail("cancelled", "Download cancelled.");
                        return;
                    }
                    raf.write(buf, 0, n);
                    done += n;
                    long now = android.os.SystemClock.elapsedRealtime();
                    if (now - lastEmit >= PROGRESS_INTERVAL_MS) {
                        lastEmit = now;
                        emitProgress(done, total);
                    }
                }
                emitProgress(done, total);
            } finally {
                try {
                    c.disconnect();
                } catch (Exception ignored) {
                }
                conn = null;
            }

            if (cancelled) {
                fail("cancelled", "Download cancelled.");
                return;
            }

            listener.onState(ModelStore.VERIFYING);
            String actual = sha256(part);
            if (!ModelSpec.SHA256.equalsIgnoreCase(actual)) {
                //noinspection ResultOfMethodCallIgnored
                part.delete();
                store.markCorrupt();
                listener.onState(ModelStore.CORRUPT);
                fail("checksum", "The downloaded file is damaged.");
                return;
            }

            File target = store.modelFile();
            if (target.isFile() && !target.delete()) {
                fail("io", "Could not replace the old model file.");
                return;
            }
            if (!part.renameTo(target)) {
                fail("io", "Could not finish saving the model.");
                return;
            }
            store.markVerified();
            listener.onState(ModelStore.READY);
        } catch (IOException e) {
            if (cancelled) {
                fail("cancelled", "Download cancelled.");
            } else {
                Log.w(TAG, "download failed", e);
                // A partially written file is kept so the next attempt resumes.
                fail("offline", "Download paused - no connection.");
            }
        } catch (Exception e) {
            Log.w(TAG, "download failed", e);
            fail("io", String.valueOf(e.getMessage()));
        } finally {
            running = false;
            conn = null;
        }
    }

    private void emitProgress(long done, long total) {
        long safeTotal = total > 0 ? total : ModelSpec.SIZE;
        int percent = (int) Math.min(100L, Math.max(0L, done * 100L / safeTotal));
        listener.onProgress(done, safeTotal, percent);
    }

    private void fail(String code, String message) {
        listener.onError(code, message);
    }

    /** Streaming SHA256 of a file; hex, lowercase. */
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
