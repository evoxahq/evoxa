package ai.evoxa.app.capabilities;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Standardised outcome of every native capability, serialised to the same
 * JSON shape the existing JS tool layer already understands
 * ({@code ok} boolean, {@code error} string) plus an explicit
 * {@code status} so the brain can distinguish "done", "needs a permission"
 * and "failed" and say the right thing out loud.
 *
 * <p>Java equivalent of the spec's sealed {@code CapabilityResult}: this
 * project compiles with javac (no Kotlin/Gradle toolchain in build.sh), so
 * the three cases are a {@link Kind} enum with factory methods instead.</p>
 */
public final class CapabilityResult {

    public enum Kind { SUCCESS, PERMISSION_REQUIRED, FAILURE }

    private final Kind kind;
    private final String message;
    private final Map<String, Object> data;
    private final String permissionName;
    private final String settingsIntentAction;
    private final String userPrompt;

    private CapabilityResult(Kind kind, String message, Map<String, Object> data,
                             String permissionName, String settingsIntentAction, String userPrompt) {
        this.kind = kind;
        this.message = message == null ? "" : message;
        this.data = data == null ? new LinkedHashMap<String, Object>() : data;
        this.permissionName = permissionName == null ? "" : permissionName;
        this.settingsIntentAction = settingsIntentAction == null ? "" : settingsIntentAction;
        this.userPrompt = userPrompt == null ? "" : userPrompt;
    }

    public static CapabilityResult success(String message) {
        return new CapabilityResult(Kind.SUCCESS, message, null, "", "", "");
    }

    public static CapabilityResult success(String message, Map<String, Object> data) {
        return new CapabilityResult(Kind.SUCCESS, message, data, "", "", "");
    }

    public static CapabilityResult permissionRequired(String permissionName,
                                                      String settingsIntentAction,
                                                      String userPrompt) {
        return new CapabilityResult(Kind.PERMISSION_REQUIRED, userPrompt, null,
                permissionName, settingsIntentAction, userPrompt);
    }

    public static CapabilityResult failure(String reason) {
        return new CapabilityResult(Kind.FAILURE, reason, null, "", "", "");
    }

    public static CapabilityResult failure(String reason, Map<String, Object> data) {
        return new CapabilityResult(Kind.FAILURE, reason, data, "", "", "");
    }

    public Kind kind() { return kind; }
    public boolean isSuccess() { return kind == Kind.SUCCESS; }
    public String message() { return message; }
    public Map<String, Object> values() { return data; }

    public JSONObject toJSONObject() {
        JSONObject o = new JSONObject();
        put(o, "ok", kind == Kind.SUCCESS);
        put(o, "status", kind == Kind.SUCCESS ? "success"
                : kind == Kind.PERMISSION_REQUIRED ? "permission_required" : "failure");
        put(o, "message", message);
        if (kind == Kind.FAILURE) put(o, "error", message);
        if (kind == Kind.PERMISSION_REQUIRED) {
            put(o, "permission", permissionName);
            put(o, "settingsAction", settingsIntentAction);
            put(o, "userPrompt", userPrompt);
            put(o, "error", "permission_required:" + permissionName);
        }
        for (Map.Entry<String, Object> e : data.entrySet()) {
            put(o, e.getKey(), e.getValue());
        }
        if (!data.isEmpty()) {
            JSONObject d = new JSONObject();
            for (Map.Entry<String, Object> e : data.entrySet()) {
                put(d, e.getKey(), e.getValue());
            }
            put(o, "data", d);
        }
        return o;
    }

    public String toJson() {
        return toJSONObject().toString();
    }

    /** Small builder for result data maps, in declaration order. */
    public static Map<String, Object> data(Object... keyValues) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < keyValues.length; i += 2) {
            if (keyValues[i] != null) m.put(String.valueOf(keyValues[i]), keyValues[i + 1]);
        }
        return m;
    }

    public static void put(JSONObject o, String key, Object value) {
        if (o == null || key == null) return;
        try {
            o.put(key, toJsonValue(value));
        } catch (Exception ignored) { }
    }

    private static Object toJsonValue(Object value) {
        if (value == null || value instanceof String || value instanceof Number
                || value instanceof Boolean || value instanceof JSONObject
                || value instanceof JSONArray) {
            return value == null ? JSONObject.NULL : value;
        }
        if (value instanceof Map) {
            JSONObject o = new JSONObject();
            for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
                put(o, String.valueOf(e.getKey()), e.getValue());
            }
            return o;
        }
        if (value instanceof List) {
            JSONArray a = new JSONArray();
            for (Object item : (List<?>) value) {
                try { a.put(toJsonValue(item)); } catch (Exception ignored) { }
            }
            return a;
        }
        return String.valueOf(value);
    }
}
