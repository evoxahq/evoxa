package ai.evoxa.app.hearing;

import org.json.JSONObject;

/**
 * Live audio capture metrics, format metadata, hardware FX flags,
 * and actionable audio-quality warning state for an active HearingSession.
 */
public final class AudioQualityMetrics {

    public volatile int sampleRateHz = 16000;
    public volatile int channelCount = 1;
    public volatile String encodingName = "PCM_16BIT";
    public volatile int bufferSizeBytes = 0;
    public volatile String audioSourceName = "VOICE_RECOGNITION";
    public volatile String inputRouteName = "Built-in Mic";
    public volatile String outputRouteName = "Built-in Speaker";
    public volatile String audioInputOwner = "none";
    public volatile boolean bluetoothConnected = false;
    public volatile boolean wiredHeadsetConnected = false;

    public volatile boolean captureStarted = false;
    public volatile long totalFrames = 0L;
    public volatile long silentFrames = 0L;
    public volatile long clippedSamples = 0L;
    public volatile long speechFrames = 0L;

    public volatile double rms = 0.0;
    public volatile double dbFs = -90.0;
    public volatile double peakNorm = 0.0;
    public volatile double noiseFloorDb = -65.0;
    public volatile double activeEchoFloorDb = -90.0;
    public volatile double snrDb = 0.0;
    public volatile float normalizedLevel = 0.0f;

    public volatile boolean aecActive = false;
    public volatile boolean nsActive = false;
    public volatile boolean agcActive = false;
    public volatile boolean aecHardwareAvailable = false;
    public volatile String duplexMode = "half_duplex_guarded"; // aec_full_duplex | half_duplex_guarded

    public volatile String vadState = "SILENCE";
    public volatile String warningCode = "";
    public volatile String warningMessage = "";

    public synchronized void reset(int sampleRate, int channels, int bufferBytes, String sourceName, String routeName) {
        this.sampleRateHz = sampleRate;
        this.channelCount = channels;
        this.bufferSizeBytes = bufferBytes;
        this.audioSourceName = sourceName != null ? sourceName : "VOICE_RECOGNITION";
        this.inputRouteName = routeName != null ? routeName : "Built-in Mic";
        this.captureStarted = false;
        this.totalFrames = 0L;
        this.silentFrames = 0L;
        this.clippedSamples = 0L;
        this.speechFrames = 0L;
        this.rms = 0.0;
        this.dbFs = -90.0;
        this.peakNorm = 0.0;
        this.noiseFloorDb = -65.0;
        this.activeEchoFloorDb = -90.0;
        this.snrDb = 0.0;
        this.normalizedLevel = 0.0f;
        this.aecActive = false;
        this.nsActive = false;
        this.agcActive = false;
        this.vadState = "SILENCE";
        this.warningCode = "";
        this.warningMessage = "";
    }

    public JSONObject toJson() {
        JSONObject o = new JSONObject();
        try {
            o.put("sampleRateHz", sampleRateHz);
            o.put("channelCount", channelCount);
            o.put("encoding", encodingName);
            o.put("bufferSizeBytes", bufferSizeBytes);
            o.put("audioSource", audioSourceName);
            o.put("inputRoute", inputRouteName);
            o.put("outputRoute", outputRouteName);
            o.put("audioInputOwner", audioInputOwner);
            o.put("bluetoothConnected", bluetoothConnected);
            o.put("wiredHeadsetConnected", wiredHeadsetConnected);
            o.put("captureStarted", captureStarted);
            o.put("totalFrames", totalFrames);
            o.put("silentFrames", silentFrames);
            o.put("clippedSamples", clippedSamples);
            o.put("speechFrames", speechFrames);
            o.put("dbFs", Math.round(dbFs * 10.0) / 10.0);
            o.put("noiseFloorDb", Math.round(noiseFloorDb * 10.0) / 10.0);
            o.put("activeEchoFloorDb", Math.round(activeEchoFloorDb * 10.0) / 10.0);
            o.put("snrDb", Math.round(snrDb * 10.0) / 10.0);
            o.put("level", Math.round(normalizedLevel * 1000.0) / 1000.0);
            o.put("aecActive", aecActive);
            o.put("nsActive", nsActive);
            o.put("agcActive", agcActive);
            o.put("aecHardwareAvailable", aecHardwareAvailable);
            o.put("fullDuplexSupported", aecActive || wiredHeadsetConnected || bluetoothConnected);
            o.put("duplexMode", duplexMode);
            o.put("vadState", vadState);
            o.put("warningCode", warningCode);
            o.put("warningMessage", warningMessage);
        } catch (Exception ignored) { }
        return o;
    }
}
