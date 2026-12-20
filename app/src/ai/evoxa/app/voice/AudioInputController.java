package ai.evoxa.app.voice;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.speech.RecognitionListener;
import android.speech.SpeechRecognizer;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import ai.evoxa.app.hearing.AudioQualityMetrics;

/**
 * Authoritative single-owner controller for Android microphone hardware.
 *
 * <p>Guarantees that only ONE capture component ({@link SpeechRecognizer}, Live PCM {@link AudioRecord},
 * Echo/Barge monitor {@link AudioRecord}, or Offline/Eco capture) holds the microphone at any instant.
 * Enforces complete teardown and confirmation before starting a different owner.</p>
 */
public final class AudioInputController {

    /** Exclusive microphone owner categories. */
    public enum MicOwner {
        NONE("none"),
        SPEECH_RECOGNIZER("speech_recognizer"),
        PCM_LIVE("pcm_live_stream"),
        PCM_ECO_BARGE("pcm_barge_monitor"),
        PCM_CLOUD_WHISPER("pcm_cloud_whisper");

        private final String id;

        MicOwner(String id) {
            this.id = id;
        }

        public String id() {
            return id;
        }
    }

    /** Callback receiving 16 kHz PCM16 frames from {@link AudioRecord}. */
    public interface PcmFrameListener {
        void onPcmFrame(long leaseId, AudioProcessingPipeline.ProcessedFrame frame);
        void onCaptureStopped(long leaseId, String reason);
        void onCaptureError(long leaseId, String errorCode, String message);
    }

    public static final int SAMPLE_RATE_HZ = 16000;
    private static final int FRAME_SAMPLES = 320; // 20ms at 16 kHz = 640 bytes PCM16

    private final Context appCtx;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object leaseLock = new Object();

    private MicOwner currentOwner = MicOwner.NONE;
    private long activeLeaseId = 0L;
    private boolean headsetConnected = false;
    private boolean bluetoothScoStarted = false;

    private AudioRecord audioRecord;
    private Thread captureThread;
    private final AtomicBoolean captureRunning = new AtomicBoolean(false);

    private SpeechRecognizer activeRecognizer;
    private AudioProcessingPipeline activePipeline;

    public AudioInputController(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
    }

