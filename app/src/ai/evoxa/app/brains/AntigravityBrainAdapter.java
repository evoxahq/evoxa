/*
 * EVOXA 10.1 — Cleanroom Google Antigravity (`agy`) Brain Adapter
 * Supports:
 * 1) Official `agy -p "..." --output-format stream-json` headless CLI (when ARM64 compatible runtime exists)
 * 2) Configured Companion HTTP/SSE Bridge (`POST /v1/agy/turn`)
 * 3) Explicit Gemini API Mode (`mode = "gemini_api"`, clearly labeled separately from CLI runtime)
 */
package ai.evoxa.app.brains;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import ai.evoxa.app.computeruse.EvoxaRedactor;

public final class AntigravityBrainAdapter implements EvoxaAgentBrainProvider {

    public static final String ID = "antigravity";
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Map<String, Process> activeProcs = new ConcurrentHashMap<>();
    private final Map<String, HttpURLConnection> activeConns = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();
    private volatile String lastError = "";
    private volatile long lastOkAt = 0L;
    private volatile String confirmedModel = "";

    @Override
    public String id() { return ID; }

    @Override
    public String displayName() { return "Google Antigravity"; }

    @Override
    public JSONObject capabilitiesJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("streaming", true);
            o.put("sessions", true);
            o.put("modelSelection", true);
            o.put("toolCalls", true);
            o.put("vision", true);
            o.put("modes", RuntimeSupport.arrayOf("api_bridge", "local_cli", "gemini_api"));
        } catch (Exception ignored) { }
        return o;
    }

    @Override
    public JSONObject inspectStatus(Context ctx, JSONObject config) {
        JSONObject st = new JSONObject();
        try {
            String mode = config.optString("mode", "gemini_api");
            String cliPath = config.optString("cliPath", "");
            String endpoint = config.optString("endpointUrl", "").trim().replaceAll("/+$", "");
            boolean enabled = config.optBoolean("enabled", false);
            boolean hasCred = EvoxaCredentialVault.hasSecret(ctx, ID, "token");
            JSONObject probe = "local_cli".equals(mode) ? RuntimeSupport.probeCliBinary(cliPath) : null;

            boolean runtimeOk;
            if ("local_cli".equals(mode)) {
                runtimeOk = probe != null && probe.optBoolean("compatible", false);
            } else if ("api_bridge".equals(mode)) {
                runtimeOk = !endpoint.isEmpty();
            } else {
                runtimeOk = hasCred;
            }

            st.put("id", ID);
            st.put("displayName", displayName());
            st.put("enabled", enabled);
            st.put("mode", mode);
            st.put("modeLabel", "local_cli".equals(mode) ? "Antigravity CLI (agy headless)"
                    : ("api_bridge".equals(mode) ? "Companion HTTP Bridge" : "Gemini API Mode"));
            st.put("endpointUrl", endpoint);
            st.put("cliPath", cliPath);
            st.put("hasCredential", hasCred);
            st.put("authenticated", hasCred || ("local_cli".equals(mode) && runtimeOk));
            st.put("runtimeAvailable", runtimeOk);
            st.put("available", enabled && runtimeOk);
            st.put("selectedModel", config.optString("model", "gemini-2.5-flash"));
            st.put("confirmedModel", confirmedModel);
            st.put("lastError", lastError);
            st.put("lastOkAt", lastOkAt);
            if (probe != null) st.put("cliProbe", probe);
            st.put("arm64Note", "Antigravity headless CLI (`agy -p --output-format stream-json`) requires a pre-installed Termux/ARM64 binary outside APK sandbox. Companion Bridge or explicitly labeled Gemini API Mode work natively on all Android ARM64 builds.");
            st.put("privacyNotice", "Requests go through your configured Antigravity runtime/bridge or Google Gemini API endpoint.");
            RuntimeSupport.finalizeStatus(st, probe);
        } catch (Exception ignored) { }
        return st;
    }

    @Override
    public JSONObject testConnection(Context ctx, JSONObject config) {
        String mode = config.optString("mode", "gemini_api");
        if ("local_cli".equals(mode)) {
            JSONObject probe = RuntimeSupport.probeCliBinary(config.optString("cliPath", ""));
            boolean ok = probe.optBoolean("compatible", false);
            if (!ok) lastError = probe.optString("reason", "agy runtime unavailable");
            else { lastError = ""; lastOkAt = System.currentTimeMillis(); }
            try { probe.put("ok", ok); } catch (Exception ignored) { }
            return probe;
        }
        if ("api_bridge".equals(mode)) {
            String url = config.optString("endpointUrl", "").trim().replaceAll("/+$", "");
            if (url.isEmpty()) return RuntimeSupport.simpleError("Set Companion Bridge URL.");
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url + "/health").openConnection();
                c.setRequestMethod("GET");
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                int code = c.getResponseCode();
                if (code >= 200 && code < 300) {
                    lastError = ""; lastOkAt = System.currentTimeMillis();
                    return new JSONObject().put("ok", true).put("detail", "Connected to Antigravity bridge");
                }
                return RuntimeSupport.simpleError("HTTP " + code);
            } catch (Throwable t) {
                return RuntimeSupport.simpleError(t.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }
        String key = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        if (key.isEmpty()) return RuntimeSupport.simpleError("Add a Gemini API key in Antigravity Vault setup first.");
        String model = config.optString("model", "gemini-2.5-flash");
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("x-goog-api-key", key);
            conn.setDoOutput(true);
            JSONObject body = new JSONObject().put("contents", new JSONArray().put(
                    new JSONObject().put("role", "user").put("parts", new JSONArray().put(new JSONObject().put("text", "Reply EVOXA ONLINE")))));
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                lastError = ""; lastOkAt = System.currentTimeMillis(); confirmedModel = model;
                return new JSONObject().put("ok", true).put("mode", "gemini_api").put("model", model);
            }
            lastError = "HTTP " + code;
            return RuntimeSupport.simpleError(lastError);
        } catch (Throwable t) {
            lastError = EvoxaRedactor.redact(String.valueOf(t.getMessage()));
            return RuntimeSupport.simpleError(lastError);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @Override
    public void executeTurnAsync(final Context ctx, final JSONObject request, final JSONObject config,
                                 final TurnCallback cb) {
        final String turnId = request.optString("turnId", "agy_" + System.currentTimeMillis());
        cancelled.put(turnId, false);
        executor.execute(new Runnable() {
            @Override public void run() {
                String mode = config.optString("mode", "gemini_api");
                if ("local_cli".equals(mode)) runCliTurn(turnId, request, config, cb);
                else if ("api_bridge".equals(mode)) runBridgeTurn(ctx, turnId, request, config, cb);
                else runGeminiApiTurn(ctx, turnId, request, config, cb);
            }
        });
    }

    private void runCliTurn(String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String bin = config.optString("cliPath", "").trim();
        JSONObject probe = RuntimeSupport.probeCliBinary(bin);
        if (!probe.optBoolean("compatible", false)) {
            lastError = probe.optString("reason", "agy runtime not compatible/found");
            cb.onError(lastError);
            return;
        }
        Process p = null;
        try {
            cb.onState("connecting", "Starting Antigravity CLI…");
            String prompt = RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""))
                    + "\n\nUser request:\n" + request.optString("prompt", "");
            java.util.List<String> cmd = new java.util.ArrayList<>();
            cmd.add(bin);
            cmd.add("-p");
            cmd.add(prompt);
            cmd.add("--output-format");
            cmd.add("stream-json");
            String m = config.optString("model", "").trim();
            if (!m.isEmpty()) { cmd.add("--model"); cmd.add(m); }

            p = new ProcessBuilder(cmd).start();
            activeProcs.put(turnId, p);
            cb.onState("thinking", "Antigravity reasoning…");
            BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                try {
                    JSONObject ev = new JSONObject(line);
                    if (ev.has("session_id")) cb.onSessionId(ev.optString("session_id"));
                    if (ev.has("model")) {
                        confirmedModel = ev.optString("model");
                        cb.onModelConfirmed(confirmedModel);
                    }
                    String t = ev.optString("delta", ev.optString("content", ev.optString("text", "")));
                    if (!t.isEmpty()) {
                        cb.onState("generating", "Antigravity streaming…");
                        full.append(t);
                        cb.onDelta(t);
                    }
                } catch (Exception ignored) { }
            }
            p.waitFor();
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

    private void runBridgeTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String url = config.optString("endpointUrl", "").trim().replaceAll("/+$", "");
        if (url.isEmpty()) { cb.onError("Antigravity Companion Bridge URL is empty."); return; }
        String tok = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        HttpURLConnection conn = null;
        try {
            cb.onState("connecting", "Connecting to Antigravity bridge…");
            conn = (HttpURLConnection) new URL(url + "/v1/agy/turn").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("Content-Type", "application/json");
            if (!tok.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + tok);
            activeConns.put(turnId, conn);
            JSONObject body = new JSONObject();
            body.put("prompt", request.optString("prompt", ""));
            body.put("system", RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", "")));
            body.put("sessionId", request.optString("providerSessionId", ""));
            body.put("model", config.optString("model", ""));
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                lastError = "Bridge HTTP " + code;
                cb.onError(lastError);
                return;
            }
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                String s = line.startsWith("data:") ? line.substring(5).trim() : line.trim();
                if (s.isEmpty() || "[DONE]".equals(s)) continue;
                try {
                    JSONObject ev = new JSONObject(s);
                    String txt = ev.optString("delta", ev.optString("text", ""));
                    if (!txt.isEmpty()) { cb.onState("generating", "Streaming…"); full.append(txt); cb.onDelta(txt); }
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

    private void runGeminiApiTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String key = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        if (key.isEmpty()) { cb.onError("Antigravity Gemini API key not set in Vault."); return; }
        String model = config.optString("model", "gemini-2.5-flash");
        HttpURLConnection conn = null;
        try {
            cb.onState("connecting", "Connecting (Gemini API Mode)…");
            conn = (HttpURLConnection) new URL("https://generativelanguage.googleapis.com/v1beta/models/" + model + ":streamGenerateContent?alt=sse").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("x-goog-api-key", key);
            activeConns.put(turnId, conn);
            JSONObject body = new JSONObject();
            String sys = RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""));
            body.put("systemInstruction", new JSONObject().put("parts", new JSONArray().put(new JSONObject().put("text", sys))));
            JSONArray hist = request.optJSONArray("history");
            JSONArray contents = new JSONArray();
            if (hist != null) {
                for (int i = 0; i < hist.length(); i++) {
                    JSONObject m = hist.optJSONObject(i);
                    if (m == null) continue;
                    String role = "assistant".equals(m.optString("role")) ? "model" : "user";
                    contents.put(new JSONObject().put("role", role).put("parts",
                            new JSONArray().put(new JSONObject().put("text", m.optString("content", "")))));
                }
            }
            if (contents.length() == 0) {
                contents.put(new JSONObject().put("role", "user").put("parts",
                        new JSONArray().put(new JSONObject().put("text", request.optString("prompt", "")))));
            }
            body.put("contents", contents);
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                lastError = "Gemini API HTTP " + code;
                cb.onError(lastError);
                return;
            }
            confirmedModel = model + " (Gemini API Mode)";
            cb.onModelConfirmed(confirmedModel);
            cb.onState("generating", "Antigravity (Gemini API Mode) generating…");
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                if (!line.startsWith("data:")) continue;
                String s = line.substring(5).trim();
                if (s.isEmpty() || "[DONE]".equals(s)) continue;
                try {
                    JSONObject obj = new JSONObject(s);
                    JSONArray cands = obj.optJSONArray("candidates");
                    if (cands != null && cands.length() > 0) {
                        JSONArray parts = cands.getJSONObject(0).getJSONObject("content").optJSONArray("parts");
                        if (parts != null) {
                            for (int p = 0; p < parts.length(); p++) {
                                String txt = parts.getJSONObject(p).optString("text", "");
                                if (!txt.isEmpty()) { full.append(txt); cb.onDelta(txt); }
                            }
                        }
                    }
                    if (obj.has("usageMetadata")) cb.onUsage(obj.optJSONObject("usageMetadata"));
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
}
