package ai.evoxa.app;

/**
 * Single source of truth for the on-device model artifact.
 * Pinned by Researcher: Qwen2.5 1.5B Instruct, Q4_K_M GGUF, Apache-2.0.
 *
 * Format note: GGUF -> llama.cpp. MediaPipe needs .task/.litertlm bundles, so
 * llama.cpp is the primary engine for this artifact; MediaPipe stays a second
 * engine for LiteRT-format models and must never be pointed at this URL.
 */
public final class ModelSpec {

    public static final String ID = "qwen2.5-1.5b-instruct-q4_k_m";

    public static final String URL =
            "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/"
                    + "qwen2.5-1.5b-instruct-q4_k_m.gguf";

    /** Pinned by Researcher from the HF Xet pointer; re-verified after download. */
    public static final String SHA256 =
            "6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e";

    /** ~1.12 GB. Used only for free-space pre-check; trust the SHA256, not this. */
    public static final long SIZE = 1_202_590_843L;

    /** Below this the model path is refused; UI shows the "not enough memory" screen. */
    public static final int MIN_RAM_MB = 4096;

    /** Free space margin above SIZE so the app can still write settings/temp files. */
    public static final long SPACE_MARGIN = 64L * 1024 * 1024;

    private ModelSpec() { }
}
