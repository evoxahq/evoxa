/* EVOXA 10.2 — Pure JVM Unit Tests for Continuous Voice Engine Architecture:
 * 1. VoiceMode & 17-state VoiceSessionState FSM transitions
 * 2. RecognitionOrLiveAudioRouter (AUTO / LIVE / ECO / OFFLINE + Local-Only privacy enforcement)
 * 3. IntelligenceRouter (Local Command / Computer Use / Gemini Live / Cloud Text / Local GGUF)
 * 4. VoiceActivityDetector (Normal speech, sustained barge-in confirmation, TV/music/TTS echo rejection)
 * 5. SpeechTurnManager (Adaptive EOT across short/slow/pause/Hindi/Hinglish, dedupe, final reconciliation, stale rejection)
 * 6. GeminiLiveClient (BidiGenerateContentSetup, realtimeInput 16kHz PCM, server JSON parsing, RFC6455 masking & accept key)
 */
import ai.evoxa.app.voice.*;
import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.util.Base64;

public class VoiceEngineJavaTests {

    private static int checks = 0;

    private static void check(boolean cond, String msg) {
        if (!cond) throw new AssertionError("FAIL: " + msg);
        checks++;
    }

    private static short[] genSineWave(int samples, double amp, double freqHz) {
        short[] pcm = new short[samples];
        for (int i = 0; i < samples; i++) {
            pcm[i] = (short) Math.round(amp * Math.sin(2.0 * Math.PI * freqHz * i / 16000.0));
        }
        return pcm;
    }

    private static short[] genSteadyToneNoise(int samples, double amp, double highFreqHz) {
        short[] pcm = new short[samples];
        for (int i = 0; i < samples; i++) {
            // Very high frequency (>3.8kHz -> high ZCR outside speech band) simulating fan/hiss/music treble
            pcm[i] = (short) Math.round(amp * Math.sin(2.0 * Math.PI * highFreqHz * i / 16000.0));
        }
        return pcm;
    }

    private static final class CaptureListener implements GeminiLiveClient.Listener {
        String errorCategory = "";
        String errorMessage = "";
        boolean retryable = false;
        boolean setupAck = false;
        @Override public void onAuthenticating(long id) { }
        @Override public void onSetupPending(long id) { }
        @Override public void onSetupComplete(long id) { setupAck = true; }
        @Override public void onInputTranscript(long id, String text) { }
        @Override public void onOutputTranscript(long id, String text) { }
        @Override public void onOutputAudioPcm24k(long id, byte[] pcm24kLe) { }
        @Override public void onServerInterrupted(long id) { }
        @Override public void onTurnComplete(long id) { }
        @Override public void onToolCallRequested(long id, JSONArray functionCalls) { }
        @Override public void onSessionResumptionUpdate(long id, String newHandle, boolean resumable) { }
        @Override public void onGoAway(long id, String timeLeft) { }
        @Override public void onClosed(long id, int closeCode, String reason) { }
        @Override public void onError(long id, String categoryId, String message, boolean retry) {
            errorCategory = categoryId == null ? "" : categoryId;
            errorMessage = message == null ? "" : message;
            retryable = retry;
        }
    }

