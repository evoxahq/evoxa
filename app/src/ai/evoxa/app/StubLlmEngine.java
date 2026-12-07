package ai.evoxa.app;

import android.os.SystemClock;

/**
 * Placeholder engine so the whole pipeline (bridge -> engine -> TTS) can be
 * built and tested before the native llama.cpp runner exists.
 *
 * It never pretends to be the real model: every reply is labelled "[stub]".
 * When the JNI runner lands, EngineFactory switches over and nothing else in
 * the app changes.
 */
public final class StubLlmEngine implements LlmEngine {

    private final ModelStore store;
    private volatile boolean cancelled = false;

    public StubLlmEngine(ModelStore store) {
        this.store = store;
    }

    @Override
    public String id() {
        return "stub";
    }

    @Override
    public boolean isReady() {
        return true;
    }

    @Override
    public void load() {
        // nothing to allocate
    }

    @Override
    public void generate(String prompt, int maxTokens, Callback cb) {
        cancelled = false;
        long started = SystemClock.elapsedRealtime();
        String clean = prompt == null ? "" : prompt.trim();
        if (clean.length() > 120) clean = clean.substring(0, 120) + "...";

        String reply = "[stub] On-device engine is not built into this APK yet. "
                + "Heard: \"" + clean + "\". "
                + "Download state: " + store.state() + ".";

        String[] words = reply.split(" ");
        StringBuilder full = new StringBuilder(reply.length());
        long firstTokenMs = -1L;
        int emitted = 0;

        for (int i = 0; i < words.length; i++) {
            if (cancelled) {
                cb.onError("cancelled", "Generation cancelled.");
                return;
            }
            String piece = (i == 0 ? "" : " ") + words[i];
            if (firstTokenMs < 0) firstTokenMs = SystemClock.elapsedRealtime() - started;
            full.append(piece);
            emitted++;
            cb.onToken(piece);
            try {
                Thread.sleep(i == 0 ? 90L : 22L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                cb.onError("cancelled", "Generation interrupted.");
                return;
            }
        }
        cb.onDone(full.toString(), emitted, Math.max(0L, firstTokenMs));
    }

    @Override
    public void cancel() {
        cancelled = true;
    }

    @Override
    public void close() {
        cancelled = true;
    }
}
