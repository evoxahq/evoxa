package ai.evoxa.app.capabilities;

import android.content.Context;
import android.media.AudioManager;

import org.json.JSONObject;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Module 3 — Volume for media, ring, alarm, notification and call streams,
 * as raw steps and percentages. Mute remembers the previous level per
 * stream so unmute can restore it. Ringer mode itself is never changed;
 * Do-Not-Disturb policy access is reported, not assumed.
 */
public final class VolumeManagerHelper {

    private static final Map<Integer, Integer> PREV_LEVELS = new HashMap<>();
    // Bare "unmute" (and a brain tool call with no stream) must undo the last
    // mute, whatever stream that was — defaulting it to media unmuted the
    // wrong volume. Remembered for the life of the process.
    private static volatile int lastMutedStream = AudioManager.STREAM_MUSIC;
    private static volatile boolean hasLastMuted = false;

    private VolumeManagerHelper() { }

    static int streamFor(String name) {
        String n = name == null ? "" : name.trim().toLowerCase(Locale.ROOT);
        if (n.contains("ring")) return AudioManager.STREAM_RING;
        if (n.contains("alarm")) return AudioManager.STREAM_ALARM;
        if (n.contains("notif")) return AudioManager.STREAM_NOTIFICATION;
        if (n.contains("call") || n.contains("voice")) return AudioManager.STREAM_VOICE_CALL;
        return AudioManager.STREAM_MUSIC; // media / music / default
    }

    static String streamName(int stream) {
        switch (stream) {
            case AudioManager.STREAM_RING: return "ring";
            case AudioManager.STREAM_ALARM: return "alarm";
            case AudioManager.STREAM_NOTIFICATION: return "notification";
            case AudioManager.STREAM_VOICE_CALL: return "call";
            default: return "media";
        }
    }

    private static AudioManager audio(Context ctx) {
        return (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
    }

    private static int percentOf(AudioManager am, int stream) {
        int max = Math.max(1, am.getStreamMaxVolume(stream));
        int level = am.getStreamVolume(stream);
        return Math.round(level * 100f / max);
    }

    public static CapabilityResult getVolumeStatus(Context ctx) {
        try {
            AudioManager am = audio(ctx);
            if (am == null) return CapabilityResult.failure("Audio service unavailable.");
            int[] streams = {
                    AudioManager.STREAM_MUSIC, AudioManager.STREAM_RING,
                    AudioManager.STREAM_ALARM, AudioManager.STREAM_NOTIFICATION,
                    AudioManager.STREAM_VOICE_CALL
            };
            JSONObject volumes = new JSONObject();
            Map<String, Object> data = CapabilityResult.data();
            StringBuilder spoken = new StringBuilder();
            for (int stream : streams) {
                int max = am.getStreamMaxVolume(stream);
                int level = am.getStreamVolume(stream);
                int pct = percentOf(am, stream);
                JSONObject o = new JSONObject();
                CapabilityResult.put(o, "level", level);
                CapabilityResult.put(o, "max", max);
                CapabilityResult.put(o, "percent", pct);
                CapabilityResult.put(volumes, streamName(stream), o);
                data.put(streamName(stream) + "Percent", pct);
                data.put(streamName(stream) + "Level", level);
                if (spoken.length() > 0) spoken.append(", ");
                spoken.append(streamName(stream)).append(" ").append(pct).append("%");
            }
            data.put("volumes", volumes);
            data.put("dndAccess", CapabilityPermissionsChecker.isNotificationPolicyGranted(ctx));
            return CapabilityResult.success("Volumes: " + spoken + ".", data);
        } catch (Exception e) {
            return CapabilityResult.failure("Could not read volume levels.");
        }
    }

    public static CapabilityResult setVolume(Context ctx, String streamName, int percent, boolean showUi) {
        try {
            AudioManager am = audio(ctx);
            if (am == null) return CapabilityResult.failure("Audio service unavailable.");
            int stream = streamFor(streamName);
            int pct = Math.max(0, Math.min(100, percent));
            int max = Math.max(1, am.getStreamMaxVolume(stream));
            int level = Math.round(pct * max / 100f);
            am.setStreamVolume(stream, level, showUi ? AudioManager.FLAG_SHOW_UI : 0);
            int actual = percentOf(am, stream);
            String message = streamName(stream).equals("media")
                    ? "Media volume set to " + actual + "%."
                    : Capitalize(streamName(stream)) + " volume set to " + actual + "%.";
            Map<String, Object> data = CapabilityResult.data(
                    "stream", streamName(stream), "percent", actual, "level", level, "max", max);
            if ((stream == AudioManager.STREAM_RING || stream == AudioManager.STREAM_NOTIFICATION)
                    && !CapabilityPermissionsChecker.isNotificationPolicyGranted(ctx)) {
                data.put("dndAccess", false);
                message += " (Do Not Disturb may still override ringer sounds.)";
            }
            return CapabilityResult.success(message, data);
        } catch (Exception e) {
            return CapabilityResult.failure("Could not set the volume.");
        }
    }

    public static CapabilityResult adjustVolume(Context ctx, String streamName, String direction) {
        try {
            AudioManager am = audio(ctx);
            if (am == null) return CapabilityResult.failure("Audio service unavailable.");
            String d = direction == null ? "" : direction.trim().toLowerCase(Locale.ROOT);
            boolean specified = streamName != null && !streamName.trim().isEmpty();
            int stream = specified ? streamFor(streamName)
                    : (hasLastMuted && d.equals("unmute") ? lastMutedStream : AudioManager.STREAM_MUSIC);
            int max = Math.max(1, am.getStreamMaxVolume(stream));
            int current = am.getStreamVolume(stream);
            String name = streamName(stream);
            int target;
            String verb;
            synchronized (PREV_LEVELS) {
                if (d.equals("mute")) {
                    if (current > 0) PREV_LEVELS.put(stream, current);
                    lastMutedStream = stream;
                    hasLastMuted = true;
                    am.setStreamVolume(stream, 0, AudioManager.FLAG_SHOW_UI);
                    return CapabilityResult.success("Muted " + name + " volume.",
                            CapabilityResult.data("stream", name, "percent", 0, "muted", true));
                }
                if (d.equals("unmute")) {
                    Integer prev = PREV_LEVELS.get(stream);
                    target = prev != null && prev > 0 ? prev : Math.max(1, Math.round(max * 0.5f));
                    verb = "Unmuted";
                } else if (d.equals("up") || d.equals("increase") || d.equals("higher")) {
                    int step = Math.max(1, Math.round(max * 0.15f));
                    target = Math.min(max, current + step);
                    verb = "Volume up";
                } else if (d.equals("down") || d.equals("decrease") || d.equals("lower")) {
                    int step = Math.max(1, Math.round(max * 0.15f));
                    target = Math.max(0, current - step);
                    verb = "Volume down";
                } else {
                    return CapabilityResult.failure("Direction must be up, down, mute or unmute.");
                }
            }
            am.setStreamVolume(stream, target, AudioManager.FLAG_SHOW_UI);
            int actual = percentOf(am, stream);
            return CapabilityResult.success(verb + ": " + name + " is now " + actual + "%.",
                    CapabilityResult.data("stream", name, "percent", actual,
                            "level", am.getStreamVolume(stream), "max", max));
        } catch (Exception e) {
            return CapabilityResult.failure("Could not adjust the volume.");
        }
    }

    private static String Capitalize(String s) {
        if (s == null || s.isEmpty()) return s;
        return Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }
}
