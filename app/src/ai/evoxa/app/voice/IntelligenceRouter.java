package ai.evoxa.app.voice;

/**
 * Dual-brain intelligence router separating voice/audio I/O from decision/reasoning selection.
 *
 * <p>Selects deterministically among Local Command Router, Configured Cloud Text Models,
 * Gemini Live Native Audio, On-Device Local Models (llama.cpp), and the existing EVOXA
 * Computer Use broker without silent unconsented cloud fallbacks.</p>
 */
public final class IntelligenceRouter {

    /** Active execution brain handling a turn. */
    public enum BrainRoute {
        LOCAL_COMMAND_ROUTER("local_command_router", "Local Command Router", false),
        COMPUTER_USE_BROKER("computer_use_broker", "EVOXA Computer Use", false),
        GEMINI_LIVE("gemini_live", "Gemini Live", true),
        CLOUD_TEXT_MODEL("cloud_text_model", "Configured Cloud Brain", true),
        LOCAL_LLAMA_CPP("local_llama_cpp", "On-Device Local Model", false),
        UNAVAILABLE("unavailable", "Unavailable", false);

        private final String id;
        private final String label;
        private final boolean requiresNetwork;

        BrainRoute(String id, String label, boolean requiresNetwork) {
            this.id = id;
            this.label = label;
            this.requiresNetwork = requiresNetwork;
        }

        public String id() { return id; }
        public String label() { return label; }
        public boolean requiresNetwork() { return requiresNetwork; }
    }

    /** Policy inputs describing user request and environment capabilities. */
    public static final class TurnContext {
        public VoiceMode mode = VoiceMode.AUTO;
        public boolean privacyLocalOnly;
        public boolean networkOnline;
        public boolean isSimpleDeviceCommand;
        public boolean isComputerUseTask;
        public boolean geminiLiveSessionActive;
        public boolean hasLocalGgufModelReady;
        public boolean hasCloudProviderConfigured;
        public String configuredProvider = "evoxa";
        public String configuredModel = "";
    }

    /** Transparent routing outcome recorded on the active session & UI metadata. */
    public static final class IntelligenceSelection {
        public final BrainRoute route;
        public final String providerId;
        public final String modelId;
        public final boolean allowed;
        public final String reason;

        public IntelligenceSelection(BrainRoute route, String providerId, String modelId,
                                     boolean allowed, String reason) {
            this.route = route;
            this.providerId = providerId;
            this.modelId = modelId;
            this.allowed = allowed;
            this.reason = reason;
        }
    }

    private IntelligenceRouter() { }

    /** Resolves which intelligence engine is permitted and selected for the current turn. */
    public static IntelligenceSelection selectForTurn(TurnContext ctx) {
        if (ctx == null) {
            return new IntelligenceSelection(BrainRoute.UNAVAILABLE, "", "", false, "Missing turn context.");
        }
        if (ctx.isComputerUseTask) {
            return new IntelligenceSelection(BrainRoute.COMPUTER_USE_BROKER, "computer_use",
                    "EvoxaComputerUseEngine", true, "UI automation / Computer Use task routed to existing broker.");
        }
        if (ctx.isSimpleDeviceCommand) {
            return new IntelligenceSelection(BrainRoute.LOCAL_COMMAND_ROUTER, "local",
                    "deterministic-commands", true, "Deterministic device action routed locally.");
        }

        if (ctx.privacyLocalOnly || ctx.mode == VoiceMode.OFFLINE) {
            if (ctx.hasLocalGgufModelReady) {
                return new IntelligenceSelection(BrainRoute.LOCAL_LLAMA_CPP, "local",
                        ctx.configuredModel, true, "Offline/Local Only mode running GGUF inference on device.");
            }
            return new IntelligenceSelection(BrainRoute.LOCAL_COMMAND_ROUTER, "local",
                    "offline-commands", true,
                    "Offline mode active without GGUF model installed; handling local commands only (cloud blocked).");
        }

        if (ctx.mode == VoiceMode.LIVE || (ctx.mode == VoiceMode.AUTO && ctx.geminiLiveSessionActive)) {
            if (ctx.geminiLiveSessionActive && ctx.networkOnline) {
                return new IntelligenceSelection(BrainRoute.GEMINI_LIVE, "gemini",
                        !ctx.configuredModel.isEmpty() ? ctx.configuredModel : LiveModelRegistry.getDefaultModelId(),
                        true, "Streaming turn processed natively by Gemini Live.");
            }
            if (ctx.mode == VoiceMode.LIVE) {
                return new IntelligenceSelection(BrainRoute.UNAVAILABLE, "gemini",
                        ctx.configuredModel, false, "Gemini Live session is not connected.");
            }
        }

        if (!ctx.networkOnline) {
            if (ctx.hasLocalGgufModelReady) {
                return new IntelligenceSelection(BrainRoute.LOCAL_LLAMA_CPP, "local",
                        ctx.configuredModel, true, "Network offline; using installed on-device GGUF model.");
            }
            return new IntelligenceSelection(BrainRoute.UNAVAILABLE, "offline", "", false,
                    "Network is offline and no local GGUF model is installed.");
        }

        if (!ctx.hasCloudProviderConfigured) {
            if (ctx.hasLocalGgufModelReady) {
                return new IntelligenceSelection(BrainRoute.LOCAL_LLAMA_CPP, "local",
                        ctx.configuredModel, true, "Using on-device GGUF model.");
            }
            return new IntelligenceSelection(BrainRoute.UNAVAILABLE, ctx.configuredProvider,
                    ctx.configuredModel, false, "No cloud provider configured.");
        }

        return new IntelligenceSelection(
                BrainRoute.CLOUD_TEXT_MODEL,
                ctx.configuredProvider != null ? ctx.configuredProvider : "evoxa",
                ctx.configuredModel != null ? ctx.configuredModel : "",
                true,
                "Eco/Auto text turn routed to configured brain without silent provider swap."
        );
    }
}
