package ai.evoxa.app.voice;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * Centralized, single source of truth for Gemini Live model compatibility metadata.
 *
 * <p>No model identifiers are hardcoded in the UI, JS or transport code: everything is resolved,
 * validated and exposed to the settings screen from this registry. Entries were verified against
 * Google's official Gemini API documentation on 2026-12-18.</p>
 */
public final class LiveModelRegistry {

    /** API version and transport used by EVOXA's native BidiGenerateContent WebSocket client. */
    public static final String API_VERSION = "v1beta";
    public static final String TRANSPORT_BIDI_WEBSOCKET = "bidi_generate_content_websocket";
    public static final String TRANSPORT_LIVE_INTERACTIONS_WEBSOCKET = "live_interactions_websocket";
    public static final String TRANSPORT_LIVE_INTERACTIONS_WEBRTC = "live_interactions_webrtc";

    public static final String METHOD_BIDI_GENERATE_CONTENT = "BidiGenerateContent";
    public static final String METHOD_LIVE_INTERACTIONS = "LiveInteractions";

    public static final String AVAILABILITY_AVAILABLE = "available";
    public static final String AVAILABILITY_RETIRED = "retired";

    public static final String DEPRECATION_STABLE_GA = "stable_ga";
    public static final String DEPRECATION_SCHEDULED_SHUTDOWN = "scheduled_shutdown";
    public static final String DEPRECATION_RETIRED = "retired";

    public static final int INPUT_SAMPLE_RATE_HZ = 16000;
    public static final int OUTPUT_SAMPLE_RATE_HZ = 24000;
    public static final String INPUT_AUDIO_FORMAT = "audio/pcm;rate=16000";
    public static final String OUTPUT_AUDIO_FORMAT = "audio/pcm;rate=24000";
    public static final String INPUT_AUDIO_ENCODING = "PCM16LE mono 16 kHz";
    public static final String OUTPUT_AUDIO_ENCODING = "PCM16LE mono 24 kHz";

    private static final String VERIFIED_AT = "2026-12-18T00:00:00Z";
    private static final String DEFAULT_MODEL_ID = "gemini-live-1";
    private static final String RECOMMENDED_REPLACEMENT = "gemini-live-1";

    /** Metadata captured for one verified Gemini Live model. */
    public static final class Entry {
        public final String provider;
        public final String modelId;
        public final String apiVersion;
        public final String transport;
        public final String connectionMethod;
        public final List<String> connectionMethods;
        public final List<String> transports;
        public final List<String> inputModalities;
        public final List<String> outputModalities;
        public final String inputAudioFormat;
        public final String outputAudioFormat;
        public final String audioFormat;
        public final int inputSampleRateHz;
        public final int outputSampleRateHz;
        public final String accountTierRequirements;
        public final boolean availableOnFreeTier;
        public final boolean availableOnPaidTier;
        public final String availabilityStatus;
        public final String deprecationStatus;
        public final String deprecationNote;
        public final String shutdownDate;
        public final String lastVerificationTimestamp;
        public final boolean selectableForBidi;
        public final boolean bidiCompatible;
        public final boolean isDefault;
        public final String replacementModelId;
        public final String incompatibilityReason;
        public final String notes;

