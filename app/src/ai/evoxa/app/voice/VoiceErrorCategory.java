package ai.evoxa.app.voice;

import java.util.Locale;

/**
 * Structured, user-actionable error taxonomy for EVOXA voice sessions.
 *
 * <p>Every Live / microphone / recognition failure is mapped to one of these categories so the
 * native session manager and the web UI can present an accurate explanation, decide whether a
 * retry is reasonable, and never loop forever on permanently invalid configuration.</p>
 */
public enum VoiceErrorCategory {
    INVALID_OR_UNAVAILABLE_MODEL(
            "invalid_or_unavailable_model",
            "Live model unavailable",
            "This Gemini Live model does not exist, has been retired, or is not available for your API key.",
            "Choose a verified Live model in Settings → Voice.",
            false),
    UNSUPPORTED_API_METHOD(
            "unsupported_api_method",
            "Unsupported Live API method",
            "This model is not compatible with the BidiGenerateContent WebSocket transport used by EVOXA.",
            "Choose a verified model from the registry that supports BidiGenerateContent WebSocket.",
            false),
    UNSUPPORTED_API_VERSION(
            "unsupported_api_version",
            "Unsupported Live API version",
            "The selected Live API version is not supported by this client or model.",
            "Use the verified v1beta BidiGenerateContent endpoint.",
            false),
    AUTHENTICATION_FAILED(
            "authentication_failed",
            "Gemini authentication failed",
            "The Gemini API key is missing, invalid, expired, or not authorized for Live API access.",
            "Check the Gemini API key in Settings → Brain.",
            false),
    ACCOUNT_TIER_RESTRICTED(
            "account_tier_restricted",
            "Account tier restriction",
            "Your API key's account tier does not include access to this Live model or region.",
            "Choose an eligible verified Live model or check billing/tier in Google AI Studio.",
            false),
    QUOTA_EXCEEDED(
            "quota_exceeded",
            "Gemini quota exceeded",
            "The Gemini API rate limit or quota for this account has been reached.",
            "Wait for the quota window to reset or check usage limits before retrying.",
            false),
    NETWORK_FAILURE(
            "network_failure",
            "Network unavailable",
            "EVOXA could not reach the Gemini Live service. Check Wi-Fi or mobile data.",
            "Reconnect and retry, or use Eco / Offline mode while disconnected.",
            true),
    WEBSOCKET_FAILURE(
            "websocket_failure",
            "Live connection interrupted",
            "The Gemini Live WebSocket connection closed unexpectedly.",
            "Retry when the network is stable, or switch to Eco / Offline.",
            true),
    SESSION_INITIALIZATION_FAILED(
            "session_initialization_failed",
            "Live session setup failed",
            "The Gemini Live setup handshake did not complete successfully.",
            "Retry once, or switch to Eco / Offline if the problem persists.",
            true),
    UNSUPPORTED_AUDIO_FORMAT(
            "unsupported_audio_format",
            "Unsupported audio format",
            "The model rejected EVOXA's audio input configuration (16 kHz mono PCM16).",
            "Switch to Eco / Offline or choose a BidiGenerateContent audio model.",
            false),
    MICROPHONE_PERMISSION_DENIED(
            "microphone_permission_failed",
            "Microphone permission required",
            "Android microphone (RECORD_AUDIO) permission has not been granted.",
            "Grant microphone permission in Android settings or use typed chat.",
            false),
    MICROPHONE_CAPTURE_FAILED(
            "microphone_capture_failed",
            "Microphone capture failed",
            "EVOXA could not start or keep the microphone stream active.",
            "Close other apps using the microphone and retry, or switch to Eco / Offline.",
            true),
    LIVE_PLAYBACK_FAILED(
            "live_playback_failed",
            "Audio playback failed",
            "Gemini Live audio could not be played on this device.",
            "Check media volume / audio output and retry.",
            true),
    SPEECH_RECOGNIZER_FAILED(
            "speech_recognizer_failed",
            "Speech recognition failed",
            "Android speech recognition reported an error.",
            "Retry, switch language, or use Offline mode.",
            true),
    UNKNOWN(
            "unknown",
            "Voice session error",
            "The voice session stopped because of an unexpected error.",
            "Retry or switch to Eco / Offline.",
            true);

