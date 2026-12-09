package ai.evoxa.app;

import android.content.Context;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;

/**
 * Real-audio mouth analyser for the 3D companion.
 *
 * <p>The Android TTS engine cannot expose the audio it is speaking, and
 * playing synthesised speech through our own AudioTrack proved unreliable on
 * several phones (no audio focus, vendor routing quirks). Voice reliability
 * comes first, so playback always uses the normal {@link TextToSpeech#speak}
 * path. In parallel we synthesise the same text to a private WAV with a
 * second engine instance, decode the PCM, and stream its envelope to the VRM
 * at 50 fps once the real utterance starts. That keeps the mouth tied to the
 * actual speech audio without ever putting the voice at risk.</p>
 *
 * <p>If synthesis fails or the analyser engine is unavailable, no frames are
 * produced and the renderer falls back to its text-timeline visemes.</p>
 */
public final class TtsLipSync {
    private static final String TAG = "Evoxa";
    private static final int FRAME_MS = 20;
    public static final String SYNTH_PREFIX = "evoxa-synth-";

    public interface Ready {
        /** Called on the main thread when synthesis finishes or fails. */
        void onReady(boolean framesReady);
    }

    private final Context context;
    private final AvatarController avatar;
    private final Handler main = new Handler(Looper.getMainLooper());

    private TextToSpeech engine;
    private boolean engineReady = false;
    private float rate = 0.98f;
    private float pitch = 0.95f;
    private String voiceName = "";

    private volatile String activeId = "";
    private volatile String speakingId = "";
    private long speechStartAt = 0L;

    private String synthId = "";
    private File pendingFile;
    private Ready pendingReady;

    private float[] framesRms;
    private float[] framesLow;
    private float[] framesMid;
    private float[] framesHigh;

    private Runnable scheduler;
    private int generation = 0;

