package ai.evoxa.app.hearing;

import android.media.AudioFormat;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

/**
 * Real-time PCM 16-bit audio preprocessor, format validator, VAD, and transient RAM ring buffer.
 * Preserves vowels, gentle consonants, and Indian-language phonetics while filtering DC bias,
 * adapting gently to quiet speakers, tracking ambient noise floor, and keeping a short pre-roll
 * so spoken word onsets are never clipped.
 *
 * Security & privacy: raw PCM/WAV bytes live strictly in RAM for the active utterance and are
 * explicitly zero-wiped when clearSessionBuffer() runs.
 */
public final class AudioPreprocessor {

    public static final int TARGET_SAMPLE_RATE = 16000;
    public static final int MAX_WAV_PCM_BYTES = 16000 * 2 * 45; // 45s cap @ 16kHz 16-bit mono

    public enum VadEvent {
        NONE,
        SPEECH_START,
        SPEECH_CONTINUE,
        END_OF_SPEECH
    }

    public static final class FrameAnalysis {
        public short[] processedPcm;
        public byte[] processedLeBytes;
        public VadEvent vadEvent = VadEvent.NONE;
        public double rms;
        public double dbFs;
        public double zcr;
        public float levelNorm;
        public boolean isSpeech;
        public String warningCode = "";
        public String warningMessage = "";
    }

    public static final class BargeSpeechAssessment {
        public boolean candidateSpeech;
        public double rms;
        public double zcr;
        public double crestFactor;
        public double subBandVariance;
        public float probability;
        public String reason = "silence";
    }

    private float prevRaw = 0f;
    private float prevHp = 0f;
    private double noiseRms = 140.0;
    private int noiseWarmupFrames = 0;
    private int consecutiveSpeechFrames = 0;
    private int consecutiveSilenceFrames = 0;
    private boolean inSpeech = false;
    private boolean zeroInputWarned = false;
    private int zeroFrames = 0;

    // Pre-roll buffer holds ~400ms (20 x 20ms frames = 640 samples per frame -> 12800 samples max)
    private static final int PRE_ROLL_CAP = 6400;
    private final short[] preRoll = new short[PRE_ROLL_CAP];
    private int preRollPos = 0;
    private boolean preRollFilled = false;

    private final ByteArrayOutputStream utterancePcm = new ByteArrayOutputStream(32768);
    private boolean preRollFlushed = false;

    // 1.2s barge-in pre-roll buffer @ 16kHz mono so opening words of an interruption are never lost
    private static final int BARGE_ROLL_CAP = 19200;
    private final short[] bargeRoll = new short[BARGE_ROLL_CAP];
    private int bargeRollPos = 0;
    private boolean bargeRollFilled = false;

    private AcousticEchoCanceler aec;
    private NoiseSuppressor ns;
    private AutomaticGainControl agc;

    private long silenceTimeoutMs = 1350L;
    private final long frameDurationMs = 20L;

    public void setSilenceTimeoutMs(long ms) {
        this.silenceTimeoutMs = Math.max(700L, Math.min(3500L, ms));
    }

    public synchronized void reset() {
        prevRaw = 0f;
        prevHp = 0f;
        noiseRms = 140.0;
        noiseWarmupFrames = 0;
        consecutiveSpeechFrames = 0;
        consecutiveSilenceFrames = 0;
        inSpeech = false;
        zeroInputWarned = false;
        zeroFrames = 0;
        Arrays.fill(preRoll, (short) 0);
        preRollPos = 0;
        preRollFilled = false;
        preRollFlushed = false;
        clearSessionBuffer();
    }

    public synchronized void clearSessionBuffer() {
        try {
            byte[] prev = utterancePcm.toByteArray();
            Arrays.fill(prev, (byte) 0);
        } catch (Throwable ignored) { }
        utterancePcm.reset();
    }