    private final String id;
    private final String title;
    private final String description;
    private final String suggestion;
    private final boolean retryable;

    VoiceErrorCategory(String id, String title, String description, String suggestion, boolean retryable) {
        this.id = id;
        this.title = title;
        this.description = description;
        this.suggestion = suggestion;
        this.retryable = retryable;
    }

    public String id() { return id; }
    public String title() { return title; }
    public String description() { return description; }
    public String suggestion() { return suggestion; }
    public boolean retryable() { return retryable; }

    /** True when retrying the same request cannot succeed without changing configuration. */
    public boolean isPermanentConfigurationFailure() {
        return this == INVALID_OR_UNAVAILABLE_MODEL
                || this == UNSUPPORTED_API_METHOD
                || this == UNSUPPORTED_API_VERSION
                || this == AUTHENTICATION_FAILED
                || this == ACCOUNT_TIER_RESTRICTED
                || this == QUOTA_EXCEEDED
                || this == UNSUPPORTED_AUDIO_FORMAT
                || this == MICROPHONE_PERMISSION_DENIED;
    }

    public static VoiceErrorCategory fromId(String id) {
        if (id == null) return UNKNOWN;
        String clean = id.trim().toLowerCase(Locale.ROOT);
        for (VoiceErrorCategory c : values()) {
            if (c.id.equals(clean) || c.name().toLowerCase(Locale.ROOT).equals(clean)) return c;
        }
        return UNKNOWN;
    }

    /** Classifies a non-101 WebSocket HTTP upgrade response using status + response body. */
    public static VoiceErrorCategory classifyHandshakeFailure(int httpStatus, String body) {
        String low = body == null ? "" : body.toLowerCase(Locale.ROOT);
        VoiceErrorCategory text = classifyErrorText(low);
        if (text != null) return text;

        switch (httpStatus) {
            case 400:
                return SESSION_INITIALIZATION_FAILED;
            case 401:
                return AUTHENTICATION_FAILED;
            case 403:
                if (low.contains("permission") || low.contains("api key") || low.contains("credential")) {
                    return AUTHENTICATION_FAILED;
                }
                return ACCOUNT_TIER_RESTRICTED;
            case 404:
                return INVALID_OR_UNAVAILABLE_MODEL;
            case 412:
                return UNSUPPORTED_API_VERSION;
            case 429:
                return QUOTA_EXCEEDED;
            case 500:
            case 502:
            case 503:
            case 504:
                return SESSION_INITIALIZATION_FAILED;
            default:
                return WEBSOCKET_FAILURE;
        }
    }

    /** Classifies a remote WebSocket close frame using close code, reason text and session phase. */
    public static VoiceErrorCategory classifyClose(int closeCode, String reason, boolean setupComplete) {
        String low = reason == null ? "" : reason.toLowerCase(Locale.ROOT);
        if (low.contains("inactive") || low.contains("inactivity") || low.contains("idle")) {
            return setupComplete ? SESSION_INITIALIZATION_FAILED : SESSION_INITIALIZATION_FAILED;
        }
        VoiceErrorCategory text = classifyErrorText(low);
        if (text != null) return text;

        switch (closeCode) {
            case 1007:
                return SESSION_INITIALIZATION_FAILED;
            case 1008:
                if (low.contains("credential") || low.contains("api key") || low.contains("unauthenticated")) {
                    return AUTHENTICATION_FAILED;
                }
                if (low.contains("region") || low.contains("country") || low.contains("tier")) {
                    return ACCOUNT_TIER_RESTRICTED;
                }
                if (low.contains("not found") || low.contains("unsupported model") || low.contains("model")) {
                    return INVALID_OR_UNAVAILABLE_MODEL;
                }
                return setupComplete ? WEBSOCKET_FAILURE : SESSION_INITIALIZATION_FAILED;
            case 1011:
                if (low.contains("quota") || low.contains("rate limit") || low.contains("resource_exhausted")) {
                    return QUOTA_EXCEEDED;
                }
                return setupComplete ? WEBSOCKET_FAILURE : SESSION_INITIALIZATION_FAILED;
            case 1006:
                return NETWORK_FAILURE;
            default:
                return setupComplete ? WEBSOCKET_FAILURE : SESSION_INITIALIZATION_FAILED;
        }
    }

