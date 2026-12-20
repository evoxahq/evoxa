package ai.evoxa.app.voice;

import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;

import ai.evoxa.app.hearing.AudioPreprocessor;
import ai.evoxa.app.hearing.AudioQualityMetrics;

/**
 * Audio processing pipeline wrapping EVOXA's high-pass filter, soft gain, pre-roll ring buffer,
 * trailing-syllable guard buffer, genuine hardware FX verification, and {@link VoiceActivityDetector}.
 *
 * <p>Never logs raw PCM bytes and never claims hardware AEC unless {@link AcousticEchoCanceler#getEnabled()}
 * is genuinely true on an active {@link android.media.AudioRecord} session.</p>
 */
public final class AudioProcessingPipeline {

    public static final int SAMPLE_RATE_HZ = 16000;
    public static final int TRAILING_BUFFER_MS = 6000;
    private static final int TRAILING_BUFFER_SAMPLES = (SAMPLE_RATE_HZ * TRAILING_BUFFER_MS) / 1000;

    /** Combined processed frame output passed to turn management & interruption logic. */
    public static final class ProcessedFrame {
        public final byte[] pcm16Le;
        public final short[] processedMono;
        public final int sampleCount;
        public final VoiceActivityDetector.FrameAnalysis vad;
        public final boolean aecVerified;
        public final boolean nsVerified;

        public ProcessedFrame(byte[] pcm16Le, short[] processedMono, int sampleCount,
                              VoiceActivityDetector.FrameAnalysis vad,
                              boolean aecVerified, boolean nsVerified) {
            this.pcm16Le = pcm16Le;
            this.processedMono = processedMono;
            this.sampleCount = sampleCount;
            this.vad = vad;
            this.aecVerified = aecVerified;
            this.nsVerified = nsVerified;
        }
    }

    private final AudioPreprocessor preprocessor = new AudioPreprocessor();
    private final VoiceActivityDetector vad = new VoiceActivityDetector();
    private final short[] trailingRing = new short[TRAILING_BUFFER_SAMPLES];
    private int trailingHead = 0;
    private int trailingCount = 0;

    private AcousticEchoCanceler aec;
    private NoiseSuppressor ns;
    private volatile boolean aecAvailable = false;
    private volatile boolean aecVerifiedEnabled = false;
    private volatile boolean nsAvailable = false;
    private volatile boolean nsVerifiedEnabled = false;

    /** Resets frame buffers and VAD turn counters when starting a fresh listening session. */
    public synchronized void resetForNewSession() {
        preprocessor.reset();
        vad.resetAll();
        trailingHead = 0;
        trailingCount = 0;
    }

    /** Resets per-turn VAD hangover and barge-in persistence without losing noise floor calibration. */
    public synchronized void resetTurn() {
        vad.resetTurn();
        trailingHead = 0;
        trailingCount = 0;
    }

    /**
     * Attaches and verifies hardware {@link AcousticEchoCanceler} and {@link NoiseSuppressor}.
     * Reports {@code aecVerifiedEnabled == true} only when both creation and {@code getEnabled()} succeed.
     */
    public synchronized void attachEffects(int audioSessionId, boolean preferAec, AudioQualityMetrics metrics) {
        releaseEffects();
        if (audioSessionId <= 0) {
            if (metrics != null) {
                metrics.aecHardwareAvailable = false;
                metrics.aecActive = false;
                metrics.nsActive = false;
            }
            return;
        }
        try {
            aecAvailable = AcousticEchoCanceler.isAvailable();
            if (preferAec && aecAvailable) {
                aec = AcousticEchoCanceler.create(audioSessionId);
                if (aec != null) {
                    aec.setEnabled(true);
                    aecVerifiedEnabled = aec.getEnabled();
                }
            }
        } catch (Throwable ignored) {
            aecVerifiedEnabled = false;
        }
        try {
            nsAvailable = NoiseSuppressor.isAvailable();
            if (nsAvailable) {
                ns = NoiseSuppressor.create(audioSessionId);
                if (ns != null) {
                    ns.setEnabled(true);
                    nsVerifiedEnabled = ns.getEnabled();
                }
            }
        } catch (Throwable ignored) {
            nsVerifiedEnabled = false;
        }
        if (metrics != null) {
            metrics.aecHardwareAvailable = aecAvailable;
            metrics.aecActive = aecVerifiedEnabled;
            metrics.nsActive = nsVerifiedEnabled;
        }
    }

    /** Releases attached hardware audio effects cleanly. */
    public synchronized void releaseEffects() {
        if (aec != null) {
            try { aec.release(); } catch (Throwable ignored) { }
            aec = null;
        }
        if (ns != null) {
            try { ns.release(); } catch (Throwable ignored) { }
            ns = null;
        }
        aecVerifiedEnabled = false;
        nsVerifiedEnabled = false;
    }