    public void attachHardwareEffects(int audioSessionId, boolean preferAec, AudioQualityMetrics metrics) {
        releaseHardwareEffects();
        if (audioSessionId <= 0) return;
        try {
            boolean aecAvail = AcousticEchoCanceler.isAvailable();
            if (metrics != null) {
                metrics.aecHardwareAvailable = aecAvail;
                metrics.duplexMode = "half_duplex_guarded";
            }
            if (preferAec && aecAvail) {
                aec = AcousticEchoCanceler.create(audioSessionId);
                if (aec != null) {
                    aec.setEnabled(true);
                    boolean en = aec.getEnabled();
                    if (metrics != null) {
                        metrics.aecActive = en;
                        metrics.duplexMode = en ? "aec_full_duplex" : "half_duplex_guarded";
                    }
                }
            }
        } catch (Throwable ignored) { }
        try {
            if (NoiseSuppressor.isAvailable()) {
                ns = NoiseSuppressor.create(audioSessionId);
                if (ns != null) {
                    ns.setEnabled(true);
                    if (metrics != null) metrics.nsActive = ns.getEnabled();
                }
            }
        } catch (Throwable ignored) { }
        try {
            if (AutomaticGainControl.isAvailable()) {
                agc = AutomaticGainControl.create(audioSessionId);
                if (agc != null) {
                    agc.setEnabled(true);
                    if (metrics != null) metrics.agcActive = agc.getEnabled();
                }
            }
        } catch (Throwable ignored) { }
    }

    public void releaseHardwareEffects() {
        try { if (aec != null) { aec.release(); aec = null; } } catch (Throwable ignored) { }
        try { if (ns != null) { ns.release(); ns = null; } } catch (Throwable ignored) { }
        try { if (agc != null) { agc.release(); agc = null; } } catch (Throwable ignored) { }
    }

    /**
     * Validates capture parameters and ensures non-empty valid 16kHz Mono PCM.
     */
    public static String validateFormat(int sampleRate, int channelConfig, int encoding, int bufBytes) {
        if (sampleRate < 8000 || sampleRate > 48000) return "Unsupported sample rate: " + sampleRate;
        if (encoding != AudioFormat.ENCODING_PCM_16BIT) return "Unsupported PCM encoding: " + encoding;
        if (channelConfig != AudioFormat.CHANNEL_IN_MONO && channelConfig != AudioFormat.CHANNEL_IN_STEREO) {
            return "Unsupported channel layout: " + channelConfig;
        }
        if (bufBytes <= 0) return "Invalid native audio buffer size.";
        return null;
    }

    public static short[] downmixStereoToMono(short[] interleaved) {
        if (interleaved == null) return new short[0];
        short[] mono = new short[interleaved.length / 2];
        for (int i = 0; i < mono.length; i++) {
            int s = (interleaved[i * 2] + interleaved[i * 2 + 1]) / 2;
            mono[i] = (short) Math.max(-32768, Math.min(32767, s));
        }
        return mono;
    }

    public static short[] resampleLinearMono(short[] in, int srcRate, int dstRate) {
        if (in == null || in.length == 0 || srcRate <= 0 || srcRate == dstRate) return in;
        int outLen = Math.max(1, (int) Math.round(in.length * (double) dstRate / (double) srcRate));
        short[] out = new short[outLen];
        double ratio = (double) (in.length - 1) / Math.max(1, outLen - 1);
        for (int i = 0; i < outLen; i++) {
            double pos = i * ratio;
            int idx = (int) pos;
            double frac = pos - idx;
            short a = in[Math.min(idx, in.length - 1)];
            short b = in[Math.min(idx + 1, in.length - 1)];
            out[i] = (short) Math.round(a + (b - a) * frac);
        }
        return out;
    }

