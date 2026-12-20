package ai.evoxa.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/**
 * Owns multi-model file storage, compatibility checks, download/install states,
 * and active local model preferences for EVOXA Local Intelligence.
 */
public final class ModelStore {

    public static final String AVAILABLE = "available";
    public static final String MISSING = "missing";
    public static final String DOWNLOADING = "downloading";
    public static final String PAUSED = "paused";
    public static final String INTERRUPTED = "interrupted";
    public static final String VERIFYING = "verifying";
    public static final String INSTALLING = "installing";
    public static final String OPTIMIZING = "optimizing";
    public static final String READY = "ready";
    public static final String CORRUPT = "corrupt";
    public static final String FAILED = "failed";
    public static final String INCOMPATIBLE = "incompatible";

    private static final String PREFS = "evoxa_model";
    private static final String K_ACTIVE_ID = "active_model_id";
    private static final String K_DIAG_STATE = "diag_state";
    private static final String K_PREF_CTX = "pref_ctx";
    private static final String K_PREF_THREADS = "pref_threads";

    private final Context app;
    private final SharedPreferences prefs;

    public ModelStore(Context ctx) {
        this.app = ctx.getApplicationContext();
        this.prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public File dir() {
        return new File(app.getFilesDir(), "models");
    }

    public String getActiveModelId() {
        String id = prefs.getString(K_ACTIVE_ID, "");
        if (id != null && !id.isEmpty() && ModelCatalog.find(id) != null) return id;
        for (ModelCatalog.Entry e : ModelCatalog.all()) {
            if (isModelReady(e.id)) return e.id;
        }
        return ModelCatalog.defaultForRam(6144).id;
    }

    public synchronized void setActiveModelId(String id) {
        if (ModelCatalog.find(id) != null) {
            prefs.edit().putString(K_ACTIVE_ID, id).apply();
        }
    }

    public int getPreferredContext() {
        return prefs.getInt(K_PREF_CTX, 0);
    }

    public int getPreferredThreads() {
        return prefs.getInt(K_PREF_THREADS, 0);
    }

    public void setPerfConfig(int ctx, int threads) {
        prefs.edit().putInt(K_PREF_CTX, Math.max(0, ctx)).putInt(K_PREF_THREADS, Math.max(0, threads)).apply();
    }

    public File modelFile(String id) {
        ModelCatalog.Entry e = ModelCatalog.find(id);
        String name = e != null ? e.id : ModelSpec.ID;
        return new File(dir(), name + ".gguf");
    }

    public File partFile(String id) {
        ModelCatalog.Entry e = ModelCatalog.find(id);
        String name = e != null ? e.id : ModelSpec.ID;
        return new File(dir(), name + ".gguf.part");
    }

    // Legacy single-model helpers retained for DiagReceiver compatibility
    public File modelFile() { return modelFile(getActiveModelId()); }
    public File partFile() { return partFile(getActiveModelId()); }

    public boolean isLicenseAccepted(String id) {
        return prefs.getBoolean("lic_" + id, false);
    }

    public void setLicenseAccepted(String id, boolean accepted) {
        prefs.edit().putBoolean("lic_" + id, accepted).apply();
    }

    public String getLastError(String id) {
        return prefs.getString("err_" + id, "");
    }

    public void setLastError(String id, String err) {
        if (err == null || err.isEmpty()) prefs.edit().remove("err_" + id).apply();
        else prefs.edit().putString("err_" + id, err).apply();
    }

    public boolean isPaused(String id) {
        return prefs.getBoolean("paused_" + id, false);
    }

    public void setPaused(String id, boolean paused) {
        prefs.edit().putBoolean("paused_" + id, paused).apply();
    }

    public boolean isInterrupted(String id) {
        return prefs.getBoolean("interrupted_" + id, false);
    }

    public void setInterrupted(String id, boolean interrupted) {
        prefs.edit().putBoolean("interrupted_" + id, interrupted).apply();
    }

    public boolean isModelReady(String id) {
        return READY.equals(realState(id));
    }

    public String realState(String id) {
        ModelCatalog.Entry e = ModelCatalog.find(id);
        if (e == null) return FAILED;
        File f = modelFile(id);
        if (f.isFile() && f.length() > 0 && prefs.getBoolean("verified_" + id, false)) return READY;
        File p = partFile(id);
        if (p.isFile() && p.length() > 0) {
            if (isPaused(id)) return PAUSED;
            if (isInterrupted(id)) return INTERRUPTED;
            return PAUSED;
        }
        if (prefs.getBoolean("corrupt_" + id, false)) return FAILED;
        return AVAILABLE;
    }

    /** Legacy state accessor used by DiagReceiver & StubLlmEngine */
    public String realState() {
        String s = realState(getActiveModelId());
        if (AVAILABLE.equals(s)) return MISSING;
        if (PAUSED.equals(s) || INTERRUPTED.equals(s)) return DOWNLOADING;
        return s;
    }

    public String state() {
        String forced = prefs.getString(K_DIAG_STATE, null);
        if (forced != null && !forced.isEmpty()) return forced;
        return realState();
    }

    public boolean isReady() {
        return READY.equals(state());
    }

    public long bytes(String id) {
        File f = modelFile(id);
        if (f.isFile()) return f.length();
        File p = partFile(id);
        return p.isFile() ? p.length() : 0L;
    }

    public long bytes() { return bytes(getActiveModelId()); }

    public long totalInstalledStorageBytes() {
        long sum = 0L;
        for (ModelCatalog.Entry e : ModelCatalog.all()) {
            File f = modelFile(e.id);
            if (f.isFile()) sum += f.length();
            File p = partFile(e.id);
            if (p.isFile()) sum += p.length();
        }
        return sum;
    }

    public String expectedSha256() {
        ModelCatalog.Entry e = ModelCatalog.find(getActiveModelId());
        return e != null ? e.sha256 : ModelSpec.SHA256;
    }

    public synchronized void markVerified(String id) {
        prefs.edit()
                .putBoolean("verified_" + id, true)
                .putBoolean("corrupt_" + id, false)
                .putBoolean("paused_" + id, false)
                .putBoolean("interrupted_" + id, false)
                .remove("err_" + id)
                .apply();
    }

    public synchronized void markVerified() { markVerified(getActiveModelId()); }

    public synchronized void markCorrupt(String id, String msg) {
        prefs.edit()
                .putBoolean("verified_" + id, false)
                .putBoolean("corrupt_" + id, true)
                .putString("err_" + id, msg != null ? msg : "Integrity check failed")
                .apply();
    }

    public synchronized void markCorrupt() { markCorrupt(getActiveModelId(), "Checksum mismatch"); }

    public synchronized void clearModel(String id) {
        File f = modelFile(id);
        if (f.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        File p = partFile(id);
        if (p.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            p.delete();
        }
        prefs.edit()
                .putBoolean("verified_" + id, false)
                .putBoolean("corrupt_" + id, false)
                .putBoolean("paused_" + id, false)
                .putBoolean("interrupted_" + id, false)
                .remove("err_" + id)
                .apply();
    }

    public synchronized void clearPartOnly(String id) {
        File p = partFile(id);
        if (p.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            p.delete();
        }
        prefs.edit()
                .putBoolean("paused_" + id, false)
                .putBoolean("interrupted_" + id, false)
                .apply();
    }

    public synchronized void clear() {
        clearModel(getActiveModelId());
    }

    public synchronized void setDiagState(String state) {
        SharedPreferences.Editor e = prefs.edit();
        if (state == null || state.isEmpty()) e.remove(K_DIAG_STATE);
        else e.putString(K_DIAG_STATE, state);
        e.apply();
    }

    public String diagState() {
        return prefs.getString(K_DIAG_STATE, null);
    }

    public JSONObject buildCatalogSnapshotJson(
            Context ctx,
            boolean nativeAvailable,
            String loadedModelId,
            String activeDownloadId,
            String liveStateOverride,
            long liveBytes,
            long liveTotal,
            long speedBps,
            double lastTps,
            long lastFtMs
    ) {
        JSONObject root = new JSONObject();
        try {
            DeviceCapability.Snapshot dev = DeviceCapability.inspect(ctx, dir(), nativeAvailable);
            String activeId = getActiveModelId();
            root.put("device", DeviceCapability.toJson(dev));
            root.put("activeModelId", activeId);
            root.put("loadedModelId", loadedModelId != null ? loadedModelId : "");
            root.put("preferredContext", getPreferredContext());
            root.put("preferredThreads", getPreferredThreads());
            root.put("installedBytes", totalInstalledStorageBytes());
            root.put("nativeAvailable", nativeAvailable);
            root.put("lastTokensPerSec", lastTps);
            root.put("lastFirstTokenMs", lastFtMs);

            JSONArray arr = new JSONArray();
            for (ModelCatalog.Entry e : ModelCatalog.all()) {
                JSONObject item = e.toJson();
                long existingPart = partFile(e.id).isFile() ? partFile(e.id).length() : 0L;
                String compat = DeviceCapability.compatibilityStatus(e, dev, existingPart);
                String compatReason = DeviceCapability.compatibilityReason(e, dev, existingPart);

                String state = realState(e.id);
                long downloaded = bytes(e.id);
                long total = e.sizeBytes;
                long speed = 0L;

                if (e.id.equals(activeDownloadId) && liveStateOverride != null && !liveStateOverride.isEmpty()) {
                    state = liveStateOverride;
                    if (liveBytes >= 0) downloaded = liveBytes;
                    if (liveTotal > 0) total = liveTotal;
                    speed = speedBps;
                } else if (AVAILABLE.equals(state) && "incompatible".equals(compat)) {
                    state = INCOMPATIBLE;
                }

                int pct = total > 0 ? (int) Math.min(100L, Math.max(0L, downloaded * 100L / total)) : 0;
                item.put("state", state);
                item.put("compatibility", compat);
                item.put("compatibilityReason", compatReason);
                item.put("installed", READY.equals(realState(e.id)));
                item.put("active", e.id.equals(activeId) && READY.equals(realState(e.id)));
                item.put("loaded", e.id.equals(loadedModelId));
                item.put("licenseAccepted", isLicenseAccepted(e.id));
                item.put("downloadedBytes", downloaded);
                item.put("actualTotalBytes", total);
                item.put("remainingBytes", Math.max(0L, total - downloaded));
                item.put("percent", pct);
                item.put("speedBytesPerSec", speed);
                item.put("safeCtx", DeviceCapability.safeContextLength(e, dev, getPreferredContext()));
                item.put("lastError", getLastError(e.id));
                arr.put(item);
            }
            root.put("models", arr);
        } catch (Exception ignored) { }
        return root;
    }
}