    /** Shared text-based classifier for HTTP bodies and WebSocket error reasons. */
    public static VoiceErrorCategory classifyErrorText(String rawText) {
        if (rawText == null || rawText.trim().isEmpty()) return null;
        String low = rawText.toLowerCase(Locale.ROOT);

        if (low.contains("unsupported audio") || low.contains("unsupported mime")
                || low.contains("invalid mime") || low.contains("sample rate")
                || low.contains("audio format") || low.contains("audio/pcm")) {
            return UNSUPPORTED_AUDIO_FORMAT;
        }
        // Gemini reports retired/unknown Live models as:
        // "models/<id> is not found for API version v1beta, or is not supported for bidiGenerateContent".
        // Classify that as an invalid/unavailable model before checking API version or method support.
        if (low.contains("is not found for api version")
                || (low.contains("model") && (low.contains("not found") || low.contains("does not exist")))
                || (low.contains("models/") && low.contains("not found"))) {
            return INVALID_OR_UNAVAILABLE_MODEL;
        }
        if (low.contains("unsupported api version") || low.contains("unsupported version")
                || low.contains("version_not_supported") || low.contains("api_version")
                || (low.contains("api version") && (low.contains("unsupported") || low.contains("not supported")))) {
            return UNSUPPORTED_API_VERSION;
        }
        if (low.contains("not supported for bidigeneratecontent")
                || low.contains("not supported for bidi")
                || low.contains("unsupported method")
                || low.contains("method not found")
                || low.contains("live interactions")
                || low.contains("live interactions api")
                || low.contains("only supports live interactions")) {
            return UNSUPPORTED_API_METHOD;
        }
        if (low.contains("tier") || low.contains("billing")
                || low.contains("not available in your country")
                || low.contains("not available in your region")
                || low.contains("not enabled for your project")) {
            return ACCOUNT_TIER_RESTRICTED;
        }
        if (low.contains("quota") || low.contains("resource_exhausted")
                || low.contains("rate limit") || low.contains("rate_limit_exceeded")
                || low.contains("too many requests")) {
            return QUOTA_EXCEEDED;
        }
        if (low.contains("api key") || low.contains("api_key")
                || low.contains("unauthenticated") || low.contains("invalid credentials")
                || low.contains("credential") || low.contains("permission_denied")
                || low.contains("permission denied") || low.contains("unauthorized")) {
            // A permission error that mentions a model + method is classified above first.
            if (low.contains("tier") || low.contains("plan")) return ACCOUNT_TIER_RESTRICTED;
            return AUTHENTICATION_FAILED;
        }
        if (low.contains("not found") || low.contains("not supported")
                || low.contains("does not exist") || low.contains("is not supported")) {
            if (low.contains("bidigeneratecontent") || low.contains("method")
                    || low.contains("bidi")) {
                return UNSUPPORTED_API_METHOD;
            }
            return INVALID_OR_UNAVAILABLE_MODEL;
        }
        return null;
    }

    /** Returns a clean, user-safe snippet from raw server error text. */
    public static String cleanServerDetail(String raw, int maxLen) {
        if (raw == null) return "";
        String s = raw.replaceAll("\\s+", " ").trim();
        if (s.length() > maxLen) s = s.substring(0, Math.max(0, maxLen - 1)) + "…";
        return s;
    }
}
