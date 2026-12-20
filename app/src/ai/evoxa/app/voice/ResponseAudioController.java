package ai.evoxa.app.voice;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import java.util.Locale;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Centralized coordinator for ALL EVOXA voice output (Main App TTS, Digital Assistant TTS,
 * VRM Lip-Sync coordination, and Gemini Live 24 kHz PCM streaming {@link AudioTrack}).
 *
 * <p>Guarantees: only one playback engine speaks at a time, audio focus is managed cleanly,
 * old/cancelled TTS callbacks are rejected by generation ID, and confirmed interruptions flush
 * active playback immediately.</p>
 */
public final class ResponseAudioController {

    /** Output route classification used for echo-cancellation thresholds. */
    public enum OutputRoute {
        SPEAKER("speaker"),
        EARPIECE("earpiece"),
        WIRED_HEADSET("wired_headset"),
        BLUETOOTH_A2DP("bluetooth_a2dp"),
        BLUETOOTH_SCO("bluetooth_sco");

        private final String id;

        OutputRoute(String id) {
            this.id = id;
        }

        public String id() {
            return id;
        }

        public boolean isHeadset() {
            return this == WIRED_HEADSET || this == BLUETOOTH_A2DP || this == BLUETOOTH_SCO;
        }
    }

    /** Lifecycle listener for TTS or streamed audio playback. */
    public interface PlaybackListener {
        void onPlaybackStarted(long playbackGenId, String utteranceId);
        void onPlaybackLevel(long playbackGenId, float levelNorm, double rmsDb);
        void onPlaybackCompleted(long playbackGenId, String utteranceId);
        void onPlaybackInterrupted(long playbackGenId, String reason);
        void onPlaybackError(long playbackGenId, String message);
    }

    public static final int LIVE_OUTPUT_SAMPLE_RATE_HZ = 24000;

    private final Context appCtx;
    private final AudioManager audioManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object stateLock = new Object();
    private final Object trackLock = new Object();

    private final AtomicLong generationSeq = new AtomicLong(1L);
    private volatile long activeGenerationId = 0L;
    private volatile boolean playbackActive = false;
    private volatile double currentPlaybackRmsDb = -90.0;
    private volatile long lastPlaybackStoppedAtMs = 0L;

    private TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsInitializing = false;
    private volatile String activeUtteranceId = "";
    private volatile PlaybackListener activeListener;

    private AudioFocusRequest focusRequest;
    private final AudioManager.OnAudioFocusChangeListener focusChangeListener = focusChange -> {
        if (focusChange == AudioManager.AUDIOFOCUS_LOSS
                || focusChange == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            stopAndCancelAll("audio_focus_lost");
        }
    };

    // Live 24 kHz PCM streaming pipeline
    private AudioTrack liveTrack;
    private Thread liveThread;
    private BlockingQueue<byte[]> liveQueue;
    private final AtomicBoolean liveStreamOpen = new AtomicBoolean(false);
    private volatile long liveGenerationId = 0L;

    public ResponseAudioController(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.audioManager = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
        ensureTtsInitialized(null);
    }

    /** Initializes shared {@link TextToSpeech} lazily once per process. */
    public void ensureTtsInitialized(final Runnable onReady) {
        synchronized (stateLock) {
            if (ttsReady && tts != null) {
                if (onReady != null) mainHandler.post(onReady);
                return;
            }
            if (ttsInitializing && tts != null) {
                if (onReady != null) mainHandler.postDelayed(onReady, 220L);
                return;
            }
            ttsInitializing = true;
            try {
                tts = new TextToSpeech(appCtx, status -> {
                    synchronized (stateLock) {
                        ttsInitializing = false;
                        ttsReady = (status == TextToSpeech.SUCCESS);
                        if (ttsReady && tts != null) {
                            attachTtsListener(tts);
                        }
                    }
                    if (onReady != null) mainHandler.post(onReady);
                });
            } catch (Throwable t) {
                ttsInitializing = false;
                ttsReady = false;
            }
        }
    }

