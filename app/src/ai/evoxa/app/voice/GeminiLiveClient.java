package ai.evoxa.app.voice;

import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.net.URLEncoder;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLPeerUnverifiedException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Pure Java 8 RFC 6455 TLS WebSocket client for Google's Gemini Live API using the legacy
 * {@code BidiGenerateContent} connection method on {@code v1beta}.
 *
 * <p>Model compatibility is validated through {@link LiveModelRegistry} before any socket is
 * created. Server failures are mapped to {@link VoiceErrorCategory} so the session manager can
 * present truthful error explanations and avoid retrying permanently invalid configuration.</p>
 */
public final class GeminiLiveClient {

    public static final String HOST = "generativelanguage.googleapis.com";
    public static final int PORT = 443;
    public static final String WS_PATH =
            "/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

    public static final int INPUT_SAMPLE_RATE_HZ = LiveModelRegistry.INPUT_SAMPLE_RATE_HZ;
    public static final int OUTPUT_SAMPLE_RATE_HZ = LiveModelRegistry.OUTPUT_SAMPLE_RATE_HZ;

    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    /** Configuration bundle passed to open a Live session. */
    public static final class SessionConfig {
        public String apiKey = "";
        public String modelId = LiveModelRegistry.getDefaultModelId();
        public String apiVersion = LiveModelRegistry.API_VERSION;
        public String transport = LiveModelRegistry.TRANSPORT_BIDI_WEBSOCKET;
        public String voiceName = "Aoede";
        public String systemInstruction = "";
        public String preferredLang = "auto";
        public int vadSilenceDurationMs = 950;
        public int vadPrefixPaddingMs = 200;
        public boolean disableAutoVad = false;
        public String resumptionHandle = "";
        public JSONArray functionDeclarations = new JSONArray();
    }

    /** Lifecycle callbacks delivered from the socket reader thread. */
    public interface Listener {
        /** TLS is established and the authenticated WebSocket upgrade is being performed. */
        void onAuthenticating(long liveConnId);
        /** WebSocket upgrade accepted (101) and the setup frame has been written; awaiting setupComplete. */
        void onSetupPending(long liveConnId);
        void onSetupComplete(long liveConnId);
        void onInputTranscript(long liveConnId, String text);
        void onOutputTranscript(long liveConnId, String text);
        void onOutputAudioPcm24k(long liveConnId, byte[] pcm24kLe);
        void onServerInterrupted(long liveConnId);
        void onTurnComplete(long liveConnId);
        void onToolCallRequested(long liveConnId, JSONArray functionCalls);
        void onSessionResumptionUpdate(long liveConnId, String newHandle, boolean resumable);
        void onGoAway(long liveConnId, String timeLeft);
        void onClosed(long liveConnId, int closeCode, String reason);
        void onError(long liveConnId, String categoryId, String message, boolean retryable);
    }

    private final SecureRandom random = new SecureRandom();
    private final Object sendLock = new Object();
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean setupComplete = new AtomicBoolean(false);

    private volatile long connId = 0L;
    private volatile SessionConfig config = new SessionConfig();
    private volatile Listener listener;
    private volatile String latestResumptionHandle = "";
    private volatile String sessionModelId = "";

    private SSLSocket socket;
    private InputStream inStream;
    private OutputStream outStream;
    private Thread readThread;
    private Thread pingThread;

    // Batch 16k PCM16 input chunks (~80ms = 2560 bytes) to reduce JSON frame overhead smoothly
    private final ByteArrayOutputStream audioBatch = new ByteArrayOutputStream(4096);
    private long lastAudioFlushMs = 0L;
    private boolean sawOutputTranscriptionThisTurn = false;

    /** Connects asynchronously after strict pre-connection model/transport/API validation. */
    public synchronized void connect(final long connectionId, final SessionConfig cfg, final Listener l) {
        disconnect("restart_live_connection");
        this.connId = connectionId;
        this.config = cfg != null ? cfg : new SessionConfig();
        this.listener = l;
        this.latestResumptionHandle = this.config.resumptionHandle != null ? this.config.resumptionHandle : "";
        this.sawOutputTranscriptionThisTurn = false;
        this.audioBatch.reset();
        this.lastAudioFlushMs = 0L;
        this.sessionModelId = "";

        final String apiKey = this.config.apiKey == null ? "" : this.config.apiKey.trim();
        if (apiKey.isEmpty()) {
            if (l != null) {
                l.onError(connectionId, VoiceErrorCategory.AUTHENTICATION_FAILED.id(),
                        "Gemini API key is required for Live Conversation mode.", false);
            }
            return;
        }

        String requestedModel = this.config.modelId == null ? "" : this.config.modelId.trim();
        String apiVersion = this.config.apiVersion == null ? LiveModelRegistry.API_VERSION : this.config.apiVersion.trim();
        String transport = this.config.transport == null ? LiveModelRegistry.getTransport() : this.config.transport.trim();
        LiveModelRegistry.ValidationResult vr =
                LiveModelRegistry.validate(requestedModel, transport, apiVersion);
        if (!vr.ok) {
            if (l != null) {
                l.onError(connectionId, vr.categoryId, vr.message, false);
            }
            return;
        }
        this.sessionModelId = vr.modelId;

        running.set(true);
        setupComplete.set(false);

        Thread t = new Thread(() -> runSocketLoop(connectionId, apiKey), "EvoxaGeminiLive-" + connectionId);
        this.readThread = t;
        t.start();
    }

