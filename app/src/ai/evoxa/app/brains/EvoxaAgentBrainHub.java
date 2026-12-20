/*
 * EVOXA 10.1 — Unified Agent Brain Hub & Capability Bridge
 * Coordinates OpenCode, Antigravity, Codex, and Claude Code adapters alongside
 * Keystore credentials, thread-to-provider session continuity, and streaming delta queues.
 */
package ai.evoxa.app.brains;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

import ai.evoxa.app.capabilities.CapabilityResult;

public final class EvoxaAgentBrainHub {

    private static final String CONFIG_PREFS = "evoxa_agent_brain_cfg";

    private static final class TurnBuffer {
        final String turnId;
        final String providerId;
        final StringBuilder pendingDelta = new StringBuilder();
        final StringBuilder fullText = new StringBuilder();
        final List<JSONObject> pendingTools = new ArrayList<>();
        volatile String state = "connecting";
        volatile String statusText = "Connecting…";
        volatile String providerSessionId = "";
        volatile String confirmedModel = "";
        volatile String error = "";
        volatile JSONObject usage = null;
        volatile boolean done = false;

        TurnBuffer(String turnId, String providerId) {
            this.turnId = turnId;
            this.providerId = providerId;
        }
    }

    private static final EvoxaAgentBrainHub INSTANCE = new EvoxaAgentBrainHub();

    public static EvoxaAgentBrainHub get() {
        return INSTANCE;
    }

    private final Map<String, EvoxaAgentBrainProvider> providers = new LinkedHashMap<>();
    private final Map<String, TurnBuffer> activeTurns = new ConcurrentHashMap<>();
    private final AtomicLong turnSeq = new AtomicLong(1L);

    private EvoxaAgentBrainHub() {
        register(new OpenCodeBrainAdapter());
        register(new AntigravityBrainAdapter());
        register(new CodexBrainAdapter());
        register(new ClaudeCodeBrainAdapter());
    }

    private void register(EvoxaAgentBrainProvider p) {
        providers.put(p.id(), p);
    }

    public EvoxaAgentBrainProvider getProvider(String id) {
        return id == null ? null : providers.get(id);
    }

    public JSONObject loadConfig(Context ctx, String providerId) {
        JSONObject out = new JSONObject();
        try {
            if (ctx != null) {
                SharedPreferences sp = ctx.getSharedPreferences(CONFIG_PREFS, Context.MODE_PRIVATE);
                String raw = sp.getString("cfg_" + providerId, "");
                if (!raw.isEmpty()) return new JSONObject(raw);
            }
        } catch (Exception ignored) { }
        return out;
    }

    public void saveConfig(Context ctx, String providerId, JSONObject cfg) {
        if (ctx == null || providerId == null || cfg == null) return;
        try {
            JSONObject safe = new JSONObject(cfg.toString());
            // Secret token MUST NEVER be saved into plain config prefs — extract to Keystore Vault only
            if (safe.has("secret")) {
                String sec = safe.optString("secret", "");
                EvoxaCredentialVault.storeSecret(ctx, providerId, "token", sec);
                safe.remove("secret");
            }
            if (safe.has("token")) {
                String tok = safe.optString("token", "");
                EvoxaCredentialVault.storeSecret(ctx, providerId, "token", tok);
                safe.remove("token");
            }
            if (safe.has("apiKey")) {
                String k = safe.optString("apiKey", "");
                EvoxaCredentialVault.storeSecret(ctx, providerId, "token", k);
                safe.remove("apiKey");
            }
            ctx.getSharedPreferences(CONFIG_PREFS, Context.MODE_PRIVATE)
                    .edit().putString("cfg_" + providerId, safe.toString()).apply();
        } catch (Exception ignored) { }
    }