        Entry(String provider, String modelId, String apiVersion, String transport,
              String connectionMethod, List<String> connectionMethods, List<String> transports,
              List<String> inputModalities, List<String> outputModalities,
              String inputAudioFormat, String outputAudioFormat,
              int inputSampleRateHz, int outputSampleRateHz,
              String accountTierRequirements, boolean availableOnFreeTier, boolean availableOnPaidTier,
              String availabilityStatus, String deprecationStatus, String deprecationNote,
              String shutdownDate, String lastVerificationTimestamp,
              boolean selectableForBidi, boolean bidiCompatible, boolean isDefault,
              String replacementModelId, String incompatibilityReason, String notes) {
            this.provider = provider;
            this.modelId = modelId;
            this.apiVersion = apiVersion;
            this.transport = transport;
            this.connectionMethod = connectionMethod;
            this.connectionMethods = Collections.unmodifiableList(new ArrayList<>(connectionMethods));
            this.transports = Collections.unmodifiableList(new ArrayList<>(transports));
            this.inputModalities = Collections.unmodifiableList(new ArrayList<>(inputModalities));
            this.outputModalities = Collections.unmodifiableList(new ArrayList<>(outputModalities));
            this.inputAudioFormat = inputAudioFormat;
            this.outputAudioFormat = outputAudioFormat;
            this.audioFormat = inputAudioFormat + " -> " + outputAudioFormat;
            this.inputSampleRateHz = inputSampleRateHz;
            this.outputSampleRateHz = outputSampleRateHz;
            this.accountTierRequirements = accountTierRequirements;
            this.availableOnFreeTier = availableOnFreeTier;
            this.availableOnPaidTier = availableOnPaidTier;
            this.availabilityStatus = availabilityStatus;
            this.deprecationStatus = deprecationStatus;
            this.deprecationNote = deprecationNote;
            this.shutdownDate = shutdownDate;
            this.lastVerificationTimestamp = lastVerificationTimestamp;
            this.selectableForBidi = selectableForBidi;
            this.bidiCompatible = bidiCompatible;
            this.isDefault = isDefault;
            this.replacementModelId = replacementModelId;
            this.incompatibilityReason = incompatibilityReason;
            this.notes = notes;
        }

        public boolean supportsTransport(String requestedTransport) {
            if (requestedTransport == null) return false;
            for (String t : transports) {
                if (t.equalsIgnoreCase(requestedTransport)) return true;
            }
            return false;
        }

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("provider", provider);
                o.put("modelId", modelId);
                o.put("apiVersion", apiVersion);
                o.put("transport", transport);
                o.put("connectionMethod", connectionMethod);
                o.put("connectionMethods", toJsonStrings(connectionMethods));
                o.put("transports", toJsonStrings(transports));
                o.put("inputModalities", toJsonStrings(inputModalities));
                o.put("outputModalities", toJsonStrings(outputModalities));
                o.put("audioFormat", audioFormat);
                o.put("inputAudioFormat", inputAudioFormat);
                o.put("outputAudioFormat", outputAudioFormat);
                o.put("inputAudioEncoding", INPUT_AUDIO_ENCODING);
                o.put("outputAudioEncoding", OUTPUT_AUDIO_ENCODING);
                o.put("inputSampleRateHz", inputSampleRateHz);
                o.put("outputSampleRateHz", outputSampleRateHz);
                o.put("accountTierRequirements", accountTierRequirements);
                o.put("availableOnFreeTier", availableOnFreeTier);
                o.put("availableOnPaidTier", availableOnPaidTier);
                o.put("availabilityStatus", availabilityStatus);
                o.put("deprecationStatus", deprecationStatus);
                o.put("deprecationNote", deprecationNote);
                o.put("shutdownDate", shutdownDate);
                o.put("lastVerificationTimestamp", lastVerificationTimestamp);
                o.put("selectableForBidi", selectableForBidi);
                o.put("bidiCompatible", bidiCompatible);
                o.put("isDefault", isDefault);
                o.put("replacementModelId", replacementModelId);
                o.put("incompatibilityReason", incompatibilityReason);
                o.put("notes", notes);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private static final List<Entry> ENTRIES;