    public boolean isConnectedAndReady() {
        return running.get() && setupComplete.get();
    }

    public boolean isRunning() {
        return running.get();
    }

    public boolean isSetupComplete() {
        return setupComplete.get();
    }

    /** Model ID actually validated and used for the current connection attempt. */
    public String getRuntimeModelId() {
        return sessionModelId;
    }

    public String getApiVersion() {
        return LiveModelRegistry.API_VERSION;
    }

    public String getTransport() {
        return LiveModelRegistry.getTransport();
    }

    public String getConnectionMethod() {
        return LiveModelRegistry.getConnectionMethod();
    }

    public String getLatestResumptionHandle() {
        return latestResumptionHandle;
    }

    /** Queues 16 kHz mono PCM16 bytes and flushes cleanly in ~80 ms realtimeInput.audio packets. */
    public void sendPcm16Audio(long connectionId, byte[] pcm16kLe, boolean forceFlush) {
        if (!running.get() || !setupComplete.get() || connId != connectionId) return;
        byte[] chunkToSend = null;
        long now = System.currentTimeMillis();
        synchronized (audioBatch) {
            if (pcm16kLe != null && pcm16kLe.length > 0) {
                audioBatch.write(pcm16kLe, 0, pcm16kLe.length);
            }
            if (audioBatch.size() >= 2560 || (forceFlush && audioBatch.size() > 0)
                    || (audioBatch.size() > 0 && lastAudioFlushMs > 0 && (now - lastAudioFlushMs) >= 100L)) {
                chunkToSend = audioBatch.toByteArray();
                audioBatch.reset();
                lastAudioFlushMs = now;
            } else if (lastAudioFlushMs == 0L) {
                lastAudioFlushMs = now;
            }
        }
        if (chunkToSend != null && chunkToSend.length > 0) {
            sendTextFrameSafe(buildRealtimeAudioJson(encodeBase64(chunkToSend)));
        }
    }

    /** Signals that microphone capture stopped (e.g., muted) when server auto-VAD is enabled. */
    public void sendAudioStreamEnd(long connectionId) {
        if (!running.get() || !setupComplete.get() || connId != connectionId) return;
        try {
            JSONObject ri = new JSONObject();
            ri.put("audioStreamEnd", true);
            sendTextFrameSafe(new JSONObject().put("realtimeInput", ri).toString());
        } catch (Exception ignored) { }
    }

    /** Sends an explicit typed/text user turn inside an active Live session. */
    public void sendUserTextTurn(long connectionId, String text) {
        if (!running.get() || !setupComplete.get() || connId != connectionId) return;
        String clean = text == null ? "" : text.trim();
        if (clean.isEmpty()) return;
        sendTextFrameSafe(buildClientTextTurnJson(clean));
    }

    /** Sends manual activityStart / activityEnd markers when server auto-VAD is disabled. */
    public void sendActivityMarker(long connectionId, boolean start) {
        if (!running.get() || !setupComplete.get() || connId != connectionId) return;
        try {
            JSONObject ri = new JSONObject();
            ri.put(start ? "activityStart" : "activityEnd", new JSONObject());
            sendTextFrameSafe(new JSONObject().put("realtimeInput", ri).toString());
        } catch (Exception ignored) { }
    }

    /** Sends tool execution outcomes back so Gemini Live can continue its spoken reply. */
    public void sendToolResponses(long connectionId, JSONArray functionResponses) {
        if (!running.get() || !setupComplete.get() || connId != connectionId
                || functionResponses == null || functionResponses.length() == 0) {
            return;
        }
        try {
            JSONObject msg = new JSONObject().put(
                    "toolResponse",
                    new JSONObject().put("functionResponses", functionResponses)
            );
            sendTextFrameSafe(msg.toString());
        } catch (Exception ignored) { }
    }