    public CapabilityResult dispatch(Context ctx, String tool, JSONObject args) {
        if (args == null) args = new JSONObject();
        try {
            if ("brain_list_status".equals(tool)) {
                JSONArray arr = new JSONArray();
                for (EvoxaAgentBrainProvider p : providers.values()) {
                    JSONObject cfg = loadConfig(ctx, p.id());
                    JSONObject st = p.inspectStatus(ctx, cfg);
                    st.put("capabilities", p.capabilitiesJson());
                    arr.put(st);
                }
                return CapabilityResult.success("Agent Brain Providers status retrieved.",
                        CapabilityResult.data("providers", arr));
            }
            String pid = args.optString("provider", args.optString("id", ""));
            EvoxaAgentBrainProvider provider = getProvider(pid);
            if (provider == null && !"brain_poll_turn".equals(tool) && !"brain_cancel_turn".equals(tool)) {
                return CapabilityResult.failure("Unknown agent brain provider: " + pid);
            }

            if ("brain_configure".equals(tool)) {
                JSONObject merged = loadConfig(ctx, pid);
                String[] fields = {"enabled", "mode", "endpointUrl", "cliPath", "model"};
                for (int i = 0; i < fields.length; i++) {
                    String f = fields[i];
                    if (args.has(f)) merged.put(f, args.get(f));
                }
                if (args.has("secret")) merged.put("secret", args.optString("secret", ""));
                if (args.has("token")) merged.put("token", args.optString("token", ""));
                if (args.has("apiKey")) merged.put("apiKey", args.optString("apiKey", ""));
                saveConfig(ctx, pid, merged);
                return CapabilityResult.success(provider.displayName() + " configuration saved securely.",
                        CapabilityResult.data("status", provider.inspectStatus(ctx, loadConfig(ctx, pid))));
            }

            if ("brain_disconnect".equals(tool)) {
                provider.disconnect(ctx);
                JSONObject cfg = loadConfig(ctx, pid);
                cfg.put("enabled", false);
                saveConfig(ctx, pid, cfg);
                return CapabilityResult.success(provider.displayName() + " disconnected and Keystore credentials wiped.",
                        CapabilityResult.data("status", provider.inspectStatus(ctx, cfg)));
            }

            if ("brain_test".equals(tool)) {
                JSONObject res = provider.testConnection(ctx, loadConfig(ctx, pid));
                boolean ok = res != null && res.optBoolean("ok", false);
                return ok
                        ? CapabilityResult.success(provider.displayName() + " connection verified.", CapabilityResult.data("test", res))
                        : CapabilityResult.failure(res != null ? res.optString("error", "Connection test failed") : "Test failed");
            }

            if ("brain_start_turn".equals(tool)) {
                String turnId = "bturn_" + turnSeq.getAndIncrement();
                final TurnBuffer buf = new TurnBuffer(turnId, pid);
                activeTurns.put(turnId, buf);
                JSONObject cfg = loadConfig(ctx, pid);
                JSONObject req = new JSONObject(args.toString());
                req.put("turnId", turnId);
                if (!req.has("providerSessionId") && req.has("sessionId")) {
                    req.put("providerSessionId", req.optString("sessionId", ""));
                }
                if (!req.has("history") && req.has("messages")) {
                    req.put("history", req.get("messages"));
                }
                provider.executeTurnAsync(ctx, req, cfg, new EvoxaAgentBrainProvider.TurnCallback() {
                    @Override public void onState(String st, String txt) {
                        buf.state = st; buf.statusText = txt;
                    }
                    @Override public void onDelta(String chunk) {
                        if (chunk == null) return;
                        synchronized (buf) {
                            buf.pendingDelta.append(chunk);
                            buf.fullText.append(chunk);
                        }
                    }
                    @Override public void onSessionId(String sid) { buf.providerSessionId = sid; }
                    @Override public void onModelConfirmed(String m) { buf.confirmedModel = m; }
                    @Override public void onToolRequest(String tn, JSONObject ta) {
                        if (tn == null || tn.trim().isEmpty()) return;
                        if (EvoxaAgentBrainProvider.RuntimeSupport.isForbiddenCodingTool(tn)) {
                            buf.error = "Blocked forbidden coding/shell tool request: " + tn;
                            return;
                        }
                        try {
                            JSONObject item = new JSONObject();
                            item.put("name", tn.trim());
                            item.put("args", ta != null ? ta : new JSONObject());
                            synchronized (buf) {
                                buf.pendingTools.add(item);
                            }
                            buf.state = "waiting_tool";
                            buf.statusText = "Waiting for EVOXA tool: " + tn.trim();
                        } catch (Exception ignored) { }
                    }
                    @Override public void onUsage(JSONObject u) { buf.usage = u; }
                    @Override public void onCompleted(String finalText) {
                        synchronized (buf) {
                            if (buf.fullText.length() == 0 && finalText != null) {
                                buf.pendingDelta.append(finalText);
                                buf.fullText.append(finalText);
                            }
                        }
                        buf.state = "completed";
                        buf.done = true;
                    }
                    @Override public void onError(String msg) {
                        buf.error = msg == null ? "Turn failed" : msg;
                        buf.state = "failed";
                        buf.done = true;
                    }
                });
                return CapabilityResult.success("Started agent brain turn.", CapabilityResult.data("turnId", turnId));
            }

            if ("brain_poll_turn".equals(tool)) {
                String turnId = args.optString("turnId", "");
                TurnBuffer buf = activeTurns.get(turnId);
                if (buf == null) return CapabilityResult.failure("Unknown turnId: " + turnId);
                String delta;
                String fullSnapshot;
                JSONArray toolArr = new JSONArray();
                synchronized (buf) {
                    delta = buf.pendingDelta.toString();
                    buf.pendingDelta.setLength(0);
                    fullSnapshot = buf.fullText.toString();
                    for (int i = 0; i < buf.pendingTools.size(); i++) {
                        toolArr.put(buf.pendingTools.get(i));
                    }
                    buf.pendingTools.clear();
                }
                JSONObject payload = new JSONObject();
                payload.put("turnId", turnId);
                payload.put("provider", buf.providerId);
                payload.put("state", buf.state);
                payload.put("statusText", buf.statusText);
                payload.put("delta", delta);
                payload.put("fullText", fullSnapshot);
                payload.put("providerSessionId", buf.providerSessionId);
                payload.put("confirmedModel", buf.confirmedModel);
                payload.put("toolRequests", toolArr);
                payload.put("error", buf.error);
                payload.put("done", buf.done);
                if (buf.usage != null) payload.put("usage", buf.usage);
                if (buf.done) activeTurns.remove(turnId);
                return CapabilityResult.success("Polled turn state.", CapabilityResult.data("turn", payload));
            }

            if ("brain_cancel_turn".equals(tool)) {
                String turnId = args.optString("turnId", "");
                TurnBuffer buf = activeTurns.get(turnId);
                if (buf != null) {
                    EvoxaAgentBrainProvider p = getProvider(buf.providerId);
                    if (p != null) p.cancelTurn(turnId);
                    buf.state = "cancelled";
                    buf.done = true;
                    activeTurns.remove(turnId);
                }
                return CapabilityResult.success("Cancelled turn.");
            }

            return CapabilityResult.failure("Unknown brain hub tool: " + tool);
        } catch (Throwable t) {
            return CapabilityResult.failure("Agent brain hub error: " + t.getMessage());
        }
    }
}
