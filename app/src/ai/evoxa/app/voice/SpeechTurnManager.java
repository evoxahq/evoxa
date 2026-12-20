package ai.evoxa.app.voice;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Adaptive turn-completion engine and separated multi-stage transcript state store.
 *
 * <p>Prevents mid-sentence cutoffs, duplicated boundary words across pause continuations,
 * lost final words when platform recognizers endpoint early, and stale callbacks from old
 * sessions/turns mutating a newer conversation turn.</p>
 */
public final class SpeechTurnManager {

    /** Speaking-style patience preset matching Settings. */
    public enum PatiencePreset {
        FAST, NORMAL, PATIENT
    }

    /** Snapshot of evaluated end-of-turn readiness. */
    public static final class TurnCompletionResult {
        public final boolean shouldCommit;
        public final long holdMs;
        public final String reason;
        public final String transcript;

        public TurnCompletionResult(boolean shouldCommit, long holdMs, String reason, String transcript) {
            this.shouldCommit = shouldCommit;
            this.holdMs = holdMs;
            this.reason = reason;
            this.transcript = transcript;
        }
    }

    private static final Pattern TRAILING_CONTINUATION_RE = Pattern.compile(
            "(?:^|\\s)(and|or|but|so|because|if|then|than|that|which|who|when|while|about|with|for|to|from|in|on|at|the|a|an|"
                    + "aur|lekin|par|kyunki|agar|toh|ya|phir|ki|ke|ka|ko|se|mein|me|pe|par|"
                    + "matlab|jaise|jisme|jiske|wait|uh|uhh|um|umm|well|actually|basically)\\s*$",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );

    private static final Pattern TERMINAL_PUNCT_RE = Pattern.compile("[.?!।?!]$");
    private static final Pattern DIRECT_COMMAND_RE = Pattern.compile(
            "^(?:stop|cancel|ruko|bas|chup|open\\s+\\S+|call\\s+\\S+|what\\s+time\\s+is\\s+it|time\\s+kya\\s+hua|"
                    + "battery\\s+kitni|flashlight\\s+(?:on|off)|torch\\s+(?:on|off)|volume\\s+(?:up|down|mute|unmute)|"
                    + "go\\s+home|go\\s+back|screenshot)\\b.*$",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );

    private long activeSessionId = 0L;
    private long activeTurnId = 0L;
    private String languageTag = "en-IN";
    private PatiencePreset preset = PatiencePreset.NORMAL;

    // Strictly separated transcript states required by architecture spec:
    private String currentPartial = "";
    private String previousPartial = "";
    private String finalizedTranscript = "";
    private String correctedTranscript = "";
    private String submittedUserTurn = "";

    private long turnStartedAtMs = 0L;
    private long firstSpeechAtMs = 0L;
    private long lastPartialAtMs = 0L;
    private long finalizeStartedAtMs = 0L;
    private int finalResultSegments = 0;

    /** Starts tracking a fresh turn within an authoritative session. */
    public synchronized void beginTurn(long sessionId, long turnId, String langTag, PatiencePreset preset, long nowMs) {
        this.activeSessionId = sessionId;
        this.activeTurnId = turnId;
        this.languageTag = (langTag != null && !langTag.trim().isEmpty()) ? langTag.trim() : "en-IN";
        this.preset = preset != null ? preset : PatiencePreset.NORMAL;
        this.currentPartial = "";
        this.previousPartial = "";
        this.finalizedTranscript = "";
        this.correctedTranscript = "";
        this.submittedUserTurn = "";
        this.turnStartedAtMs = nowMs > 0 ? nowMs : System.currentTimeMillis();
        this.firstSpeechAtMs = 0L;
        this.lastPartialAtMs = 0L;
        this.finalizeStartedAtMs = 0L;
        this.finalResultSegments = 0;
    }

    /** Rejects callbacks belonging to any closed or superseded session/turn. */
    public synchronized boolean isCurrent(long sessionId, long turnId) {
        return activeSessionId > 0L && activeSessionId == sessionId && activeTurnId == turnId;
    }