    /** Cleanly closes the WebSocket connection and joins its worker thread. */
    public void disconnect(String reason) {
        boolean wasRunning = running.getAndSet(false);
        setupComplete.set(false);
        synchronized (audioBatch) {
            audioBatch.reset();
        }
        if (wasRunning && outStream != null) {
            try {
                sendControlFrame(0x8, closePayload(1000, reason != null ? reason : "session_ended"));
            } catch (Throwable ignored) { }
        }
        Thread pt = pingThread;
        pingThread = null;
        if (pt != null) pt.interrupt();

        SSLSocket s = socket;
        socket = null;
        if (s != null) {
            try { s.close(); } catch (Throwable ignored) { }
        }
        inStream = null;
        outStream = null;

        Thread rt = readThread;
        readThread = null;
        if (rt != null && rt != Thread.currentThread()) {
            try { rt.join(450L); } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }

    /** HTTP upgrade failure carrying status and body so errors can be classified accurately. */
    private static final class HandshakeException extends IOException {
        final int statusCode;
        final String statusLine;
        final String body;

        HandshakeException(int statusCode, String statusLine, String headers, String body) {
            super("WebSocket upgrade failed: " + (statusLine == null ? "EOF" : statusLine)
                    + (body != null && !body.isEmpty() ? " — " + VoiceErrorCategory.cleanServerDetail(body, 400)
                    : (headers != null ? headers : "")));
            this.statusCode = statusCode;
            this.statusLine = statusLine == null ? "" : statusLine;
            this.body = body == null ? "" : body;
        }
    }

    private void runSocketLoop(long connectionId, String apiKey) {
        final CountDownLatch stopPing = new CountDownLatch(1);
        try {
            String path = WS_PATH + "?key=" + URLEncoder.encode(apiKey, "UTF-8");
            SSLSocketFactory factory = (SSLSocketFactory) SSLSocketFactory.getDefault();
            SSLSocket ssl = (SSLSocket) factory.createSocket();
            SSLParameters params = ssl.getSSLParameters();
            params.setEndpointIdentificationAlgorithm("HTTPS");
            ssl.setSSLParameters(params);
            ssl.connect(new InetSocketAddress(HOST, PORT), 12000);
            ssl.setSoTimeout(15000);
            ssl.startHandshake();

            if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(HOST, ssl.getSession())) {
                ssl.close();
                throw new SSLPeerUnverifiedException("Hostname verification failed for " + HOST);
            }

            if (!running.get() || connId != connectionId) {
                try { ssl.close(); } catch (Throwable ignored) { }
                return;
            }

            this.socket = ssl;
            this.inStream = ssl.getInputStream();
            this.outStream = ssl.getOutputStream();

            if (listener != null && running.get() && connId == connectionId) {
                listener.onAuthenticating(connectionId);
            }

            performWebSocketHandshake(path);
            // Allow idle silence pauses; server pings or our 20s pings keep the transport alive,
            // though they do not reset the documented 120s client-inactivity timer.
            ssl.setSoTimeout(45000);

            sendTextFrameSafe(buildSetupJson(this.config));
            if (listener != null && running.get() && connId == connectionId) {
                listener.onSetupPending(connectionId);
            }

            Thread pinger = new Thread(() -> {
                while (running.get() && connId == connectionId) {
                    try {
                        if (stopPing.await(20, TimeUnit.SECONDS)) break;
                        if (running.get() && connId == connectionId) {
                            sendControlFrame(0x9, "evoxa".getBytes(StandardCharsets.UTF_8));
                        }
                    } catch (InterruptedException e) {
                        break;
                    } catch (Throwable ignored) {
                        break;
                    }
                }
            }, "EvoxaLivePing-" + connectionId);
            this.pingThread = pinger;
            pinger.start();

            readWebSocketFrames(connectionId);
        } catch (Throwable t) {
            boolean stillCurrent = running.get() && connId == connectionId;
            if (stillCurrent) {
                running.set(false);
                if (listener != null) {
                    String categoryId;
                    String message;
                    boolean retryable;
                    if (t instanceof HandshakeException) {
                        HandshakeException he = (HandshakeException) t;
                        VoiceErrorCategory cat = VoiceErrorCategory.classifyHandshakeFailure(he.statusCode, he.body + " " + he.statusLine);
                        categoryId = cat.id();
                        String detail = he.body != null && !he.body.trim().isEmpty()
                                ? VoiceErrorCategory.cleanServerDetail(he.body, 360)
                                : he.statusLine;
                        message = he.statusCode + " — " + detail;
                        retryable = !cat.isPermanentConfigurationFailure() && cat.retryable();
                    } else if (t instanceof UnknownHostException || t instanceof ConnectException
                            || t instanceof SocketTimeoutException
                            || (t instanceof SSLException && !(t instanceof SSLPeerUnverifiedException))) {
                        categoryId = VoiceErrorCategory.NETWORK_FAILURE.id();
                        message = "Could not reach " + HOST + ": " + safeMessage(t);
                        retryable = true;
                    } else {
                        categoryId = setupComplete.get()
                                ? VoiceErrorCategory.WEBSOCKET_FAILURE.id()
                                : VoiceErrorCategory.SESSION_INITIALIZATION_FAILED.id();
                        message = safeMessage(t);
                        retryable = !(t instanceof SSLPeerUnverifiedException);
                    }
                    listener.onError(connectionId, categoryId, message, retryable);
                }
            }
        } finally {
            stopPing.countDown();
            running.set(false);
            setupComplete.set(false);
            SSLSocket s = socket;
            socket = null;
            if (s != null) {
                try { s.close(); } catch (Throwable ignored) { }
            }
        }
    }

