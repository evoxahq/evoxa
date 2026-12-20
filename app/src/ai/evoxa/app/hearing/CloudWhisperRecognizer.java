package ai.evoxa.app.hearing;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.UUID;

/**
 * Optional privacy-gated Cloud Speech-to-Text provider adapter (Groq Whisper / OpenAI-compatible
 * /audio/transcriptions endpoints). Only invoked when recognition mode permits cloud use
 * and an explicit API key is provided; never stores audio to disk and zeroes buffers on exit.
 */
public final class CloudWhisperRecognizer {

    public static final class Result {
        public boolean ok;
        public String text = "";
        public String detectedLanguage = "";
        public float confidence = -1f; // -1 = unavailable
        public String provider = "whisper-cloud";
        public String error = "";
        public long latencyMs = 0L;
    }

    public static Result transcribeWav(
            byte[] wavBytes,
            String endpointUrl,
            String apiKey,
            String modelName,
            String languageHint,
            String vocabularyPrompt
    ) {
        Result out = new Result();
        long t0 = android.os.SystemClock.elapsedRealtime();
        if (wavBytes == null || wavBytes.length < 1600) {
            out.error = "Captured audio too short for transcription.";
            return out;
        }
        if (apiKey == null || apiKey.trim().isEmpty()) {
            out.error = "Cloud speech recognition key is not configured.";
            return out;
        }
        String urlStr = (endpointUrl == null || endpointUrl.trim().isEmpty())
                ? "https://api.groq.com/openai/v1/audio/transcriptions"
                : endpointUrl.trim();
        String mdl = (modelName == null || modelName.trim().isEmpty())
                ? "whisper-large-v3-turbo"
                : modelName.trim();

        HttpURLConnection conn = null;
        String boundary = "----EvoxaHearing" + UUID.randomUUID().toString().replace("-", "");
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(20000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Authorization", "Bearer " + apiKey.trim());
            conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=" + boundary);

            ByteArrayOutputStream bodyHead = new ByteArrayOutputStream();
            writeFormField(bodyHead, boundary, "model", mdl);
            writeFormField(bodyHead, boundary, "response_format", "verbose_json");
            if (languageHint != null && !languageHint.trim().isEmpty() && !"auto".equalsIgnoreCase(languageHint)) {
                String iso = languageHint.trim().split("[-_]")[0].toLowerCase();
                if (iso.length() == 2) writeFormField(bodyHead, boundary, "language", iso);
            }
            if (vocabularyPrompt != null && !vocabularyPrompt.trim().isEmpty()) {
                writeFormField(bodyHead, boundary, "prompt", vocabularyPrompt.trim());
            }

            String fileHeader = "--" + boundary + "\r\n"
                    + "Content-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\n"
                    + "Content-Type: audio/wav\r\n\r\n";
            byte[] fileHdrBytes = fileHeader.getBytes(StandardCharsets.UTF_8);
            byte[] endBytes = ("\r\n--" + boundary + "--\r\n").getBytes(StandardCharsets.UTF_8);

            byte[] headBytes = bodyHead.toByteArray();
            conn.setFixedLengthStreamingMode(headBytes.length + fileHdrBytes.length + wavBytes.length + endBytes.length);

            try (OutputStream os = conn.getOutputStream()) {
                os.write(headBytes);
                os.write(fileHdrBytes);
                os.write(wavBytes);
                os.write(endBytes);
                os.flush();
            }

            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
            }
            out.latencyMs = android.os.SystemClock.elapsedRealtime() - t0;
            String raw = sb.toString();
            if (code >= 400) {
                out.error = "Cloud STT failed (" + code + ")";
                try {
                    JSONObject err = new JSONObject(raw);
                    if (err.has("error")) {
                        Object eo = err.get("error");
                        out.error = eo instanceof JSONObject
                                ? ((JSONObject) eo).optString("message", out.error)
                                : String.valueOf(eo);
                    }
                } catch (Exception ignored) { }
                return out;
            }
            JSONObject j = new JSONObject(raw);
            out.text = j.optString("text", "").trim();
            out.detectedLanguage = j.optString("language", languageHint != null ? languageHint : "");
            if (j.has("segments")) {
                org.json.JSONArray segs = j.optJSONArray("segments");
                if (segs != null && segs.length() > 0) {
                    double avgProb = 0.0;
                    int cnt = 0;
                    for (int i = 0; i < segs.length(); i++) {
                        JSONObject s = segs.optJSONObject(i);
                        if (s != null && s.has("avg_logprob")) {
                            avgProb += Math.exp(s.optDouble("avg_logprob", -1.0));
                            cnt++;
                        }
                    }
                    if (cnt > 0) out.confidence = (float) Math.max(0.05, Math.min(0.99, avgProb / cnt));
                }
            }
            out.ok = !out.text.isEmpty();
            if (!out.ok) out.error = "Cloud speech service returned an empty transcript.";
            return out;
        } catch (Throwable t) {
            out.latencyMs = android.os.SystemClock.elapsedRealtime() - t0;
            out.error = String.valueOf(t.getMessage());
            return out;
        } finally {
            if (wavBytes != null) Arrays.fill(wavBytes, (byte) 0);
            try { if (conn != null) conn.disconnect(); } catch (Exception ignored) { }
        }
    }

    private static void writeFormField(ByteArrayOutputStream out, String boundary, String name, String val) throws Exception {
        String block = "--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"" + name + "\"\r\n\r\n"
                + val + "\r\n";
        out.write(block.getBytes(StandardCharsets.UTF_8));
    }
}
