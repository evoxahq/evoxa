package ai.evoxa.app;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;

/**
 * Shared local asset server and streaming HTTP runner used by both MainActivity
 * and the standalone Digital Assistant overlay (EvoxaAssistantHost).
 */
public final class EvoxaHttpHelper {

    public interface EventSink {
        void emit(String type, String rawJson);
    }

    private EvoxaHttpHelper() { }

    public static String q(String s) {
        return JSONObject.quote(s == null ? "" : s);
    }

    public static String mimeOf(String path) {
        String p = path == null ? "" : path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".vrm") || p.endsWith(".glb")) return "model/gltf-binary";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        return "text/plain";
    }

    public static WebResourceResponse serveLocalAsset(Context ctx, String host, WebResourceRequest request, String defaultPage) {
        Uri u = request != null ? request.getUrl() : null;
        if (u != null && host.equals(u.getHost())) {
            String path = u.getPath();
            if (path == null || path.equals("/") || path.isEmpty()) path = defaultPage;
            try {
                InputStream is = ctx.getAssets().open(path.substring(1));
                String mime = mimeOf(path);
                boolean text = mime.startsWith("text/") ||
                        mime.endsWith("javascript") || mime.endsWith("json") ||
                        mime.endsWith("xml");
                return new WebResourceResponse(mime, text ? "utf-8" : null, is);
            } catch (Exception e) {
                return new WebResourceResponse("text/plain", "utf-8",
                        new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
            }
        }
        return null;
    }

    public static void startHttp(
            final Map<String, HttpURLConnection> conns,
            final EventSink sink,
            final String id,
            final String url,
            final String method,
            final String headersJson,
            final String body
    ) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod(method == null || method.isEmpty() ? "GET" : method);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(180000);
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject h = new JSONObject(headersJson);
                    Iterator<String> keys = h.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        conn.setRequestProperty(k, h.optString(k));
                    }
                }
                if (body != null && !body.isEmpty() && !"GET".equalsIgnoreCase(method)) {
                    conn.setDoOutput(true);
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(bytes.length);
                    OutputStream os = conn.getOutputStream();
                    os.write(bytes);
                    os.flush();
                    os.close();
                }
                conns.put(id, conn);
                int code = conn.getResponseCode();
                String ct = conn.getContentType();
                boolean sse = ct != null && ct.toLowerCase(Locale.ROOT).contains("text/event-stream");
                InputStream is = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
                if (is == null) is = new ByteArrayInputStream(new byte[0]);

                if (sse) {
                    BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                    String line;
                    int n = 0;
                    while ((line = br.readLine()) != null) {
                        sink.emit("httpLine", "{\"id\":" + q(id) + ",\"line\":" + q(line) + ",\"n\":" + (n++) + "}");
                    }
                    br.close();
                    sink.emit("httpDone", "{\"id\":" + q(id) + ",\"status\":" + code + "}");
                } else {
                    StringBuilder sb = new StringBuilder();
                    BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                    char[] buf = new char[8192];
                    int r;
                    while ((r = br.read(buf)) > 0) {
                        if (sb.length() > 4 * 1024 * 1024) break;
                        sb.append(buf, 0, r);
                    }
                    String ra = conn.getHeaderField("Retry-After");
                    String sid = conn.getHeaderField("Mcp-Session-Id");
                    br.close();
                    sink.emit("httpBody", "{\"id\":" + q(id) + ",\"status\":" + code
                            + (ra != null ? ",\"retryAfter\":" + q(ra) : "")
                            + (sid != null ? ",\"mcpSessionId\":" + q(sid) : "")
                            + ",\"body\":" + q(sb.toString()) + "}");
                    sink.emit("httpDone", "{\"id\":" + q(id) + ",\"status\":" + code
                            + (ra != null ? ",\"retryAfter\":" + q(ra) : "")
                            + (sid != null ? ",\"mcpSessionId\":" + q(sid) : "")
                            + "}");
                }
            } catch (Exception e) {
                sink.emit("httpDone", "{\"id\":" + q(id) + ",\"error\":" + q(String.valueOf(e.getMessage())) + "}");
            } finally {
                conns.remove(id);
                if (conn != null) conn.disconnect();
            }
        }, "evoxa-http").start();
    }

    public static void abortHttp(Map<String, HttpURLConnection> conns, String id) {
        HttpURLConnection c = conns.remove(id);
        if (c != null) {
            try { c.disconnect(); } catch (Exception ignored) { }
        }
    }

    public static void abortAll(Map<String, HttpURLConnection> conns) {
        for (String id : conns.keySet()) {
            abortHttp(conns, id);
        }
    }
}