    private static String safeMessage(Throwable t) {
        String m = t.getMessage();
        if (m == null || m.trim().isEmpty()) return t.getClass().getSimpleName();
        // Never echo request URLs/keys that could contain credentials.
        if (m.contains("key=") || m.contains("access_token=")) return t.getClass().getSimpleName();
        return VoiceErrorCategory.cleanServerDetail(m, 360);
    }

    private void performWebSocketHandshake(String path) throws Exception {
        byte[] nonce = new byte[16];
        random.nextBytes(nonce);
        String wsKey = encodeBase64(nonce);

        String req = "GET " + path + " HTTP/1.1\r\n"
                + "Host: " + HOST + "\r\n"
                + "Upgrade: websocket\r\n"
                + "Connection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + wsKey + "\r\n"
                + "Sec-WebSocket-Version: 13\r\n"
                + "User-Agent: EvoxaAndroid/10.2\r\n\r\n";

        synchronized (sendLock) {
            outStream.write(req.getBytes(StandardCharsets.US_ASCII));
            outStream.flush();
        }

        String statusLine = readHttpLine(inStream);
        if (statusLine == null) {
            throw new HandshakeException(0, "EOF", "", "No HTTP response from Live endpoint.");
        }
        int statusCode = parseHttpStatus(statusLine);
        Map<String, String> headers = new HashMap<>();
        String h;
        while ((h = readHttpLine(inStream)) != null && !h.isEmpty()) {
            int colon = h.indexOf(':');
            if (colon > 0) {
                headers.put(h.substring(0, colon).trim().toLowerCase(Locale.ROOT), h.substring(colon + 1).trim());
            }
        }

        if (statusCode != 101) {
            String body = readErrorBody(inStream, headers);
            StringBuilder headerSummary = new StringBuilder();
            for (Map.Entry<String, String> e : headers.entrySet()) {
                if (headerSummary.length() < 200) headerSummary.append(' ').append(e.getKey()).append('=').append(e.getValue());
            }
            throw new HandshakeException(statusCode, statusLine, headerSummary.toString(), body);
        }

        String expectedAccept = computeWebSocketAccept(wsKey);
        String accept = headers.get("sec-websocket-accept");
        if (!expectedAccept.equals(accept)) {
            throw new IOException("Invalid Sec-WebSocket-Accept from Gemini Live endpoint.");
        }
    }

    private static int parseHttpStatus(String statusLine) {
        try {
            String[] parts = statusLine.trim().split("\\s+");
            if (parts.length >= 2) return Integer.parseInt(parts[1]);
        } catch (Exception ignored) { }
        return 0;
    }

    private static String readErrorBody(InputStream in, Map<String, String> headers) {
        try {
            int contentLength = -1;
            String cl = headers.get("content-length");
            if (cl != null) {
                try { contentLength = Integer.parseInt(cl.trim()); } catch (Exception ignored) { }
            }
            if (contentLength <= 0) return "";
            int toRead = Math.min(contentLength, 8192);
            byte[] buf = new byte[toRead];
            int read = 0;
            while (read < toRead) {
                int n = in.read(buf, read, toRead - read);
                if (n < 0) break;
                read += n;
            }
            return read <= 0 ? "" : new String(buf, 0, read, StandardCharsets.UTF_8);
        } catch (Throwable ignored) {
            return "";
        }
    }

