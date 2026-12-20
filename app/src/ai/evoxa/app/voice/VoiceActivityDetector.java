package ai.evoxa.app.voice;

/**
 * Pure-Java acoustic Voice Activity Detector and multi-stage interruption analyzer
 * operating exclusively on 16 kHz mono PCM16 frames.
 *
 * <p>Designed to avoid false triggers caused by single transient spikes, steady background
 * TV/music noise floors, or speaker TTS echo when hardware AEC is unavailable.</p>
 */
public final class VoiceActivityDetector {

    /**
     * Snapshot computed for one audio frame (typically 20 ms / 320 samples at 16 kHz).
     */
    public static final class FrameAnalysis {
        public final double rmsDb;
        public final double noiseFloorDb;
        public final double snrDb;
        public final double zeroCrossingRate;
        public final float normalizedLevel;
        public final boolean voiceBandZcr;
        public final boolean speechDetected;
        public final double speechProbability;

        public FrameAnalysis(double rmsDb, double noiseFloorDb, double snrDb,
                             double zeroCrossingRate, float normalizedLevel,
                             boolean voiceBandZcr, boolean speechDetected,
                             double speechProbability) {
            this.rmsDb = rmsDb;
            this.noiseFloorDb = noiseFloorDb;
            this.snrDb = snrDb;
            this.zeroCrossingRate = zeroCrossingRate;
            this.normalizedLevel = normalizedLevel;
            this.voiceBandZcr = voiceBandZcr;
            this.speechDetected = speechDetected;
            this.speechProbability = speechProbability;
        }
    }

    /**
     * Result of staged barge-in evaluation while assistant audio/thinking is active.
     */
    public static final class InterruptionDecision {
        public final boolean candidateActive;
        public final boolean confirmed;
        public final int consecutiveVoiceMs;
        public final double marginAbovePlaybackDb;
        public final String reason;

        public InterruptionDecision(boolean candidateActive, boolean confirmed,
                                    int consecutiveVoiceMs, double marginAbovePlaybackDb,
                                    String reason) {
            this.candidateActive = candidateActive;
            this.confirmed = confirmed;
            this.consecutiveVoiceMs = consecutiveVoiceMs;
            this.marginAbovePlaybackDb = marginAbovePlaybackDb;
            this.reason = reason;
        }
    }

    private static final double MIN_ZCR_SPEECH = 0.014;
    private static final double MAX_ZCR_SPEECH = 0.43;

    private double noiseFloorDb = -52.0;
    private double longTermFloorDb = -54.0;
    private int hangoverFrames = 0;
    private int bargeVoicedFrames = 0;
    private int bargeSilenceFrames = 0;
    private double bargeCumulativeProb = 0.0;
    private int transientSpikeCount = 0;

    /** Resets VAD and interruption persistence counters for a fresh turn or session. */
    public synchronized void resetTurn() {
        hangoverFrames = 0;
        bargeVoicedFrames = 0;
        bargeSilenceFrames = 0;
        bargeCumulativeProb = 0.0;
        transientSpikeCount = 0;
    }

    /** Resets both adaptive noise floors and turn counters on hardware stream reopen. */
    public synchronized void resetAll() {
        noiseFloorDb = -52.0;
        longTermFloorDb = -54.0;
        resetTurn();
    }

    /** Evaluates a PCM16 frame for normal speech activity (used during listening). */
    public synchronized FrameAnalysis analyzeFrame(short[] pcm, int length, boolean adaptNoiseFloor) {
        if (pcm == null || length <= 0) {
            return new FrameAnalysis(-90.0, noiseFloorDb, 0.0, 0.0, 0f, false, false, 0.0);
        }
        int safeLen = Math.min(pcm.length, length);
        double sumSq = 0.0;
        int zcrCrossings = 0;
        short prev = pcm[0];
        for (int i = 0; i < safeLen; i++) {
            short s = pcm[i];
            sumSq += (double) s * s;
            if (i > 0 && ((s >= 0 && prev < 0) || (s < 0 && prev >= 0))) {
                zcrCrossings++;
            }
            prev = s;
        }
        double rms = Math.sqrt(sumSq / safeLen);
        double rmsDb = (rms < 1.0) ? -90.0 : 20.0 * Math.log10(rms / 32768.0);
        double zcr = safeLen > 1 ? (double) zcrCrossings / (safeLen - 1) : 0.0;
        boolean voiceZcr = zcr >= MIN_ZCR_SPEECH && zcr <= MAX_ZCR_SPEECH;

        double snrBefore = rmsDb - noiseFloorDb;
        // Adapt noise floor slowly only on non-speech frames so TV/chatter doesn't raise floor permanently
        // while steady AC/fan hum is tracked properly.
        if (adaptNoiseFloor) {
            if (rmsDb < noiseFloorDb + 5.0 || (!voiceZcr && snrBefore < 10.0)) {
                double rate = rmsDb < noiseFloorDb ? 0.12 : 0.025;
                noiseFloorDb = clamp((1.0 - rate) * noiseFloorDb + rate * rmsDb, -72.0, -24.0);
            }
            if (rmsDb < longTermFloorDb + 8.0) {
                longTermFloorDb = clamp(0.992 * longTermFloorDb + 0.008 * rmsDb, -74.0, -26.0);
            }
        }

        double snrDb = rmsDb - noiseFloorDb;
        boolean energyAboveGate = snrDb >= 8.5 && rmsDb > -44.0;
        boolean instantSpeech = energyAboveGate && voiceZcr;

        if (instantSpeech) {
            hangoverFrames = 8; // ~160ms hangover for 20ms frames
        } else if (hangoverFrames > 0 && snrDb >= 5.0 && rmsDb > -48.0) {
            hangoverFrames--;
        } else {
            hangoverFrames = 0;
        }

        double prob = clamp((snrDb - 4.0) / 14.0, 0.0, 1.0);
        if (!voiceZcr) prob *= 0.35;
        boolean active = instantSpeech || hangoverFrames > 0;
        float normalizedLevel = (float) clamp((rmsDb + 58.0) / 42.0, 0.0, 1.0);

        return new FrameAnalysis(rmsDb, noiseFloorDb, snrDb, zcr, normalizedLevel, voiceZcr, active, prob);
    }

