/*
 * EVOXA 10.1 — Cleanroom OpenCode Brain Adapter
 * Supports official `opencode serve` HTTP REST + SSE protocol (`POST /session`,
 * `POST /session/{id}/message`, `GET /global/health`, `GET /event` SSE) and
 * local ARM64-compatible CLI invocation (`opencode run --format json`).
 */
package ai.evoxa.app.brains;

import android.content.Context;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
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

public final class OpenCodeBrainAdapter implements EvoxaAgentBrainProvider {

    public static final String ID = "opencode";
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Map<String, HttpURLConnection> activeConns = new ConcurrentHashMap<>();
    private final Map<String, Process> activeProcs = new ConcurrentHashMap<>();
    private final Map<String, Boolean> cancelled = new ConcurrentHashMap<>();
    private volatile String lastError = "";
    private volatile long lastOkAt = 0L;
    private volatile String confirmedModel = "";

    @Override
    public String id() { return ID; }

    @Override
    public String displayName() { return "OpenCode"; }

    @Override
    public JSONObject capabilitiesJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("streaming", true);
            o.put("sessions", true);
            o.put("modelSelection", true);
            o.put("toolCalls", true);
            o.put("vision", false);
            o.put("modes", RuntimeSupport.arrayOf("remote_server", "local_cli"));
        } catch (Exception ignored) { }
        return o;
    }

    @Override
    public JSONObject inspectStatus(Context ctx, JSONObject config) {
        JSONObject st = new JSONObject();
        try {
            String mode = config.optString("mode", "remote_server");
            String endpoint = cleanUrl(config.optString("endpointUrl", "http://127.0.0.1:4096"));
            String cliPath = config.optString("cliPath", "");
            boolean enabled = config.optBoolean("enabled", false);
            boolean hasAuth = EvoxaCredentialVault.hasSecret(ctx, ID, "token");
            JSONObject probe = "local_cli".equals(mode) ? RuntimeSupport.probeCliBinary(cliPath) : null;

            boolean runtimeOk = "remote_server".equals(mode)
                    ? !endpoint.isEmpty()
                    : (probe != null && probe.optBoolean("compatible", false));

            st.put("id", ID);
            st.put("displayName", displayName());
            st.put("enabled", enabled);
            st.put("mode", mode);
            st.put("endpointUrl", endpoint);
            st.put("cliPath", cliPath);
            st.put("hasCredential", hasAuth);
            st.put("authenticated", hasAuth || (!endpoint.isEmpty() && endpoint.contains("127.0.0.1")));
            st.put("runtimeAvailable", runtimeOk);
            st.put("available", enabled && runtimeOk);
            st.put("selectedModel", config.optString("model", ""));
            st.put("confirmedModel", confirmedModel);
            st.put("lastError", lastError);
            st.put("lastOkAt", lastOkAt);
            if (probe != null) st.put("cliProbe", probe);
            st.put("arm64Note", "Remote / Localhost HTTP (`opencode serve`) works natively on all Android ARM64 devices. Upstream `opencode` binary targets glibc Linux and requires Termux compatibility or `opencode serve` bridge.");
            st.put("privacyNotice", endpoint.contains("127.0.0.1") || endpoint.contains("localhost")
                    ? "Connects only to localhost `opencode serve` on this device."
                    : "Sends EVOXA chat turns to your configured OpenCode server (" + endpoint + ").");
            RuntimeSupport.finalizeStatus(st, probe);
        } catch (Exception ignored) { }
        return st;
    }

    @Override
    public JSONObject testConnection(Context ctx, JSONObject config) {
        String mode = config.optString("mode", "remote_server");
        if ("local_cli".equals(mode)) {
            JSONObject probe = RuntimeSupport.probeCliBinary(config.optString("cliPath", ""));
            boolean ok = probe.optBoolean("compatible", false);
            if (!ok) lastError = probe.optString("reason", "Incompatible runtime");
            else { lastError = ""; lastOkAt = System.currentTimeMillis(); }
            try { probe.put("ok", ok); } catch (Exception ignored) { }
            return probe;
        }
        String base = cleanUrl(config.optString("endpointUrl", ""));
        if (base.isEmpty()) return RuntimeSupport.simpleError("Set an OpenCode server URL (e.g. http://127.0.0.1:4096 or https://...)");
        String secret = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        HttpURLConnection conn = null;
        try {
            conn = openConn(base + "/global/health", "GET", secret, 8000);
            int code = conn.getResponseCode();
            String body = readAll(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
            if (code == 404) {
                conn.disconnect();
                conn = openConn(base + "/session", "GET", secret, 8000);
                code = conn.getResponseCode();
                body = readAll(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
            }
            if (code >= 200 && code < 300) {
                lastError = "";
                lastOkAt = System.currentTimeMillis();
                JSONObject res = new JSONObject();
                res.put("ok", true);
                res.put("status", code);
                res.put("endpoint", base);
                res.put("detail", "Connected cleanly to OpenCode server");
                if (body != null && body.startsWith("{")) res.put("health", new JSONObject(body));
                return res;
            }
            lastError = "HTTP " + code + ": " + EvoxaRedactor.redact(body);
            return RuntimeSupport.simpleError(lastError);
        } catch (Throwable t) {
            lastError = EvoxaRedactor.redact(t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
            return RuntimeSupport.simpleError(lastError);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @Override
    public void executeTurnAsync(final Context ctx, final JSONObject request, final JSONObject config,
                                 final TurnCallback cb) {
        final String turnId = request.optString("turnId", "oc_" + System.currentTimeMillis());
        cancelled.put(turnId, false);
        executor.execute(new Runnable() {
            @Override public void run() {
                String mode = config.optString("mode", "remote_server");
                if ("local_cli".equals(mode)) {
                    runLocalCliTurn(turnId, request, config, cb);
                } else {
                    runHttpServerTurn(ctx, turnId, request, config, cb);
                }
            }
        });
    }

    private void runHttpServerTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String base = cleanUrl(config.optString("endpointUrl", ""));
        if (base.isEmpty()) {
            cb.onError("OpenCode server URL is missing.");
            return;
        }
        String secret = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        String sessionId = request.optString("providerSessionId", "").trim();
        String prompt = request.optString("prompt", "");
        String sys = RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""));
        String model = config.optString("model", "").trim();

        HttpURLConnection conn = null;
        try {
            cb.onState("connecting", "Connecting to OpenCode server…");
            if (sessionId.isEmpty()) {
                JSONObject sessBody = new JSONObject();
                sessBody.put("title", "EVOXA Assistant Session");
                conn = openConn(base + "/session", "POST", secret, 12000);
                writeJson(conn, sessBody.toString());
                int code = conn.getResponseCode();
                String resp = readAll(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
                conn.disconnect();
                if (code < 200 || code >= 300) {
                    lastError = "Session create failed (" + code + "): " + EvoxaRedactor.redact(resp);
                    cb.onError(lastError);
                    return;
                }
                JSONObject sj = new JSONObject(resp);
                sessionId = sj.optString("id", sj.optString("sessionID", ""));
                if (sessionId.isEmpty()) {
                    lastError = "OpenCode server returned no session ID.";
                    cb.onError(lastError);
                    return;
                }
                cb.onSessionId(sessionId);
            }

            if (Boolean.TRUE.equals(cancelled.get(turnId))) {
                cb.onError("Cancelled");
                return;
            }

            cb.onState("thinking", "OpenCode reasoning…");
            JSONObject msgBody = new JSONObject();
            JSONArray parts = new JSONArray();
            parts.put(new JSONObject().put("type", "text").put("text", prompt));
            msgBody.put("parts", parts);
            msgBody.put("system", sys);
            // Disable coding workspace tools inside OpenCode session requests
            JSONObject toolsDisabled = new JSONObject();
            toolsDisabled.put("bash", false).put("edit", false).put("write", false)
                    .put("patch", false).put("read", false).put("glob", false).put("grep", false);
            msgBody.put("tools", toolsDisabled);
            if (!model.isEmpty() && model.contains("/")) {
                int sl = model.indexOf('/');
                JSONObject mo = new JSONObject();
                mo.put("providerID", model.substring(0, sl));
                mo.put("modelID", model.substring(sl + 1));
                msgBody.put("model", mo);
            }

            conn = openConn(base + "/session/" + sessionId + "/message", "POST", secret, 60000);
            activeConns.put(turnId, conn);
            writeJson(conn, msgBody.toString());

            int code = conn.getResponseCode();
            if (Boolean.TRUE.equals(cancelled.get(turnId))) return;
            if (code < 200 || code >= 300) {
                String err = readAll(conn.getErrorStream());
                lastError = "OpenCode error (" + code + "): " + EvoxaRedactor.redact(err);
                cb.onError(lastError);
                return;
            }

            String ct = String.valueOf(conn.getContentType()).toLowerCase();
            StringBuilder full = new StringBuilder();
            if (ct.contains("text/event-stream") || ct.contains("ndjson")) {
                cb.onState("generating", "OpenCode generating…");
                BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
                String line;
                while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                    String s = line.startsWith("data:") ? line.substring(5).trim() : line.trim();
                    if (s.isEmpty() || "[DONE]".equals(s)) continue;
                    try {
                        JSONObject ev = new JSONObject(s);
                        String delta = extractTextFromEvent(ev);
                        if (!delta.isEmpty()) {
                            full.append(delta);
                            cb.onDelta(delta);
                        }
                    } catch (Exception ignored) { }
                }
            } else {
                String raw = readAll(conn.getInputStream());
                String txt = extractTextFromMessageJson(raw, cb);
                if (!txt.isEmpty()) {
                    cb.onState("generating", "OpenCode responding…");
                    full.append(txt);
                    cb.onDelta(txt);
                }
            }
            lastOkAt = System.currentTimeMillis();
            lastError = "";
            cb.onState("completed", "Completed");
            cb.onCompleted(full.toString());
        } catch (Throwable t) {
            if (!Boolean.TRUE.equals(cancelled.get(turnId))) {
                lastError = EvoxaRedactor.redact(t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage());
                cb.onError(lastError);
            }
        } finally {
            activeConns.remove(turnId);
            if (conn != null) conn.disconnect();
        }
    }

    private void runLocalCliTurn(String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String bin = config.optString("cliPath", "").trim();
        JSONObject probe = RuntimeSupport.probeCliBinary(bin);
        if (!probe.optBoolean("compatible", false)) {
            lastError = probe.optString("reason", "Local OpenCode binary incompatible");
            cb.onError(lastError);
            return;
        }
        Process proc = null;
        try {
            cb.onState("connecting", "Starting OpenCode local session…");
            String sessId = request.optString("providerSessionId", "").trim();
            String sys = RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", ""));
            String combined = sys + "\n\nUser request:\n" + request.optString("prompt", "");
            java.util.List<String> cmd = new java.util.ArrayList<>();
            cmd.add(bin);
            cmd.add("run");
            cmd.add("--format");
            cmd.add("json");
            if (!sessId.isEmpty()) {
                cmd.add("--session");
                cmd.add(sessId);
            }
            String model = config.optString("model", "").trim();
            if (!model.isEmpty()) {
                cmd.add("--model");
                cmd.add(model);
            }
            cmd.add(combined);

            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.redirectErrorStream(false);
            proc = pb.start();
            activeProcs.put(turnId, proc);
            cb.onState("thinking", "OpenCode reasoning…");
            BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                try {
                    JSONObject ev = new JSONObject(line);
                    if (ev.has("sessionID") && !ev.optString("sessionID").isEmpty()) {
                        cb.onSessionId(ev.optString("sessionID"));
                    }
                    String txt = extractTextFromEvent(ev);
                    if (!txt.isEmpty()) {
                        cb.onState("generating", "OpenCode generating…");
                        full.append(txt);
                        cb.onDelta(txt);
                    }
                } catch (Exception ignored) { }
            }
            int exit = proc.waitFor();
            if (Boolean.TRUE.equals(cancelled.get(turnId))) return;
            if (exit != 0 && full.length() == 0) {
                lastError = "OpenCode process exited with code " + exit;
                cb.onError(lastError);
                return;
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
            if (proc != null) try { proc.destroy(); } catch (Exception ignored) { }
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

    private String extractTextFromMessageJson(String raw, TurnCallback cb) {
        try {
            JSONObject o = new JSONObject(raw);
            JSONObject info = o.optJSONObject("info");
            if (info != null && info.has("modelID")) {
                confirmedModel = info.optString("modelID", "");
                if (!confirmedModel.isEmpty()) cb.onModelConfirmed(confirmedModel);
            }
            JSONArray parts = o.optJSONArray("parts");
            StringBuilder sb = new StringBuilder();
            if (parts != null) {
                for (int i = 0; i < parts.length(); i++) {
                    JSONObject p = parts.optJSONObject(i);
                    if (p != null && "text".equals(p.optString("type"))) {
                        sb.append(p.optString("text", ""));
                    }
                }
            }
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private String extractTextFromEvent(JSONObject ev) {
        if (ev == null) return "";
        JSONObject part = ev.optJSONObject("part");
        if (part != null) {
            String type = part.optString("type", "");
            if ("tool".equals(type) && RuntimeSupport.isForbiddenCodingTool(part.optString("tool", ""))) {
                return "";
            }
            if ("text".equals(type)) return part.optString("text", "");
        }
        return ev.optString("delta", ev.optString("text", ""));
    }

    private static HttpURLConnection openConn(String url, String method, String secret, int readMs) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(10000);
        c.setReadTimeout(readMs);
        c.setRequestProperty("Accept", "application/json, text/event-stream");
        if (secret != null && !secret.isEmpty()) {
            if (secret.startsWith("Bearer ")) c.setRequestProperty("Authorization", secret);
            else if (secret.contains(":")) {
                c.setRequestProperty("Authorization", "Basic " + Base64.encodeToString(secret.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP));
            } else {
                c.setRequestProperty("Authorization", "Bearer " + secret);
            }
        }
        return c;
    }

    private static void writeJson(HttpURLConnection c, String body) throws Exception {
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json");
        OutputStream os = c.getOutputStream();
        os.write(body.getBytes(StandardCharsets.UTF_8));
        os.flush();
        os.close();
    }

    private static String readAll(InputStream is) {
        if (is == null) return "";
        try {
            BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
            return sb.toString().trim();
        } catch (Exception e) {
            return "";
        }
    }

    private static String cleanUrl(String u) {
        return u == null ? "" : u.trim().replaceAll("/+$", "");
    }
}