    private void readWebSocketFrames(long connectionId) throws IOException {
        ByteArrayOutputStream fragBuf = new ByteArrayOutputStream();
        int fragOpcode = -1;

        while (running.get() && connId == connectionId) {
            int b0;
            try {
                b0 = inStream.read();
            } catch (SocketTimeoutException timeout) {
                // Keep socket alive unless server stops responding to pings
                continue;
            }
            if (b0 < 0) {
                boolean wasRunning = running.getAndSet(false);
                if (wasRunning && listener != null && connId == connectionId) {
                    if (setupComplete.get()) {
                        listener.onClosed(connectionId, 1006, "Connection closed by server without close frame.");
                    } else {
                        VoiceErrorCategory cat = VoiceErrorCategory.NETWORK_FAILURE;
                        listener.onError(connectionId, cat.id(),
                                "Connection closed before Live setup completed.", true);
                    }
                }
                return;
            }
            int b1 = readByteStrict(inStream);
            boolean fin = (b0 & 0x80) != 0;
            int opcode = b0 & 0x0F;
            boolean masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7F;
            if (len == 126) {
                int hi = readByteStrict(inStream);
                int lo = readByteStrict(inStream);
                len = ((hi & 0xFFL) << 8) | (lo & 0xFFL);
            } else if (len == 127) {
                byte[] ext = new byte[8];
                readFully(inStream, ext, 0, 8);
                len = 0L;
                for (int i = 0; i < 8; i++) len = (len << 8) | (ext[i] & 0xFFL);
            }
            if (len < 0 || len > 8 * 1024 * 1024L) {
                throw new IOException("WebSocket frame too large: " + len);
            }
            byte[] maskKey = null;
            if (masked) {
                maskKey = new byte[4];
                readFully(inStream, maskKey, 0, 4);
            }
            byte[] payload = new byte[(int) len];
            if (len > 0) {
                readFully(inStream, payload, 0, (int) len);
                if (masked && maskKey != null) {
                    for (int i = 0; i < payload.length; i++) {
                        payload[i] = (byte) (payload[i] ^ maskKey[i & 3]);
                    }
                }
            }

            if (opcode == 0x8) {
                int code = 1000;
                String reason = "";
                if (payload.length >= 2) {
                    code = ((payload[0] & 0xFF) << 8) | (payload[1] & 0xFF);
                    if (payload.length > 2) {
                        reason = new String(payload, 2, payload.length - 2, StandardCharsets.UTF_8);
                    }
                }
                boolean wasRunning = running.getAndSet(false);
                if (wasRunning && listener != null && connId == connectionId) {
                    boolean wasSetup = setupComplete.get();
                    if (code == 1000) {
                        if (!wasSetup) {
                            VoiceErrorCategory cat = VoiceErrorCategory.SESSION_INITIALIZATION_FAILED;
                            listener.onError(connectionId, cat.id(),
                                    "Live server closed the connection before setup completed.", true);
                        } else {
                            listener.onClosed(connectionId, code, reason);
                        }
                    } else {
                        VoiceErrorCategory cat = VoiceErrorCategory.classifyClose(code, reason, wasSetup);
                        String cleanReason = VoiceErrorCategory.cleanServerDetail(reason, 360);
                        String msg = cleanReason.isEmpty()
                                ? ("Live connection closed (" + code + ")")
                                : (cat.description() + " (" + code + "): " + cleanReason);
                        boolean retryable = cat.retryable()
                                && !cat.isPermanentConfigurationFailure()
                                && code != 1007
                                && !(code == 1008 && cleanReason.toLowerCase(Locale.ROOT).contains("inactive"));
                        listener.onError(connectionId, cat.id(), msg, retryable);
                    }
                }
                return;
            } else if (opcode == 0x9) {
                sendControlFrame(0xA, payload); // Pong
                continue;
            } else if (opcode == 0xA) {
                continue;
            }

            if (opcode == 0x1 || opcode == 0x2) {
                if (fin) {
                    dispatchServerJson(connectionId, new String(payload, StandardCharsets.UTF_8));
                } else {
                    fragOpcode = opcode;
                    fragBuf.reset();
                    fragBuf.write(payload);
                }
            } else if (opcode == 0x0 && fragOpcode != -1) {
                fragBuf.write(payload);
                if (fin) {
                    String msg = new String(fragBuf.toByteArray(), StandardCharsets.UTF_8);
                    fragBuf.reset();
                    fragOpcode = -1;
                    dispatchServerJson(connectionId, msg);
                }
            }
        }
    }

