package ai.evoxa.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.media.audiofx.Visualizer;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.util.Log;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;

/**
 * Low-latency TTS playback + mouth analysis.
 *
 * <p>Android's TextToSpeech has no public audio-session handle, so the voice is
 * synthesized to a local WAV, played through an AudioTrack we own, and
 * analysed with Visualizer on that track's session. That gives the avatar a
 * waveform and spectrum locked to the speaker output instead of a guessed
 * text timeline. If Visualizer or synthesis is unavailable, the class falls
 * back to a PCM envelope computed from the same WAV.</p>
 */
public final class TtsLipSync {
    private static final String TAG = "Evoxa";
    public static final String SYNTH_PREFIX = "evoxa-synth-";

    public interface Listener {
        void onStart();
        void onDone();
        void onError(String message);
    }

    private final Context context;
    private final TextToSpeech tts;
    private final AvatarController avatar;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());

    private volatile boolean stopped = true;
    private volatile String currentId = "";
    private AudioTrack track;
    private Visualizer visualizer;
    private Thread monitor;
    private Wav wav;
    private float[] framesRms;
    private float[] framesLow;
    private float[] framesMid;
    private float[] framesHigh;

    public TtsLipSync(Context context, TextToSpeech tts, AvatarController avatar, Listener listener) {
        this.context = context;
        this.tts = tts;
        this.avatar = avatar;
        this.listener = listener;
    }

    /** True when this utterance id belongs to the synth path. */
    public static boolean isSynthId(String id) {
        return id != null && id.startsWith(SYNTH_PREFIX);
    }

    public boolean isPlaying() {
        return !stopped;
    }

    /**
     * Synthesize {@code text} to a private WAV and return true if the request
     * was accepted. Playback starts in {@link #onSynthDone(String)}.
     */
    public boolean speak(String text, Bundle params, String utteranceId) {
        if (tts == null || text == null || text.isEmpty()) return false;
        stop();
        try {
            File dir = new File(context.getCacheDir(), "tts");
            if (!dir.exists() && !dir.mkdirs()) return false;
            File out = new File(dir, "speech-" + Math.abs(utteranceId.hashCode()) + ".wav");
            if (out.exists() && !out.delete()) return false;
            currentId = SYNTH_PREFIX + utteranceId;
            stopped = false;
            int rc = tts.synthesizeToFile(text, params, out, currentId);
            if (rc != TextToSpeech.SUCCESS) {
                stopped = true;
                currentId = "";
                return false;
            }
            pendingFile = out;
            return true;
        } catch (Exception e) {
            stopped = true;
            currentId = "";
            return false;
        }
    }

    private volatile File pendingFile;

    /** Called by the TextToSpeech progress listener when synthesis finishes. */
    public void onSynthDone(String id) {
        if (id == null || !id.equals(currentId)) return;
        final File file = pendingFile;
        pendingFile = null;
        if (file == null || !file.exists()) {
            stopped = true;
            currentId = "";
            listener.onError("synthesis produced no audio");
            return;
        }
        main.post(new Runnable() {
            @Override public void run() { play(file); }
        });
    }

    public void onSynthError(String id) {
        if (id == null || !id.equals(currentId)) return;
        stopped = true;
        currentId = "";
        pendingFile = null;
        listener.onError("synthesis failed");
    }

    private void play(File file) {
        if (stopped) { delete(file); return; }
        Wav w = Wav.read(file);
        delete(file);
        if (w == null || w.pcm == null || w.pcm.length == 0) {
            stopped = true;
            currentId = "";
            listener.onError("unreadable speech audio");
            return;
        }
        wav = w;
        analyse(w);
        try {
            int min = AudioTrack.getMinBufferSize(w.sampleRate,
                    AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
            int bytes = w.pcm.length * 2;
            AudioTrack t = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANT)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                    .setAudioFormat(new AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setSampleRate(w.sampleRate)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build())
                    .setBufferSizeInBytes(Math.max(min, bytes))
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .build();
            if (t.getState() != AudioTrack.STATE_INITIALIZED) {
                t.release();
                throw new IllegalStateException("AudioTrack not initialised");
            }
            t.write(w.pcm, 0, w.pcm.length);
            track = t;
            t.play();
            stopped = false;
            listener.onStart();
            startVisualizer(t);
            startMonitor(t, w);
        } catch (Exception e) {
            Log.w(TAG, "tts playback failed: " + e.getMessage());
            cleanup();
            stopped = true;
            currentId = "";
            listener.onError("playback failed");
        }
    }

    private void startVisualizer(AudioTrack t) {
        try {
            Visualizer v = new Visualizer(t.getAudioSessionId());
            int[] range = Visualizer.getCaptureSizeRange();
            int size = range[1];
            int rc = v.setCaptureSize(size);
            if (rc != Visualizer.SUCCESS) { v.release(); return; }
            final int sampleRate = wav.sampleRate;
            final int bins = size / 2;
            v.setDataCaptureListener(new Visualizer.OnDataCaptureListener() {
                private volatile float low, mid, high;

                @Override public void onWaveFormDataCapture(Visualizer visualizer, byte[] waveform, int samplingRate) {
                    if (stopped) return;
                    double sum = 0;
                    for (byte b : waveform) {
                        double s = (b & 0xff) - 128.0;
                        sum += s * s;
                    }
                    float rms = (float) Math.min(1.0, Math.sqrt(sum / Math.max(1, waveform.length)) / 90.0);
                    avatar.audioFrame(rms, low, mid, high);
                }

                @Override public void onFftDataCapture(Visualizer visualizer, byte[] fft, int samplingRate) {
                    if (stopped) return;
                    float lo = 0, mi = 0, hi = 0;
                    double binHz = (double) sampleRate / (bins * 2);
                    for (int i = 2; i < fft.length - 1; i += 2) {
                        double re = (fft[i] & 0xff) - 128.0;
                        double im = (fft[i + 1] & 0xff) - 128.0;
                        double mag = Math.sqrt(re * re + im * im);
                        double hz = (i / 2) * binHz;
                        if (hz < 500) lo += mag;
                        else if (hz < 1600) mi += mag;
                        else if (hz < 4000) hi += mag;
                    }
                    double total = lo + mi + hi + 1.0;
                    low = (float) (lo / total);
                    mid = (float) (mi / total);
                    high = (float) (hi / total);
                }
            }, Visualizer.getMaxCaptureRate(), true, true);
            if (v.setEnabled(true) == Visualizer.SUCCESS) {
                visualizer = v;
            } else {
                v.release();
            }
        } catch (Exception e) {
            Log.w(TAG, "visualizer unavailable: " + e.getMessage());
            if (visualizer != null) { visualizer.release(); visualizer = null; }
        }
    }

    private void startMonitor(final AudioTrack t, final Wav w) {
        final long totalFrames = w.pcm.length;
        monitor = new Thread(new Runnable() {
            @Override public void run() {
                int lastFrame = -1;
                try {
                    while (!stopped) {
                        if (t.getPlayState() != AudioTrack.PLAYSTATE_PLAYING &&
                                t.getPlaybackHeadPosition() >= totalFrames) break;
                        int head = t.getPlaybackHeadPosition();
                        if (visualizer == null && head != lastFrame) {
                            lastFrame = head;
                            int idx = (int) (head / (w.sampleRate / 50.0));
                            if (idx >= 0 && idx < framesRms.length) {
                                avatar.audioFrame(framesRms[idx], framesLow[idx],
                                        framesMid[idx], framesHigh[idx]);
                            }
                        }
                        Thread.sleep(20);
                    }
                } catch (InterruptedException ignored) {
                } catch (Exception ignored) {
                }
                if (stopped) return;
                main.post(new Runnable() {
                    @Override public void run() { finish(); }
                });
            }
        }, "evoxa-tts-lipsync");
        monitor.setDaemon(true);
        monitor.start();
    }

    private void finish() {
        if (stopped) return;
        stopped = true;
        avatar.audioFrame(0, 0, 0, 0);
        cleanup();
        currentId = "";
        listener.onDone();
    }

    /** Stop playback immediately (STOP, barge-in, new utterance). */
    public void stop() {
        stopped = true;
        pendingFile = null;
        cleanup();
        currentId = "";
    }

    private void cleanup() {
        if (visualizer != null) {
            try { visualizer.setEnabled(false); } catch (Exception ignored) { }
            try { visualizer.release(); } catch (Exception ignored) { }
            visualizer = null;
        }
        if (track != null) {
            try { track.pause(); } catch (Exception ignored) { }
            try { track.flush(); } catch (Exception ignored) { }
            try { track.stop(); } catch (Exception ignored) { }
            try { track.release(); } catch (Exception ignored) { }
            track = null;
        }
        if (monitor != null) {
            monitor.interrupt();
            monitor = null;
        }
    }

    public void shutdown() {
        stop();
        File dir = new File(context.getCacheDir(), "tts");
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) f.delete();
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
            framesRms[i] = (float) Math.min(1.0, Math.sqrt(sum / Math.max(1, end - start)) / 7000.0);
            float zcr = (float) zc / Math.max(1, end - start);
            // Spread energy by zero-crossing rate; this is a coarse but cheap
            // fallback when Visualizer is not available.
            float h = (float) Math.min(1.0, zcr / 0.28);
            framesHigh[i] = h;
            framesLow[i] = (float) Math.max(0, 1.0 - h * 1.2);
            framesMid[i] = (float) Math.max(0, 1.0 - Math.abs(h - 0.45) * 2.0);
            float t = framesLow[i] + framesMid[i] + framesHigh[i] + 0.0001f;
            framesLow[i] /= t;
            framesMid[i] /= t;
            framesHigh[i] /= t;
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