    private void attachTtsListener(TextToSpeech engine) {
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                PlaybackListener cb;
                long gen;
                synchronized (stateLock) {
                    if (!isCurrentUtteranceLocked(utteranceId)) return;
                    playbackActive = true;
                    currentPlaybackRmsDb = -20.0; // Conservative speaker energy reference during active TTS
                    cb = activeListener;
                    gen = activeGenerationId;
                }
                if (cb != null) {
                    cb.onPlaybackStarted(gen, utteranceId);
                    cb.onPlaybackLevel(gen, 0.45f, -20.0);
                }
            }

            @Override
            public void onDone(String utteranceId) {
                PlaybackListener cb;
                long gen;
                synchronized (stateLock) {
                    if (!isCurrentUtteranceLocked(utteranceId)) return;
                    playbackActive = false;
                    currentPlaybackRmsDb = -90.0;
                    lastPlaybackStoppedAtMs = System.currentTimeMillis();
                    activeUtteranceId = "";
                    cb = activeListener;
                    gen = activeGenerationId;
                }
                abandonFocusSafe();
                if (cb != null) {
                    cb.onPlaybackLevel(gen, 0f, -90.0);
                    cb.onPlaybackCompleted(gen, utteranceId);
                }
            }

            @Override
            @SuppressWarnings("deprecation")
            public void onError(String utteranceId) {
                onError(utteranceId, TextToSpeech.ERROR);
            }

            @Override
            public void onError(String utteranceId, int errorCode) {
                PlaybackListener cb;
                long gen;
                synchronized (stateLock) {
                    if (!isCurrentUtteranceLocked(utteranceId)) return;
                    playbackActive = false;
                    currentPlaybackRmsDb = -90.0;
                    lastPlaybackStoppedAtMs = System.currentTimeMillis();
                    activeUtteranceId = "";
                    cb = activeListener;
                    gen = activeGenerationId;
                }
                abandonFocusSafe();
                if (cb != null) {
                    cb.onPlaybackError(gen, "TTS error code " + errorCode);
                }
            }

