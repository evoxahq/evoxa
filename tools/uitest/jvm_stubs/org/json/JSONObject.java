package org.json;

import java.util.*;

public class JSONObject {
    private final Map<String, Object> map = new LinkedHashMap<>();

    public JSONObject() { }

    public JSONObject(String raw) {
        if (raw == null) return;
        String s = raw.trim();
        if (s.startsWith("{") && s.endsWith("}")) s = s.substring(1, s.length() - 1).trim();
        if (s.isEmpty()) return;
        // Simple lightweight JSON object parser for JVM unit test harness
        int i = 0, n = s.length();
        while (i < n) {
            while (i < n && (Character.isWhitespace(s.charAt(i)) || s.charAt(i) == ',')) i++;
            if (i >= n || s.charAt(i) != '"') break;
            int kStart = ++i;
            while (i < n && s.charAt(i) != '"') { if (s.charAt(i) == '\\') i++; i++; }
            String key = s.substring(kStart, Math.min(i, n));
            i++;
            while (i < n && (Character.isWhitespace(s.charAt(i)) || s.charAt(i) == ':')) i++;
            if (i >= n) break;
            char ch = s.charAt(i);
            if (ch == '"') {
                int vStart = ++i;
                StringBuilder sb = new StringBuilder();
                while (i < n && s.charAt(i) != '"') {
                    if (s.charAt(i) == '\\' && i + 1 < n) { i++; sb.append(s.charAt(i)); }
                    else sb.append(s.charAt(i));
                    i++;
                }
                i++;
                map.put(key, sb.toString());
            } else {
                int vStart = i;
                while (i < n && s.charAt(i) != ',' && s.charAt(i) != '}') i++;
                String tok = s.substring(vStart, i).trim();
                if ("true".equals(tok)) map.put(key, Boolean.TRUE);
                else if ("false".equals(tok)) map.put(key, Boolean.FALSE);
                else if ("null".equals(tok)) map.put(key, null);
                else {
                    try { map.put(key, Integer.valueOf(tok)); }
                    catch (Exception e) { map.put(key, tok); }
                }
            }
        }
    }

    public boolean has(String k) { return map.containsKey(k); }
    public boolean isNull(String k) { return map.get(k) == null; }
    public Object get(String k) { return map.get(k); }
    public JSONObject put(String k, Object v) { map.put(k, v); return this; }
    public JSONObject put(String k, int v) { map.put(k, v); return this; }
    public JSONObject put(String k, long v) { map.put(k, v); return this; }
    public JSONObject put(String k, boolean v) { map.put(k, v); return this; }

    public String optString(String k) { return optString(k, ""); }
    public String optString(String k, String def) {
        Object v = map.get(k);
        return v == null ? def : String.valueOf(v);
    }

    public int optInt(String k, int def) {
        Object v = map.get(k);
        if (v instanceof Number) return ((Number) v).intValue();
        try { return v != null ? Integer.parseInt(String.valueOf(v)) : def; } catch (Exception e) { return def; }
    }
    public int optInt(String k) { return optInt(k, 0); }

    public long optLong(String k, long def) {
        Object v = map.get(k);
        if (v instanceof Number) return ((Number) v).longValue();
        try { return v != null ? Long.parseLong(String.valueOf(v)) : def; } catch (Exception e) { return def; }
    }

    public boolean optBoolean(String k) {
        return optBoolean(k, false);
    }

    public boolean optBoolean(String k, boolean def) {
        Object v = map.get(k);
        if (v instanceof Boolean) return (Boolean) v;
        if (v != null) return Boolean.parseBoolean(String.valueOf(v));
        return def;
    }

    public int getInt(String k) {
        return optInt(k, 0);
    }

    public JSONObject optJSONObject(String k) {
        Object v = map.get(k);
        return v instanceof JSONObject ? (JSONObject) v : null;
    }

    public JSONObject getJSONObject(String k) {
        JSONObject o = optJSONObject(k);
        return o != null ? o : new JSONObject();
    }

    public JSONArray optJSONArray(String k) {
        Object v = map.get(k);
        return v instanceof JSONArray ? (JSONArray) v : null;
    }

    public static String serialize(Object v) {
        if (v == null) return "null";
        if (v instanceof Number || v instanceof Boolean || v instanceof JSONObject || v instanceof JSONArray) return String.valueOf(v);
        return "\"" + String.valueOf(v).replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
    }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder("{");
        boolean first = true;
        for (Map.Entry<String, Object> e : map.entrySet()) {
            if (!first) sb.append(',');
            first = false;
            sb.append(serialize(e.getKey())).append(':').append(serialize(e.getValue()));
        }
        return sb.append('}').toString();
    }
}
