/*
 * EVOXA 10.1 — Cleanroom Anthropic Claude Code Brain Adapter
 * Supports:
 * 1) Official Agent SDK / Remote Companion HTTP/SSE Gateway (`POST /v1/claude-agent/turn`)
 * 2) Official Local ARM64 CLI (`claude -p --output-format stream-json --verbose --include-partial-messages
 *    --tools "" --disallowedTools Bash,Edit,Write,MultiEdit,Read,Glob,Grep`) when compatible PRoot/glibc runtime exists
 * 3) Explicit Anthropic Messages Mode (`mode = "anthropic_api"` — cleanly labeled separately from Agent Runtime)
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

public final class ClaudeCodeBrainAdapter implements EvoxaAgentBrainProvider {

    public static final String ID = "claude_code";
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
    public String displayName() { return "Anthropic Claude Code"; }

    @Override
    public JSONObject capabilitiesJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("streaming", true);
            o.put("sessions", true);
            o.put("modelSelection", true);
            o.put("toolCalls", true);
            o.put("vision", true);
            o.put("modes", RuntimeSupport.arrayOf("api_bridge", "local_cli", "anthropic_api"));
        } catch (Exception ignored) { }
        return o;
    }

    @Override
    public JSONObject inspectStatus(Context ctx, JSONObject config) {
        JSONObject st = new JSONObject();
        try {
            String mode = config.optString("mode", "api_bridge");
            String cliPath = config.optString("cliPath", "");
            String endpoint = config.optString("endpointUrl", "").trim().replaceAll("/+$", "");
            boolean enabled = config.optBoolean("enabled", false);
            boolean hasCred = EvoxaCredentialVault.hasSecret(ctx, ID, "token");
            JSONObject probe = "local_cli".equals(mode) ? RuntimeSupport.probeCliBinary(cliPath) : null;

            boolean runtimeOk;
            if ("local_cli".equals(mode)) runtimeOk = probe != null && probe.optBoolean("compatible", false);
            else if ("api_bridge".equals(mode)) runtimeOk = !endpoint.isEmpty();
            else runtimeOk = hasCred;

            st.put("id", ID);
            st.put("displayName", displayName());
            st.put("enabled", enabled);
            st.put("mode", mode);
            st.put("modeLabel", "local_cli".equals(mode) ? "Claude Code CLI (stream-json)"
                    : ("api_bridge".equals(mode) ? "Claude Agent SDK Gateway" : "Anthropic Messages Mode"));
            st.put("endpointUrl", endpoint);
            st.put("cliPath", cliPath);
            st.put("hasCredential", hasCred);
            st.put("authenticated", hasCred || ("local_cli".equals(mode) && runtimeOk));
            st.put("runtimeAvailable", runtimeOk);
            st.put("available", enabled && runtimeOk);
            st.put("selectedModel", config.optString("model", "claude-sonnet-4-5"));
            st.put("confirmedModel", confirmedModel);
            st.put("lastError", lastError);
            st.put("lastOkAt", lastOkAt);
            if (probe != null) st.put("cliProbe", probe);
            st.put("arm64Note", "Upstream Claude Code bundles Bun targeting glibc linux-arm64 and requires PRoot/glibc-runner inside Termux to execute locally. Agent SDK Gateway and Anthropic Messages API modes run natively on Android ARM64 without container dependencies.");
            st.put("privacyNotice", "Coding tools (Bash/Edit/Write/Git/Glob/Grep) are explicitly disabled with --tools \"\"; data sends only to your configured gateway or Anthropic endpoint.");
            RuntimeSupport.finalizeStatus(st, probe);
        } catch (Exception ignored) { }
        return st;
    }

    @Override
    public JSONObject testConnection(Context ctx, JSONObject config) {
        String mode = config.optString("mode", "api_bridge");
        if ("local_cli".equals(mode)) {
            JSONObject probe = RuntimeSupport.probeCliBinary(config.optString("cliPath", ""));
            boolean ok = probe.optBoolean("compatible", false);
            if (!ok) lastError = probe.optString("reason", "Claude CLI incompatible/missing");
            else { lastError = ""; lastOkAt = System.currentTimeMillis(); }
            try { probe.put("ok", ok); } catch (Exception ignored) { }
            return probe;
        }
        if ("api_bridge".equals(mode)) {
            String base = config.optString("endpointUrl", "").trim().replaceAll("/+$", "");
            if (base.isEmpty()) return RuntimeSupport.simpleError("Set Claude Agent SDK Gateway URL first.");
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(base + "/health").openConnection();
                c.setRequestMethod("GET");
                c.setConnectTimeout(8000);
                c.setReadTimeout(8000);
                int code = c.getResponseCode();
                if (code >= 200 && code < 300) {
                    lastError = ""; lastOkAt = System.currentTimeMillis();
                    return new JSONObject().put("ok", true).put("detail", "Claude Agent SDK Gateway connected");
                }
                return RuntimeSupport.simpleError("HTTP " + code);
            } catch (Throwable t) {
                return RuntimeSupport.simpleError(t.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        }
        String key = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        if (key.isEmpty()) return RuntimeSupport.simpleError("Add an Anthropic API key in Claude Code Vault setup first.");
        String model = config.optString("model", "claude-sonnet-4-5");
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("https://api.anthropic.com/v1/messages").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("x-api-key", key);
            conn.setRequestProperty("anthropic-version", "2023-06-01");
            conn.setDoOutput(true);
            JSONObject body = new JSONObject()
                    .put("model", model)
                    .put("max_tokens", 32)
                    .put("messages", new JSONArray().put(new JSONObject().put("role", "user").put("content", "Reply EVOXA ONLINE")));
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                lastError = ""; lastOkAt = System.currentTimeMillis(); confirmedModel = model;
                return new JSONObject().put("ok", true).put("mode", "anthropic_api").put("model", model);
            }
            lastError = "Anthropic API HTTP " + code;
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
        final String turnId = request.optString("turnId", "cc_" + System.currentTimeMillis());
        cancelled.put(turnId, false);
        executor.execute(new Runnable() {
            @Override public void run() {
                String mode = config.optString("mode", "api_bridge");
                if ("local_cli".equals(mode)) runCliTurn(turnId, request, config, cb);
                else if ("anthropic_api".equals(mode)) runAnthropicApiTurn(ctx, turnId, request, config, cb);
                else runGatewayTurn(ctx, turnId, request, config, cb);
            }
        });
    }

    private void runCliTurn(String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String bin = config.optString("cliPath", "").trim();
        JSONObject probe = RuntimeSupport.probeCliBinary(bin);
        if (!probe.optBoolean("compatible", false)) {
            lastError = probe.optString("reason", "Claude Code runtime incompatible");
            cb.onError(lastError);
            return;
        }
        Process p = null;
        try {
            cb.onState("connecting", "Starting Claude Code session…");
            String sessId = request.optString("providerSessionId", "").trim();
            java.util.List<String> cmd = new java.util.ArrayList<>();
            cmd.add(bin);
            cmd.add("-p");
            cmd.add(request.optString("prompt", ""));
            cmd.add("--output-format");
            cmd.add("stream-json");
            cmd.add("--verbose");
            cmd.add("--include-partial-messages");
            cmd.add("--tools");
            cmd.add("");
            cmd.add("--disallowedTools");
            cmd.add("Bash,Edit,Write,MultiEdit,Read,Glob,Grep,NotebookEdit");
            cmd.add("--append-system-prompt");
            cmd.add(RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", "")));
            if (!sessId.isEmpty()) { cmd.add("--resume"); cmd.add(sessId); }
            String model = config.optString("model", "").trim();
            if (!model.isEmpty()) { cmd.add("--model"); cmd.add(model); }

            p = new ProcessBuilder(cmd).start();
            activeProcs.put(turnId, p);
            cb.onState("thinking", "Claude Code thinking…");
            BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                try {
                    JSONObject ev = new JSONObject(line);
                    if (ev.has("session_id")) cb.onSessionId(ev.optString("session_id"));
                    String type = ev.optString("type", "");
                    if ("system".equals(type) && ev.has("model")) {
                        confirmedModel = ev.optString("model");
                        cb.onModelConfirmed(confirmedModel);
                    } else if ("stream_event".equals(type)) {
                        JSONObject sub = ev.optJSONObject("event");
                        if (sub != null && "content_block_delta".equals(sub.optString("type"))) {
                            JSONObject d = sub.optJSONObject("delta");
                            String txt = d != null ? d.optString("text", "") : "";
                            if (!txt.isEmpty()) {
                                cb.onState("generating", "Claude Code streaming…");
                                full.append(txt);
                                cb.onDelta(txt);
                            }
                        }
                    } else if ("result".equals(type)) {
                        if (ev.has("usage")) cb.onUsage(ev.optJSONObject("usage"));
                        if (full.length() == 0 && !ev.optString("result", "").isEmpty()) {
                            String resTxt = ev.optString("result", "");
                            full.append(resTxt);
                            cb.onDelta(resTxt);
                        }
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

    private void runGatewayTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String url = config.optString("endpointUrl", "").trim().replaceAll("/+$", "");
        if (url.isEmpty()) { cb.onError("Claude Agent SDK Gateway URL missing."); return; }
        String tok = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        HttpURLConnection conn = null;
        try {
            cb.onState("connecting", "Connecting to Claude Agent Gateway…");
            conn = (HttpURLConnection) new URL(url + "/v1/claude-agent/turn").openConnection();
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
            body.put("model", config.optString("model", "claude-sonnet-4-5"));
            body.put("disableCodingTools", true);
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                lastError = "Gateway HTTP " + code;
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
                    if (ev.has("session_id")) cb.onSessionId(ev.optString("session_id"));
                    String txt = ev.optString("delta", ev.optString("text", ""));
                    if (!txt.isEmpty()) { cb.onState("generating", "Claude streaming…"); full.append(txt); cb.onDelta(txt); }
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

    private void runAnthropicApiTurn(Context ctx, String turnId, JSONObject request, JSONObject config, TurnCallback cb) {
        String key = EvoxaCredentialVault.readSecret(ctx, ID, "token");
        if (key.isEmpty()) { cb.onError("Anthropic API key not set in Vault."); return; }
        String model = config.optString("model", "claude-sonnet-4-5");
        HttpURLConnection conn = null;
        try {
            cb.onState("connecting", "Connecting (Anthropic Messages Mode)…");
            conn = (HttpURLConnection) new URL("https://api.anthropic.com/v1/messages").openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(60000);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("x-api-key", key);
            conn.setRequestProperty("anthropic-version", "2023-06-01");
            activeConns.put(turnId, conn);

            JSONArray msgs = new JSONArray();
            JSONArray hist = request.optJSONArray("history");
            if (hist != null) {
                for (int i = 0; i < hist.length(); i++) msgs.put(hist.get(i));
            } else {
                msgs.put(new JSONObject().put("role", "user").put("content", request.optString("prompt", "")));
            }
            JSONObject body = new JSONObject()
                    .put("model", model)
                    .put("max_tokens", 2048)
                    .put("stream", true)
                    .put("system", RuntimeSupport.buildNonCodingSystemDirective(request.optString("system", "")))
                    .put("messages", msgs);
            conn.setDoOutput(true);
            OutputStream os = conn.getOutputStream();
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            os.close();
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                lastError = "Anthropic API HTTP " + code;
                cb.onError(lastError);
                return;
            }
            confirmedModel = model + " (Anthropic Messages Mode)";
            cb.onModelConfirmed(confirmedModel);
            cb.onState("generating", "Claude (Anthropic API Mode) generating…");
            BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder full = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null && !Boolean.TRUE.equals(cancelled.get(turnId))) {
                if (!line.startsWith("data:")) continue;
                String s = line.substring(5).trim();
                if (s.isEmpty()) continue;
                try {
                    JSONObject obj = new JSONObject(s);
                    if ("content_block_delta".equals(obj.optString("type"))) {
                        JSONObject d = obj.optJSONObject("delta");
                        String txt = d != null ? d.optString("text", "") : "";
                        if (!txt.isEmpty()) { full.append(txt); cb.onDelta(txt); }
                    } else if ("message_delta".equals(obj.optString("type")) && obj.has("usage")) {
                        cb.onUsage(obj.optJSONObject("usage"));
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