    /** Processes raw 16 kHz mono PCM16 samples, updates trailing buffer and runs VAD. */
    public synchronized ProcessedFrame process(short[] rawMono, int count, AudioQualityMetrics metrics, boolean assistantSpeaking) {
        if (rawMono == null || count <= 0) {
            VoiceActivityDetector.FrameAnalysis empty = new VoiceActivityDetector.FrameAnalysis(
                    -90.0, vad.getNoiseFloorDb(), 0.0, 0.0, 0f, false, false, 0.0);
            return new ProcessedFrame(new byte[0], new short[0], 0, empty, aecVerifiedEnabled, nsVerifiedEnabled);
        }
        AudioPreprocessor.FrameAnalysis prep = preprocessor.processFrame(rawMono, count, metrics, assistantSpeaking);
        short[] cleanSamples = prep.processedPcm != null ? prep.processedPcm : rawMono;
        int n = Math.min(count, cleanSamples.length);

        appendTrailingSamples(cleanSamples, n);
        // Adapt noise floor only while assistant speaker output is silent so TTS bleed never inflates noise floor
        VoiceActivityDetector.FrameAnalysis vadFrame = vad.analyzeFrame(cleanSamples, n, !assistantSpeaking);
        if (metrics != null) {
            metrics.noiseFloorDb = vadFrame.noiseFloorDb;
            metrics.snrDb = vadFrame.snrDb;
            metrics.dbFs = vadFrame.rmsDb;
        }

        byte[] le = prep.processedLeBytes;
        if (le == null || le.length != n * 2) {
            le = toLeBytes(cleanSamples, n);
        }
        return new ProcessedFrame(le, cleanSamples, n, vadFrame, aecVerifiedEnabled, nsVerifiedEnabled);
    }

    /** Runs staged interruption evaluation using current playback energy and genuine AEC state. */
    public synchronized VoiceActivityDetector.InterruptionDecision evaluateInterruption(
            VoiceActivityDetector.FrameAnalysis vadFrame,
            int frameDurationMs,
            boolean playbackActive,
            double playbackRmsDb,
            boolean headsetConnected,
            boolean hasPartialSpeechHint
    ) {
        return vad.evaluateBargeIn(
                vadFrame,
                frameDurationMs,
                playbackActive,
                playbackRmsDb,
                aecVerifiedEnabled,
                headsetConnected,
                hasPartialSpeechHint
        );
    }

    /** Returns a copy of the trailing audio buffer so late words are preserved on endpoint flush. */
    public synchronized byte[] snapshotTrailingAudioLeBytes() {
        return snapshotTrailingAudioLeBytes(Integer.MAX_VALUE);
    }

    /** Returns only the last maxDurationMs of buffered audio (post-detection flush). */
    public synchronized byte[] snapshotTrailingAudioLeBytes(int maxDurationMs) {
        if (trailingCount <= 0) return new byte[0];
        long wantL = Math.min((long) trailingCount, ((long) maxDurationMs * SAMPLE_RATE_HZ) / 1000L);
        int want = (int) Math.max(0L, wantL);
        if (want <= 0) return new byte[0];
        short[] out = new short[want];
        int start = (trailingRing.length + trailingHead - want) % trailingRing.length;
        for (int i = 0; i < want; i++) {
            out[i] = trailingRing[(start + i) % trailingRing.length];
        }
        return toLeBytes(out, out.length);
    }

    /** Exposes underlying {@link AudioPreprocessor} pre-roll for SpeechRecognizer pipe handoffs. */
    public AudioPreprocessor preprocessor() {
        return preprocessor;
    }

    public VoiceActivityDetector detector() {
        return vad;
    }

    public boolean isAecAvailable() {
        return aecAvailable;
    }

    public boolean isAecVerifiedEnabled() {
        return aecVerifiedEnabled;
    }

    public boolean isNsVerifiedEnabled() {
        return nsVerifiedEnabled;
    }

    private void appendTrailingSamples(short[] src, int n) {
        for (int i = 0; i < n; i++) {
            trailingRing[trailingHead] = src[i];
            trailingHead = (trailingHead + 1) % trailingRing.length;
            if (trailingCount < trailingRing.length) trailingCount++;
        }
    }

    private static byte[] toLeBytes(short[] s, int n) {
        byte[] out = new byte[n * 2];
        for (int i = 0; i < n; i++) {
            short v = s[i];
            out[i * 2] = (byte) (v & 0xFF);
            out[i * 2 + 1] = (byte) ((v >> 8) & 0xFF);
        }
        return out;
    }
}