            @Override
            public void onStop(String utteranceId, boolean interrupted) {
                synchronized (stateLock) {
                    if (!isCurrentUtteranceLocked(utteranceId)) return;
                    playbackActive = false;
                    currentPlaybackRmsDb = -90.0;
                    lastPlaybackStoppedAtMs = System.currentTimeMillis();
                    activeUtteranceId = "";
                }
                abandonFocusSafe();
            }
        });
    }

    /** Speaks text via the single authoritative TTS queue, stopping any previous TTS or Live playback. */
    public long speakText(
            final String text,
            final String langTag,
            final float rate,
            final float pitch,
            final String voiceName,
            final PlaybackListener listener
    ) {
        final String clean = text == null ? "" : text.trim();
        if (clean.isEmpty()) return 0L;

        // Preempt any old utterance or active Gemini Live audio stream atomically
        stopAndCancelAll("superseded_by_speak");

        final long genId = generationSeq.incrementAndGet();
        final String uttId = "evoxa-tts-" + genId;
        synchronized (stateLock) {
            this.activeGenerationId = genId;
            this.activeUtteranceId = uttId;
            this.activeListener = listener;
            this.playbackActive = true;
            this.currentPlaybackRmsDb = -20.0;
        }

        ensureTtsInitialized(() -> {
            synchronized (stateLock) {
                if (activeGenerationId != genId || !ttsReady || tts == null) {
                    if (activeGenerationId == genId && !ttsReady) {
                        playbackActive = false;
                        if (listener != null) listener.onPlaybackError(genId, "TTS engine unavailable.");
                    }
                    return;
                }
                try {
                    tts.setSpeechRate(Math.max(0.5f, Math.min(2.0f, rate > 0f ? rate : 1.0f)));
                    tts.setPitch(Math.max(0.5f, Math.min(1.8f, pitch > 0f ? pitch : 1.0f)));
                    applyLocaleAndVoice(tts, langTag, voiceName);
                } catch (Throwable ignored) { }

                requestFocusSafe();
                Bundle params = new Bundle();
                params.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
                int rc = tts.speak(clean, TextToSpeech.QUEUE_FLUSH, params, uttId);
                if (rc != TextToSpeech.SUCCESS) {
                    playbackActive = false;
                    activeUtteranceId = "";
                    abandonFocusSafe();
                    if (listener != null) listener.onPlaybackError(genId, "TextToSpeech.speak failed (" + rc + ")");
                }
            }
        });
        return genId;
    }

    /** Opens a dedicated 24 kHz PCM16 streaming {@link AudioTrack} generation for Gemini Live audio output. */
    public long openLiveAudioStream(final PlaybackListener listener) {
        stopAndCancelAll("open_live_stream");
        final long genId = generationSeq.incrementAndGet();

        int minBuf = AudioTrack.getMinBufferSize(
                LIVE_OUTPUT_SAMPLE_RATE_HZ, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bufSize = Math.max(8192, minBuf * 2);

        AudioTrack track = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setSampleRate(LIVE_OUTPUT_SAMPLE_RATE_HZ)
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setBufferSizeInBytes(bufSize)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();

        final BlockingQueue<byte[]> q = new LinkedBlockingQueue<>();
        synchronized (stateLock) {
            this.activeGenerationId = genId;
            this.liveGenerationId = genId;
            this.activeListener = listener;
            this.playbackActive = false;
            this.currentPlaybackRmsDb = -90.0;
        }
        synchronized (trackLock) {
            this.liveTrack = track;
            this.liveQueue = q;
            this.liveStreamOpen.set(true);
        }

        requestFocusSafe();
        try { track.play(); } catch (Throwable ignored) { }

        Thread t = new Thread(() -> {
            try {
                while (liveStreamOpen.get() && liveGenerationId == genId) {
                    byte[] pcm = q.take();
                    if (!liveStreamOpen.get() || liveGenerationId != genId) break;
                    if (pcm.length == 0) continue;

                    double rmsDb = computePcm16Db(pcm, pcm.length);
                    float norm = (float) Math.max(0.0, Math.min(1.0, (rmsDb + 58.0) / 42.0));
                    boolean becameActive = false;
                    PlaybackListener cb;
                    synchronized (stateLock) {
                        if (activeGenerationId != genId) continue;
                        if (!playbackActive) becameActive = true;
                        playbackActive = true;
                        currentPlaybackRmsDb = rmsDb;
                        cb = activeListener;
                    }
                    if (cb != null) {
                        if (becameActive) cb.onPlaybackStarted(genId, "live-stream-" + genId);
                        cb.onPlaybackLevel(genId, norm, rmsDb);
                    }

                    synchronized (trackLock) {
                        AudioTrack tr = liveTrack;
                        if (tr != null && liveGenerationId == genId) {
                            if (tr.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) {
                                try { tr.play(); } catch (Throwable ignored) { }
                            }
                            tr.write(pcm, 0, pcm.length);
                        }
                    }
                }
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            } finally {
                releaseLiveTrackLocked(genId);
            }
        }, "EvoxaLiveOut-" + genId);
        t.start();
        synchronized (trackLock) {
            this.liveThread = t;
        }
        return genId;
    }

    /** Enqueues 24 kHz mono PCM16 bytes into the active Gemini Live {@link AudioTrack} stream. */
    public void enqueueLiveAudioChunk(long genId, byte[] pcm24kLe) {
        if (pcm24kLe == null || pcm24kLe.length == 0) return;
        BlockingQueue<byte[]> q;
        synchronized (trackLock) {
            if (!liveStreamOpen.get() || liveGenerationId != genId) return;
            q = liveQueue;
        }
        if (q != null) q.offer(pcm24kLe);
    }

    /** Flushes queued Live audio immediately when server sends {@code interrupted:true} or barge-in confirms. */
    public void flushLiveTurnOutput(long genId, String reason) {
        BlockingQueue<byte[]> q;
        synchronized (trackLock) {
            if (!liveStreamOpen.get() || liveGenerationId != genId) return;
            q = liveQueue;
        }
        if (q != null) q.clear();

        synchronized (trackLock) {
            if (liveTrack != null && liveGenerationId == genId) {
                try {
                    liveTrack.pause();
                    liveTrack.flush();
                    liveTrack.play();
                } catch (Throwable ignored) { }
            }
        }
        PlaybackListener cb;
        synchronized (stateLock) {
            if (activeGenerationId != genId) return;
            playbackActive = false;
            currentPlaybackRmsDb = -90.0;
            lastPlaybackStoppedAtMs = System.currentTimeMillis();
            cb = activeListener;
        }
        if (cb != null) {
            cb.onPlaybackLevel(genId, 0f, -90.0);
            cb.onPlaybackInterrupted(genId, reason);
        }
    }

    /** Marks current Live model audio turn finished while keeping WebSocket playback stream open. */
    public void markLiveTurnAudioFinished(long genId) {
        PlaybackListener cb;
        synchronized (stateLock) {
            if (activeGenerationId != genId) return;
            playbackActive = false;
            currentPlaybackRmsDb = -90.0;
            lastPlaybackStoppedAtMs = System.currentTimeMillis();
            cb = activeListener;
        }
        if (cb != null) {
            cb.onPlaybackLevel(genId, 0f, -90.0);
        }
    }

    /**
     * Immediately stops all active TTS and Live PCM playback, invalidates pending generation callbacks,
     * releases audio focus, and notifies any current listener cleanly.
     */
    public void stopAndCancelAll(String reason) {
        long invalidatedGen;
        PlaybackListener prevCb;
        boolean wasActive;

        synchronized (stateLock) {
            invalidatedGen = activeGenerationId;
            wasActive = playbackActive;
            prevCb = activeListener;
            activeGenerationId = generationSeq.incrementAndGet(); // Fence out stale callbacks immediately
            activeUtteranceId = "";
            activeListener = null;
            playbackActive = false;
            currentPlaybackRmsDb = -90.0;
            if (wasActive) lastPlaybackStoppedAtMs = System.currentTimeMillis();
        }

        if (tts != null) {
            try { tts.stop(); } catch (Throwable ignored) { }
        }
        closeLiveStream();
        abandonFocusSafe();

        if (wasActive && prevCb != null && invalidatedGen > 0L) {
            prevCb.onPlaybackLevel(invalidatedGen, 0f, -90.0);
            prevCb.onPlaybackInterrupted(invalidatedGen, reason != null ? reason : "stopped");
        }
    }

    /** Closes any open Live {@link AudioTrack} worker. */
    public void closeLiveStream() {
        BlockingQueue<byte[]> q;
        Thread t;
        synchronized (trackLock) {
            liveStreamOpen.set(false);
            liveGenerationId = 0L;
            q = liveQueue;
            liveQueue = null;
            t = liveThread;
            liveThread = null;
        }
        if (q != null) {
            q.clear();
            q.offer(new byte[0]);
        }
        if (t != null && t != Thread.currentThread()) {
            try { t.join(250L); } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        releaseLiveTrackLocked(0L);
    }

    private void releaseLiveTrackLocked(long expectedGen) {
        synchronized (trackLock) {
            if (expectedGen != 0L && liveGenerationId == expectedGen && liveStreamOpen.get()) {
                return;
            }
            if (liveTrack != null) {
                try {
                    if (liveTrack.getPlayState() == AudioTrack.PLAYSTATE_PLAYING) {
                        liveTrack.pause();
                        liveTrack.flush();
                    }
                    liveTrack.stop();
                    liveTrack.release();
                } catch (Throwable ignored) { }
                liveTrack = null;
            }
        }
    }

    /** Returns true while assistant speech or trailing speaker decay (<220ms) is active. */
    public boolean isPlaybackOrEchoWindowActive() {
        synchronized (stateLock) {
            if (playbackActive) return true;
            return lastPlaybackStoppedAtMs > 0L
                    && (System.currentTimeMillis() - lastPlaybackStoppedAtMs) < 220L;
        }
    }

    public boolean isPlaybackActive() {
        return playbackActive;
    }

    public double getCurrentPlaybackRmsDb() {
        return playbackActive ? currentPlaybackRmsDb : -90.0;
    }

    /** Detects current Android audio output route accurately for AEC/echo decisions. */
    public OutputRoute detectOutputRoute() {
        if (audioManager == null) return OutputRoute.SPEAKER;
        try {
            if (audioManager.isBluetoothScoOn()) return OutputRoute.BLUETOOTH_SCO;
            AudioDeviceInfo[] outputs = audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo d : outputs) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) {
                    return OutputRoute.WIRED_HEADSET;
                }
                if (t == AudioDeviceInfo.TYPE_USB_HEADSET) {
                    return OutputRoute.WIRED_HEADSET;
                }
                if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        || (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                    return OutputRoute.BLUETOOTH_A2DP;
                }
            }
            if (!audioManager.isSpeakerphoneOn() && audioManager.getMode() == AudioManager.MODE_IN_COMMUNICATION) {
                return OutputRoute.EARPIECE;
            }
        } catch (Throwable ignored) { }
        return OutputRoute.SPEAKER;
    }

    /** Queries installed system TTS voices for Settings UI. */
    public Set<Voice> getAvailableVoices() {
        synchronized (stateLock) {
            if (ttsReady && tts != null) {
                try { return tts.getVoices(); } catch (Throwable ignored) { }
            }
        }
        return null;
    }

    public boolean isTtsReady() {
        return ttsReady;
    }

    public void shutdown() {
        stopAndCancelAll("shutdown");
        synchronized (stateLock) {
            if (tts != null) {
                try { tts.shutdown(); } catch (Throwable ignored) { }
                tts = null;
                ttsReady = false;
            }
        }
    }

    private boolean isCurrentUtteranceLocked(String uttId) {
        return uttId != null && !activeUtteranceId.isEmpty() && uttId.equals(activeUtteranceId);
    }

    private void requestFocusSafe() {
        if (audioManager == null) return;
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setWillPauseWhenDucked(false)
                    .setOnAudioFocusChangeListener(focusChangeListener)
                    .build();
            audioManager.requestAudioFocus(focusRequest);
        } catch (Throwable ignored) { }
    }

    private void abandonFocusSafe() {
        if (audioManager == null || focusRequest == null) return;
        try {
            audioManager.abandonAudioFocusRequest(focusRequest);
        } catch (Throwable ignored) { }
        focusRequest = null;
    }

    private static void applyLocaleAndVoice(TextToSpeech engine, String langTag, String voiceName) {
        if (voiceName != null && !voiceName.trim().isEmpty()) {
            try {
                Set<Voice> voices = engine.getVoices();
                if (voices != null) {
                    for (Voice v : voices) {
                        if (voiceName.equals(v.getName())) {
                            engine.setVoice(v);
                            return;
                        }
                    }
                }
            } catch (Throwable ignored) { }
        }
        Locale target = Locale.forLanguageTag((langTag == null || langTag.trim().isEmpty()) ? "en-IN" : langTag.trim());
        int res = engine.setLanguage(target);
        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
            if ("hi".equalsIgnoreCase(target.getLanguage()) || "en".equalsIgnoreCase(target.getLanguage())) {
                engine.setLanguage(new Locale("en", "IN"));
            }
        }
    }

    private static double computePcm16Db(byte[] pcm, int length) {
        int samples = length / 2;
        if (samples <= 0) return -90.0;
        double sumSq = 0.0;
        for (int i = 0; i + 1 < length; i += 2) {
            int lo = pcm[i] & 0xFF;
            int hi = pcm[i + 1];
            short s = (short) ((hi << 8) | lo);
            sumSq += (double) s * s;
        }
        double rms = Math.sqrt(sumSq / samples);
        return rms < 1.0 ? -90.0 : 20.0 * Math.log10(rms / 32768.0);
    }
}