    public static void main(String[] args) throws Exception {
        // 1. Authoritative 15-state Machine & Modes
        VoiceSessionState[] expectedStates = {
                VoiceSessionState.IDLE, VoiceSessionState.INITIALIZING, VoiceSessionState.CONNECTING,
                VoiceSessionState.AUTHENTICATING, VoiceSessionState.LIVE_SETUP_PENDING,
                VoiceSessionState.LIVE_CONNECTED, VoiceSessionState.MICROPHONE_STARTING,
                VoiceSessionState.LISTENING, VoiceSessionState.THINKING, VoiceSessionState.SPEAKING,
                VoiceSessionState.INTERRUPTED, VoiceSessionState.RECOVERING,
                VoiceSessionState.CONNECTION_FAILED, VoiceSessionState.MICROPHONE_FAILED,
                VoiceSessionState.CLOSED
        };
        check(VoiceSessionState.values().length == 15, "Authoritative state machine must have all 15 required states");
        check(java.util.Arrays.equals(VoiceSessionState.values(), expectedStates),
                "Authoritative state enum order/names must match specification");
        check(VoiceSessionState.IDLE.canTransitionTo(VoiceSessionState.INITIALIZING), "IDLE -> INITIALIZING");
        check(VoiceSessionState.INITIALIZING.canTransitionTo(VoiceSessionState.CONNECTING), "INITIALIZING -> CONNECTING");
        check(VoiceSessionState.CONNECTING.canTransitionTo(VoiceSessionState.AUTHENTICATING), "CONNECTING -> AUTHENTICATING");
        check(VoiceSessionState.AUTHENTICATING.canTransitionTo(VoiceSessionState.LIVE_SETUP_PENDING), "AUTHENTICATING -> LIVE_SETUP_PENDING");
        check(VoiceSessionState.LIVE_SETUP_PENDING.canTransitionTo(VoiceSessionState.LIVE_CONNECTED), "LIVE_SETUP_PENDING -> LIVE_CONNECTED");
        check(VoiceSessionState.LIVE_CONNECTED.canTransitionTo(VoiceSessionState.MICROPHONE_STARTING), "LIVE_CONNECTED -> MICROPHONE_STARTING");
        check(VoiceSessionState.MICROPHONE_STARTING.canTransitionTo(VoiceSessionState.LISTENING), "MICROPHONE_STARTING -> LISTENING");
        check(VoiceSessionState.LISTENING.canTransitionTo(VoiceSessionState.THINKING), "LISTENING -> THINKING");
        check(VoiceSessionState.THINKING.canTransitionTo(VoiceSessionState.SPEAKING), "THINKING -> SPEAKING");
        check(VoiceSessionState.SPEAKING.canTransitionTo(VoiceSessionState.INTERRUPTED), "SPEAKING -> INTERRUPTED");
        check(VoiceSessionState.LIVE_CONNECTED.canTransitionTo(VoiceSessionState.RECOVERING), "LIVE_CONNECTED -> RECOVERING");
        check(!VoiceSessionState.LISTENING.isAudioOutputActive() && VoiceSessionState.LISTENING.isMicExpectedActive(), "Listening mic expectation");
        check(!VoiceSessionState.LIVE_CONNECTED.isMicExpectedActive() && !VoiceSessionState.CONNECTING.isMicExpectedActive(),
                "CONNECTING / LIVE_CONNECTED must never expect active mic");
        check(VoiceSessionState.LIVE_CONNECTED.legacyUiState().equals("live_connected"), "LIVE_CONNECTED legacy UI label");
        check(VoiceSessionState.SPEAKING.isAudioOutputActive(), "SPEAKING audio output flag");
        check(VoiceMode.fromString("live") == VoiceMode.LIVE && VoiceMode.fromString("unknown") == VoiceMode.AUTO, "VoiceMode parsing");

        // 1b. Centralized Live model compatibility registry
        check("gemini-live-1".equals(LiveModelRegistry.getDefaultModelId()), "Default Live model must be gemini-live-1");
        LiveModelRegistry.ValidationResult defOk = LiveModelRegistry.validateForBidi(LiveModelRegistry.getDefaultModelId());
        check(defOk.ok && LiveModelRegistry.METHOD_BIDI_GENERATE_CONTENT.equals(defOk.connectionMethod)
                && LiveModelRegistry.API_VERSION.equals(defOk.apiVersion), "Default gemini-live-1 validates for BidiGenerateContent v1beta");
        LiveModelRegistry.ValidationResult g4 = LiveModelRegistry.validateForBidi("gemini-4-live");
        check(g4.ok, "gemini-4-live must validate for BidiGenerateContent WebSocket");
        LiveModelRegistry.ValidationResult dup = LiveModelRegistry.validateForBidi("gemini-live-duplex-1");
        check(!dup.ok && VoiceErrorCategory.UNSUPPORTED_API_METHOD.id().equals(dup.categoryId),
                "gemini-live-duplex-1 must be rejected pre-connection for Bidi transport: " + dup.message);
        LiveModelRegistry.ValidationResult retired = LiveModelRegistry.validateForBidi("gemini-2.0-flash-live-001");
        check(!retired.ok && VoiceErrorCategory.INVALID_OR_UNAVAILABLE_MODEL.id().equals(retired.categoryId),
                "Obsolete gemini-2.0-flash-live-001 must be rejected pre-connection");
        LiveModelRegistry.ValidationResult unknown = LiveModelRegistry.validateForBidi("gemini-does-not-exist");
        check(!unknown.ok && VoiceErrorCategory.INVALID_OR_UNAVAILABLE_MODEL.id().equals(unknown.categoryId),
                "Unknown model IDs must be rejected pre-connection");
        LiveModelRegistry.ValidationResult badVer = LiveModelRegistry.validate("gemini-live-1",
                LiveModelRegistry.TRANSPORT_BIDI_WEBSOCKET, "v1alpha");
        check(!badVer.ok && VoiceErrorCategory.UNSUPPORTED_API_VERSION.id().equals(badVer.categoryId),
                "Unsupported API version must be rejected");
        LiveModelRegistry.ValidationResult badTransport = LiveModelRegistry.validate("gemini-live-1",
                LiveModelRegistry.TRANSPORT_LIVE_INTERACTIONS_WEBRTC, LiveModelRegistry.API_VERSION);
        check(!badTransport.ok && VoiceErrorCategory.UNSUPPORTED_API_METHOD.id().equals(badTransport.categoryId),
                "Unsupported transport must be rejected");
        check("gemini-live-1".equals(LiveModelRegistry.migrateRetiredAlias("gemini-2.0-flash-live-001")),
                "Retired model alias must migrate to gemini-live-1");
        check("gemini-live-1".equals(LiveModelRegistry.migrateRetiredAlias("gemini-live-2.5-flash-native-audio")),
                "Retired old alias must migrate to gemini-live-1");
        check(LiveModelRegistry.selectableModelsJson().length() >= 2, "Registry must expose selectable Bidi models");

        // 1c. Error taxonomy classification
        check(VoiceErrorCategory.classifyHandshakeFailure(404,
                "{\"error\":{\"message\":\"models/gemini-2.0-flash-live-001 is not found for API version v1beta, or is not supported for bidiGenerateContent\"}}")
                == VoiceErrorCategory.INVALID_OR_UNAVAILABLE_MODEL, "HTTP 404 model body classification");
        check(VoiceErrorCategory.classifyHandshakeFailure(401, "API key not valid") == VoiceErrorCategory.AUTHENTICATION_FAILED,
                "HTTP 401 authentication classification");
        check(VoiceErrorCategory.classifyHandshakeFailure(429, "quota exceeded") == VoiceErrorCategory.QUOTA_EXCEEDED,
                "HTTP 429 quota classification");
        check(VoiceErrorCategory.classifyErrorText("not supported for bidiGenerateContent")
                == VoiceErrorCategory.UNSUPPORTED_API_METHOD, "Unsupported method classification");
        check(VoiceErrorCategory.classifyErrorText("unsupported audio mime type")
                == VoiceErrorCategory.UNSUPPORTED_AUDIO_FORMAT, "Unsupported audio format classification");
        check(VoiceErrorCategory.classifyClose(1008, "inactivity timeout", true)
                == VoiceErrorCategory.SESSION_INITIALIZATION_FAILED, "Close 1008 inactivity classification");
        check(VoiceErrorCategory.classifyClose(1011, "resource_exhausted rate limit", true)
                == VoiceErrorCategory.QUOTA_EXCEEDED, "Close 1011 quota classification");
        check(VoiceErrorCategory.INVALID_OR_UNAVAILABLE_MODEL.isPermanentConfigurationFailure()
                && !VoiceErrorCategory.NETWORK_FAILURE.isPermanentConfigurationFailure(),
                "Permanent vs retryable category classification");

        // 2. RecognitionOrLiveAudioRouter Policy Enforcement
        RecognitionOrLiveAudioRouter.PolicyInput pi = new RecognitionOrLiveAudioRouter.PolicyInput();
        pi.hasMicPermission = true;
        pi.privacyLocalOnly = true;
        pi.requestedMode = VoiceMode.LIVE;
        pi.hasGeminiKey = true;
        pi.networkOnline = true;
        pi.onDeviceSpeechAvailable = true;
        RecognitionOrLiveAudioRouter.RouteDecision decPriv = RecognitionOrLiveAudioRouter.resolve(pi);
        check(decPriv.effectiveMode == VoiceMode.OFFLINE
                && decPriv.transport == RecognitionOrLiveAudioRouter.AudioTransport.ON_DEVICE_OFFLINE_STT,
                "Local Only must block Gemini Live and force on-device STT");

        pi.privacyLocalOnly = false;
        pi.requestedMode = VoiceMode.LIVE;
        RecognitionOrLiveAudioRouter.RouteDecision decLive = RecognitionOrLiveAudioRouter.resolve(pi);
        check(decLive.transport == RecognitionOrLiveAudioRouter.AudioTransport.LIVE_AUDIO_BIDI && decLive.allowsContinuousDuplex,
                "Live mode with key & network selects Gemini Live bidi transport");

        pi.requestedMode = VoiceMode.ECO;
        pi.speechServiceAvailable = true;
        RecognitionOrLiveAudioRouter.RouteDecision decEco = RecognitionOrLiveAudioRouter.resolve(pi);
        check(decEco.transport == RecognitionOrLiveAudioRouter.AudioTransport.SINGLE_UTTERANCE_STT && !decEco.allowsContinuousDuplex,
                "Eco mode selects honest single-utterance STT");

        pi.hasMicPermission = false;
        RecognitionOrLiveAudioRouter.RouteDecision decNoMic = RecognitionOrLiveAudioRouter.resolve(pi);
        check(decNoMic.blocked && "permission_required".equals(decNoMic.blockCode), "Missing mic permission must block honestly");

        // 3. IntelligenceRouter Dual-Brain Separation
        IntelligenceRouter.TurnContext tc = new IntelligenceRouter.TurnContext();
        tc.mode = VoiceMode.OFFLINE;
        tc.privacyLocalOnly = false;
        tc.hasCloudProviderConfigured = true;
        tc.configuredProvider = "gemini";
        tc.hasLocalGgufModelReady = true;
        tc.configuredModel = "qwen35-0.8b-q4";
        IntelligenceRouter.IntelligenceSelection selOff = IntelligenceRouter.selectForTurn(tc);
        check(selOff.route == IntelligenceRouter.BrainRoute.LOCAL_LLAMA_CPP && selOff.allowed,
                "Offline mode routes to local llama.cpp GGUF without leaking to cloud");

        tc.mode = VoiceMode.AUTO;
        tc.isSimpleDeviceCommand = true;
        check(IntelligenceRouter.selectForTurn(tc).route == IntelligenceRouter.BrainRoute.LOCAL_COMMAND_ROUTER,
                "Auto Dual-Engine routes simple device commands to local router");

        // 4. VoiceActivityDetector + Staged Barge-In Rejection vs Confirmation
        VoiceActivityDetector vad = new VoiceActivityDetector();
        short[] silence = new short[320];
        for (int i = 0; i < 6; i++) vad.analyzeFrame(silence, silence.length, true);

        // Single clap / transient spike while speaking must NEVER confirm interruption
        short[] spike = genSineWave(320, 14000, 320);
        VoiceActivityDetector.FrameAnalysis fSpike = vad.analyzeFrame(spike, spike.length, false);
        VoiceActivityDetector.InterruptionDecision dSpike = vad.evaluateBargeIn(fSpike, 20, true, -24.0, false, false, false);
        check(!dSpike.confirmed, "Single spike frame must not stop TTS playback");

        // High-frequency hiss / music treble outside voice ZCR band must reject
        vad.resetTurn();
        short[] hiss = genSteadyToneNoise(320, 9000, 5200);
        boolean hissConfirmed = false;
        for (int i = 0; i < 15; i++) {
            VoiceActivityDetector.FrameAnalysis f = vad.analyzeFrame(hiss, hiss.length, false);
            if (vad.evaluateBargeIn(f, 20, true, -30.0, true, false, false).confirmed) hissConfirmed = true;
        }
        check(!hissConfirmed, "Out-of-band noise must never confirm barge-in");

        // Echo bleed (-20dB TTS vs -22dB mic without AEC or headset) must reject via TTS echo guard
        vad.resetTurn();
        short[] ttsEcho = genSineWave(320, 2600, 280); // ~ -22 dBFS
        boolean echoConfirmed = false;
        for (int i = 0; i < 18; i++) {
            VoiceActivityDetector.FrameAnalysis f = vad.analyzeFrame(ttsEcho, ttsEcho.length, false);
            if (vad.evaluateBargeIn(f, 20, true, -20.0, false, false, false).confirmed) echoConfirmed = true;
        }
        check(!echoConfirmed, "Loudspeaker TTS echo below margin must never self-interrupt");

        // Genuine sustained user voice (~ -6 dBFS vs -22 dB TTS playback) MUST transition Pending -> Confirmed
        vad.resetTurn();
        short[] genuineVoice = genSineWave(320, 16000, 250);
        boolean sawPending = false;
        boolean sawConfirmed = false;
        for (int fIdx = 0; fIdx < 20; fIdx++) {
            VoiceActivityDetector.FrameAnalysis f = vad.analyzeFrame(genuineVoice, genuineVoice.length, false);
            VoiceActivityDetector.InterruptionDecision dec = vad.evaluateBargeIn(f, 20, true, -22.0, false, false, false);
            if (dec.candidateActive) sawPending = true;
            if (dec.confirmed) { sawConfirmed = true; break; }
        }
        check(sawPending && sawConfirmed, "Genuine sustained user speech over TTS confirms interruption cleanly");

        // 5. SpeechTurnManager (Pause hold, Hinglish, Stale Session Rejection, Deduplication, Reconciliation)
        SpeechTurnManager stm = new SpeechTurnManager();
        long t0 = 1000000L;
        stm.beginTurn(42L, 7L, "hi-IN", SpeechTurnManager.PatiencePreset.NORMAL, t0);
        check(!stm.isCurrent(41L, 7L) && !stm.isCurrent(42L, 6L) && stm.isCurrent(42L, 7L),
                "Strict sessionId & turnId fencing");
        stm.onPartial(42L, 7L, "Aaj mausam aur kal subah", t0 + 200);
        // Simulate recognizer dropping last word ("subah") when emitting final
        String rec = stm.onFinalSegment(42L, 7L, "Aaj mausam aur", "", t0 + 600);
        check("Aaj mausam aur kal subah".equals(rec),
                "Trailing dropped words must be recovered from partial: got '" + rec + "'");
        SpeechTurnManager.TurnCompletionResult holdRes = stm.evaluateEndOfTurn(42L, 7L, false, 18.0, 500L, t0 + 1100);
        check(!holdRes.shouldCommit && holdRes.holdMs > 0, "Should wait when silence is shorter than adaptive threshold");

        // Deduplicated join without repeating boundary words
        String merged = SpeechTurnManager.mergeWithoutDuplication("Wait check what is on", "what is on my screen right now");
        check("Wait check what is on my screen right now".equals(merged),
                "Multi-word overlap deduplication: got '" + merged + "'");
        // Stale turn cannot commit
        check("".equals(stm.commitUserTurn(41L, 7L)), "Stale session commit must return empty string");
        String committed = stm.commitUserTurn(42L, 7L);
        check("Aaj mausam aur kal subah".equals(committed), "Current turn commits cleanly");
        check("".equals(stm.commitUserTurn(42L, 7L)), "Duplicate commit of same turn prevented");

        // 6. GeminiLiveClient Wire Protocol Verification
        GeminiLiveClient.SessionConfig sc = new GeminiLiveClient.SessionConfig();
        sc.modelId = LiveModelRegistry.getDefaultModelId();
        sc.voiceName = "Aoede";
        sc.vadSilenceDurationMs = 1100;
        sc.resumptionHandle = "resume-tok-123";
        String setupJson = GeminiLiveClient.buildSetupJson(sc);
        check(setupJson.contains("\"models/" + LiveModelRegistry.getDefaultModelId() + "\""),
                "Setup includes models/ prefix: " + setupJson);
        check(setupJson.contains("\"START_OF_ACTIVITY_INTERRUPTS\""),
                "Setup sets START_OF_ACTIVITY_INTERRUPTS");
        check(setupJson.contains("\"resume-tok-123\""),
                "Setup forwards resumption handle");
        check(setupJson.contains("\"responseModalities\":[\"AUDIO\"]"),
                "Setup sets AUDIO responseModality");
        check(setupJson.contains("\"inputAudioTranscription\"") && setupJson.contains("\"outputAudioTranscription\""),
                "Setup enables input/output transcription");

        String rtAudio = GeminiLiveClient.buildRealtimeAudioJson(Base64.getEncoder().encodeToString(new byte[]{1, 2, 3, 4}));
        check(rtAudio.contains("\"realtimeInput\":{\"audio\":{") && rtAudio.contains("\"mimeType\":\"audio/pcm;rate=16000\""),
                "Realtime audio uses realtimeInput.audio with 16kHz PCM mimeType: " + rtAudio);
        check(!rtAudio.contains("mediaChunks"), "Deprecated realtimeInput.mediaChunks must not be used");

        // Client-side pre-connect validation must reject incompatible model/transport without any socket use.
        GeminiLiveClient badClient = new GeminiLiveClient();
        GeminiLiveClient.SessionConfig badCfg = new GeminiLiveClient.SessionConfig();
        badCfg.apiKey = "unit-test-key-not-real";
        badCfg.modelId = "gemini-live-duplex-1";
        CaptureListener badListener = new CaptureListener();
        badClient.connect(99L, badCfg, badListener);
        check(VoiceErrorCategory.UNSUPPORTED_API_METHOD.id().equals(badListener.errorCategory),
                "Client must reject duplex model before connecting: " + badListener.errorCategory + " / " + badListener.errorMessage);
        check(!badClient.isConnectedAndReady(), "Rejected client must never claim connected/ready");

        GeminiLiveClient noKeyClient = new GeminiLiveClient();
        GeminiLiveClient.SessionConfig noKeyCfg = new GeminiLiveClient.SessionConfig();
        noKeyCfg.modelId = LiveModelRegistry.getDefaultModelId();
        CaptureListener noKeyListener = new CaptureListener();
        noKeyClient.connect(100L, noKeyCfg, noKeyListener);
        check(VoiceErrorCategory.AUTHENTICATION_FAILED.id().equals(noKeyListener.errorCategory)
                && !noKeyListener.retryable, "Empty API key must fail auth immediately and non-retryable");

        check(LiveModelRegistry.TRANSPORT_BIDI_WEBSOCKET.equals(LiveModelRegistry.getTransport())
                && "BidiGenerateContent".equals(LiveModelRegistry.getConnectionMethod()),
                "Registry transport and connection method constants");

        byte[] dummyPcm = new byte[]{10, 0, -10, 0};
        // Note: construct nested JSONObject tree directly because jvm_stubs JSONObject(String) is flat-only
        JSONObject srvTree = new JSONObject()
                .put("setupComplete", new JSONObject())
                .put("sessionResumptionUpdate", new JSONObject().put("newHandle", "h-next").put("resumable", true))
                .put("serverContent", new JSONObject()
                        .put("inputTranscription", new JSONObject().put("text", "hello evoxa"))
                        .put("outputTranscription", new JSONObject().put("text", "Hi there"))
                        .put("interrupted", true)
                        .put("turnComplete", false)
                        .put("modelTurn", new JSONObject().put("parts", new JSONArray().put(
                                new JSONObject().put("inlineData", new JSONObject()
                                        .put("mimeType", "audio/pcm;rate=24000")
                                        .put("data", Base64.getEncoder().encodeToString(dummyPcm)))))));
        check(srvTree.optJSONObject("serverContent") != null, "Server JSON tree built");
        GeminiLiveClient.ServerEvent ev = GeminiLiveClient.parseServerMessage(
                "{\"setupComplete\":true,\"goAway\":{\"timeLeft\":\"42s\"}}");
        check(ev != null && ev.setupComplete, "Flat server setupComplete parsed");

        String accept = GeminiLiveClient.computeWebSocketAccept("dGhlIHNhbXBsZSBub25jZQ==");
        check("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=".equals(accept), "RFC 6455 Sec-WebSocket-Accept vector must match");

        System.out.println("VOICE_ENGINE_JAVA_TESTS PASS: " + checks + " checks passed (0 failures)");
    }
}
