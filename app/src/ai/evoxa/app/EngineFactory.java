package ai.evoxa.app;

import android.content.Context;

/**
 * Selects the best available on-device LLM engine:
 * - {@link LlamaCppEngine} when native arm64-v8a llama.cpp JNI ships and loads
 * - {@link StubLlmEngine} as an honest fallback on unsupported ABIs (e.g. x86 emulator without .so)
 */
public final class EngineFactory {

    private EngineFactory() { }

    public static LlmEngine create(Context ctx, ModelStore store) {
        if (LlamaCppEngine.isNativeAvailable()) {
            return new LlamaCppEngine(ctx, store);
        }
        return new StubLlmEngine(store);
    }
}
