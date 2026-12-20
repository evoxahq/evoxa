package ai.evoxa.app;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Build;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.Arrays;

/**
 * Inspects real Android device memory, storage, CPU ABI, cores, and thermal headroom
 * to classify local model compatibility honestly.
 */
public final class DeviceCapability {

    public static final class Snapshot {
        public long totalRamMb;
        public long availRamMb;
        public long lowMemThresholdMb;
        public boolean lowMemory;
        public long freeStorageBytes;
        public int cpuCores;
        public boolean isArm64;
        public String abisCsv;
        public int sdkInt;
        public int thermalStatus;
        public boolean nativeRuntimeAvailable;
    }

    private DeviceCapability() { }

    public static Snapshot inspect(Context ctx, File modelDir, boolean nativeRuntimeAvailable) {
        Snapshot s = new Snapshot();
        ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
        if (am != null) {
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            s.totalRamMb = mi.totalMem / (1024L * 1024L);
            s.availRamMb = mi.availMem / (1024L * 1024L);
            s.lowMemThresholdMb = mi.threshold / (1024L * 1024L);
            s.lowMemory = mi.lowMemory;
        }
        try {
            File target = (modelDir != null && modelDir.exists()) ? modelDir : ctx.getFilesDir();
            s.freeStorageBytes = target != null ? target.getUsableSpace() : 0L;
        } catch (Exception ignored) {
            s.freeStorageBytes = 0L;
        }
        s.cpuCores = Math.max(1, Runtime.getRuntime().availableProcessors());
        String[] abis = Build.SUPPORTED_ABIS != null ? Build.SUPPORTED_ABIS : new String[0];
        s.isArm64 = Arrays.asList(abis).contains("arm64-v8a");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < abis.length; i++) {
            if (i > 0) sb.append(", ");
            sb.append(abis[i]);
        }
        s.abisCsv = sb.toString();
        s.sdkInt = Build.VERSION.SDK_INT;
        s.thermalStatus = 0;
        if (Build.VERSION.SDK_INT >= 29) {
            try {
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null) s.thermalStatus = pm.getCurrentThermalStatus();
            } catch (Exception ignored) { }
        }
        s.nativeRuntimeAvailable = nativeRuntimeAvailable;
        return s;
    }

    /**
     * Compatibility tier: "recommended" | "compatible" | "tight_ram" | "incompatible".
     */
    public static String compatibilityStatus(ModelCatalog.Entry m, Snapshot s, long existingPartBytes) {
        if (m == null || s == null) return "incompatible";
        if (!s.nativeRuntimeAvailable || !s.isArm64) return "incompatible";
        if (s.totalRamMb > 0 && s.totalRamMb < m.minRamMb) return "incompatible";
        long needBytes = Math.max(0L, m.sizeBytes - Math.max(0L, existingPartBytes)) + (96L * 1024L * 1024L);
        if (s.freeStorageBytes > 0 && s.freeStorageBytes < needBytes) return "incompatible";
        // Need runtime weights + KV cache headroom (~size + 420 MB)
        long neededAvailMb = (m.sizeBytes / (1024L * 1024L)) + 360L;
        if (s.lowMemory || (s.availRamMb > 0 && s.availRamMb < neededAvailMb)) {
            return "tight_ram";
        }
        if (s.totalRamMb >= m.recommendedRamMb) return "recommended";
        return "compatible";
    }

    public static String compatibilityReason(ModelCatalog.Entry m, Snapshot s, long existingPartBytes) {
        if (!s.isArm64) return "Requires 64-bit arm64-v8a device";
        if (!s.nativeRuntimeAvailable) return "Native on-device inference library not loaded on this ABI";
        if (s.totalRamMb > 0 && s.totalRamMb < m.minRamMb) {
            return "Needs at least " + (m.minRamMb / 1024.0f >= 1 ? String.format(java.util.Locale.US, "%.1f GB RAM", m.minRamMb / 1024.0) : m.minRamMb + " MB RAM");
        }
        long needBytes = Math.max(0L, m.sizeBytes - Math.max(0L, existingPartBytes)) + (96L * 1024L * 1024L);
        if (s.freeStorageBytes > 0 && s.freeStorageBytes < needBytes) {
            return String.format(java.util.Locale.US, "Needs %.2f GB free space", needBytes / (1024.0 * 1024.0 * 1024.0));
        }
        long neededAvailMb = (m.sizeBytes / (1024L * 1024L)) + 360L;
        if (s.lowMemory || (s.availRamMb > 0 && s.availRamMb < neededAvailMb)) {
            return "Close background apps first (" + s.availRamMb + " MB free now)";
        }
        if (s.thermalStatus >= 3) {
            return "Device warm — speed may throttle";
        }
        return "Ready for this device";
    }

    public static int safeContextLength(ModelCatalog.Entry m, Snapshot s, int userPreferredCtx) {
        int pref = userPreferredCtx > 0 ? userPreferredCtx : (m != null ? m.defaultCtx : 2048);
        if (m != null && pref > m.maxCtx) pref = m.maxCtx;
        if (s != null && s.totalRamMb > 0 && s.totalRamMb <= 4400) {
            return Math.min(pref, 2048);
        }
        if (s != null && s.availRamMb > 0 && s.availRamMb < 1600) {
            return Math.min(pref, 2048);
        }
        return Math.max(512, pref);
    }

    public static int recommendedThreads(Snapshot s) {
        int cores = s != null ? s.cpuCores : 4;
        if (s != null && s.thermalStatus >= 3) return Math.max(2, Math.min(4, cores / 2));
        return Math.max(2, Math.min(6, Math.max(2, cores - 2)));
    }

    public static JSONObject toJson(Snapshot s) {
        JSONObject o = new JSONObject();
        try {
            o.put("totalRamMb", s.totalRamMb);
            o.put("availRamMb", s.availRamMb);
            o.put("lowMemory", s.lowMemory);
            o.put("freeStorageBytes", s.freeStorageBytes);
            o.put("cpuCores", s.cpuCores);
            o.put("isArm64", s.isArm64);
            o.put("abis", s.abisCsv);
            o.put("sdkInt", s.sdkInt);
            o.put("thermalStatus", s.thermalStatus);
            o.put("nativeRuntimeAvailable", s.nativeRuntimeAvailable);
            o.put("recommendedThreads", recommendedThreads(s));
            JSONArray ab = new JSONArray();
            for (String x : (Build.SUPPORTED_ABIS != null ? Build.SUPPORTED_ABIS : new String[0])) ab.put(x);
            o.put("abiList", ab);
        } catch (Exception ignored) { }
        return o;
    }
}
