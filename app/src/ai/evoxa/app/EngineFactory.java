package ai.evoxa.app;

import android.content.Context;

/**
 * One place to pick the brain. Keep this boring: no reflection magic, no
 * hidden fallbacks. If a runner is not shipped, the stub is the honest answer.
 *
 * Roadmap:
 *  - llama.cpp JNI runner (GGUF, arm64-v8a) -> primary, matches ModelSpec
 *  - MediaPipe/LiteRT-LM runner (.task/.litertlm) -> second engine
 *  - Cloud BYO-key -> separate CloudEngine, opt-in only, never default
 */
public final class EngineFactory {

    private EngineFactory() { }

    public static LlmEngine create(Context ctx, ModelStore store) {
        // TODO(llama.cpp): return new LlamaCppEngine(...) once the jni .so ships.
        return new StubLlmEngine(store);
    }
}