    private void dispatchServerJson(long connectionId, String rawJson) {
        if (!running.get() || connId != connectionId || listener == null) return;
        ServerEvent ev = parseServerMessage(rawJson);
        if (ev == null) return;

        if (ev.errorMessage != null && !ev.errorMessage.isEmpty()) {
            VoiceErrorCategory cat = VoiceErrorCategory.classifyErrorText(ev.errorMessage + " " + ev.errorStatus);
            if (cat == null) {
                cat = setupComplete.get() ? VoiceErrorCategory.WEBSOCKET_FAILURE
                        : VoiceErrorCategory.SESSION_INITIALIZATION_FAILED;
            }
            boolean retryable = cat.retryable() && !cat.isPermanentConfigurationFailure();
            listener.onError(connectionId, cat.id(), VoiceErrorCategory.cleanServerDetail(ev.errorMessage, 400), retryable);
            running.set(false);
            return;
        }

        if (ev.setupComplete && setupComplete.compareAndSet(false, true)) {
            sawOutputTranscriptionThisTurn = false;
            listener.onSetupComplete(connectionId);
        }
        if (ev.resumptionHandle != null && !ev.resumptionHandle.isEmpty()) {
            this.latestResumptionHandle = ev.resumptionHandle;
            listener.onSessionResumptionUpdate(connectionId, ev.resumptionHandle, ev.resumable);
        }
        if (ev.goAwayTimeLeft != null) {
            listener.onGoAway(connectionId, ev.goAwayTimeLeft);
        }
        if (ev.interrupted) {
            sawOutputTranscriptionThisTurn = false;
            listener.onServerInterrupted(connectionId);
        }
        if (ev.inputTranscript != null && !ev.inputTranscript.isEmpty()) {
            listener.onInputTranscript(connectionId, ev.inputTranscript);
        }
        if (ev.outputTranscript != null && !ev.outputTranscript.isEmpty()) {
            sawOutputTranscriptionThisTurn = true;
            listener.onOutputTranscript(connectionId, ev.outputTranscript);
        }
        if (ev.fallbackModelText != null && !ev.fallbackModelText.isEmpty() && !sawOutputTranscriptionThisTurn) {
            listener.onOutputTranscript(connectionId, ev.fallbackModelText);
        }
        if (ev.pcm24kLe != null && ev.pcm24kLe.length > 0) {
            listener.onOutputAudioPcm24k(connectionId, ev.pcm24kLe);
        }
        if (ev.toolCalls != null && ev.toolCalls.length() > 0) {
            listener.onToolCallRequested(connectionId, ev.toolCalls);
        }
        if (ev.turnComplete) {
            sawOutputTranscriptionThisTurn = false;
            listener.onTurnComplete(connectionId);
        }
    }

    private void sendTextFrameSafe(String text) {
        if (!running.get() || outStream == null || text == null) return;
        try {
            sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
        } catch (IOException ignored) { }
    }

    private void sendControlFrame(int opcode, byte[] payload) throws IOException {
        sendFrame(opcode, payload != null ? payload : new byte[0]);
    }

    /** Sends a masked RFC 6455 frame over {@link #outStream}. */
    private void sendFrame(int opcode, byte[] payload) throws IOException {
        byte[] mask = new byte[4];
        random.nextBytes(mask);
        byte[] frame = encodeClientFrame(opcode, payload, mask);
        synchronized (sendLock) {
            OutputStream os = outStream;
            if (os == null) throw new IOException("OutputStream closed");
            os.write(frame);
            os.flush();
        }
    }

    // --------------------------------------------------------- Pure Protocol Helpers (JVM Testable)

