package ai.evoxa.app;

/**
 * The only way the app talks to a brain. Swap the implementation (llama.cpp
 * JNI, MediaPipe/LiteRT-LM, or a cloud bridge) without touching UI or tools.
 *
 * Implementations must be safe to call from a background thread and must
 * stream tokens so the first-token latency budget is measurable.
 */
public interface LlmEngine {

    /** Stable id for diagnostics/UI, e.g. "stub", "llama.cpp", "mediapipe". */
    String id();

    /** True when this engine can answer right now (model loaded and verified). */
    boolean isReady();

    /** Load/allocate. Cheap no-op for stub and cloud engines. */
    void load() throws Exception;

    /**
     * @param prompt      full prompt (system + history already flattened by caller)
     * @param maxTokens   upper bound for the answer
     * @param callback    token stream; onDone must fire exactly once on success
     */
    void generate(String prompt, int maxTokens, Callback callback);

    void cancel();

    void close();

    interface Callback {
        void onToken(String token);

        void onDone(String fullText, int tokenCount, long firstTokenMs);

        /** code: not_ready | cancelled | oom | native | io */
        void onError(String code, String message);
    }
}