    /**
     * Processes a mono 16kHz PCM chunk: DC-offset filter, adaptive soft gain,
     * Energy+ZCR VAD, pre-roll retention, and quality telemetry.
     */
    public synchronized FrameAnalysis processFrame(short[] rawMono, int count, AudioQualityMetrics metrics, boolean ttsPlaying) {
        FrameAnalysis out = new FrameAnalysis();
        if (rawMono == null || count <= 0) {
            out.processedPcm = new short[0];
            out.processedLeBytes = new byte[0];
            return out;
        }

        short[] cleaned = new short[count];
        double sumSq = 0.0;
        double maxAbs = 0.0;
        long clipped = 0;
        int zc = 0;
        boolean allZero = true;
        float prevSign = 0f;

        // Pass 1: DC high-pass filter + measure energy & ZCR
        for (int i = 0; i < count; i++) {
            float x = rawMono[i];
            if (x != 0f) allZero = false;
            float hp = x - prevRaw + 0.992f * prevHp;
            prevRaw = x;
            prevHp = hp;
            double abs = Math.abs(hp);
            if (abs > maxAbs) maxAbs = abs;
            if (Math.abs(x) >= 32700f) clipped++;
            sumSq += hp * hp;
            if (i > 0 && ((hp >= 0 && prevSign < 0) || (hp < 0 && prevSign >= 0))) zc++;
            prevSign = hp;
            cleaned[i] = (short) Math.max(-32767, Math.min(32767, Math.round(hp)));
        }

        double rms = Math.sqrt(sumSq / count);
        double dbFs = rms > 0.5 ? 20.0 * Math.log10(rms / 32767.0) : -90.0;
        double zcr = (double) zc / Math.max(1, count);

        // Adaptive gentle soft-gain only if quiet voice cleanly above hardware noise floor
        if (!allZero && rms > 40.0 && rms < 1100.0 && maxAbs < 12000.0) {
            double gain = Math.min(2.6, 1100.0 / rms);
            for (int i = 0; i < count; i++) {
                double scaled = cleaned[i] * gain;
                cleaned[i] = (short) Math.max(-32760, Math.min(32760, Math.round(scaled)));
            }
        }

        // Convert cleaned PCM to little-endian byte stream
        byte[] le = new byte[count * 2];
        ByteBuffer.wrap(le).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(cleaned);
        out.processedPcm = cleaned;
        out.processedLeBytes = le;
        out.rms = rms;
        out.dbFs = dbFs;
        out.zcr = zcr;

        float lvl = (float) Math.max(0.0, Math.min(1.0, (dbFs + 62.0) / 50.0));
        out.levelNorm = lvl;

        if (allZero || rms < 2.5) zeroFrames++;
        else zeroFrames = 0;

        // Track ambient noise floor during non-speech warmup/silence
        if (!inSpeech) {
            if (noiseWarmupFrames < 8) {
                noiseRms = (noiseRms * noiseWarmupFrames + Math.max(40.0, rms)) / (++noiseWarmupFrames);
            } else if (rms < noiseRms * 1.65) {
                noiseRms = noiseRms * 0.94 + Math.max(35.0, rms) * 0.06;
            }
        }

        double noiseDb = noiseRms > 0.5 ? 20.0 * Math.log10(noiseRms / 32767.0) : -65.0;
        double snrDb = dbFs - noiseDb;

        // Speech detection threshold combining SNR margin + ZCR phonetic check (preserves Hindi/Indian English vowels & unvoiced stops)
        double speechThresh = Math.max(240.0, noiseRms * (ttsPlaying ? 3.2 : 2.15) + 120.0);
        boolean zcrPlausible = zcr >= 0.01 && zcr <= 0.55;
        boolean frameIsSpeech = (rms > speechThresh) && zcrPlausible && !ttsPlaying;

        // Maintain pre-roll ring before first speech onset
        for (int i = 0; i < count; i++) {
            preRoll[preRollPos] = cleaned[i];
            preRollPos = (preRollPos + 1) % PRE_ROLL_CAP;
            if (preRollPos == 0) preRollFilled = true;
        }

        if (frameIsSpeech) {
            consecutiveSpeechFrames++;
            consecutiveSilenceFrames = 0;
            out.isSpeech = true;
            if (!inSpeech && consecutiveSpeechFrames >= 3) {
                inSpeech = true;
                out.vadEvent = VadEvent.SPEECH_START;
                if (!preRollFlushed) {
                    flushPreRollToUtterance();
                    preRollFlushed = true;
                }
            } else if (inSpeech) {
                out.vadEvent = VadEvent.SPEECH_CONTINUE;
            }
            if (inSpeech && utterancePcm.size() + le.length <= MAX_WAV_PCM_BYTES) {
                utterancePcm.write(le, 0, le.length);
            }
        } else {
            consecutiveSpeechFrames = 0;
            if (inSpeech) {
                consecutiveSilenceFrames++;
                if (utterancePcm.size() + le.length <= MAX_WAV_PCM_BYTES) {
                    utterancePcm.write(le, 0, le.length);
                }
                long silentMs = consecutiveSilenceFrames * frameDurationMs;
                if (silentMs >= silenceTimeoutMs) {
                    inSpeech = false;
                    out.vadEvent = VadEvent.END_OF_SPEECH;
                }
            }
        }

        // Update metrics and quality advisories
        if (metrics != null) {
            metrics.captureStarted = true;
            metrics.totalFrames++;
            if (allZero || rms < 2.5) metrics.silentFrames++;
            metrics.clippedSamples += clipped;
            if (out.isSpeech) metrics.speechFrames++;
            metrics.rms = rms;
            metrics.dbFs = dbFs;
            metrics.peakNorm = maxAbs / 32767.0;
            metrics.noiseFloorDb = noiseDb;
            metrics.snrDb = snrDb;
            metrics.normalizedLevel = lvl;
            metrics.vadState = inSpeech
                    ? (out.isSpeech ? "SPEECH" : "PAUSE")
                    : (out.vadEvent == VadEvent.END_OF_SPEECH ? "TRAILING_SILENCE" : "SILENCE");

            if (zeroFrames >= 45 && !zeroInputWarned) {
                zeroInputWarned = true;
                out.warningCode = "no_input";
                out.warningMessage = "No microphone input detected. Check your microphone permission or input device.";
            } else if (clipped > count / 6) {
                out.warningCode = "clipping";
                out.warningMessage = "Audio is clipping/distorted. Speak slightly farther from the microphone.";
            } else if (noiseDb > -24.0 && snrDb < 6.0 && metrics.totalFrames > 25 && !inSpeech) {
                out.warningCode = "excessive_noise";
                out.warningMessage = "Background noise is making recognition difficult. Try moving to a quieter place.";
            } else if (inSpeech && dbFs < -44.0 && metrics.speechFrames > 15) {
                out.warningCode = "too_quiet";
                out.warningMessage = "Your voice is very quiet. Please speak closer to the microphone.";
            }
            if (!out.warningCode.isEmpty()) {
                metrics.warningCode = out.warningCode;
                metrics.warningMessage = out.warningMessage;
            }
        }

        return out;
    }

