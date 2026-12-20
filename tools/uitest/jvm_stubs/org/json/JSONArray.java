package org.json;

import java.util.*;

public class JSONArray {
    private final List<Object> list = new ArrayList<>();

    public JSONArray() { }

    public int length() { return list.size(); }

    public JSONArray put(Object value) {
        list.add(value);
        return this;
    }

    public Object opt(int idx) {
        return idx >= 0 && idx < list.size() ? list.get(idx) : null;
    }

    public Object get(int idx) {
        return opt(idx);
    }

    public JSONObject optJSONObject(int idx) {
        Object v = opt(idx);
        return v instanceof JSONObject ? (JSONObject) v : null;
    }

    public JSONObject getJSONObject(int idx) {
        JSONObject o = optJSONObject(idx);
        return o != null ? o : new JSONObject();
    }

    public String optString(int idx, String fallback) {
        Object v = opt(idx);
        return v == null ? fallback : String.valueOf(v);
    }

    @Override
    public String toString() {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < list.size(); i++) {
            if (i > 0) sb.append(',');
            sb.append(JSONObject.serialize(list.get(i)));
        }
        return sb.append(']').toString();
    }
}