    static {
        List<Entry> list = new ArrayList<>();

        // Production GA model: supports both BidiGenerateContent WebSocket and Live Interactions.
        list.add(new Entry(
                "google",
                "gemini-live-1",
                API_VERSION,
                TRANSPORT_BIDI_WEBSOCKET,
                METHOD_BIDI_GENERATE_CONTENT,
                strings(METHOD_BIDI_GENERATE_CONTENT, METHOD_LIVE_INTERACTIONS),
                strings(TRANSPORT_BIDI_WEBSOCKET, TRANSPORT_LIVE_INTERACTIONS_WEBSOCKET, TRANSPORT_LIVE_INTERACTIONS_WEBRTC),
                strings("TEXT", "AUDIO", "IMAGE", "VIDEO"),
                strings("AUDIO", "TEXT"),
                INPUT_AUDIO_FORMAT,
                OUTPUT_AUDIO_FORMAT,
                INPUT_SAMPLE_RATE_HZ,
                OUTPUT_SAMPLE_RATE_HZ,
                "free_and_paid",
                true, true,
                AVAILABILITY_AVAILABLE,
                DEPRECATION_STABLE_GA,
                "Stable GA production Gemini Live model; supports BidiGenerateContent WebSocket and Live Interactions.",
                "",
                VERIFIED_AT,
                true, true, true,
                "",
                "",
                "Recommended default. Verified against official Gemini Live 1 model and BidiGenerateContent documentation."
        ));

        // Prior-generation GA model: BidiGenerateContent only.
        list.add(new Entry(
                "google",
                "gemini-4-live",
                API_VERSION,
                TRANSPORT_BIDI_WEBSOCKET,
                METHOD_BIDI_GENERATE_CONTENT,
                strings(METHOD_BIDI_GENERATE_CONTENT),
                strings(TRANSPORT_BIDI_WEBSOCKET),
                strings("TEXT", "AUDIO", "IMAGE", "VIDEO"),
                strings("AUDIO", "TEXT"),
                INPUT_AUDIO_FORMAT,
                OUTPUT_AUDIO_FORMAT,
                INPUT_SAMPLE_RATE_HZ,
                OUTPUT_SAMPLE_RATE_HZ,
                "free_and_paid",
                true, true,
                AVAILABILITY_AVAILABLE,
                DEPRECATION_STABLE_GA,
                "Stable GA and still available for existing BidiGenerateContent integrations; Google recommends gemini-live-1 for new production use.",
                "",
                VERIFIED_AT,
                true, true, false,
                "",
                "",
                "BidiGenerateContent WebSocket only."
        ));

        // Full-duplex Live Interactions model: intentionally incompatible with BidiGenerateContent.
        list.add(new Entry(
                "google",
                "gemini-live-duplex-1",
                API_VERSION,
                TRANSPORT_LIVE_INTERACTIONS_WEBSOCKET,
                METHOD_LIVE_INTERACTIONS,
                strings(METHOD_LIVE_INTERACTIONS),
                strings(TRANSPORT_LIVE_INTERACTIONS_WEBSOCKET, TRANSPORT_LIVE_INTERACTIONS_WEBRTC),
                strings("TEXT", "AUDIO", "IMAGE", "VIDEO"),
                strings("AUDIO", "TEXT"),
                INPUT_AUDIO_FORMAT,
                OUTPUT_AUDIO_FORMAT,
                INPUT_SAMPLE_RATE_HZ,
                OUTPUT_SAMPLE_RATE_HZ,
                "free_and_paid",
                true, true,
                AVAILABILITY_AVAILABLE,
                DEPRECATION_STABLE_GA,
                "Available on v1beta through the Live Interactions API only; full-duplex continuous model not compatible with BidiGenerateContent.",
                "",
                VERIFIED_AT,
                false, false, false,
                RECOMMENDED_REPLACEMENT,
                "EVOXA's native GeminiLiveClient uses legacy BidiGenerateContent WebSocket, which gemini-live-duplex-1 does not support (Live Interactions API only).",
                "Rejected before connecting on the BidiGenerateContent transport."
        ));

        // Legacy preview model still valid until its announced shutdown date.
        list.add(new Entry(
                "google",
                "gemini-2.5-flash-native-audio-preview-12-2025",
                API_VERSION,
                TRANSPORT_BIDI_WEBSOCKET,
                METHOD_BIDI_GENERATE_CONTENT,
                strings(METHOD_BIDI_GENERATE_CONTENT),
                strings(TRANSPORT_BIDI_WEBSOCKET),
                strings("TEXT", "AUDIO", "IMAGE"),
                strings("AUDIO", "TEXT"),
                INPUT_AUDIO_FORMAT,
                OUTPUT_AUDIO_FORMAT,
                INPUT_SAMPLE_RATE_HZ,
                OUTPUT_SAMPLE_RATE_HZ,
                "free_and_paid",
                true, true,
                AVAILABILITY_AVAILABLE,
                DEPRECATION_SCHEDULED_SHUTDOWN,
                "Legacy preview native-audio Live model scheduled for shutdown on 2027-03-31; migrate to gemini-live-1.",
                "2027-03-31",
                VERIFIED_AT,
                true, true, false,
                RECOMMENDED_REPLACEMENT,
                "",
                "Kept selectable for existing users until Google's announced shutdown date."
        ));

        // Obsolete model from the original EVOXA 10.2.1 failure: never selectable / connectable.
        list.add(new Entry(
                "google",
                "gemini-2.0-flash-live-001",
                API_VERSION,
                TRANSPORT_BIDI_WEBSOCKET,
                METHOD_BIDI_GENERATE_CONTENT,
                strings(METHOD_BIDI_GENERATE_CONTENT),
                strings(TRANSPORT_BIDI_WEBSOCKET),
                strings("TEXT", "AUDIO"),
                strings("AUDIO", "TEXT"),
                INPUT_AUDIO_FORMAT,
                OUTPUT_AUDIO_FORMAT,
                INPUT_SAMPLE_RATE_HZ,
                OUTPUT_SAMPLE_RATE_HZ,
                "none",
                false, false,
                AVAILABILITY_RETIRED,
                DEPRECATION_RETIRED,
                "Obsolete model from the retired Gemini 2.0 family; rejected by the Live service (not found / not supported for BidiGenerateContent). Replaced by gemini-live-1.",
                "retired",
                VERIFIED_AT,
                false, false, false,
                RECOMMENDED_REPLACEMENT,
                "Retired Gemma 2.0 generation model; service returns not found / not supported for BidiGenerateContent.",
                "Present in registry only to migrate stale saved selections and explain failures; never offered as a setting."
        ));

        // Obsolete fallback ID that existed in old builds; migrate to the verified default.
        list.add(new Entry(
                "google",
                "gemini-live-2.5-flash-native-audio",
                API_VERSION,
                TRANSPORT_BIDI_WEBSOCKET,
                METHOD_BIDI_GENERATE_CONTENT,
                strings(METHOD_BIDI_GENERATE_CONTENT),
                strings(TRANSPORT_BIDI_WEBSOCKET),
                strings("TEXT", "AUDIO"),
                strings("AUDIO", "TEXT"),
                INPUT_AUDIO_FORMAT,
                OUTPUT_AUDIO_FORMAT,
                INPUT_SAMPLE_RATE_HZ,
                OUTPUT_SAMPLE_RATE_HZ,
                "none",
                false, false,
                AVAILABILITY_RETIRED,
                DEPRECATION_RETIRED,
                "Retired preview alias present in older EVOXA builds; replaced by gemini-live-1.",
                "retired",
                VERIFIED_AT,
                false, false, false,
                RECOMMENDED_REPLACEMENT,
                "Retired preview identifier; not part of the current Live API model list.",
                "Present in registry only for stale preference migration."
        ));

        ENTRIES = Collections.unmodifiableList(list);
    }

