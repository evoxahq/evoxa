package ai.evoxa.app;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Stream-safe parser for the companion's emotion and action tags.
 *
 * <p>The LLM starts each reply with one of {@code [HAPPY]}, {@code [THINKING]},
 * {@code [SURPRISED]}, {@code [PLAYFUL]} or {@code [SERIOUS]} and may insert one
 * more mid-reply. It may also request a physical performance with
 * {@code [ACTION:dance]}. Tags never reach TTS or the transcript; they choose
 * the VRM expression or animation.</p>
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

    public static final class Action {
        public final int at;
        public final String name;
        public final String tag;

        Action(int at, String name, String tag) {
            this.at = at;
            this.name = name;
            this.tag = tag;
        }
    }

    public static final class Parsed {
        public final String text;
        public final String emotion;
        public final List<Cue> cues;
        public final List<Action> actions;

        Parsed(String text, String emotion, List<Cue> cues, List<Action> actions) {
            this.text = text;
            this.emotion = emotion;
            this.cues = cues;
            this.actions = actions;
        }
    }

    private static final Pattern TOKEN = Pattern.compile(
            "\\[(HAPPY|THINKING|SURPRISED|PLAYFUL|SERIOUS)\\]"
                    + "|\\[(?:ACTIONS?|ACT|ANIM)[:= ]([A-Za-z][A-Za-z0-9_\\- ]{0,31})\\]",
            Pattern.CASE_INSENSITIVE);

    private EmotionTagParser() { }

    public static Parsed parse(String raw) {
        String src = raw == null ? "" : raw;
        StringBuilder clean = new StringBuilder(src.length());
        List<Cue> cues = new ArrayList<>();
        List<Action> actions = new ArrayList<>();
        String emotion = "";
        Matcher m = TOKEN.matcher(src);
        int last = 0;
        while (m.find()) {
            clean.append(src, last, m.start());
            if (m.group(1) != null) {
                String tag = m.group(1).toUpperCase();
                String name = expressionFor(tag);
                cues.add(new Cue(clean.length(), name, tag));
                emotion = name;
            } else {
                String an = normalizeAction(m.group(2));
                if (!an.isEmpty()) actions.add(new Action(clean.length(), an, "ACTION:" + an));
            }
            last = m.end();
        }
        clean.append(src, last, src.length());
        String text = clean.toString()
                .replaceAll("[ \\t]+", " ")
                .replaceAll("\\n{3,}", "\n\n")
                .trim();
        return new Parsed(text, emotion, cues, actions);
    }

    public static String strip(String raw) {
        return parse(raw).text;
    }

    public static String normalizeAction(String name) {
        if (name == null) return "";
        return name.toLowerCase().trim()
                .replaceAll("[\\s\\-]+", "_")
                .replaceAll("[^a-z_]", "");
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
