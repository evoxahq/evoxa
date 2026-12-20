package ai.evoxa.app.voice;

/**
 * User-selectable EVOXA 10.2 conversation routing modes.
 */
public enum VoiceMode {
    AUTO("auto", "Auto (Dual Engine)", "Smart routing between local commands, text models, Live voice, and offline tools"),
    LIVE("live", "Live Conversation", "Continuous bidirectional Gemini Live audio streaming with adaptive turn detection"),
    ECO("eco", "Eco Conversation", "Single-utterance SpeechRecognizer paired with configured text brain and TTS"),
    OFFLINE("offline", "Offline Conversation", "Strict on-device speech recognition, local intent/GGUF inference, and local TTS");

    private final String id;
    private final String displayName;
    private final String summary;

    VoiceMode(String id, String displayName, String summary) {
        this.id = id;
        this.displayName = displayName;
        this.summary = summary;
    }

    /** Returns stable lowercase identifier used in prefs and JS state. */
    public String id() {
        return id;
    }

    /** Returns concise human-readable title. */
    public String displayName() {
        return displayName;
    }

    /** Returns short behavioral summary for Settings and Voice UI. */
    public String summary() {
        return summary;
    }

    /** Parses a mode name or wire id, defaulting safely to {@link #AUTO}. */
    public static VoiceMode fromString(String raw) {
        if (raw == null) return AUTO;
        String clean = raw.trim().toLowerCase();
        for (VoiceMode m : values()) {
            if (m.id.equals(clean) || m.name().equalsIgnoreCase(clean)) {
                return m;
            }
        }
        return AUTO;
    }
}