    /** Builds the official {@code BidiGenerateContentSetup} JSON handshake payload. */
    public static String buildSetupJson(SessionConfig cfg) {
        SessionConfig c = cfg != null ? cfg : new SessionConfig();
        String rawModel = LiveModelRegistry.normalizeModelId(c.modelId);
        if (rawModel.isEmpty()) rawModel = LiveModelRegistry.getDefaultModelId();
        String model = rawModel.startsWith("models/") ? rawModel : ("models/" + rawModel);

        try {
            JSONObject genCfg = new JSONObject();
            genCfg.put("responseModalities", new JSONArray().put("AUDIO"));
            if (c.voiceName != null && !c.voiceName.trim().isEmpty()) {
                genCfg.put("speechConfig", new JSONObject().put(
                        "voiceConfig", new JSONObject().put(
                                "prebuiltVoiceConfig",
                                new JSONObject().put("voiceName", c.voiceName.trim())
                        )
                ));
            }

            JSONObject setup = new JSONObject();
            setup.put("model", model);
            setup.put("generationConfig", genCfg);

            String sys = c.systemInstruction != null ? c.systemInstruction.trim() : "";
            if (!sys.isEmpty()) {
                setup.put("systemInstruction", new JSONObject().put(
                        "parts", new JSONArray().put(new JSONObject().put("text", sys))
                ));
            }

            if (c.functionDeclarations != null && c.functionDeclarations.length() > 0) {
                setup.put("tools", new JSONArray().put(
                        new JSONObject().put("functionDeclarations", c.functionDeclarations)
                ));
            }

            JSONObject aad = new JSONObject();
            aad.put("disabled", c.disableAutoVad);
            if (!c.disableAutoVad) {
                aad.put("startOfSpeechSensitivity", "START_SENSITIVITY_HIGH");
                aad.put("endOfSpeechSensitivity", "END_SENSITIVITY_LOW");
                aad.put("prefixPaddingMs", Math.max(20, c.vadPrefixPaddingMs));
                aad.put("silenceDurationMs", Math.max(400, c.vadSilenceDurationMs));
            }
            JSONObject rtCfg = new JSONObject();
            rtCfg.put("automaticActivityDetection", aad);
            rtCfg.put("activityHandling", "START_OF_ACTIVITY_INTERRUPTS");
            rtCfg.put("turnCoverage", "TURN_INCLUDES_ONLY_ACTIVITY");
            setup.put("realtimeInputConfig", rtCfg);

            setup.put("inputAudioTranscription", new JSONObject());
            setup.put("outputAudioTranscription", new JSONObject());

            JSONObject res = new JSONObject();
            if (c.resumptionHandle != null && !c.resumptionHandle.trim().isEmpty()) {
                res.put("handle", c.resumptionHandle.trim());
            }
            setup.put("sessionResumption", res);

            return new JSONObject().put("setup", setup).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** Builds the current {@code realtimeInput.audio} frame for 16 kHz mono PCM16. */
    public static String buildRealtimeAudioJson(String base64Pcm16k) {
        try {
            JSONObject audio = new JSONObject();
            audio.put("mimeType", "audio/pcm;rate=" + INPUT_SAMPLE_RATE_HZ);
            audio.put("data", base64Pcm16k != null ? base64Pcm16k : "");
            JSONObject ri = new JSONObject().put("audio", audio);
            return new JSONObject().put("realtimeInput", ri).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** Builds a {@code realtimeInput.text} frame for typed text in an active realtime stream. */
    public static String buildRealtimeTextJson(String text) {
        try {
            return new JSONObject().put("realtimeInput",
                    new JSONObject().put("text", text != null ? text : "")).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** Builds a {@code clientContent} typed user turn message. */
    public static String buildClientTextTurnJson(String text) {
        try {
            JSONObject turn = new JSONObject();
            turn.put("role", "user");
            turn.put("parts", new JSONArray().put(new JSONObject().put("text", text)));
            JSONObject cc = new JSONObject();
            cc.put("turns", new JSONArray().put(turn));
            cc.put("turnComplete", true);
            return new JSONObject().put("clientContent", cc).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    /** Parsed server event snapshot used by both runtime dispatch and pure JVM unit tests. */
    public static final class ServerEvent {
        public boolean setupComplete;
        public boolean interrupted;
        public boolean turnComplete;
        public String inputTranscript = "";
        public String outputTranscript = "";
        public String fallbackModelText = "";
        public byte[] pcm24kLe;
        public JSONArray toolCalls;
        public String resumptionHandle = "";
        public boolean resumable;
        public String goAwayTimeLeft;
        public String errorMessage = "";
        public String errorStatus = "";
    }

    /** Parses a JSON message received over the Gemini Live WebSocket. */
    public static ServerEvent parseServerMessage(String rawJson) {
        if (rawJson == null || rawJson.trim().isEmpty()) return null;
        try {
            JSONObject j = new JSONObject(rawJson);
            ServerEvent ev = new ServerEvent();
            ev.setupComplete = j.has("setupComplete");

            JSONObject err = j.optJSONObject("error");
            if (err != null) {
                ev.errorMessage = err.optString("message", "");
                ev.errorStatus = err.optString("status", "");
                if (ev.errorMessage.isEmpty()) ev.errorMessage = err.toString();
            }

            JSONObject resUp = j.optJSONObject("sessionResumptionUpdate");
            if (resUp != null) {
                ev.resumable = resUp.optBoolean("resumable", false);
                ev.resumptionHandle = resUp.optString("newHandle", "");
            }

            JSONObject goAway = j.optJSONObject("goAway");
            if (goAway != null) {
                ev.goAwayTimeLeft = goAway.optString("timeLeft", "");
            }

            JSONObject sc = j.optJSONObject("serverContent");
            if (sc != null) {
                ev.interrupted = sc.optBoolean("interrupted", false);
                ev.turnComplete = sc.optBoolean("turnComplete", false);
                JSONObject inTr = sc.optJSONObject("inputTranscription");
                if (inTr != null) ev.inputTranscript = inTr.optString("text", "");
                JSONObject outTr = sc.optJSONObject("outputTranscription");
                if (outTr != null) ev.outputTranscript = outTr.optString("text", "");

                JSONObject mt = sc.optJSONObject("modelTurn");
                JSONArray parts = mt != null ? mt.optJSONArray("parts") : null;
                if (parts != null) {
                    ByteArrayOutputStream pcmOut = null;
                    StringBuilder txtOut = null;
                    for (int i = 0; i < parts.length(); i++) {
                        JSONObject p = parts.optJSONObject(i);
                        if (p == null) continue;
                        if (!p.optBoolean("thought", false)) {
                            String txt = p.optString("text", "");
                            if (!txt.isEmpty()) {
                                if (txtOut == null) txtOut = new StringBuilder();
                                txtOut.append(txt);
                            }
                        }
                        JSONObject inline = p.optJSONObject("inlineData");
                        if (inline != null) {
                            String mime = inline.optString("mimeType", "").toLowerCase(Locale.ROOT);
                            String b64 = inline.optString("data", "");
                            if (mime.startsWith("audio/pcm") && !b64.isEmpty()) {
                                byte[] decoded = decodeBase64(b64);
                                if (decoded != null && decoded.length > 0) {
                                    if (pcmOut == null) pcmOut = new ByteArrayOutputStream(decoded.length);
                                    pcmOut.write(decoded);
                                }
                            }
                        }
                    }
                    if (pcmOut != null) ev.pcm24kLe = pcmOut.toByteArray();
                    if (txtOut != null) ev.fallbackModelText = txtOut.toString();
                }
            }

            JSONObject tc = j.optJSONObject("toolCall");
            if (tc != null) {
                ev.toolCalls = tc.optJSONArray("functionCalls");
            }
            return ev;
        } catch (Exception ignored) {
            return null;
        }
    }

    /** Encodes a masked RFC 6455 WebSocket frame cleanly (verifiable on JVM). */
    public static byte[] encodeClientFrame(int opcode, byte[] payload, byte[] mask4) {
        byte[] data = payload != null ? payload : new byte[0];
        byte[] m = (mask4 != null && mask4.length == 4) ? mask4 : new byte[]{1, 2, 3, 4};
        ByteArrayOutputStream out = new ByteArrayOutputStream(data.length + 14);
        out.write(0x80 | (opcode & 0x0F));
        int len = data.length;
        if (len < 126) {
            out.write(0x80 | len);
        } else if (len <= 65535) {
            out.write(0x80 | 126);
            out.write((len >> 8) & 0xFF);
            out.write(len & 0xFF);
        } else {
            out.write(0x80 | 127);
            long l = len;
            for (int shift = 56; shift >= 0; shift -= 8) {
                out.write((int) ((l >> shift) & 0xFF));
            }
        }
        out.write(m, 0, 4);
        for (int i = 0; i < data.length; i++) {
            out.write(data[i] ^ m[i & 3]);
        }
        return out.toByteArray();
    }

    public static String computeWebSocketAccept(String wsKey) throws Exception {
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        byte[] hash = sha1.digest((wsKey + WS_GUID).getBytes(StandardCharsets.US_ASCII));
        return encodeBase64(hash);
    }

    private static byte[] closePayload(int code, String reason) {
        byte[] r = (reason == null ? "" : reason).getBytes(StandardCharsets.UTF_8);
        if (r.length > 100) r = Arrays.copyOf(r, 100);
        byte[] p = new byte[2 + r.length];
        p[0] = (byte) ((code >> 8) & 0xFF);
        p[1] = (byte) (code & 0xFF);
        System.arraycopy(r, 0, p, 2, r.length);
        return p;
    }

    private static String encodeBase64(byte[] bytes) {
        try {
            return Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Throwable stubOnJvm) {
            return java.util.Base64.getEncoder().encodeToString(bytes);
        }
    }

    private static byte[] decodeBase64(String b64) {
        try {
            return Base64.decode(b64, Base64.DEFAULT);
        } catch (Throwable stubOnJvm) {
            return java.util.Base64.getDecoder().decode(b64);
        }
    }

    private static String readHttpLine(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        int prev = -1;
        while (true) {
            int c = in.read();
            if (c < 0) return buf.size() == 0 ? null : new String(buf.toByteArray(), StandardCharsets.US_ASCII);
            if (c == '\n') {
                byte[] b = buf.toByteArray();
                int len = (prev == '\r' && b.length > 0) ? b.length - 1 : b.length;
                return new String(b, 0, len, StandardCharsets.US_ASCII);
            }
            buf.write(c);
            prev = c;
        }
    }

    private static int readByteStrict(InputStream in) throws IOException {
        int v = in.read();
        if (v < 0) throw new EOFException("Unexpected EOF on WebSocket stream");
        return v;
    }

    private static void readFully(InputStream in, byte[] dst, int off, int len) throws IOException {
        int read = 0;
        while (read < len) {
            int n = in.read(dst, off + read, len - read);
            if (n < 0) throw new EOFException("Unexpected EOF reading WebSocket frame payload");
            read += n;
        }
    }
}