    /** Checks runtime RECORD_AUDIO permission safely. */
    public boolean hasMicPermission() {
        return appCtx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    /** Returns true if a wired/USB/Bluetooth headset is currently connected for safer duplex audio. */
    public boolean isHeadsetOrExternalMicConnected() {
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            AudioDeviceInfo[] devs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
            for (AudioDeviceInfo d : devs) {
                int t = d.getType();
                if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET
                        || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES
                        || t == AudioDeviceInfo.TYPE_USB_HEADSET
                        || t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                        || t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) {
                    return true;
                }
                if (Build.VERSION.SDK_INT >= 31 && t == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                    return true;
                }
            }
        } catch (Throwable ignored) { }
        return false;
    }

    /** Returns active exclusive owner identifier. */
    public MicOwner getCurrentOwner() {
        synchronized (leaseLock) {
            return currentOwner;
        }
    }

    public long getActiveLeaseId() {
        synchronized (leaseLock) {
            return activeLeaseId;
        }
    }

    public boolean isMicActive() {
        synchronized (leaseLock) {
            return currentOwner != MicOwner.NONE;
        }
    }

    /**
     * Stops any previous microphone owner, releases its hardware resources,
     * confirms capture thread/recognizer teardown, and acquires a fresh exclusive lease.
     */
    public long acquirePcmLease(
            MicOwner requestedOwner,
            AudioProcessingPipeline pipeline,
            AudioQualityMetrics metrics,
            boolean preferAec,
            boolean assistantSpeaking,
            final PcmFrameListener listener
    ) {
        if (requestedOwner != MicOwner.PCM_LIVE
                && requestedOwner != MicOwner.PCM_ECO_BARGE
                && requestedOwner != MicOwner.PCM_CLOUD_WHISPER) {
            throw new IllegalArgumentException("Invalid PCM owner: " + requestedOwner);
        }
        if (!hasMicPermission()) {
            if (listener != null) listener.onCaptureError(0L, "permission", "Microphone permission required.");
            return 0L;
        }

        releaseAllAndConfirmTeardown("switch_to_" + requestedOwner.id());

        synchronized (leaseLock) {
            final long leaseId = ++activeLeaseId;
            this.currentOwner = requestedOwner;
            this.activePipeline = pipeline;
            this.headsetConnected = isHeadsetOrExternalMicConnected();
            configureCommunicationRoutingIfNeeded(requestedOwner);

            int minBuf = AudioRecord.getMinBufferSize(
                    SAMPLE_RATE_HZ, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            int bufBytes = Math.max(minBuf, FRAME_SAMPLES * 2 * 6);
            int source = preferAec ? MediaRecorder.AudioSource.VOICE_COMMUNICATION
                    : MediaRecorder.AudioSource.VOICE_RECOGNITION;

            AudioRecord rec = null;
            try {
                rec = new AudioRecord(source, SAMPLE_RATE_HZ,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufBytes);
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                    try { rec.release(); } catch (Throwable ignored) { }
                    rec = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE_HZ,
                            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufBytes);
                }
            } catch (Throwable t) {
                if (rec != null) {
                    try { rec.release(); } catch (Throwable ignored) { }
                }
                currentOwner = MicOwner.NONE;
                restoreAudioRouting();
                if (listener != null) {
                    listener.onCaptureError(leaseId, "audio_init",
                            t.getMessage() != null ? t.getMessage() : "Unable to initialize AudioRecord.");
                }
                return 0L;
            }

            if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                try { rec.release(); } catch (Throwable ignored) { }
                currentOwner = MicOwner.NONE;
                restoreAudioRouting();
                if (listener != null) listener.onCaptureError(leaseId, "audio_init", "Microphone hardware unavailable.");
                return 0L;
            }

            if (pipeline != null) {
                pipeline.resetForNewSession();
                pipeline.attachEffects(rec.getAudioSessionId(), preferAec, metrics);
            }

            try {
                rec.startRecording();
            } catch (Throwable t) {
                if (pipeline != null) pipeline.releaseEffects();
                try { rec.release(); } catch (Throwable ignored) { }
                currentOwner = MicOwner.NONE;
                restoreAudioRouting();
                if (listener != null) {
                    listener.onCaptureError(leaseId, "audio_start",
                            t.getMessage() != null ? t.getMessage() : "Could not start recording.");
                }
                return 0L;
            }

            if (rec.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                if (pipeline != null) pipeline.releaseEffects();
                try { rec.release(); } catch (Throwable ignored) { }
                currentOwner = MicOwner.NONE;
                restoreAudioRouting();
                if (listener != null) listener.onCaptureError(leaseId, "mic_busy", "Microphone occupied by another app.");
                return 0L;
            }

            this.audioRecord = rec;
            this.captureRunning.set(true);
            final AudioRecord activeRec = rec;
            final AtomicBoolean speakingState = new AtomicBoolean(assistantSpeaking);

            Thread t = new Thread(() -> {
                short[] buf = new short[FRAME_SAMPLES];
                try {
                    while (captureRunning.get() && getActiveLeaseId() == leaseId) {
                        int n = activeRec.read(buf, 0, buf.length);
                        if (!captureRunning.get() || getActiveLeaseId() != leaseId) break;
                        if (n > 0 && pipeline != null && listener != null) {
                            AudioProcessingPipeline.ProcessedFrame pf =
                                    pipeline.process(buf, n, metrics, speakingState.get());
                            listener.onPcmFrame(leaseId, pf);
                        } else if (n < 0) {
                            if (listener != null) {
                                listener.onCaptureError(leaseId, "read_error", "Microphone read error (" + n + ").");
                            }
                            break;
                        }
                    }
                } finally {
                    if (listener != null) {
                        listener.onCaptureStopped(leaseId, captureRunning.get() ? "ended" : "released");
                    }
                }
            }, "EvoxaAudioIn-" + leaseId);
            t.start();
            this.captureThread = t;
            return leaseId;
        }
    }

    /**
     * Releases any prior owner and exclusively registers an Android {@link SpeechRecognizer} lease.
     * Ensures creation and listener binding happen strictly on Android MainLooper.
     */
    public long acquireSpeechRecognizerLease(
            final SpeechRecognizerFactory factory,
            final RecognitionListener recognitionListener
    ) {
        if (!hasMicPermission()) return 0L;
        releaseAllAndConfirmTeardown("switch_to_speech_recognizer");

        synchronized (leaseLock) {
            final long leaseId = ++activeLeaseId;
            this.currentOwner = MicOwner.SPEECH_RECOGNIZER;
            final SpeechRecognizer[] created = new SpeechRecognizer[1];
            runOnMainAndAwait(() -> {
                SpeechRecognizer sr = factory != null ? factory.create() : SpeechRecognizer.createSpeechRecognizer(appCtx);
                if (sr != null && recognitionListener != null) {
                    sr.setRecognitionListener(recognitionListener);
                }
                created[0] = sr;
            }, 600L);

            if (created[0] == null) {
                currentOwner = MicOwner.NONE;
                return 0L;
            }
            this.activeRecognizer = created[0];
            return leaseId;
        }
    }

    /** Factory interface allowing dependency injection of standard or on-device recognizers. */
    public interface SpeechRecognizerFactory {
        SpeechRecognizer create();
    }

    /** Returns active SpeechRecognizer only when {@code leaseId} still owns the mic. */
    public SpeechRecognizer getRecognizerForLease(long leaseId) {
        synchronized (leaseLock) {
            return (activeLeaseId == leaseId && currentOwner == MicOwner.SPEECH_RECOGNIZER) ? activeRecognizer : null;
        }
    }

    /** Releases ALL microphone hardware, threads, FX, and Bluetooth SCO routing synchronously. */
    public void releaseAllAndConfirmTeardown(String reason) {
        AudioRecord recToClose;
        Thread threadToJoin;
        AudioProcessingPipeline pipeToRelease;
        SpeechRecognizer srToDestroy;

        synchronized (leaseLock) {
            captureRunning.set(false);
            recToClose = this.audioRecord;
            this.audioRecord = null;
            threadToJoin = this.captureThread;
            this.captureThread = null;
            pipeToRelease = this.activePipeline;
            this.activePipeline = null;
            srToDestroy = this.activeRecognizer;
            this.activeRecognizer = null;
            this.currentOwner = MicOwner.NONE;
            ++this.activeLeaseId; // Invalidate any in-flight frames from old lease immediately
        }

        if (recToClose != null) {
            try {
                if (recToClose.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    recToClose.stop();
                }
            } catch (Throwable ignored) { }
            try { recToClose.release(); } catch (Throwable ignored) { }
        }
        if (threadToJoin != null && threadToJoin != Thread.currentThread()) {
            try { threadToJoin.join(350L); } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        if (pipeToRelease != null) {
            pipeToRelease.releaseEffects();
        }
        if (srToDestroy != null) {
            runOnMainAndAwait(() -> {
                try { srToDestroy.cancel(); } catch (Throwable ignored) { }
                try { srToDestroy.destroy(); } catch (Throwable ignored) { }
            }, 500L);
        }
        restoreAudioRouting();
    }

    public boolean isLastCheckHeadsetConnected() {
        synchronized (leaseLock) {
            return headsetConnected;
        }
    }

    private void configureCommunicationRoutingIfNeeded(MicOwner owner) {
        if (owner != MicOwner.PCM_LIVE) return;
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if (am.isBluetoothScoAvailableOffCall() && hasBtScoDevice(am)) {
                am.startBluetoothSco();
                am.setBluetoothScoOn(true);
                bluetoothScoStarted = true;
            }
        } catch (Throwable ignored) { }
    }

    private void restoreAudioRouting() {
        try {
            AudioManager am = (AudioManager) appCtx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (bluetoothScoStarted) {
                try {
                    am.setBluetoothScoOn(false);
                    am.stopBluetoothSco();
                } catch (Throwable ignored) { }
                bluetoothScoStarted = false;
            }
            if (am.getMode() == AudioManager.MODE_IN_COMMUNICATION) {
                am.setMode(AudioManager.MODE_NORMAL);
            }
        } catch (Throwable ignored) { }
    }

    private static boolean hasBtScoDevice(AudioManager am) {
        try {
            for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                if (d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return true;
            }
        } catch (Throwable ignored) { }
        return false;
    }

    private void runOnMainAndAwait(final Runnable r, long timeoutMs) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            try { r.run(); } catch (Throwable ignored) { }
            return;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        mainHandler.post(() -> {
            try {
                r.run();
            } finally {
                latch.countDown();
            }
        });
        try {
            latch.await(Math.max(50L, timeoutMs), TimeUnit.MILLISECONDS);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
    }
}