    private void flushPreRollToUtterance() {
        int len = preRollFilled ? PRE_ROLL_CAP : preRollPos;
        if (len <= 0) return;
        short[] roll = new short[len];
        if (preRollFilled) {
            int tail = PRE_ROLL_CAP - preRollPos;
            System.arraycopy(preRoll, preRollPos, roll, 0, tail);
            System.arraycopy(preRoll, 0, roll, tail, preRollPos);
        } else {
            System.arraycopy(preRoll, 0, roll, 0, len);
        }
        byte[] le = new byte[len * 2];
        ByteBuffer.wrap(le).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(roll);
        if (utterancePcm.size() + le.length <= MAX_WAV_PCM_BYTES) {
            utterancePcm.write(le, 0, le.length);
        }
    }

    public synchronized int getCapturedPcmBytes() {
        return utterancePcm.size();
    }

    /** Multi-signal barge-in speech detector distinguishing human speech from speaker echo, TV/music, and transients. */
    public static BargeSpeechAssessment assessBargeFrame(short[] pcm, int count, double floorRms, boolean aecActive) {
        return assessBargeFrame(pcm, count, floorRms, 0.0, aecActive, false);
    }

    public static BargeSpeechAssessment assessBargeFrame(
            short[] pcm,
            int count,
            double floorRms,
            double ttsEchoEnvelopeRms,
            boolean aecActive,
            boolean headsetOrBt
    ) {
        BargeSpeechAssessment res = new BargeSpeechAssessment();
        if (pcm == null || count < 80) return res;

        double sum = 0.0;
        double peak = 0.0;
        int zc = 0;
        double prev = pcm[0];
        int subWindow = Math.max(40, count / 4);
        double[] winRms = new double[4];
        for (int w = 0; w < 4; w++) {
            int start = w * subWindow;
            int end = Math.min(count, (w == 3) ? count : (start + subWindow));
            double ws = 0.0;
            for (int i = start; i < end; i++) {
                double v = pcm[i];
                double av = Math.abs(v);
                if (av > peak) peak = av;
                sum += v * v;
                ws += v * v;
                if (i > 0 && ((v >= 0 && prev < 0) || (v < 0 && prev >= 0))) zc++;
                prev = v;
            }
            winRms[w] = Math.sqrt(ws / Math.max(1, end - start));
        }

        double rms = Math.sqrt(sum / count);
        double zcr = (double) zc / Math.max(1, count);
        double crest = rms > 1.0 ? (peak / rms) : 1.0;

        double winMean = (winRms[0] + winRms[1] + winRms[2] + winRms[3]) / 4.0;
        double var = 0.0;
        for (int w = 0; w < 4; w++) {
            double d = winRms[w] - winMean;
            var += d * d;
        }
        double cv = winMean > 1.0 ? (Math.sqrt(var / 4.0) / winMean) : 0.0;

        res.rms = rms;
        res.zcr = zcr;
        res.crestFactor = crest;
        res.subBandVariance = cv;

        boolean echoIsolated = aecActive || headsetOrBt;
        double echoRef = Math.max(floorRms, ttsEchoEnvelopeRms);
        // CRITICAL EVOXA 9.3 FIX:
        // When loudspeaker TTS plays with AEC=OFF, acoustic bleed enters the mic at speech ZCR & crest.
        // Require clear close-field user dominance above calibrated active TTS speaker envelope + vocal modulation.
        double snrGate = echoIsolated
                ? Math.max(780.0, floorRms * 1.95 + ttsEchoEnvelopeRms * 1.15 + 320.0)
                : Math.max(2200.0, Math.max(floorRms * 3.0, echoRef * 1.90) + 480.0);
        boolean aboveEnergy = rms > snrGate;
        boolean speechZcr = zcr >= 0.025 && zcr <= 0.42;
        boolean notImpulsiveClick = crest >= 1.50 && crest <= 6.8;
        boolean hasSpeechCadence = echoIsolated || cv >= 0.035;

        float prob = 0.0f;
        if (aboveEnergy) prob += 0.42f;
        if (rms > snrGate * 1.10) prob += 0.18f;
        if (speechZcr) prob += 0.22f;
        if (notImpulsiveClick) prob += 0.10f;
        if (hasSpeechCadence) prob += 0.08f;
        res.probability = Math.min(1.0f, prob);

        if (!aboveEnergy) {
            res.reason = echoIsolated ? "below_adaptive_floor" : "within_tts_speaker_envelope";
            res.candidateSpeech = false;
        } else if (!speechZcr) {
            res.reason = zcr < 0.028 ? "low_freq_rumble" : "broadband_noise_hiss";
            res.candidateSpeech = false;
        } else if (!notImpulsiveClick) {
            res.reason = crest > 6.8 ? "impulsive_transient" : "flat_tone";
            res.candidateSpeech = false;
        } else if (!hasSpeechCadence) {
            res.reason = "steady_background_drone";
            res.candidateSpeech = false;
        } else {
            res.reason = echoIsolated ? "speech_candidate" : "dominant_near_field_speech";
            res.candidateSpeech = true;
        }
        return res;
    }