    /** Updates live partial transcript safely with boundary word deduplication. */
    public synchronized String onPartial(long sessionId, long turnId, String partialText, long nowMs) {
        if (!isCurrent(sessionId, turnId)) return currentDisplayTranscript();
        String incoming = clean(partialText);
        if (incoming.isEmpty()) return currentDisplayTranscript();

        long ts = nowMs > 0 ? nowMs : System.currentTimeMillis();
        if (firstSpeechAtMs == 0L) firstSpeechAtMs = ts;
        lastPartialAtMs = ts;
        previousPartial = currentPartial;

        // Protect longer partial within the same segment unless recognizer replaced cleanly.
        currentPartial = pickRicherPartial(currentPartial, incoming);
        return currentDisplayTranscript();
    }

    /**
     * Reconciles a recognizer final segment against {@link #currentPartial} and appends it
     * to {@link #finalizedTranscript} without repeating boundary words.
     */
    public synchronized String onFinalSegment(long sessionId, long turnId, String finalText, String normalizedOverride, long nowMs) {
        if (!isCurrent(sessionId, turnId)) return finalizedTranscript;
        long ts = nowMs > 0 ? nowMs : System.currentTimeMillis();
        if (firstSpeechAtMs == 0L) firstSpeechAtMs = ts;

        String rawFinal = clean(finalText);
        String bestPartial = pickRicherPartial(currentPartial, previousPartial);
        String reconciled = reconcileFinalAgainstPartial(rawFinal, bestPartial);

        if (!reconciled.isEmpty()) {
            finalizedTranscript = mergeWithoutDuplication(finalizedTranscript, reconciled);
            finalResultSegments++;
        }
        String norm = clean(normalizedOverride);
        if (!norm.isEmpty()) {
            correctedTranscript = mergeWithoutDuplication(correctedTranscript, norm);
        } else {
            correctedTranscript = finalizedTranscript;
        }
        previousPartial = currentPartial;
        currentPartial = "";
        return finalizedTranscript;
    }

    /** Updates post-normalization corrected text after JS/phonetic correction runs. */
    public synchronized void setCorrectedTranscript(long sessionId, long turnId, String corrected) {
        if (!isCurrent(sessionId, turnId)) return;
        String c = clean(corrected);
        if (!c.isEmpty()) {
            this.correctedTranscript = c;
        }
    }

