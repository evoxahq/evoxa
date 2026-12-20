/*
 * EVOXA 10.0 — Computer Use Redaction Utility
 * Adapted with MIT attribution from Freefall (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Scrubs API keys, bearer tokens, URL query secrets, and password strings from logs,
 * diagnostics, and prompts before anything is persisted or displayed.
 */
public final class EvoxaRedactor {

    public static final String MASK = "[redacted]";
    private static final int MAX_SCAN = 32 * 1024;

    private static final Pattern AUTH_BEARER = Pattern.compile(
            "\\b(Bearer|Basic|Token|ApiKey)\\s+[A-Za-z0-9._~+/=\\-]{6,}", Pattern.CASE_INSENSITIVE);
    private static final Pattern QUERY_SECRET = Pattern.compile(
            "([?&;](?:key|api[_-]?key|apikey|access[_-]?token|token|secret|sig|signature|auth)=)[^&\\s\"'<>]+",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern KEY_PREFIX = Pattern.compile(
            "\\b(?:sk-(?:proj-|or-v1-|ant-)?[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gsk_[0-9A-Za-z]{16,}|xai-[0-9A-Za-z_-]{16,})\\b");
    private static final Pattern URL_CRED = Pattern.compile(
            "https?://[^\\s:@/]+:[^\\s@/]+@", Pattern.CASE_INSENSITIVE);

    private EvoxaRedactor() { }

    public static String redact(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String tail = "";
        String s = raw;
        if (s.length() > MAX_SCAN) {
            tail = "...[truncated]";
            s = s.substring(0, MAX_SCAN);
        }
        s = AUTH_BEARER.matcher(s).replaceAll("$1 " + MASK);
        s = QUERY_SECRET.matcher(s).replaceAll("$1" + MASK);
        s = KEY_PREFIX.matcher(s).replaceAll(MASK);
        Matcher urlM = URL_CRED.matcher(s);
        if (urlM.find()) {
            StringBuffer sb = new StringBuffer();
            urlM.reset();
            while (urlM.find()) {
                String match = urlM.group();
                int idx = match.indexOf("://");
                String prefix = idx >= 0 ? match.substring(0, idx + 3) : "";
                urlM.appendReplacement(sb, Matcher.quoteReplacement(prefix + MASK + "@"));
            }
            urlM.appendTail(sb);
            s = sb.toString();
        }
        return s + tail;
    }

    /** Removes invisible Unicode Cf formatting characters (e.g. zero-width joiners) so spoofing cannot trick checks. */
    public static String cleanPrintable(String input) {
        if (input == null) return "";
        StringBuilder sb = new StringBuilder(input.length());
        for (int i = 0; i < input.length(); i++) {
            char ch = input.charAt(i);
            int type = Character.getType(ch);
            if (type == Character.FORMAT) {
                continue;
            }
            if (Character.isISOControl(ch) || Character.isWhitespace(ch)) {
                sb.append(' ');
            } else {
                sb.append(ch);
            }
        }
        return sb.toString().replaceAll("\\s+", " ").trim();
    }
}