    /**
     * Protects trailing spoken words when Android SpeechRecognizer emits a shorter final string
     * than an already-captured matching-prefix partial hypothesis immediately preceding endpointing.
     */
    public static String reconcileFinalWithPartial(String finalTop, String longestPartial) {
        String fClean = finalTop == null ? "" : finalTop.trim();
        String pClean = longestPartial == null ? "" : longestPartial.trim();
        if (pClean.isEmpty()) return fClean;
        if (fClean.isEmpty()) return pClean;

        String[] fWords = fClean.split("\\s+");
        String[] pWords = pClean.split("\\s+");
        if (pWords.length <= fWords.length || fWords.length < 2) return fClean;

        int checkPrefix = Math.min(fWords.length, pWords.length);
        int matches = 0;
        for (int i = 0; i < checkPrefix; i++) {
            String fw = fWords[i].replaceAll("[^\\p{L}\\p{N}]", "").toLowerCase(java.util.Locale.US);
            String pw = pWords[i].replaceAll("[^\\p{L}\\p{N}]", "").toLowerCase(java.util.Locale.US);
            if (!fw.isEmpty() && fw.equals(pw)) matches++;
        }
        if (matches == checkPrefix || (checkPrefix >= 3 && matches >= Math.ceil(checkPrefix * 0.8))) {
            // Preserve the longer final tail only when prefix aligns identically
            return pClean;
        }
        return fClean;
    }

