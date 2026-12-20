/*
 * EVOXA 10.1 — Cleanroom OpenAI Codex Brain Adapter
 * Supports:
 * 1) Official `codex app-server` JSON-RPC 2.0 over WebSocket (`ws://`/`wss://`)
 *    implementing `initialize`, `thread/start`, `thread/resume`, `turn/start`,
 *    streaming item/text deltas, and strict denial of shell/file approvals.
 * 2) Local ARM64-compatible `codex app-server --listen stdio://` JSONL subprocess (when runnable).
 * 3) Explicit OpenAI API Mode (`mode = "openai_api"`, clearly labeled separately from App Server).
 */
package ai.evoxa.app.brains;

import android.content.Context;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.SSLSocketFactory;

import ai.evoxa.app.computeruse.EvoxaRedactor;

public final class CodexBrainAdapter implements EvoxaAgentBrainProvider {

    public static final String ID = "codex";
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Map<String, Socket> activeSockets = new ConcurrentHashMap<>();
    private final Map<String, Process> activeProcs = new ConcurrentHashMap<>();
    private final Map<String, HttpURLConnection> activeConns = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();
    private volatile String lastError = "";
    private volatile long lastOkAt = 0L;
    private volatile String confirmedModel = "";

    @Override
    public String id() { return ID; }

    @Override
    public String displayName() { return "OpenAI Codex"; }