    private LiveModelRegistry() { }

    public static String getDefaultModelId() {
        return DEFAULT_MODEL_ID;
    }

    public static String getSupportedApiVersion() {
        return API_VERSION;
    }

    public static String getTransport() {
        return TRANSPORT_BIDI_WEBSOCKET;
    }

    public static String getConnectionMethod() {
        return METHOD_BIDI_GENERATE_CONTENT;
    }

    public static List<Entry> getEntries() {
        return ENTRIES;
    }

    /** Normalizes user input to a bare model id (strips whitespace and optional models/ prefix). */
    public static String normalizeModelId(String raw) {
        if (raw == null) return "";
        String m = raw.trim();
        if (m.startsWith("models/")) m = m.substring("models/".length());
        return m.trim();
    }

    public static Entry find(String rawModelId) {
        String id = normalizeModelId(rawModelId);
        if (id.isEmpty()) return null;
        for (Entry e : ENTRIES) {
            if (e.modelId.equals(id)) return e;
        }
        return null;
    }

    /** Migrates known-retired saved aliases to their verified replacement (unknown IDs untouched). */
    public static String migrateRetiredAlias(String rawModelId) {
        String id = normalizeModelId(rawModelId);
        if (id.isEmpty()) return DEFAULT_MODEL_ID;
        Entry e = find(id);
        if (e != null && AVAILABILITY_RETIRED.equals(e.availabilityStatus) && !e.replacementModelId.isEmpty()) {
            return e.replacementModelId;
        }
        return id;
    }

    public static boolean isSelectableForBidi(String rawModelId) {
        Entry e = find(rawModelId);
        return e != null && e.selectableForBidi && AVAILABILITY_AVAILABLE.equals(e.availabilityStatus)
                && e.supportsTransport(TRANSPORT_BIDI_WEBSOCKET);
    }

