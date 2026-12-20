/*
 * EVOXA 10.1 — Unified Agent Brain Provider Contract & Execution Firewall
 * Cleanroom independent implementation (zero GPL code). Provides common contract,
 * normalized events, ARM64 runtime compatibility checks, and non-coding tool firewall.
 */
package ai.evoxa.app.brains;

import android.content.Context;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

import ai.evoxa.app.computeruse.EvoxaRedactor;

public interface EvoxaAgentBrainProvider {

    /** Strict non-coding firewall: coding/shell/filesystem tools are forbidden inside EVOXA assistant turns. */
    Set<String> FORBIDDEN_CODING_TOOLS = new HashSet<>(Arrays.asList(
            "bash", "sh", "shell", "exec", "run_command", "terminal",
            "write_file", "edit_file", "multiedit", "patch", "apply_patch",
            "delete_file", "read_file", "list_dir", "glob", "grep",
            "git", "git_commit", "git_push", "notebookedit"
    ));

    String id();

    String displayName();

    JSONObject capabilitiesJson();

    JSONObject inspectStatus(Context ctx, JSONObject config);

    JSONObject testConnection(Context ctx, JSONObject config);

    void executeTurnAsync(Context ctx, JSONObject request, JSONObject config, TurnCallback callback);

    void cancelTurn(String turnId);

    void disconnect(Context ctx);

    interface TurnCallback {
        void onState(String state, String statusText);
        void onDelta(String textChunk);
        void onSessionId(String providerSessionId);
        void onModelConfirmed(String confirmedModel);
        void onToolRequest(String toolName, JSONObject args);
        void onUsage(JSONObject usageJson);
        void onCompleted(String finalText);
        void onError(String message);
    }

    final class RuntimeSupport {

        private RuntimeSupport() { }

        public static boolean isForbiddenCodingTool(String toolName) {
            if (toolName == null) return false;
            String n = toolName.trim().toLowerCase(Locale.ROOT);
            return FORBIDDEN_CODING_TOOLS.contains(n);
        }

        public static String buildNonCodingSystemDirective(String baseSystem) {
            StringBuilder sb = new StringBuilder();
            sb.append("You are operating strictly as the intelligence brain inside EVOXA, a personal Android AI assistant (NOT a coding IDE or terminal).\n");
            sb.append("CRITICAL SECURITY & SEPARATION RULES:\n");
            sb.append("1. NEVER invoke or suggest coding-workspace tools (no shell commands, Bash, git, file editing, or local code execution).\n");
            sb.append("2. NEVER claim you clicked a screen button, performed a search, sent a message, or read a webpage unless you received a verified tool result from EVOXA.\n");
            sb.append("3. To interact with Android apps, web search, weather, news, memory, or reminders, emit ONLY EVOXA's structured tool call tag:\n");
            sb.append("   <tool name=\"TOOL_NAME\">{\"arg\":\"value\"}</tool>\n");
            sb.append("   Supported EVOXA tools include: web_research, web_search, weather_get, news_latest, open_app, cu_inspect, cu_find, cu_execute, whatsapp_send, remember, note, task, device_info.\n");
            sb.append("4. Keep replies clear, accurate, concise, and free of raw JSON logs or ANSI terminal markup.\n\n");
            if (baseSystem != null && !baseSystem.trim().isEmpty()) {
                sb.append(baseSystem.trim());
            }
            return sb.toString();
        }