    @Override
    public JSONObject capabilitiesJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("streaming", true);
            o.put("sessions", true);
            o.put("modelSelection", true);
            o.put("toolCalls", true);
            o.put("vision", true);
            o.put("modes", RuntimeSupport.arrayOf("ws_app_server", "local_cli", "openai_api"));
        } catch (Exception ignored) { }
        return o;
    }

    @Override
    public JSONObject inspectStatus(Context ctx, JSONObject config) {
        JSONObject st = new JSONObject();
        try {
            String mode = config.optString("mode", "ws_app_server");
            String endpoint = config.optString("endpointUrl", "ws://127.0.0.1:4500").trim();
            String cliPath = config.optString("cliPath", "");
            boolean enabled = config.optBoolean("enabled", false);
            boolean hasCred = EvoxaCredentialVault.hasSecret(ctx, ID, "token");
            JSONObject probe = "local_cli".equals(mode) ? RuntimeSupport.probeCliBinary(cliPath) : null;

            boolean runtimeOk;
            if ("local_cli".equals(mode)) {
                runtimeOk = probe != null && probe.optBoolean("compatible", false);
            } else if ("ws_app_server".equals(mode)) {
                runtimeOk = !endpoint.isEmpty() && (endpoint.startsWith("ws://") || endpoint.startsWith("wss://"));
            } else {
                runtimeOk = hasCred;
            }

            st.put("id", ID);
            st.put("displayName", displayName());
            st.put("enabled", enabled);
            st.put("mode", mode);
            st.put("modeLabel", "ws_app_server".equals(mode) ? "Codex App Server (JSON-RPC)"
                    : ("local_cli".equals(mode) ? "Codex CLI (stdio App Server)" : "OpenAI API Mode"));
            st.put("endpointUrl", endpoint);
            st.put("cliPath", cliPath);
            st.put("hasCredential", hasCred);
            st.put("authenticated", hasCred || ("ws_app_server".equals(mode) && !endpoint.isEmpty()));
            st.put("runtimeAvailable", runtimeOk);
            st.put("available", enabled && runtimeOk);
            st.put("selectedModel", config.optString("model", "gpt-5.4"));
            st.put("confirmedModel", confirmedModel);
            st.put("lastError", lastError);
            st.put("lastOkAt", lastOkAt);
            if (probe != null) st.put("cliProbe", probe);
            st.put("arm64Note", "Upstream Codex CLI binary targets glibc/musl Linux and requires Termux/PRoot or `codex app-server --listen ws://...`. WebSocket App-Server and OpenAI API modes work natively on Android ARM64.");
            st.put("privacyNotice", "Conversations route only to your configured Codex App Server or OpenAI endpoint with shell/file execution sandboxed read-only.");
            RuntimeSupport.finalizeStatus(st, probe);
        } catch (Exception ignored) { }
        return st;
    }

    @Override
    public JSONObject testConnection(Context ctx, JSONObject config) {
        String mode = config.optString("mode", "ws_app_server");
        if ("local_cli".equals(mode)) {
            JSONObject probe = RuntimeSupport.probeCliBinary(config.optString("cliPath", ""));
            boolean ok = probe.optBoolean("compatible", false);
            if (!ok) lastError = probe.optString("reason", "Codex CLI incompatible/missing");
            else { lastError = ""; lastOkAt = System.currentTimeMillis(); }
            try { probe.put("ok", ok); } catch (Exception ignored) { }
            return probe;
        }
        if ("openai_api".equals(mode)) {
            String key = EvoxaCredentialVault.readSecret(ctx, ID, "token");
            if (key.isEmpty()) return RuntimeSupport.simpleError("Add an OpenAI API key in Codex Vault setup first.");
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL("https://api.openai.com/v1/models").openConnection();
                c.setRequestMethod("GET");
                c.setConnectTimeout(9000);
                c.setReadTimeout(9000);
                c.setRequestProperty("Authorization", "Bearer " + key);
                int code = c.getResponseCode();
                if (code >= 200 && code < 300) {
                    lastError = ""; lastOkAt = System.currentTimeMillis();
                    return new JSONObject().put("ok", true).put("mode", "openai_api").put("detail", "OpenAI credentials verified");
                }
                lastError = "HTTP " + code;
                return RuntimeSupport.simpleError(lastError);
            } catch (Throwable t) {
                lastError = EvoxaRedactor.redact(String.valueOf(t.getMessage()));
                return RuntimeSupport.simpleError(lastError);
            } finally {
                if (c != null) c.disconnect();
            }
        }
        // Test WebSocket App Server handshake + JSON-RPC initialize
        String wsUrl = config.optString("endpointUrl", "").trim();
        Socket sock = null;
        try {
            sock = connectWebSocket(wsUrl, EvoxaCredentialVault.readSecret(ctx, ID, "token"));
            sendWsText(sock.getOutputStream(), new JSONObject()
                    .put("id", 0)
                    .put("method", "initialize")
                    .put("params", new JSONObject().put("clientInfo",
                            new JSONObject().put("name", "evoxa_android").put("title", "EVOXA").put("version", "10.1")))
                    .toString());
            String reply = readWsText(new BufferedInputStream(sock.getInputStream()));
            lastError = ""; lastOkAt = System.currentTimeMillis();
            return new JSONObject().put("ok", true).put("detail", "Codex App-Server handshake OK").put("handshake", reply);
        } catch (Throwable t) {
            lastError = EvoxaRedactor.redact(t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            return RuntimeSupport.simpleError(lastError);
        } finally {
            if (sock != null) try { sock.close(); } catch (Exception ignored) { }
        }
    }

    @Override
    public void executeTurnAsync(final Context ctx, final JSONObject request, final JSONObject config,
                                 final TurnCallback cb) {
        final String turnId = request.optString("turnId", "cdx_" + System.currentTimeMillis());
        cancelled.put(turnId, false);
        executor.execute(new Runnable() {
            @Override public void run() {
                String mode = config.optString("mode", "ws_app_server");
                if ("openai_api".equals(mode)) runOpenAiApiTurn(ctx, turnId, request, config, cb);
                else if ("local_cli".equals(mode)) runStdioAppServerTurn(turnId, request, config, cb);
                else runWsAppServerTurn(ctx, turnId, request, config, cb);
            }
        });
    }

    private void runWsAppServerTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String wsUrl = config.optString("endpointUrl", "").trim();
        Socket sock = null;
        try {
            cb.onState("connecting", "Connecting to Codex App Server…");
            sock = connectWebSocket(wsUrl, EvoxaCredentialVault.readSecret(ctx, ID, "token"));
            activeSockets.put(turnId, sock);
            OutputStream os = sock.getOutputStream();
            BufferedInputStream bis = new BufferedInputStream(sock.getInputStream());

            sendWsText(os, new JSONObject()
                    .put("id", 1)
                    .put("method", "initialize")
                    .put("params", new JSONObject().put("clientInfo",
                            new JSONObject().put("name", "evoxa_android").put("title", "EVOXA").put("version", "10.1")))
                    .toString());

            String threadId = request.optString("providerSessionId", "").trim();
            JSONObject threadParams = new JSONObject();
            threadParams.put("approvalPolicy", "on-request");
            threadParams.put("sandbox", "read-only");
            if (!config.optString("model", "").isEmpty()) threadParams.put("model", config.optString("model"));
            if (threadId.isEmpty()) {
                sendWsText(os, new JSONObject().put("id", 2).put("method", "thread/start").put("params", threadParams).toString());
            } else {
                threadParams.put("threadId", threadId);
                sendWsText(os, new JSONObject().put("id", 2).put("method", "thread/resume").put("params", threadParams).toString());
            }

            String fullPrompt = RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""))
                    + "\n\nUser request:\n" + request.optString("prompt", "");
            boolean turnSent = false;
            StringBuilder full = new StringBuilder();

            while (!Boolean.TRUE.equals(cancelled.get(turnId))) {
                String frame = readWsText(bis);
                if (frame == null) break;
                JSONObject msg;
                try { msg = new JSONObject(frame); } catch (Exception e) { continue; }

                int rpcId = msg.optInt("id", -1);
                String method = msg.optString("method", "");
                JSONObject result = msg.optJSONObject("result");
                JSONObject params = msg.optJSONObject("params");

                if (rpcId == 2 && result != null) {
                    String tid = result.optString("threadId",
                            result.optJSONObject("thread") != null ? result.optJSONObject("thread").optString("id", "") : "");
                    if (!tid.isEmpty()) {
                        threadId = tid;
                        cb.onSessionId(threadId);
                    }
                    if (!turnSent && !threadId.isEmpty()) {
                        turnSent = true;
                        cb.onState("thinking", "Codex reasoning…");
                        JSONObject tParams = new JSONObject()
                                .put("threadId", threadId)
                                .put("input", new JSONArray().put(new JSONObject().put("type", "text").put("text", fullPrompt)));
                        sendWsText(os, new JSONObject().put("id", 3).put("method", "turn/start").put("params", tParams).toString());
                    }
                }

                // Server-initiated approval request -> ALWAYS deny coding/shell mutations cleanly!
                if (rpcId >= 0 && method.toLowerCase().contains("approval") && params != null) {
                    sendWsText(os, new JSONObject().put("id", rpcId)
                            .put("result", new JSONObject().put("decision", "decline"))
                            .toString());
                    continue;
                }

                if ("thread/started".equals(method) && params != null && !turnSent) {
                    JSONObject th = params.optJSONObject("thread");
                    if (th != null && !th.optString("id").isEmpty()) {
                        threadId = th.optString("id");
                        cb.onSessionId(threadId);
                        turnSent = true;
                        JSONObject tParams = new JSONObject()
                                .put("threadId", threadId)
                                .put("input", new JSONArray().put(new JSONObject().put("type", "text").put("text", fullPrompt)));
                        sendWsText(os, new JSONObject().put("id", 3).put("method", "turn/start").put("params", tParams).toString());
                    }
                }

                if ((method.contains("Delta") || method.contains("delta")) && params != null) {
                    String delta = params.optString("delta", params.optString("text", ""));
                    if (!delta.isEmpty()) {
                        cb.onState("generating", "Codex generating…");
                        full.append(delta);
                        cb.onDelta(delta);
                    }
                }

                if (method.contains("turn/completed") || "turn/completed".equals(method)) {
                    if (params != null && params.has("usage")) cb.onUsage(params.optJSONObject("usage"));
                    break;
                }

                if (msg.has("error")) {
                    JSONObject err = msg.optJSONObject("error");
                    lastError = err != null ? err.optString("message", "Codex error") : "Codex RPC error";
                    cb.onError(lastError);
                    return;
                }
            }
            lastOkAt = System.currentTimeMillis();
            lastError = "";
            cb.onState("completed", "Completed");
            cb.onCompleted(full.toString());
        } catch (Throwable t) {
            if (!Boolean.TRUE.equals(cancelled.get(turnId))) {
                lastError = EvoxaRedactor.redact(String.valueOf(t.getMessage()));
                cb.onError(lastError);
            }
        } finally {
            activeSockets.remove(turnId);
            if (sock != null) try { sock.close(); } catch (Exception ignored) { }
        }
    }

    private void runStdioAppServerTurn(String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String bin = config.optString("cliPath", "").trim();
        JSONObject probe = RuntimeSupport.probeCliBinary(bin);
        if (!probe.optBoolean("compatible", false)) {
            lastError = probe.optString("reason", "Codex CLI incompatible/missing");
            cb.onError(lastError);
            return;
        }
        Process p = null;
        try {
            cb.onState("connecting", "Starting Codex local app-server…");
            p = new ProcessBuilder(bin, "app-server", "--listen", "stdio://").start();
            activeProcs.put(turnId, p);
            BufferedWriter bw = new BufferedWriter(new OutputStreamWriter(p.getOutputStream(), StandardCharsets.UTF_8));
            BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8));

            bw.write(new JSONObject().put("id", 1).put("method", "initialize")
                    .put("params", new JSONObject().put("clientInfo",
                            new JSONObject().put("name", "evoxa").put("title", "EVOXA").put("version", "10.1"))).toString() + "\n");
            bw.write(new JSONObject().put("id", 2).put("method", "thread/start")
                    .put("params", new JSONObject().put("approvalPolicy", "on-request").put("sandbox", "read-only")).toString() + "\n");
            bw.flush();

            StringBuilder full = new StringBuilder();
            String line;
            boolean turnSent = false;
            String prompt = RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""))
                    + "\n\nUser request:\n" + request.optString("prompt", "");

            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                JSONObject msg;
                try { msg = new JSONObject(line); } catch (Exception e) { continue; }
                String method = msg.optString("method", "");
                JSONObject res = msg.optJSONObject("result");
                JSONObject params = msg.optJSONObject("params");
                if (msg.optInt("id", -1) == 2 && res != null && !turnSent) {
                    String tid = res.optString("threadId", "");
                    if (!tid.isEmpty()) {
                        cb.onSessionId(tid);
                        turnSent = true;
                        bw.write(new JSONObject().put("id", 3).put("method", "turn/start")
                                .put("params", new JSONObject().put("threadId", tid)
                                        .put("input", new JSONArray().put(new JSONObject().put("type", "text").put("text", prompt))))
                                .toString() + "\n");
                        bw.flush();
                    }
                }
                if (method.toLowerCase().contains("approval") && msg.has("id")) {
                    bw.write(new JSONObject().put("id", msg.getInt("id"))
                            .put("result", new JSONObject().put("decision", "decline")).toString() + "\n");
                    bw.flush();
                    continue;
                }
                if (method.toLowerCase().contains("delta") && params != null) {
                    String d = params.optString("delta", params.optString("text", ""));
                    if (!d.isEmpty()) { cb.onState("generating", "Codex streaming…"); full.append(d); cb.onDelta(d); }
                }
                if ("turn/completed".equals(method)) break;
            }
            lastOkAt = System.currentTimeMillis();
            lastError = "";
            cb.onState("completed", "Completed");
            cb.onCompleted(full.toString());
        } catch (Throwable t) {
            if (!Boolean.TRUE.equals(cancelled.get(turnId))) {
                lastError = EvoxaRedactor.redact(String.valueOf(t.getMessage()));
                cb.onError(lastError);
            }
        } finally {
            activeProcs.remove(turnId);
            if (p != null) try { p.destroy(); } catch (Exception ignored) { }
        }
    }

    private void runOpenAiApiTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String key = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        if (key.isEmpty()) { cb.onError("OpenAI API key missing in Codex Vault."); return; }
        String model = config.optString("model", "gpt-5.4");
        HttpURLConnection conn = null;
        try {
            cb.onState("connecting", "Connecting (OpenAI API Mode)…");
            conn = (HttpURLConnection) new URL("https://api.openai.com/v1/chat/completions").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("Authorization", "Bearer " + key);
            activeConns.put(turnId, conn);

            JSONArray msgs = new JSONArray();
            msgs.put(new JSONObject().put("role", "system").put("content",
                    RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""))));
            JSONArray hist = request.optJSONArray("history");
            if (hist != null) {
                for (int i = 0; i < hist.length(); i++) msgs.put(hist.get(i));
            } else {
                msgs.put(new JSONObject().put("role", "user").put("content", request.optString("prompt", "")));
            }
            JSONObject body = new JSONObject()
                    .put("model", model)
                    .put("stream", true)
                    .put("messages", msgs);
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                lastError = "OpenAI API HTTP " + code;
                cb.onError(lastError);
                return;
            }
            confirmedModel = model + " (OpenAI API Mode)";
            cb.onModelConfirmed(confirmedModel);
            cb.onState("generating", "Codex (OpenAI API Mode) generating…");
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                if (!line.startsWith("data:")) continue;
                String s = line.substring(5).trim();
                if (s.isEmpty() || "[DONE]".equals(s)) continue;
                try {
                    JSONObject obj = new JSONObject(s);
                    JSONArray ch = obj.optJSONArray("choices");
                    if (ch != null && ch.length() > 0) {
                        JSONObject delta = ch.getJSONObject(0).optJSONObject("delta");
                        String txt = delta != null ? delta.optString("content", "") : "";
                        if (!txt.isEmpty()) { full.append(txt); cb.onDelta(txt); }
                    }
                } catch (Exception ignored) { }
            }
            lastOkAt = System.currentTimeMillis();
            lastError = "";
            cb.onState("completed", "Completed");
            cb.onCompleted(full.toString());
        } catch (Throwable t) {
            if (!Boolean.TRUE.equals(cancelled.get(turnId))) {
                lastError = EvoxaRedactor.redact(String.valueOf(t.getMessage()));
                cb.onError(lastError);
            }
        } finally {
            activeConns.remove(turnId);
            if (conn != null) conn.disconnect();
        }
    }

    @Override
    public void cancelTurn(String turnId) {
        if (turnId == null) return;
        cancelled.put(turnId, true);
        Socket s = activeSockets.remove(turnId);
        if (s != null) try { s.close(); } catch (Exception ignored) { }
        HttpURLConnection conn = activeConns.remove(turnId);
        if (conn != null) try { conn.disconnect(); } catch (Exception ignored) { }
        Process p = activeProcs.remove(turnId);
        if (p != null) try { p.destroyForcibly(); } catch (Exception ignored) { }
    }

    @Override
    public void disconnect(Context ctx) {
        EvoxaCredentialVault.clearProvider(ctx, ID);
        lastError = "";
        confirmedModel = "";
    }

    // ---- Lightweight RFC 6455 Java 8 WebSocket helper (zero external libs needed) ----

    private static Socket connectWebSocket(String wsUrl, String bearerToken) throws Exception {
        URI uri = URI.create(wsUrl);
        String host = uri.getHost();
        boolean tls = "wss".equalsIgnoreCase(uri.getScheme());
        int port = uri.getPort() > 0 ? uri.getPort() : (tls ? 443 : 80);
        String path = (uri.getRawPath() == null || uri.getRawPath().isEmpty()) ? "/" : uri.getRawPath();
        if (uri.getRawQuery() != null && !uri.getRawQuery().isEmpty()) path += "?" + uri.getRawQuery();

        Socket s = tls ? SSLSocketFactory.getDefault().createSocket() : new Socket();
        s.connect(new InetSocketAddress(host, port), 10000);
        s.setSoTimeout(60000);

        byte[] nonce = new byte[16];
        new SecureRandom().nextBytes(nonce);
        String key = Base64.encodeToString(nonce, Base64.NO_WRAP);
        StringBuilder req = new StringBuilder();
        req.append("GET ").append(path).append(" HTTP/1.1\r\n");
        req.append("Host: ").append(host).append(':').append(port).append("\r\n");
        req.append("Upgrade: websocket\r\nConnection: Upgrade\r\n");
        req.append("Sec-WebSocket-Key: ").append(key).append("\r\n");
        req.append("Sec-WebSocket-Version: 13\r\n");
        if (bearerToken != null && !bearerToken.isEmpty()) {
            req.append("Authorization: Bearer ").append(bearerToken).append("\r\n");
        }
        req.append("\r\n");
        OutputStream os = s.getOutputStream();
        os.write(req.toString().getBytes(StandardCharsets.US_ASCII));
        os.flush();

        BufferedInputStream bis = new BufferedInputStream(s.getInputStream());
        String statusLine = readHttpLine(bis);
        if (!statusLine.contains("101")) throw new IOException("WebSocket upgrade failed: " + statusLine);
        while (!readHttpLine(bis).isEmpty()) { /* drain headers */ }
        return s;
    }

    private static String readHttpLine(InputStream is) throws IOException {
        StringBuilder sb = new StringBuilder();
        int c;
        while ((c = is.read()) != -1) {
            if (c == '\r') continue;
            if (c == '\n') break;
            sb.append((char) c);
        }
        return sb.toString();
    }

    private static synchronized void sendWsText(OutputStream os, String text) throws IOException {
        byte[] payload = text.getBytes(StandardCharsets.UTF_8);
        byte[] mask = new byte[4];
        new SecureRandom().nextBytes(mask);
        os.write(0x81); // FIN + text frame
        int len = payload.length;
        if (len <= 125) {
            os.write(0x80 | len);
        } else if (len <= 65535) {
            os.write(0x80 | 126);
            os.write((len >> 8) & 0xff);
            os.write(len & 0xff);
        } else {
            throw new IOException("Frame too large");
        }
        os.write(mask);
        byte[] masked = new byte[len];
        for (int i = 0; i < len; i++) masked[i] = (byte) (payload[i] ^ mask[i % 4]);
        os.write(masked);
        os.flush();
    }

    private static String readWsText(InputStream is) throws IOException {
        int b1 = is.read();
        if (b1 < 0) return null;
        int opcode = b1 & 0x0f;
        int b2 = is.read();
        if (b2 < 0) throw new EOFException();
        boolean masked = (b2 & 0x80) != 0;
        long len = b2 & 0x7f;
        if (len == 126) {
            len = ((is.read() & 0xff) << 8) | (is.read() & 0xff);
        } else if (len == 127) {
            long l = 0;
            for (int i = 0; i < 8; i++) l = (l << 8) | (is.read() & 0xff);
            len = l;
        }
        byte[] mask = new byte[4];
        if (masked) readFully(is, mask);
        byte[] buf = new byte[(int) Math.min(len, 1024 * 1024)];
        readFully(is, buf);
        if (masked) for (int i = 0; i < buf.length; i++) buf[i] ^= mask[i % 4];
        if (opcode == 0x8) return null;
        return new String(buf, StandardCharsets.UTF_8);
    }

    private static void readFully(InputStream is, byte[] dst) throws IOException {
        int off = 0;
        while (off < dst.length) {
            int n = is.read(dst, off, dst.length - off);
            if (n < 0) throw new EOFException();
            off += n;
        }
    }
}