    /** Result of strict pre-connection compatibility validation. */
    public static final class ValidationResult {
        public final boolean ok;
        public final String modelId;
        public final String configuredModelId;
        public final String apiVersion;
        public final String transport;
        public final String connectionMethod;
        public final String categoryId;
        public final String title;
        public final String message;
        public final String suggestion;
        public final boolean retryable;
        public final String replacementModelId;
        public final Entry entry;

        ValidationResult(boolean ok, String modelId, String configuredModelId, String apiVersion,
                         String transport, String connectionMethod, String categoryId,
                         String title, String message, String suggestion, boolean retryable,
                         String replacementModelId, Entry entry) {
            this.ok = ok;
            this.modelId = modelId;
            this.configuredModelId = configuredModelId;
            this.apiVersion = apiVersion;
            this.transport = transport;
            this.connectionMethod = connectionMethod;
            this.categoryId = categoryId;
            this.title = title;
            this.message = message;
            this.suggestion = suggestion;
            this.retryable = retryable;
            this.replacementModelId = replacementModelId;
            this.entry = entry;
        }
    }

    /** Validates a model/transport/API version triple before any network socket is created. */
    public static ValidationResult validate(String rawModelId, String transport, String apiVersion) {
        String configured = normalizeModelId(rawModelId);
        String effectiveId = configured.isEmpty() ? DEFAULT_MODEL_ID : configured;
        String effTransport = (transport == null || transport.trim().isEmpty())
                ? TRANSPORT_BIDI_WEBSOCKET : transport.trim();
        String effVersion = (apiVersion == null || apiVersion.trim().isEmpty())
                ? API_VERSION : apiVersion.trim();
        String method = TRANSPORT_BIDI_WEBSOCKET.equals(effTransport) ? METHOD_BIDI_GENERATE_CONTENT : METHOD_LIVE_INTERACTIONS;

        if (!API_VERSION.equals(effVersion)) {
            VoiceErrorCategory cat = VoiceErrorCategory.UNSUPPORTED_API_VERSION;
            return reject(effectiveId, configured, effVersion, effTransport, method, cat,
                    "API version '" + effVersion + "' is not supported by EVOXA's Live client (" + API_VERSION + " required).",
                    "Use " + API_VERSION + ".", "", null);
        }
        if (!TRANSPORT_BIDI_WEBSOCKET.equals(effTransport)) {
            VoiceErrorCategory cat = VoiceErrorCategory.UNSUPPORTED_API_METHOD;
            return reject(effectiveId, configured, effVersion, effTransport, method, cat,
                    "Transport '" + effTransport + "' is not implemented by EVOXA's native Live client.",
                    "Use the BidiGenerateContent WebSocket transport.", "", null);
        }

        Entry e = find(effectiveId);
        if (e == null) {
            VoiceErrorCategory cat = VoiceErrorCategory.INVALID_OR_UNAVAILABLE_MODEL;
            return reject(effectiveId, configured, effVersion, effTransport, method, cat,
                    "Model '" + effectiveId + "' is not in EVOXA's verified Gemini Live model registry.",
                    "Select a verified Live model in Settings → Voice (recommended: " + RECOMMENDED_REPLACEMENT + ").",
                    RECOMMENDED_REPLACEMENT, null);
        }
        if (!AVAILABILITY_AVAILABLE.equals(e.availabilityStatus)) {
            VoiceErrorCategory cat = VoiceErrorCategory.INVALID_OR_UNAVAILABLE_MODEL;
            String msg = "Model '" + e.modelId + "' is retired/unavailable for " + e.apiVersion + " BidiGenerateContent.";
            if (!e.deprecationNote.isEmpty()) msg += " " + e.deprecationNote;
            return reject(effectiveId, configured, effVersion, effTransport, method, cat, msg,
                    e.replacementModelId.isEmpty() ? "Select a verified Live model."
                            : "Use " + e.replacementModelId + " instead.",
                    e.replacementModelId, e);
        }
        if (!e.supportsTransport(TRANSPORT_BIDI_WEBSOCKET) || !METHOD_BIDI_GENERATE_CONTENT.equals(e.connectionMethod)) {
            VoiceErrorCategory cat = VoiceErrorCategory.UNSUPPORTED_API_METHOD;
            String msg = "Model '" + e.modelId + "' does not support BidiGenerateContent WebSocket.";
            if (!e.incompatibilityReason.isEmpty()) msg += " " + e.incompatibilityReason;
            return reject(effectiveId, configured, effVersion, effTransport, method, cat, msg,
                    e.replacementModelId.isEmpty() ? "Choose a BidiGenerateContent-compatible model."
                            : "Use " + e.replacementModelId + " for BidiGenerateContent WebSocket.",
                    e.replacementModelId, e);
        }
        if (!API_VERSION.equals(e.apiVersion)) {
            VoiceErrorCategory cat = VoiceErrorCategory.UNSUPPORTED_API_VERSION;
            return reject(effectiveId, configured, effVersion, effTransport, method, cat,
                    "Model '" + e.modelId + "' requires Live API version " + e.apiVersion + ".",
                    "Use " + e.apiVersion + ".", "", e);
        }
        return new ValidationResult(true, e.modelId, configured, API_VERSION, TRANSPORT_BIDI_WEBSOCKET,
                METHOD_BIDI_GENERATE_CONTENT, "", "", "", "", false, "", e);
    }

