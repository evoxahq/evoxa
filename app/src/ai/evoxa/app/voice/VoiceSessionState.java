package ai.evoxa.app.voice;

import java.util.Collections;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.Map;
import java.util.Set;

/**
 * Authoritative 15-state session FSM for EVOXA voice sessions.
 *
 * <p>Key truthfulness invariants:
 * <ul>
 *   <li>{@link #CONNECTING} never means ready; a successful WebSocket upgrade is not Live readiness.</li>
 *   <li>{@link #AUTHENTICATING} → {@link #LIVE_SETUP_PENDING} → {@link #LIVE_CONNECTED} only becomes
 *       LIVE_CONNECTED after the server's {@code setupComplete} acknowledgement.</li>
 *   <li>{@link #LISTENING} is only entered when microphone capture is genuinely active;
 *       {@link #LIVE_CONNECTED} and {@link #MICROPHONE_STARTING} are never shown as Listening.</li>
 *   <li>Failures are explicit ({@link #CONNECTION_FAILED}, {@link #MICROPHONE_FAILED}) and are never
 *       disguised as a successful session.</li>
 * </ul>
 */
public enum VoiceSessionState {
    IDLE("Tap to talk", "idle", false, false),
    INITIALIZING("Initializing voice session", "initializing", false, false),
    CONNECTING("Connecting to Gemini Live", "connecting", false, false),
    AUTHENTICATING("Authenticating Gemini API key", "connecting", false, false),
    LIVE_SETUP_PENDING("Waiting for Live setup acknowledgement", "connecting", false, false),
    LIVE_CONNECTED("Live session ready", "live_connected", false, false),
    MICROPHONE_STARTING("Starting microphone", "connecting", false, false),
    LISTENING("Listening", "listening", true, false),
    THINKING("Thinking", "thinking", false, false),
    SPEAKING("Speaking", "speaking", false, true),
    INTERRUPTED("Interrupted", "interrupted", false, false),
    RECOVERING("Recovering connection", "recovering", false, false),
    CONNECTION_FAILED("Live connection failed", "error", false, false),
    MICROPHONE_FAILED("Microphone unavailable", "error", false, false),
    CLOSED("Session closed", "closed", false, false);

    private static final Map<VoiceSessionState, Set<VoiceSessionState>> ALLOWED;