    /**
     * Multi-stage interruption detector:
     * Stage A (Candidate): 2 consecutive voice-band frames above dynamic playback gate.
     * Stage B (Confirmation): sustained speech persistence (~180ms with AEC/headset, ~260ms loudspeaker),
     * rejecting single-spike clicks/claps and speaker TTS bleed.
     */
    public synchronized InterruptionDecision evaluateBargeIn(
            FrameAnalysis frame,
            int frameDurationMs,
            boolean playbackActive,
            double playbackRmsDb,
            boolean aecActive,
            boolean headsetConnected,
            boolean hasPartialSpeechHint
    ) {
        if (frame == null) {
            return new InterruptionDecision(false, false, 0, -90.0, "no_frame");
        }
        int stepMs = Math.max(10, frameDurationMs);

        // Required energy margin above current TTS / Live audio playback output:
        // When headset is connected or hardware AEC is verified active, echo leakage is low.
        // On raw loudspeaker without verified AEC, require stronger speaker-over-TTS margin.
        double effectivePlaybackFloor = playbackActive ? playbackRmsDb : -65.0;
        double requiredPlaybackMarginDb;
        if (!playbackActive) {
            requiredPlaybackMarginDb = 0.0;
        } else if (headsetConnected) {
            requiredPlaybackMarginDb = 4.0;
        } else if (aecActive) {
            requiredPlaybackMarginDb = 6.5;
        } else {
            requiredPlaybackMarginDb = 11.5;
        }

        double marginAbovePlayback = frame.rmsDb - effectivePlaybackFloor;
        double minAbsoluteDb = playbackActive && !headsetConnected && !aecActive ? -28.0 : -36.0;
        boolean passesAcousticGate =
                frame.voiceBandZcr
                        && frame.snrDb >= (playbackActive ? 10.0 : 8.5)
                        && frame.rmsDb >= minAbsoluteDb
                        && (!playbackActive || marginAbovePlayback >= requiredPlaybackMarginDb);

        if (passesAcousticGate) {
            bargeVoicedFrames++;
            bargeSilenceFrames = 0;
            bargeCumulativeProb += Math.max(0.25, frame.speechProbability);
        } else {
            bargeSilenceFrames++;
            if (bargeVoicedFrames > 0 && bargeVoicedFrames <= 2 && bargeSilenceFrames >= 1) {
                // Likely transient noise / tap / mic handling thump
                transientSpikeCount++;
            }
            if (bargeSilenceFrames >= 3) {
                bargeVoicedFrames = Math.max(0, bargeVoicedFrames - 2);
                bargeCumulativeProb = Math.max(0.0, bargeCumulativeProb - 1.0);
                if (bargeVoicedFrames == 0) {
                    bargeCumulativeProb = 0.0;
                }
            }
        }

        int voicedMs = bargeVoicedFrames * stepMs;
        int requiredConfirmMs = (!playbackActive) ? 140
                : (headsetConnected ? 160
                : (aecActive ? 180 : 260));
        if (hasPartialSpeechHint && voicedMs >= 120) {
            requiredConfirmMs = Math.min(requiredConfirmMs, 140);
        }
        // If recent transients occurred without sustained syllables, require an extra 60ms persistence
        if (transientSpikeCount >= 2 && !hasPartialSpeechHint) {
            requiredConfirmMs += 60;
        }

        boolean candidate = bargeVoicedFrames >= 2;
        boolean confirmed = voicedMs >= requiredConfirmMs && bargeCumulativeProb >= (aecActive || headsetConnected ? 3.5 : 5.0);

        String reason;
        if (confirmed) {
            reason = playbackActive
                    ? (headsetConnected ? "headset_sustained_speech" : (aecActive ? "aec_sustained_speech" : "loudspeaker_over_tts_speech"))
                    : "thinking_speech_detected";
        } else if (candidate) {
            reason = "candidate_verifying_persistence";
        } else if (!frame.voiceBandZcr && frame.snrDb > 10.0) {
            reason = "non_speech_spectrum_rejected";
        } else if (playbackActive && marginAbovePlayback < requiredPlaybackMarginDb) {
            reason = "below_tts_echo_guard";
        } else {
            reason = "noise_floor";
        }

        return new InterruptionDecision(candidate, confirmed, voicedMs, marginAbovePlayback, reason);
    }

    /** Returns current adaptive background noise floor in dBFS. */
    public synchronized double getNoiseFloorDb() {
        return noiseFloorDb;
    }

    private static double clamp(double v, double lo, double hi) {
        return Math.max(lo, Math.min(hi, v));
    }
}