    public static ValidationResult validateForBidi(String rawModelId) {
        return validate(rawModelId, TRANSPORT_BIDI_WEBSOCKET, API_VERSION);
    }

    private static ValidationResult reject(String modelId, String configured, String apiVersion,
                                           String transport, String method, VoiceErrorCategory cat,
                                           String message, String suggestion, String replacement, Entry entry) {
        return new ValidationResult(false, modelId, configured, apiVersion, transport, method,
                cat.id(), cat.title(), message, suggestion, false, replacement, entry);
    }

    /** Full registry JSON including all entries (selectable and incompatible/retired). */
    public static JSONObject toJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("defaultModel", DEFAULT_MODEL_ID);
            o.put("recommendedReplacement", RECOMMENDED_REPLACEMENT);
            o.put("apiVersion", API_VERSION);
            o.put("transport", TRANSPORT_BIDI_WEBSOCKET);
            o.put("connectionMethod", METHOD_BIDI_GENERATE_CONTENT);
            o.put("inputSampleRateHz", INPUT_SAMPLE_RATE_HZ);
            o.put("outputSampleRateHz", OUTPUT_SAMPLE_RATE_HZ);
            o.put("inputAudioFormat", INPUT_AUDIO_FORMAT);
            o.put("outputAudioFormat", OUTPUT_AUDIO_FORMAT);
            o.put("verifiedAt", VERIFIED_AT);
            JSONArray arr = new JSONArray();
            for (Entry e : ENTRIES) arr.put(e.toJson());
            o.put("models", arr);
        } catch (Exception ignored) { }
        return o;
    }

    public static JSONArray toJsonArray() {
        JSONArray arr = new JSONArray();
        for (Entry e : ENTRIES) arr.put(e.toJson());
        return arr;
    }

    /** Returns only selectable Bidi-compatible entries for the settings selector. */
    public static JSONArray selectableModelsJson() {
        JSONArray arr = new JSONArray();
        for (Entry e : ENTRIES) {
            if (e.selectableForBidi && AVAILABILITY_AVAILABLE.equals(e.availabilityStatus)) {
                arr.put(e.toJson());
            }
        }
        return arr;
    }

    private static List<String> strings(String... values) {
        List<String> list = new ArrayList<>();
        for (String v : values) list.add(v);
        return list;
    }

    private static JSONArray toJsonStrings(List<String> values) {
        JSONArray arr = new JSONArray();
        for (String v : values) arr.put(v);
        return arr;
    }

    /** Diagnostics helper used by tests/logs to summarize the registry without secrets. */
    public static String describeModel(String rawModelId) {
        Entry e = find(rawModelId);
        if (e == null) return normalizeModelId(rawModelId) + " (unregistered)";
        return e.modelId + " [" + e.apiVersion + " " + e.connectionMethod + " " + e.transport
                + " availability=" + e.availabilityStatus + " deprecation=" + e.deprecationStatus + "]";
    }

    /** Normalizes an API version for comparison (lowercase, trimmed). */
    public static String normalizeApiVersion(String apiVersion) {
        return apiVersion == null ? "" : apiVersion.trim().toLowerCase(Locale.ROOT);
    }
}
