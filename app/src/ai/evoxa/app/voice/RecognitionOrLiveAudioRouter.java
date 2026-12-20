package ai.evoxa.app.voice;

/**
 * Explicit router deciding which audio input/recognition pipeline executes for a given
 * {@link VoiceMode}, privacy state, network state, and capability snapshot.
 *
 * <p>Never silently falls back to cloud services when {@code OFFLINE} or {@code privacyLocalOnly}
 * is active, and never pretends Live Conversation is running when a Live transport isn't active.</p>
 */
public final class RecognitionOrLiveAudioRouter {

    /** Concrete audio transport chosen for a voice session. */
    public enum AudioTransport {
        IDLE("idle", "Standby"),
        LIVE_AUDIO_BIDI("live_audio_bidi", "Gemini Live Bidirectional Audio"),
        SINGLE_UTTERANCE_STT("single_utterance_stt", "Android SpeechRecognizer (Single Utterance)"),
        ON_DEVICE_OFFLINE_STT("on_device_offline_stt", "On-Device SpeechRecognizer"),
        CLOUD_WHISPER_PCM("cloud_whisper_pcm", "Cloud Whisper PCM"),
        BLOCKED("blocked", "Unavailable");

        private final String id;
        private final String displayName;

        AudioTransport(String id, String displayName) {
            this.id = id;
            this.displayName = displayName;
        }

        public String id() { return id; }
        public String displayName() { return displayName; }
    }

    /** Policy inputs evaluated strictly on each session or mode transition. */
    public static final class PolicyInput {
        public VoiceMode requestedMode = VoiceMode.AUTO;
        public boolean hasMicPermission;
        public boolean privacyLocalOnly;
        public boolean networkOnline;
        public boolean geminiLiveEnabledInAuto;
        public boolean hasGeminiKey;
        public boolean hasGroqKey;
        public boolean speechServiceAvailable;
        public boolean onDeviceSpeechAvailable;
        public String preferredHearingEngine = "auto";
    }

    /** Deterministic routing decision plus exact honest explanation if blocked or downgraded. */
    public static final class RouteDecision {
        public final VoiceMode effectiveMode;
        public final AudioTransport transport;
        public final boolean allowsContinuousDuplex;
        public final boolean blocked;
        public final String blockCode;
        public final String reason;

        public RouteDecision(VoiceMode effectiveMode, AudioTransport transport,
                             boolean allowsContinuousDuplex, boolean blocked,
                             String blockCode, String reason) {
            this.effectiveMode = effectiveMode;
            this.transport = transport;
            this.allowsContinuousDuplex = allowsContinuousDuplex;
            this.blocked = blocked;
            this.blockCode = blockCode;
            this.reason = reason;
        }
    }

    private RecognitionOrLiveAudioRouter() { }

    /** Computes the authoritative transport decision for the current session parameters. */
    public static RouteDecision resolve(PolicyInput in) {
        if (in == null) {
            return new RouteDecision(VoiceMode.ECO, AudioTransport.BLOCKED, false, true, "invalid_policy", "Missing routing policy.");
        }
        if (!in.hasMicPermission) {
            return new RouteDecision(in.requestedMode, AudioTransport.BLOCKED, false, true,
                    "permission_required", "Microphone permission is required.");
        }

        // Strict privacy lock: Local Only NEVER allows Live Audio or Cloud Whisper
        if (in.privacyLocalOnly || in.requestedMode == VoiceMode.OFFLINE) {
            if (in.onDeviceSpeechAvailable || in.speechServiceAvailable) {
                return new RouteDecision(
                        VoiceMode.OFFLINE,
                        AudioTransport.ON_DEVICE_OFFLINE_STT,
                        false,
                        false,
                        "",
                        in.onDeviceSpeechAvailable
                                ? "On-device speech recognizer ready under Local Only policy."
                                : "Platform offline/local speech recognizer requested under Offline mode."
                );
            }
            return new RouteDecision(
                    VoiceMode.OFFLINE,
                    AudioTransport.BLOCKED,
                    false,
                    true,
                    "offline_stt_unavailable",
                    "No on-device speech recognition engine is available on this device."
            );
        }

        if (in.requestedMode == VoiceMode.LIVE) {
            if (!in.hasGeminiKey) {
                return new RouteDecision(VoiceMode.LIVE, AudioTransport.BLOCKED, false, true,
                        "gemini_key_missing",
                        "Live Conversation requires a Gemini API key in Settings → Brain.");
            }
            if (!in.networkOnline) {
                return new RouteDecision(VoiceMode.LIVE, AudioTransport.BLOCKED, false, true,
                        "network_offline",
                        "Live Conversation requires an active internet connection.");
            }
            return new RouteDecision(
                    VoiceMode.LIVE,
                    AudioTransport.LIVE_AUDIO_BIDI,
                    true,
                    false,
                    "",
                    "Gemini Live bidirectional 16kHz PCM audio streaming selected."
            );
        }

        if (in.requestedMode == VoiceMode.ECO) {
            if ("cloud".equalsIgnoreCase(in.preferredHearingEngine) && in.hasGroqKey && in.networkOnline) {
                return new RouteDecision(
                        VoiceMode.ECO,
                        AudioTransport.CLOUD_WHISPER_PCM,
                        false,
                        false,
                        "",
                        "Eco mode using buffered Cloud Whisper PCM transcription."
                );
            }
            if (!in.speechServiceAvailable && !in.onDeviceSpeechAvailable) {
                return new RouteDecision(VoiceMode.ECO, AudioTransport.BLOCKED, false, true,
                        "stt_unavailable", "Android speech recognition service is unavailable.");
            }
            return new RouteDecision(
                    VoiceMode.ECO,
                    AudioTransport.SINGLE_UTTERANCE_STT,
                    false,
                    false,
                    "",
                    "Eco Conversation: single-utterance Android SpeechRecognizer with zero silence-restart loop."
            );
        }

        // AUTO / DUAL ENGINE mode
        if (in.geminiLiveEnabledInAuto && in.hasGeminiKey && in.networkOnline) {
            return new RouteDecision(
                    VoiceMode.AUTO,
                    AudioTransport.LIVE_AUDIO_BIDI,
                    true,
                    false,
                    "",
                    "Auto Dual-Engine using Gemini Live audio with local command & Computer Use routing."
            );
        }
        if ("cloud".equalsIgnoreCase(in.preferredHearingEngine) && in.hasGroqKey && in.networkOnline) {
            return new RouteDecision(
                    VoiceMode.AUTO,
                    AudioTransport.CLOUD_WHISPER_PCM,
                    false,
                    false,
                    "",
                    "Auto Dual-Engine using Cloud Whisper PCM capture."
            );
        }
        if (!in.networkOnline && (in.onDeviceSpeechAvailable || in.speechServiceAvailable)) {
            return new RouteDecision(
                    VoiceMode.AUTO,
                    AudioTransport.ON_DEVICE_OFFLINE_STT,
                    false,
                    false,
                    "",
                    "Auto mode routed to offline on-device recognition while disconnected."
            );
        }
        if (in.speechServiceAvailable || in.onDeviceSpeechAvailable) {
            return new RouteDecision(
                    VoiceMode.AUTO,
                    AudioTransport.SINGLE_UTTERANCE_STT,
                    false,
                    false,
                    "",
                    "Auto Dual-Engine using SpeechRecognizer + local command/cloud text routing."
            );
        }
        return new RouteDecision(
                VoiceMode.AUTO,
                AudioTransport.BLOCKED,
                false,
                true,
                "stt_unavailable",
                "No voice recognition service available."
        );
    }
}
