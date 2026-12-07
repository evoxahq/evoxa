package ai.evoxa.app;

import android.content.Context;
import android.content.SharedPreferences;

import java.io.File;

/**
 * Owns the model file locations and the small persisted state machine:
 * missing -> downloading -> verifying -> ready, or corrupt.
 *
 * Diagnostics can force any state (debug builds only) so Tester can exercise
 * "model missing" / "model corrupt" paths without re-downloading 1.12 GB.
 * Forced state always wins over the real one until it is cleared.
 */
public final class ModelStore {

    public static final String MISSING = "missing";
    public static final String DOWNLOADING = "downloading";
    public static final String VERIFYING = "verifying";
    public static final String READY = "ready";
    public static final String CORRUPT = "corrupt";

    private static final String PREFS = "evoxa_model";
    private static final String K_VERIFIED = "verified";
    private static final String K_CORRUPT = "corrupt";
    private static final String K_DIAG_STATE = "diag_state";

    private final Context app;
    private final SharedPreferences prefs;

    public ModelStore(Context ctx) {
        this.app = ctx.getApplicationContext();
        this.prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public File dir() {
        return new File(app.getFilesDir(), "models");
    }

    public File modelFile() {
        return new File(dir(), ModelSpec.ID + ".gguf");
    }

    public File partFile() {
        return new File(dir(), ModelSpec.ID + ".gguf.part");
    }

    /** Real state, ignoring diagnostics. */
    public String realState() {
        File f = modelFile();
        if (f.isFile() && f.length() > 0 && prefs.getBoolean(K_VERIFIED, false)) return READY;
        if (partFile().isFile()) return DOWNLOADING;
        if (prefs.getBoolean(K_CORRUPT, false)) return CORRUPT;
        return MISSING;
    }

    public String state() {
        String forced = prefs.getString(K_DIAG_STATE, null);
        if (forced != null && !forced.isEmpty()) return forced;
        return realState();
    }

    public boolean isReady() {
        return READY.equals(state());
    }

    public long bytes() {
        File f = modelFile();
        if (f.isFile()) return f.length();
        File p = partFile();
        return p.isFile() ? p.length() : 0L;
    }

    public String expectedSha256() {
        return ModelSpec.SHA256;
    }

    public synchronized void markVerified() {
        prefs.edit().putBoolean(K_VERIFIED, true).putBoolean(K_CORRUPT, false).apply();
    }

    public synchronized void markCorrupt() {
        prefs.edit().putBoolean(K_VERIFIED, false).putBoolean(K_CORRUPT, true).apply();
    }

    /** Delete model + partial file and reset flags. Does not touch diagnostics. */
    public synchronized void clear() {
        File f = modelFile();
        if (f.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        File p = partFile();
        if (p.isFile()) {
            //noinspection ResultOfMethodCallIgnored
            p.delete();
        }
        prefs.edit().putBoolean(K_VERIFIED, false).putBoolean(K_CORRUPT, false).apply();
    }

    /** Debug-only override. Pass null or "" to clear. */
    public synchronized void setDiagState(String state) {
        SharedPreferences.Editor e = prefs.edit();
        if (state == null || state.isEmpty()) e.remove(K_DIAG_STATE);
        else e.putString(K_DIAG_STATE, state);
        e.apply();
    }

    public String diagState() {
        return prefs.getString(K_DIAG_STATE, null);
    }
}