        /**
         * Probes an ELF binary path cleanly inside EVOXA's allowed config without touching external apps' private data.
         * Detects ELF glibc dynamic interpreter vs Android Bionic compatibility accurately so EVOXA never fakes runnable status.
         */
        public static JSONObject probeCliBinary(String binaryPath) {
            JSONObject out = new JSONObject();
            try {
                String arch = Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0
                        ? Build.SUPPORTED_ABIS[0] : "aarch64";
                out.put("deviceAbi", arch);
                if (binaryPath == null || binaryPath.trim().isEmpty()) {
                    out.put("exists", false);
                    out.put("executable", false);
                    out.put("compatible", false);
                    out.put("reason", "No local binary path configured.");
                    return out;
                }
                File f = new File(binaryPath.trim());
                boolean exists = f.exists() && f.isFile();
                boolean exec = exists && f.canExecute();
                out.put("exists", exists);
                out.put("executable", exec);
                if (!exists) {
                    out.put("compatible", false);
                    out.put("reason", "Binary not found at path.");
                    return out;
                }
                if (!exec) {
                    out.put("compatible", false);
                    out.put("reason", "File is not executable (+x missing or blocked by Android W^X/SELinux).");
                    return out;
                }
                String interp = readElfInterpreter(f);
                out.put("elfInterpreter", interp);
                if (interp.contains("ld-linux-aarch64") || interp.contains("ld-linux-x86") || interp.contains("ld-musl")) {
                    out.put("compatible", false);
                    out.put("requiresContainer", true);
                    out.put("reason", "Standard Linux glibc/musl binary (" + interp + ") cannot execute directly under plain Android Bionic app sandbox; use Termux/PRoot bridge or remote HTTP/WS Server mode.");
                } else {
                    out.put("compatible", true);
                    out.put("requiresContainer", false);
                    out.put("reason", interp.isEmpty() ? "Script/Android binary executable" : ("Native linker: " + interp));
                }
            } catch (Throwable t) {
                try {
                    out.put("compatible", false);
                    out.put("reason", EvoxaRedactor.redact(String.valueOf(t.getMessage())));
                } catch (Exception ignored) { }
            }
            return out;
        }

        private static String readElfInterpreter(File f) {
            byte[] buf = new byte[4096];
            FileInputStream fis = null;
            try {
                fis = new FileInputStream(f);
                int n = fis.read(buf);
                if (n < 4 || buf[0] != 0x7f || buf[1] != 'E' || buf[2] != 'L' || buf[3] != 'F') {
                    return "";
                }
                String ascii = new String(buf, 0, n, "ISO-8859-1");
                String[] candidates = {
                        "/system/bin/linker64",
                        "/system/bin/linker",
                        "/lib/ld-linux-aarch64.so.1",
                        "/lib64/ld-linux-x86-64.so.2",
                        "/lib/ld-musl-aarch64.so.1"
                };
                for (int i = 0; i < candidates.length; i++) {
                    if (ascii.contains(candidates[i])) return candidates[i];
                }
                return "elf_binary";
            } catch (Exception ignored) {
                return "";
            } finally {
                if (fis != null) try { fis.close(); } catch (Exception ignored) { }
            }
        }

        public static JSONObject finalizeStatus(JSONObject st, JSONObject cliProbe) {
            if (st == null) return new JSONObject();
            try {
                boolean enabled = st.optBoolean("enabled", false);
                boolean avail = st.optBoolean("available", false);
                boolean runtimeOk = st.optBoolean("runtimeAvailable", false);
                boolean hasCred = st.optBoolean("hasCredential", false);
                String mode = st.optString("mode", "");
                String cliPath = st.optString("cliPath", "");
                String arm64Note = st.optString("arm64Note", "");

                String status;
                String compatNote = arm64Note;
                if ("local_cli".equals(mode) && cliProbe != null && !cliProbe.optBoolean("compatible", false)
                        && (enabled || !cliPath.isEmpty())) {
                    status = "incompatible";
                    avail = false;
                    runtimeOk = false;
                    String rsn = cliProbe.optString("reason", "");
                    if (!rsn.isEmpty()) compatNote = rsn;
                } else if (enabled && avail) {
                    status = "ready";
                } else if (!enabled) {
                    status = "not_configured";
                } else if (!runtimeOk) {
                    status = hasCred ? "incompatible" : "auth_required";
                } else {
                    status = "auth_required";
                }

                st.put("category", "agent_brain");
                st.put("status", status);
                st.put("ready", enabled && avail);
                st.put("hasSecret", hasCred);
                st.put("runtimeCompatible", runtimeOk);
                st.put("model", st.optString("selectedModel", st.optString("confirmedModel", "")));
                st.put("compatNote", compatNote);
                st.put("error", st.optString("lastError", ""));
                st.put("accountNote", st.optString("privacyNotice", ""));
            } catch (Exception ignored) { }
            return st;
        }

        public static JSONObject simpleError(String msg) {
            JSONObject o = new JSONObject();
            try {
                o.put("ok", false);
                o.put("error", EvoxaRedactor.redact(msg == null ? "Unknown error" : msg));
            } catch (Exception ignored) { }
            return o;
        }

        public static JSONArray arrayOf(String... items) {
            JSONArray a = new JSONArray();
            if (items != null) {
                for (int i = 0; i < items.length; i++) a.put(items[i]);
            }
            return a;
        }
    }
}