    public TtsLipSync(Context context, AvatarController avatar) {
        this.context = context.getApplicationContext();
        this.avatar = avatar;
        try {
            engine = new TextToSpeech(this.context, status -> {
                if (status == TextToSpeech.SUCCESS) {
                    engineReady = true;
                    applyConfig();
                }
            });
            engine.setOnUtteranceProgressListener(new android.speech.tts.UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { onSynthDone(id); }
                @Override public void onError(String id) { onSynthError(id); }
                @Override public void onStop(String id, boolean interrupted) { onSynthError(id); }
            });
        } catch (Exception e) {
            Log.w(TAG, "analyser TTS unavailable: " + e.getMessage());
            engine = null;
        }
    }

    public void configure(float rate, float pitch, String voiceName) {
        this.rate = rate;
        this.pitch = pitch;
        this.voiceName = voiceName == null ? "" : voiceName;
        if (engineReady) applyConfig();
    }

    private void applyConfig() {
        if (engine == null) return;
        try {
            engine.setSpeechRate(rate);
            engine.setPitch(pitch);
            if (!voiceName.isEmpty()) {
                for (Voice v : engine.getVoices()) {
                    if (v.getName().equals(voiceName)) { engine.setVoice(v); break; }
                }
            }
        } catch (Exception ignored) { }
    }

    /**
     * Start synthesising {@code text} for analysis. Returns true when the
     * request was accepted; {@code ready} will then be called exactly once.
     * Returns false when the caller should start speaking immediately.
     */
    public boolean prepare(String text, Bundle params, String utteranceId, Ready ready) {
        stop();
        if (engine == null || !engineReady || text == null || text.isEmpty()) {
            if (ready != null) ready.onReady(false);
            return false;
        }
        try {
            File dir = new File(context.getCacheDir(), "tts");
            if (!dir.exists() && !dir.mkdirs()) {
                if (ready != null) ready.onReady(false);
                return false;
            }
            File out = new File(dir, "analyse-" + Math.abs(utteranceId.hashCode()) + ".wav");
            if (out.exists() && !out.delete()) {
                if (ready != null) ready.onReady(false);
                return false;
            }
            activeId = utteranceId;
            synthId = SYNTH_PREFIX + utteranceId;
            pendingFile = out;
            pendingReady = ready;
            framesRms = framesLow = framesMid = framesHigh = null;
            generation++;
            int rc = engine.synthesizeToFile(text, params, out, synthId);
            if (rc != TextToSpeech.SUCCESS) {
                clearPending();
                if (ready != null) ready.onReady(false);
                return false;
            }
            return true;
        } catch (Exception e) {
            clearPending();
            if (ready != null) ready.onReady(false);
            return false;
        }
    }

    /** Called from the real TTS progress listener when speech begins. */
    public void speechStarted(String utteranceId) {
        if (utteranceId == null || !utteranceId.equals(activeId)) return;
        speakingId = utteranceId;
        speechStartAt = SystemClock.elapsedRealtime();
        if (framesRms != null) startScheduler(0L);
    }

    /** Called when the real TTS finishes, errors or is stopped. */
    public void speechEnded() {
        speakingId = "";
        speechStartAt = 0L;
        stopScheduler();
        if (avatar != null) avatar.audioFrame(0f, 0f, 0f, 0f);
    }

    /** Stop analysis and discard any in-flight synthesis. */
    public void stop() {
        generation++;
        activeId = "";
        speakingId = "";
        speechStartAt = 0L;
        clearPending();
        framesRms = framesLow = framesMid = framesHigh = null;
        stopScheduler();
        try {
            if (engine != null) engine.stop();
        } catch (Exception ignored) { }
    }

    public void shutdown() {
        stop();
        if (engine != null) {
            try { engine.shutdown(); } catch (Exception ignored) { }
            engine = null;
        }
        File dir = new File(context.getCacheDir(), "tts");
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) f.delete();
    }

    private void clearPending() {
        Ready r = pendingReady;
        pendingReady = null;
        synthId = "";
        File f = pendingFile;
        pendingFile = null;
        delete(f);
        // The caller's timeout is the recovery path; never call r here because
        // clearPending() is also used by stop().
    }

    private void onSynthDone(String id) {
        if (id == null) return;
        final String doneId = id;
        main.post(() -> {
            if (!doneId.equals(synthId)) return;
            File f = pendingFile;
            pendingFile = null;
            synthId = "";
            Wav wav = f == null ? null : Wav.read(f);
            delete(f);
            if (wav != null && wav.pcm != null && wav.pcm.length > 0) {
                analyse(wav);
            }
            Ready r = pendingReady;
            pendingReady = null;
            boolean haveFrames = framesRms != null && framesRms.length > 0;
            if (r != null) r.onReady(haveFrames);
            if (haveFrames && !speakingId.isEmpty() && speakingId.equals(activeId)) {
                long offset = Math.max(0L, SystemClock.elapsedRealtime() - speechStartAt);
                startScheduler(offset);
            }
        });
    }

    private void onSynthError(String id) {
        if (id == null) return;
        main.post(() -> {
            if (!id.equals(synthId)) return;
            Ready r = pendingReady;
            pendingReady = null;
            clearPending();
            if (r != null) r.onReady(false);
        });
    }

    private void startScheduler(long offsetMs) {
        stopScheduler();
        if (framesRms == null || framesRms.length == 0 || avatar == null) return;
        final String id = activeId;
        final long anchor = SystemClock.elapsedRealtime() - Math.max(0L, offsetMs);
        final int total = framesRms.length;
        scheduler = new Runnable() {
            @Override public void run() {
                if (!id.equals(activeId) || id.isEmpty()) { scheduler = null; return; }
                int i = (int) ((SystemClock.elapsedRealtime() - anchor) / FRAME_MS);
                if (i >= total) {
                    avatar.audioFrame(0f, 0f, 0f, 0f);
                    scheduler = null;
                    return;
                }
                if (i >= 0) {
                    avatar.audioFrame(framesRms[i], framesLow[i], framesMid[i], framesHigh[i]);
                }
                main.postDelayed(this, FRAME_MS);
            }
        };
        main.post(scheduler);
    }

    private void stopScheduler() {
        if (scheduler != null) {
            main.removeCallbacks(scheduler);
            scheduler = null;
        }
    }

    private static void delete(File f) {
        try { if (f != null && f.exists()) f.delete(); } catch (Exception ignored) { }
    }

    private void analyse(Wav w) {
        int frame = Math.max(1, w.sampleRate / 50); // 20 ms
        int count = (w.pcm.length + frame - 1) / frame;
        framesRms = new float[count];
        framesLow = new float[count];
        framesMid = new float[count];
        framesHigh = new float[count];
        float peak = 0.002f;
        for (int i = 0; i < count; i++) {
            int start = i * frame;
            int end = Math.min(w.pcm.length, start + frame);
            double sum = 0;
            int zc = 0;
            int prev = 0;
            for (int j = start; j < end; j++) {
                int s = w.pcm[j];
                sum += (double) s * s;
                if (j > start && ((s >= 0) != (prev >= 0))) zc++;
                prev = s;
            }
            float rms = (float) Math.sqrt(sum / Math.max(1, end - start));
            framesRms[i] = rms;
            if (rms > peak) peak = rms;
            float zcr = (float) zc / Math.max(1, end - start);
            // Cheap spectral tilt: voiced vowels are low-ZCR, fricatives and
            // sibilants are high. Enough to move all five visemes naturally.
            float h = (float) Math.min(1.0, zcr / 0.28);
            framesHigh[i] = h;
            framesLow[i] = (float) Math.max(0, 1.0 - h * 1.2);
            framesMid[i] = (float) Math.max(0, 1.0 - Math.abs(h - 0.45) * 2.0);
            float t = framesLow[i] + framesMid[i] + framesHigh[i] + 0.0001f;
            framesLow[i] /= t;
            framesMid[i] /= t;
            framesHigh[i] /= t;
        }
        float gain = Math.min(5.0f, 0.92f / Math.max(200f, peak));
        for (int i = 0; i < count; i++) {
            framesRms[i] = Math.min(1.0f, framesRms[i] * gain);
        }
    }

    /** Minimal RIFF/WAVE reader for the stream produced by Android TTS. */
    static final class Wav {
        int sampleRate = 22050;
        short[] pcm;

        static Wav read(File file) {
            FileInputStream in = null;
            try {
                in = new FileInputStream(file);
                byte[] data = new byte[(int) Math.min(Integer.MAX_VALUE, file.length())];
                int off = 0;
                while (off < data.length) {
                    int n = in.read(data, off, data.length - off);
                    if (n <= 0) break;
                    off += n;
                }
                if (off < 44) return null;
                Wav w = new Wav();
                int pos = 12;
                int channels = 1;
                int bits = 16;
                int dataOff = -1;
                int dataLen = 0;
                while (pos + 8 <= off) {
                    String id = new String(data, pos, 4, "US-ASCII");
                    int len = little(data, pos + 4);
                    int body = pos + 8;
                    if ("fmt ".equals(id) && body + 16 <= off) {
                        channels = little16(data, body + 2);
                        w.sampleRate = little(data, body + 4);
                        bits = little16(data, body + 14);
                    } else if ("data".equals(id)) {
                        dataOff = body;
                        dataLen = Math.min(len, off - body);
                        break;
                    }
                    pos = body + len + (len & 1);
                }
                if (dataOff < 0 || dataLen <= 1) return null;
                int bytesPer = Math.max(1, bits / 8);
                int samples = dataLen / bytesPer;
                if (channels > 1) samples /= channels;
                w.pcm = new short[samples];
                for (int i = 0, p = dataOff; i < samples; i++) {
                    int s;
                    if (bytesPer == 2) {
                        s = (short) ((data[p] & 0xff) | (data[p + 1] << 8));
                    } else {
                        s = ((data[p] & 0xff) - 128) << 8;
                    }
                    p += bytesPer * channels;
                    w.pcm[i] = (short) s;
                }
                return w;
            } catch (Exception e) {
                return null;
            } finally {
                try { if (in != null) in.close(); } catch (IOException ignored) { }
            }
        }

        private static int little(byte[] b, int i) {
            return (b[i] & 0xff) | ((b[i + 1] & 0xff) << 8)
                    | ((b[i + 2] & 0xff) << 16) | ((b[i + 3] & 0xff) << 24);
        }

        private static int little16(byte[] b, int i) {
            return (b[i] & 0xff) | ((b[i + 1] & 0xff) << 8);
        }
    }
}