    /**
     * Decides whether the user turn is genuinely complete or should hold briefly for
     * natural pauses, slow cadence, open syntactic clauses, or active trailing speech.
     */
    public synchronized TurnCompletionResult evaluateEndOfTurn(
            long sessionId,
            long turnId,
            boolean vadStillSpeaking,
            double snrDb,
            long silenceDurationMs,
            long nowMs
    ) {
        if (!isCurrent(sessionId, turnId)) {
            return new TurnCompletionResult(false, 0L, "stale_turn", "");
        }
        long ts = nowMs > 0 ? nowMs : System.currentTimeMillis();
        String candidate = clean(!correctedTranscript.isEmpty()
                ? correctedTranscript
                : (!finalizedTranscript.isEmpty() ? finalizedTranscript : currentDisplayTranscript()));

        if (candidate.isEmpty()) {
            return new TurnCompletionResult(false, 0L, "empty_transcript", "");
        }

        if (vadStillSpeaking) {
            return new TurnCompletionResult(false, 950L, "vad_speech_active", candidate);
        }

        String[] words = splitWords(candidate);
        int wc = words.length;
        long speechSpanMs = firstSpeechAtMs > 0 && lastPartialAtMs >= firstSpeechAtMs
                ? Math.max(500L, lastPartialAtMs - firstSpeechAtMs)
                : Math.max(500L, ts - turnStartedAtMs);
        double wordsPerSec = wc > 0 ? (wc * 1000.0) / speechSpanMs : 2.0;

        boolean hasPunct = TERMINAL_PUNCT_RE.matcher(candidate).find();
        boolean trailingContinuation = TRAILING_CONTINUATION_RE.matcher(candidate).find();
        boolean directCommand = DIRECT_COMMAND_RE.matcher(candidate).matches() && !trailingContinuation;
        boolean hindiOrHinglish = isIndicOrMixedLang(languageTag) || containsDevanagariOrHinglishCue(candidate);

        long baseSilenceMs;
        switch (preset) {
            case FAST:
                baseSilenceMs = 750L;
                break;
            case PATIENT:
                baseSilenceMs = 1750L;
                break;
            case NORMAL:
            default:
                baseSilenceMs = 1200L;
                break;
        }

        if (directCommand && finalResultSegments >= 1 && wc <= 7) {
            return new TurnCompletionResult(true, 0L, "complete_direct_command", candidate);
        }

        if (hasPunct && !trailingContinuation && silenceDurationMs >= (baseSilenceMs * 0.65)) {
            return new TurnCompletionResult(true, 0L, "terminal_punctuation_complete", candidate);
        }

        long requiredSilenceMs = baseSilenceMs;
        String reason = "standard_pause_check";

        if (trailingContinuation) {
            requiredSilenceMs += 850L;
            reason = "open_clause_continuation";
        } else if (wc <= 2 && finalResultSegments == 0) {
            requiredSilenceMs += 600L;
            reason = "short_fragment_guard";
        } else if (wordsPerSec < 1.55) {
            requiredSilenceMs += 450L;
            reason = "slow_speech_cadence";
        }

        if (hindiOrHinglish) {
            requiredSilenceMs += 200L;
        }
        if (snrDb > 0.0 && snrDb < 10.0) {
            requiredSilenceMs += 250L;
        }

        long maxHoldCapMs = preset == PatiencePreset.PATIENT ? 3400L : (preset == PatiencePreset.FAST ? 1700L : 2600L);
        if (finalizeStartedAtMs == 0L) finalizeStartedAtMs = ts;
        long totalHoldElapsed = Math.max(0L, ts - finalizeStartedAtMs);

        if (silenceDurationMs >= requiredSilenceMs || totalHoldElapsed >= maxHoldCapMs) {
            String commitReason = totalHoldElapsed >= maxHoldCapMs ? "max_hold_cap_reached" : reason + "_settled";
            return new TurnCompletionResult(true, 0L, commitReason, candidate);
        }

        long remaining = Math.max(250L, Math.min(requiredSilenceMs - silenceDurationMs, maxHoldCapMs - totalHoldElapsed));
        return new TurnCompletionResult(false, remaining, reason, candidate);
    }

    /**
     * Marks the finalized/corrected transcript as the submitted user turn and returns it.
     * Returns empty string if stale or already submitted/empty.
     */
    public synchronized String commitUserTurn(long sessionId, long turnId) {
        if (!isCurrent(sessionId, turnId)) return "";
        if (!submittedUserTurn.isEmpty()) return "";
        String combined = clean(mergeWithoutDuplication(
                !correctedTranscript.isEmpty() ? correctedTranscript : finalizedTranscript,
                currentPartial
        ));
        if (combined.isEmpty()) return "";
        submittedUserTurn = combined;
        finalizedTranscript = mergeWithoutDuplication(finalizedTranscript, currentPartial);
        currentPartial = "";
        return submittedUserTurn;
    }

    public synchronized String currentDisplayTranscript() {
        return clean(mergeWithoutDuplication(finalizedTranscript, currentPartial));
    }

    public synchronized String getCurrentPartial() {
        return currentPartial;
    }

    public synchronized String getPreviousPartial() {
        return previousPartial;
    }

    public synchronized String getFinalizedTranscript() {
        return finalizedTranscript;
    }

    public synchronized String getCorrectedTranscript() {
        return correctedTranscript;
    }

    public synchronized String getSubmittedUserTurn() {
        return submittedUserTurn;
    }

    /**
     * Merges {@code incoming} onto {@code existing} while removing any longest suffix-of-existing
     * == prefix-of-incoming word overlap (1..8 words), preventing repeated words on incremental
     * ASR updates or pause-recovery joins.
     */
    public static String mergeWithoutDuplication(String existing, String incoming) {
        String a = clean(existing);
        String b = clean(incoming);
        if (a.isEmpty()) return b;
        if (b.isEmpty()) return a;

        String aLow = a.toLowerCase(Locale.ROOT);
        String bLow = b.toLowerCase(Locale.ROOT);
        if (bLow.startsWith(aLow)) return b;
        if (aLow.equals(bLow) || aLow.endsWith(" " + bLow)) return a;

        String[] aw = splitWords(a);
        String[] bw = splitWords(b);
        int maxOverlap = Math.min(8, Math.min(aw.length, bw.length));
        int overlap = 0;
        for (int k = maxOverlap; k >= 1; k--) {
            boolean match = true;
            for (int i = 0; i < k; i++) {
                String w1 = normWord(aw[aw.length - k + i]);
                String w2 = normWord(bw[i]);
                if (!w1.equals(w2)) {
                    match = false;
                    break;
                }
            }
            if (match) {
                overlap = k;
                break;
            }
        }
        if (overlap == 0) {
            return a + " " + b;
        }
        StringBuilder sb = new StringBuilder(a);
        for (int i = overlap; i < bw.length; i++) {
            sb.append(' ').append(bw[i]);
        }
        return clean(sb.toString());
    }

