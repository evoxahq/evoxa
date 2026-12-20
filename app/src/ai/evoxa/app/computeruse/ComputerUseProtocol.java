/*
 * EVOXA 10.0 — Computer Use Typed Command Protocol
 * Adapted with MIT attribution from Freefall (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Strongly typed Computer Use command protocol and execution lifecycle tracking.
 * Distinguishes every stage cleanly: PLANNED -> ATTEMPTED -> API_ACCEPTED -> UI_CHANGED -> VERIFIED.
 */
public final class ComputerUseProtocol {

    public enum Status {
        PLANNED("Planned"),
        ATTEMPTED("Attempted"),
        API_ACCEPTED("API accepted"),
        UI_CHANGED("UI changed"),
        VERIFIED("Verified"),
        FAILED("Failed"),
        BLOCKED("Blocked"),
        WAITING_FOR_USER("Waiting for user"),
        CANCELLED("Cancelled");

        public final String label;
        Status(String label) { this.label = label; }
    }

    public enum RiskLevel {
        LOW("low"),
        MEDIUM("medium"),
        HIGH("high"),
        CRITICAL("critical");

        public final String id;
        RiskLevel(String id) { this.id = id; }
    }

    public static final Set<String> VALID_COMMANDS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "launch_app",
            "inspect_screen",
            "find_element",
            "click_element",
            "focus_element",
            "enter_text",
            "submit_search",
            "scroll",
            "swipe",
            "go_back",
            "go_home",
            "open_recents",
            "wait_for_state",
            "verify_state",
            "show_annotation",
            "clear_annotation",
            "ask_user",
            "request_confirmation",
            "stop",
            "complete_task"
    )));

    public static final Set<String> MUTATING_COMMANDS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "launch_app", "click_element", "focus_element", "enter_text",
            "submit_search", "scroll", "swipe", "go_back", "go_home", "open_recents"
    )));

    private static final Pattern LINE_NUM = Pattern.compile("^(?:[-*]|\\d+[.)])\\s+");
    private static final Pattern EL_REF = Pattern.compile("#(\\d+)");

    public static final class ActionCommand {
        public String actionId = "act_" + UUID.randomUUID().toString().substring(0, 8);
        public String sessionId = "";
        public String command = "";
        public JSONObject args = new JSONObject();
        public String targetApp = "";
        public String targetPackage = "";
        public RiskLevel risk = RiskLevel.LOW;
        public String preconditions = "";
        public String verificationCondition = "";
        public Status status = Status.PLANNED;
        public String detail = "";

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("actionId", actionId);
                o.put("sessionId", sessionId);
                o.put("command", command);
                o.put("args", args == null ? new JSONObject() : args);
                o.put("targetApp", targetApp);
                o.put("targetPackage", targetPackage);
                o.put("risk", risk.id);
                o.put("preconditions", preconditions);
                o.put("verificationCondition", verificationCondition);
                o.put("status", status.name());
                o.put("statusLabel", status.label);
                o.put("detail", detail);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private ComputerUseProtocol() { }

    public static ActionCommand fromJson(JSONObject raw, String sessionId, String defaultApp, String defaultPkg) {
        if (raw == null) return null;
        String cmdName = normalizeCommandName(raw.optString("command", raw.optString("type", "")));
        if (!VALID_COMMANDS.contains(cmdName)) return null;

        ActionCommand cmd = new ActionCommand();
        String aid = raw.optString("actionId", "").trim();
        if (!aid.isEmpty()) cmd.actionId = aid;
        cmd.sessionId = raw.optString("sessionId", sessionId == null ? "" : sessionId);
        cmd.command = cmdName;
        JSONObject argsObj = raw.optJSONObject("args");
        cmd.args = argsObj != null ? argsObj : copyFallbackArgs(raw);
        cmd.targetApp = raw.optString("targetApp", defaultApp == null ? "" : defaultApp);
        cmd.targetPackage = raw.optString("targetPackage", defaultPkg == null ? "" : defaultPkg);
        cmd.preconditions = raw.optString("preconditions", "");
        cmd.verificationCondition = raw.optString("verificationCondition", defaultVerification(cmd));
        cmd.risk = inferRisk(cmd);
        return cmd;
    }

    /**
     * Parses a Freefall-style single command line into a validated ActionCommand, e.g.:
     * click #12 | tap @"Search bar" | type #4 "Rahul" | press enter | launch_app "WhatsApp" | scroll down
     */
    public static ActionCommand parseLine(String line, String sessionId, String defaultApp, String defaultPkg) {
        if (line == null) return null;
        String s = line.trim();
        if (s.isEmpty()) return null;
        if (s.startsWith("`") && s.endsWith("`") && s.length() > 2) {
            s = s.substring(1, s.length() - 1).trim();
        }
        s = LINE_NUM.matcher(s).replaceFirst("").trim();
        if (s.isEmpty()) return null;

        // Allow raw JSON envelope lines from incremental LLM stream
        if (s.startsWith("{") && s.endsWith("}")) {
            try {
                return fromJson(new JSONObject(s), sessionId, defaultApp, defaultPkg);
            } catch (Exception ignored) {
                return null;
            }
        }

        String lower = s.toLowerCase(Locale.ROOT);
        ActionCommand cmd = new ActionCommand();
        cmd.sessionId = sessionId == null ? "" : sessionId;
        cmd.targetApp = defaultApp == null ? "" : defaultApp;
        cmd.targetPackage = defaultPkg == null ? "" : defaultPkg;

        try {
            if (lower.startsWith("open ") || lower.startsWith("launch ")) {
                cmd.command = "launch_app";
                cmd.args.put("app", unquote(s.substring(s.indexOf(' ') + 1)));
            } else if (lower.equals("inspect") || lower.equals("inspect_screen")) {
                cmd.command = "inspect_screen";
            } else if (lower.startsWith("find ")) {
                cmd.command = "find_element";
                cmd.args.put("target", unquoteSemantic(s.substring(5)));
            } else if (lower.startsWith("click ") || lower.startsWith("tap ") || lower.startsWith("press #")) {
                cmd.command = "click_element";
                parseElementOrPoint(s.substring(s.indexOf(' ') + 1), cmd.args);
            } else if (lower.startsWith("focus ")) {
                cmd.command = "focus_element";
                parseElementOrPoint(s.substring(6), cmd.args);
            } else if (lower.startsWith("type ") || lower.startsWith("enter ")) {
                String rest = s.substring(s.indexOf(' ') + 1).trim();
                Matcher refM = EL_REF.matcher(rest);
                if (refM.find() && refM.start() == 0) {
                    cmd.command = "enter_text";
                    cmd.args.put("elementId", Integer.parseInt(refM.group(1)));
                    cmd.args.put("text", unquote(rest.substring(refM.end()).trim()));
                } else {
                    cmd.command = "enter_text";
                    cmd.args.put("text", unquote(rest));
                }
            } else if (lower.startsWith("submit") || lower.equals("press enter") || lower.equals("press search")) {
                cmd.command = "submit_search";
            } else if (lower.startsWith("scroll ")) {
                cmd.command = "scroll";
                String dir = s.substring(7).trim().toLowerCase(Locale.ROOT);
                cmd.args.put("direction", dir.contains("up") ? "up" : "down");
            } else if (lower.equals("back") || lower.equals("go_back")) {
                cmd.command = "go_back";
            } else if (lower.equals("home") || lower.equals("go_home")) {
                cmd.command = "go_home";
            } else if (lower.equals("recents") || lower.equals("open_recents")) {
                cmd.command = "open_recents";
            } else if (lower.startsWith("wait ")) {
                cmd.command = "wait_for_state";
                String val = s.substring(5).trim().replaceAll("[^0-9]", "");
                cmd.args.put("timeoutMs", val.isEmpty() ? 1000 : Math.min(8000, Integer.parseInt(val)));
            } else if (lower.startsWith("done ") || lower.startsWith("complete ")) {
                cmd.command = "complete_task";
                cmd.args.put("summary", unquote(s.substring(s.indexOf(' ') + 1)));
            } else if (lower.equals("stop") || lower.equals("clear")) {
                cmd.command = lower.equals("clear") ? "clear_annotation" : "stop";
            } else if (lower.startsWith("circle ") || lower.startsWith("box ") || lower.startsWith("highlight ")
                    || lower.startsWith("label ") || lower.startsWith("arrow ") || lower.startsWith("step ")) {
                cmd.command = "show_annotation";
                int sp = s.indexOf(' ');
                cmd.args.put("shape", s.substring(0, sp).toLowerCase(Locale.ROOT));
                cmd.args.put("spec", s.substring(sp + 1).trim());
            } else {
                return null;
            }
        } catch (Exception e) {
            return null;
        }
        cmd.verificationCondition = defaultVerification(cmd);
        cmd.risk = inferRisk(cmd);
        return cmd;
    }

    public static JSONObject copyFallbackArgs(JSONObject raw) {
        JSONObject out = new JSONObject();
        String[] keys = {
                "app", "package", "query", "target", "elementId", "text", "direction",
                "x", "y", "x1", "y1", "x2", "y2", "normalized", "timeoutMs", "condition",
                "shape", "label", "color", "durationMs", "question", "options",
                "recipient", "message", "summary", "screenRect", "submit"
        };
        for (String k : keys) {
            if (raw.has(k) && !raw.isNull(k)) {
                try { out.put(k, raw.get(k)); } catch (Exception ignored) { }
            }
        }
        return out;
    }

    public static String normalizeCommandName(String name) {
        if (name == null) return "";
        String n = name.trim().toLowerCase(Locale.ROOT).replace('-', '_');
        if (n.equals("open") || n.equals("open_app")) return "launch_app";
        if (n.equals("tap") || n.equals("click") || n.equals("press")) return "click_element";
        if (n.equals("focus")) return "focus_element";
        if (n.equals("type") || n.equals("type_text")) return "enter_text";
        if (n.equals("search_submit") || n.equals("ime_search")) return "submit_search";
        if (n.equals("back") || n.equals("nav_back")) return "go_back";
        if (n.equals("home") || n.equals("nav_home")) return "go_home";
        if (n.equals("recents") || n.equals("nav_recents")) return "open_recents";
        if (n.equals("wait")) return "wait_for_state";
        if (n.equals("verify")) return "verify_state";
        if (n.equals("annotate") || n.equals("draw")) return "show_annotation";
        if (n.equals("done") || n.equals("complete")) return "complete_task";
        return n;
    }

    public static int normToPx(int normVal, int screenSpanPx) {
        int clamped = Math.max(0, Math.min(1000, normVal));
        return Math.round((clamped / 1000.0f) * Math.max(1, screenSpanPx));
    }

    public static int pxToNorm(int px, int screenSpanPx) {
        if (screenSpanPx <= 0) return 0;
        return Math.max(0, Math.min(1000, Math.round((px * 1000.0f) / screenSpanPx)));
    }

    private static RiskLevel inferRisk(ActionCommand cmd) {
        String c = cmd.command;
        if ("inspect_screen".equals(c) || "find_element".equals(c) || "wait_for_state".equals(c)
                || "verify_state".equals(c) || "show_annotation".equals(c) || "clear_annotation".equals(c)
                || "ask_user".equals(c) || "stop".equals(c) || "complete_task".equals(c)) {
            return RiskLevel.LOW;
        }
        if ("request_confirmation".equals(c)) return RiskLevel.HIGH;
        if ("click_element".equals(c) || "enter_text".equals(c)) return RiskLevel.MEDIUM;
        return RiskLevel.LOW;
    }

    private static String defaultVerification(ActionCommand cmd) {
        String c = cmd.command;
        if ("launch_app".equals(c)) return "foreground_package_matches";
        if ("click_element".equals(c)) return "ui_tree_or_screen_changed";
        if ("focus_element".equals(c)) return "element_focused";
        if ("enter_text".equals(c)) return "field_text_matches";
        if ("submit_search".equals(c)) return "results_or_screen_changed";
        if ("scroll".equals(c) || "swipe".equals(c)) return "scroll_position_or_hash_changed";
        return "action_accepted";
    }

    private static void parseElementOrPoint(String raw, JSONObject args) throws Exception {
        String t = raw == null ? "" : raw.trim();
        Matcher refM = EL_REF.matcher(t);
        if (refM.find()) {
            args.put("elementId", Integer.parseInt(refM.group(1)));
            return;
        }
        if (t.startsWith("@")) {
            args.put("target", unquoteSemantic(t));
            return;
        }
        String[] parts = t.replace(',', ' ').trim().split("\\s+");
        if (parts.length >= 2 && parts[0].matches("-?\\d+") && parts[1].matches("-?\\d+")) {
            args.put("x", Integer.parseInt(parts[0]));
            args.put("y", Integer.parseInt(parts[1]));
            args.put("normalized", Integer.parseInt(parts[0]) <= 1000 && Integer.parseInt(parts[1]) <= 1000);
            return;
        }
        args.put("target", unquote(t));
    }

    private static String unquoteSemantic(String raw) {
        String t = raw == null ? "" : raw.trim();
        if (t.startsWith("@")) t = t.substring(1).trim();
        return unquote(t);
    }

    private static String unquote(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        if (t.length() >= 2) {
            char f = t.charAt(0), l = t.charAt(t.length() - 1);
            if ((f == '"' && l == '"') || (f == '\'' && l == '\'')
                    || (f == '\u201c' && l == '\u201d')) {
                return t.substring(1, t.length() - 1);
            }
        }
        return t;
    }

    public static JSONArray schemaSummary() {
        JSONArray arr = new JSONArray();
        for (String name : VALID_COMMANDS) arr.put(name);
        return arr;
    }
}