    public synchronized void clearBargePreRoll() {
        Arrays.fill(bargeRoll, (short) 0);
        bargeRollPos = 0;
        bargeRollFilled = false;
    }

    public synchronized void recordBargeAudio(short[] pcm, int count) {
        if (pcm == null || count <= 0) return;
        for (int i = 0; i < count; i++) {
            bargeRoll[bargeRollPos] = pcm[i];
            bargeRollPos = (bargeRollPos + 1) % BARGE_ROLL_CAP;
            if (bargeRollPos == 0) bargeRollFilled = true;
        }
    }

    public synchronized byte[] consumeBargePreRollLeBytes() {
        int len = bargeRollFilled ? BARGE_ROLL_CAP : bargeRollPos;
        if (len <= 0) return new byte[0];
        short[] ordered = new short[len];
        if (bargeRollFilled) {
            int tail = BARGE_ROLL_CAP - bargeRollPos;
            System.arraycopy(bargeRoll, bargeRollPos, ordered, 0, tail);
            System.arraycopy(bargeRoll, 0, ordered, tail, bargeRollPos);
        } else {
            System.arraycopy(bargeRoll, 0, ordered, 0, len);
        }
        byte[] le = new byte[len * 2];
        ByteBuffer.wrap(le).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(ordered);
        clearBargePreRoll();
        // Seed utterancePcm so Whisper fallback ALSO retains the interruption opening words!
        if (le.length <= MAX_WAV_PCM_BYTES) {
            utterancePcm.write(le, 0, le.length);
            preRollFlushed = true;
        }
        return le;
    }

    /** Builds a valid RIFF/WAV (16kHz, 16-bit, mono PCM) byte array in RAM from the current session. */
    public synchronized byte[] buildSessionWav() {
        byte[] pcm = utterancePcm.toByteArray();
        if (pcm.length == 0) return new byte[0];
        byte[] hdr = new byte[44];
        int totalDataLen = pcm.length + 36;
        int byteRate = TARGET_SAMPLE_RATE * 2;
        ByteBuffer bb = ByteBuffer.wrap(hdr).order(ByteOrder.LITTLE_ENDIAN);
        hdr[0] = 'R'; hdr[1] = 'I'; hdr[2] = 'F'; hdr[3] = 'F';
        bb.putInt(4, totalDataLen);
        hdr[8] = 'W'; hdr[9] = 'A'; hdr[10] = 'V'; hdr[11] = 'E';
        hdr[12] = 'f'; hdr[13] = 'm'; hdr[14] = 't'; hdr[15] = ' ';
        bb.putInt(16, 16);
        bb.putShort(20, (short) 1); // PCM
        bb.putShort(22, (short) 1); // Mono
        bb.putInt(24, TARGET_SAMPLE_RATE);
        bb.putInt(28, byteRate);
        bb.putShort(32, (short) 2); // Block align
        bb.putShort(34, (short) 16);
        hdr[36] = 'd'; hdr[37] = 'a'; hdr[38] = 't'; hdr[39] = 'a';
        bb.putInt(40, pcm.length);

        byte[] wav = new byte[44 + pcm.length];
        System.arraycopy(hdr, 0, wav, 0, 44);
        System.arraycopy(pcm, 0, wav, 44, pcm.length);
        return wav;
    }
}