    /**
     * Preserves longer/trailing words when Android SpeechRecognizer emits a final result
     * that clipped trailing words relative to an observed partial result.
     */
    public static String reconcileFinalAgainstPartial(String finalText, String partialText) {
        String f = clean(finalText);
        String p = clean(partialText);
        if (f.isEmpty()) return p;
        if (p.isEmpty()) return f;

        String[] fw = splitWords(f);
        String[] pw = splitWords(p);
        if (pw.length <= fw.length) {
            return f;
        }
        // Check prefix compatibility even when single-word differences occur or final dropped tail words
        int checkLen = fw.length;
        int matched = 0;
        for (int i = 0; i < checkLen; i++) {
            if (normWord(fw[i]).equals(normWord(pw[i]))) {
                matched++;
            }
        }
        double ratio = checkLen == 0 ? 0.0 : (double) matched / checkLen;
        if (ratio >= 0.70 || (checkLen == 1 && normWord(fw[0]).equals(normWord(pw[0])))) {
            // Keep corrected/punctuated final prefix and recover missing trailing words from partial
            StringBuilder sb = new StringBuilder(f);
            for (int i = checkLen; i < pw.length; i++) {
                sb.append(' ').append(pw[i]);
            }
            return clean(sb.toString());
        }
        return f;
    }

    private static String pickRicherPartial(String oldPartial, String newPartial) {
        String o = clean(oldPartial);
        String n = clean(newPartial);
        if (n.isEmpty()) return o;
        if (o.isEmpty()) return n;
        String[] ow = splitWords(o);
        String[] nw = splitWords(n);
        if (nw.length >= ow.length) return n;
        // Guard against transient recognizer shrink right before endpointing
        boolean prefixMatches = true;
        for (int i = 0; i < nw.length; i++) {
            if (!normWord(nw[i]).equals(normWord(ow[i]))) {
                prefixMatches = false;
                break;
            }
        }
        return prefixMatches ? o : n;
    }

    private static boolean isIndicOrMixedLang(String tag) {
        String l = tag == null ? "" : tag.toLowerCase(Locale.ROOT);
        return l.contains("-in") || l.startsWith("hi") || l.startsWith("bn")
                || l.startsWith("ta") || l.startsWith("te") || l.startsWith("mr")
                || l.startsWith("gu") || l.startsWith("pa") || l.startsWith("kn")
                || l.startsWith("ml") || l.startsWith("ur");
    }

    private static boolean containsDevanagariOrHinglishCue(String s) {
        if (s == null) return false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '\u0900' && c <= '\u097F') return true;
        }
        return MatcherExists.hasHinglishWord(s);
    }

    private static final class MatcherExists {
        private static final Pattern P = Pattern.compile(
                "\\b(karo|kya|hai|batao|bhejo|lagao|mera|meri|aur|lekin|chahiye|nahi|haan|acha)\\b",
                Pattern.CASE_INSENSITIVE
        );
        static boolean hasHinglishWord(String s) {
            return P.matcher(s).find();
        }
    }

    private static String[] splitWords(String s) {
        String c = clean(s);
        return c.isEmpty() ? new String[0] : c.split("\\s+");
    }

    private static String normWord(String w) {
        if (w == null) return "";
        return w.toLowerCase(Locale.ROOT).replaceAll("^[^\\p{L}\\p{N}]+|[^\\p{L}\\p{N}]+$", "");
    }

    private static String clean(String s) {
        return s == null ? "" : s.trim().replaceAll("\\s+", " ");
    }
}
