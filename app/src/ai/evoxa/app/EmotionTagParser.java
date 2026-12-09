package ai.evoxa.app;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Stream-safe parser for the companion's emotion tags.
 *
 * <p>The LLM starts each reply with one of {@code [HAPPY]}, {@code [THINKING]},
 * {@code [SURPRISED]}, {@code [PLAYFUL]} or {@code [SERIOUS]} and may insert one
 * more mid-reply. Tags never reach TTS or the transcript; they only choose the
 * VRM expression.</p>
 */
public final class EmotionTagParser {

    public static final class Cue {
        public final int at;
        public final String emotion;
        public final String tag;

        Cue(int at, String emotion, String tag) {
            this.at = at;
            this.emotion = emotion;
            this.tag = tag;
        }
    }

    public static final class Parsed {
        public final String text;
        public final String emotion;
        public final List<Cue> cues;

        Parsed(String text, String emotion, List<Cue> cues) {
            this.text = text;
            this.emotion = emotion;
            this.cues = cues;
        }
    }

    private static final Pattern TAG = Pattern.compile(
            "\\[(HAPPY|THINKING|SURPRISED|PLAYFUL|SERIOUS)\\]",
            Pattern.CASE_INSENSITIVE);

    private EmotionTagParser() { }

    public static Parsed parse(String raw) {
        String src = raw == null ? "" : raw;
        StringBuilder clean = new StringBuilder(src.length());
        List<Cue> cues = new ArrayList<>();
        String emotion = "";
        Matcher m = TAG.matcher(src);
        int last = 0;
        while (m.find()) {
            clean.append(src, last, m.start());
            String tag = m.group(1).toUpperCase();
            String name = expressionFor(tag);
            cues.add(new Cue(clean.length(), name, tag));
            emotion = name;
            last = m.end();
        }
        clean.append(src, last, src.length());
        String text = clean.toString()
                .replaceAll("[ \\t]+", " ")
                .replaceAll("\\n{3,}", "\n\n")
                .trim();
        return new Parsed(text, emotion, cues);
    }

    public static String strip(String raw) {
        return parse(raw).text;
    }

    public static String expressionFor(String tag) {
        if (tag == null) return "";
        String t = tag.replace("[", "").replace("]", "").trim().toUpperCase();
        if ("HAPPY".equals(t)) return "happy";
        if ("THINKING".equals(t)) return "thinking";
        if ("SURPRISED".equals(t)) return "surprised";
        if ("PLAYFUL".equals(t)) return "playful";
        if ("SERIOUS".equals(t)) return "serious";
        return "";
    }
}