    static {
        EnumMap<VoiceSessionState, Set<VoiceSessionState>> m = new EnumMap<>(VoiceSessionState.class);

        // Every state may terminate (CLOSED) and fail explicitly. Metadata refresh (same state) is allowed.
        for (VoiceSessionState s : values()) {
            EnumSet<VoiceSessionState> next = EnumSet.of(s, CLOSED, CONNECTION_FAILED, MICROPHONE_FAILED);
            switch (s) {
                case IDLE:
                    next.add(INITIALIZING);
                    break;
                case INITIALIZING:
                    next.add(CONNECTING);
                    next.add(MICROPHONE_STARTING);
                    next.add(LISTENING);
                    next.add(THINKING);
                    next.add(RECOVERING);
                    next.add(IDLE);
                    break;
                case CONNECTING:
                    next.add(AUTHENTICATING);
                    next.add(LIVE_SETUP_PENDING);
                    next.add(RECOVERING);
                    break;
                case AUTHENTICATING:
                    next.add(LIVE_SETUP_PENDING);
                    next.add(RECOVERING);
                    break;
                case LIVE_SETUP_PENDING:
                    next.add(LIVE_CONNECTED);
                    next.add(MICROPHONE_STARTING);
                    next.add(RECOVERING);
                    break;
                case LIVE_CONNECTED:
                    next.add(MICROPHONE_STARTING);
                    next.add(LISTENING);
                    next.add(THINKING);
                    next.add(SPEAKING);
                    next.add(INTERRUPTED);
                    next.add(RECOVERING);
                    break;
                case MICROPHONE_STARTING:
                    next.add(LISTENING);
                    next.add(LIVE_CONNECTED);
                    next.add(RECOVERING);
                    break;
                case LISTENING:
                    next.add(THINKING);
                    next.add(SPEAKING);
                    next.add(INTERRUPTED);
                    next.add(LIVE_CONNECTED);
                    next.add(MICROPHONE_STARTING);
                    next.add(RECOVERING);
                    break;
                case THINKING:
                    next.add(LISTENING);
                    next.add(SPEAKING);
                    next.add(INTERRUPTED);
                    next.add(LIVE_CONNECTED);
                    next.add(MICROPHONE_STARTING);
                    next.add(RECOVERING);
                    break;
                case SPEAKING:
                    next.add(LISTENING);
                    next.add(THINKING);
                    next.add(INTERRUPTED);
                    next.add(LIVE_CONNECTED);
                    next.add(MICROPHONE_STARTING);
                    next.add(RECOVERING);
                    break;
                case INTERRUPTED:
                    next.add(LISTENING);
                    next.add(THINKING);
                    next.add(SPEAKING);
                    next.add(LIVE_CONNECTED);
                    next.add(MICROPHONE_STARTING);
                    next.add(RECOVERING);
                    break;
                case RECOVERING:
                    next.add(INITIALIZING);
                    next.add(CONNECTING);
                    next.add(AUTHENTICATING);
                    next.add(LIVE_SETUP_PENDING);
                    next.add(LIVE_CONNECTED);
                    next.add(LISTENING);
                    next.add(MICROPHONE_STARTING);
                    next.add(THINKING);
                    break;
                case CONNECTION_FAILED:
                    next.add(INITIALIZING);
                    next.add(CONNECTING);
                    next.add(MICROPHONE_STARTING);
                    next.add(IDLE);
                    next.add(RECOVERING);
                    break;
                case MICROPHONE_FAILED:
                    next.add(INITIALIZING);
                    next.add(MICROPHONE_STARTING);
                    next.add(LIVE_CONNECTED);
                    next.add(IDLE);
                    next.add(RECOVERING);
                    break;
                case CLOSED:
                    next.add(IDLE);
                    next.add(INITIALIZING);
                    break;
                default:
                    break;
            }
            m.put(s, Collections.unmodifiableSet(next));
        }
        ALLOWED = Collections.unmodifiableMap(m);
    }

    private final String defaultLabel;
    private final String legacyUiState;
    private final boolean micExpectedActive;
    private final boolean audioOutputActive;

    VoiceSessionState(String defaultLabel, String legacyUiState, boolean micExpectedActive, boolean audioOutputActive) {
        this.defaultLabel = defaultLabel;
        this.legacyUiState = legacyUiState;
        this.micExpectedActive = micExpectedActive;
        this.audioOutputActive = audioOutputActive;
    }

    /** Returns truthful user-facing status label for the current state. */
    public String defaultLabel() {
        return defaultLabel;
    }

    /** Maps to legacy UI/CSS state attribute names without claiming extra states. */
    public String legacyUiState() {
        return legacyUiState;
    }

    /** True only in LISTENING, which requires genuinely active microphone capture. */
    public boolean isMicExpectedActive() {
        return micExpectedActive;
    }

    /** True only while assistant audio playback is active. */
    public boolean isAudioOutputActive() {
        return audioOutputActive;
    }

    /** True while a Live network transport is being set up or is connected. */
    public boolean isLiveConnectionPhase() {
        return this == CONNECTING || this == AUTHENTICATING || this == LIVE_SETUP_PENDING
                || this == LIVE_CONNECTED || this == MICROPHONE_STARTING || this == RECOVERING;
    }

    /** True in states where the Live setup acknowledgement has been received and session is usable. */
    public boolean isLiveReadyState() {
        return this == LIVE_CONNECTED || this == LISTENING || this == THINKING
                || this == SPEAKING || this == INTERRUPTED || this == MICROPHONE_STARTING;
    }

    /** Validates whether {@code next} is a permitted state machine transition. */
    public boolean canTransitionTo(VoiceSessionState next) {
        if (next == null) return false;
        Set<VoiceSessionState> targets = ALLOWED.get(this);
        return targets != null && targets.contains(next);
    }
}
