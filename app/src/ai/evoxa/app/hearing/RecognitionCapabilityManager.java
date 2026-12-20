package ai.evoxa.app.hearing;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;
import android.speech.RecognitionService;
import android.speech.RecognitionSupport;
import android.speech.RecognitionSupportCallback;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * EVOXA 9.2 Recognition Capability Discovery & Error-12 Safe Locale Resolution.
 * Discovers installed Android RecognitionService providers, queries Android 13+
 * checkRecognitionSupport when available, validates requested locales honestly,
 * preserves user language choices without silently replacing Hindi/Hinglish with English,
 * and constructs clean fallback attempt plans when a service rejects a configuration.
 */
public final class RecognitionCapabilityManager {

    public static final class EngineCandidate {
        public final ComponentName component; // null means platform default or on-device API
        public final String label;
        public final int rank;
        public final boolean useOnDeviceApi;

        public EngineCandidate(ComponentName component, String label, int rank, boolean useOnDeviceApi) {
            this.component = component;
            this.label = label;
            this.rank = rank;
            this.useOnDeviceApi = useOnDeviceApi;
        }
    }

    public static final class SupportReport {
        public boolean recognitionAvailable;
        public boolean onDeviceAvailable;
        public boolean useOnDeviceApi = false;
        public boolean preferMinimalExtras = false;
        public String selectedEngine = "system_default";
        public ComponentName selectedComponent;
        public String requestedLocale = "auto";
        public String selectedLocale = "en-IN";
        public String languageSupportStatus = "unknown"; // supported | online_only | fallback_auto_locale | unsupported | model_missing | unknown
        public boolean allowLangDetection = false;
        public boolean allowLangSwitch = false;
        public String humanMessage = "";
        public final List<String> installedOnDevice = new ArrayList<>();
        public final List<String> supportedOnDevice = new ArrayList<>();
        public final List<String> onlineLanguages = new ArrayList<>();

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("recognitionAvailable", recognitionAvailable);
                o.put("onDeviceAvailable", onDeviceAvailable);
                o.put("useOnDeviceApi", useOnDeviceApi);
                o.put("preferMinimalExtras", preferMinimalExtras);
                o.put("selectedEngine", selectedEngine);
                o.put("requestedLocale", requestedLocale);
                o.put("selectedLocale", selectedLocale);
                o.put("languageSupportStatus", languageSupportStatus);
                o.put("allowLangDetection", allowLangDetection);
                o.put("allowLangSwitch", allowLangSwitch);
                o.put("humanMessage", humanMessage);
                o.put("installedOnDeviceCount", installedOnDevice.size());
                o.put("onlineLanguagesCount", onlineLanguages.size());
                JSONArray sampleInst = new JSONArray();
                for (int i = 0; i < Math.min(8, installedOnDevice.size()); i++) sampleInst.put(installedOnDevice.get(i));
                o.put("installedSample", sampleInst);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private static final ConcurrentHashMap<String, SupportReport> sSupportCache = new ConcurrentHashMap<>();

    public static List<EngineCandidate> discoverEngines(Context ctx, boolean preferOnDevice) {
        List<EngineCandidate> list = new ArrayList<>();
        String selfPkg = ctx.getPackageName();
        boolean onDeviceAvail = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx);

        // Platform default recognizer first unless dedicated Google Search / TTS engine is explicitly installed
        list.add(new EngineCandidate(null, "system_default", 85, false));

        if (onDeviceAvail) {
            // Android 12+ On-Device API accesses AiAi / local packs cleanly without ERROR_CLIENT (5)
            list.add(new EngineCandidate(null, "android_on_device", preferOnDevice ? 110 : 42, true));
        }

        try {
            PackageManager pm = ctx.getPackageManager();
            List<ResolveInfo> services = pm.queryIntentServices(
                    new Intent(RecognitionService.SERVICE_INTERFACE), 0);
            for (ResolveInfo ri : services) {
                if (ri.serviceInfo == null || ri.serviceInfo.packageName == null) continue;
                String pkg = ri.serviceInfo.packageName;
                String name = ri.serviceInfo.name;
                if (name == null || selfPkg.equals(pkg)) continue;
                // NEVER bind com.google.android.as (AiAi) via remote ComponentName when system_default or
                // createOnDeviceSpeechRecognizer exists — AiAi rejects third-party remote binding / extras with ERROR_CLIENT (5)!
                if ("com.google.android.as".equals(pkg)) continue;
                int rank = "com.google.android.googlequicksearchbox".equals(pkg) ? 100
                        : "com.google.android.tts".equals(pkg) ? 95
                        : pkg.contains("google") ? 72
                        : 55;
                ComponentName cn = new ComponentName(pkg, name);
                list.add(new EngineCandidate(cn, cn.flattenToShortString(), rank, false));
            }
        } catch (Throwable ignored) { }

        list.sort((a, b) -> Integer.compare(b.rank, a.rank));
        return list;
    }

    public static String normalizeLocaleTag(String raw) {
        if (raw == null) return "";
        String t = raw.trim().replace('_', '-');
        if (t.isEmpty() || "und".equalsIgnoreCase(t) || "auto".equalsIgnoreCase(t)) return "";
        return t;
    }

    public static boolean containsLocaleMatch(List<String> available, String target) {
        if (available == null || available.isEmpty() || target == null || target.isEmpty()) return false;
        String tLow = target.toLowerCase(Locale.US);
        String tBase = tLow.split("-")[0];
        for (String s : available) {
            if (s == null) continue;
            String sLow = s.trim().toLowerCase(Locale.US).replace('_', '-');
            if (sLow.equals(tLow)) return true;
            if (sLow.split("-")[0].equals(tBase)) return true;
        }
        return false;
    }

    /**
     * Evaluates active recognizer capability & locale support before starting SpeechRecognizer.
     * Queries Android 13+ checkRecognitionSupport safely (with cache & 550ms cap) so EVOXA
     * never speculatively enables unsupported multi-language switches that trigger Error 12.
     */
    public static SupportReport inspectCapability(
            Context ctx,
            String engineMode,
            String languageMode,
            String preferredLang,
            boolean privacyLocalOnly,
            int attemptIndex
    ) {
        SupportReport rep = new SupportReport();
        rep.recognitionAvailable = SpeechRecognizer.isRecognitionAvailable(ctx);
        rep.onDeviceAvailable = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx);
        boolean strictOnDevice = "on_device".equals(engineMode);
        boolean preferOffline = strictOnDevice || privacyLocalOnly;

        String cleanReq = normalizeLocaleTag(preferredLang);
        if ("explicit".equals(languageMode) && !cleanReq.isEmpty()) {
            rep.requestedLocale = cleanReq;
        } else {
            String sys = normalizeLocaleTag(Locale.getDefault().toLanguageTag());
            rep.requestedLocale = !cleanReq.isEmpty() ? cleanReq : (!sys.isEmpty() ? sys : "en-IN");
        }
        rep.selectedLocale = rep.requestedLocale;

        List<EngineCandidate> engines = discoverEngines(ctx, strictOnDevice);
        EngineCandidate chosen = engines.get(Math.min(Math.max(0, attemptIndex), engines.size() - 1));
        rep.useOnDeviceApi = chosen.useOnDeviceApi || (strictOnDevice && rep.onDeviceAvailable);
        rep.preferMinimalExtras = (attemptIndex >= 1);
        rep.selectedComponent = rep.useOnDeviceApi ? null : chosen.component;
        rep.selectedEngine = rep.useOnDeviceApi ? "android_on_device" : chosen.label;

        if (!rep.recognitionAvailable && !(strictOnDevice && rep.onDeviceAvailable)) {
            rep.languageSupportStatus = "unsupported";
            rep.humanMessage = "No Android speech recognition service is active on this device.";
            return rep;
        }

        // Probe Android 13+ support table (cached per engine+mode)
        if (Build.VERSION.SDK_INT >= 33) {
            String cacheKey = rep.selectedEngine + "|" + ((preferOffline || rep.useOnDeviceApi) ? "offline" : "online");
            SupportReport cached = sSupportCache.get(cacheKey);
            if (cached == null) {
                cached = queryAndroid13Support(ctx, rep.selectedComponent, rep.useOnDeviceApi || strictOnDevice, rep.requestedLocale);
                if (cached != null) sSupportCache.put(cacheKey, cached);
            }
            if (cached != null) {
                rep.installedOnDevice.addAll(cached.installedOnDevice);
                rep.supportedOnDevice.addAll(cached.supportedOnDevice);
                rep.onlineLanguages.addAll(cached.onlineLanguages);
            }
        }

        boolean hasSupportList = !rep.installedOnDevice.isEmpty() || !rep.onlineLanguages.isEmpty() || !rep.supportedOnDevice.isEmpty();
        if (hasSupportList) {
            boolean inOffline = containsLocaleMatch(rep.installedOnDevice, rep.selectedLocale);
            boolean inOnline = containsLocaleMatch(rep.onlineLanguages, rep.selectedLocale);
            boolean inCanDownload = containsLocaleMatch(rep.supportedOnDevice, rep.selectedLocale);

            if (strictOnDevice) {
                if (inOffline) {
                    rep.languageSupportStatus = "supported";
                } else if (inCanDownload) {
                    rep.languageSupportStatus = "model_missing";
                    rep.humanMessage = "Offline speech pack for " + rep.selectedLocale + " is not downloaded yet.";
                } else {
                    rep.languageSupportStatus = "unsupported";
                    rep.humanMessage = rep.selectedLocale + " is not supported in On-Device mode by " + rep.selectedEngine + ".";
                }
            } else if (inOnline || inOffline) {
                rep.languageSupportStatus = inOffline ? "supported" : "online_only";
            } else if (!"explicit".equals(languageMode)) {
                // Only in AUTO mode may we adapt region tag cleanly (still honoring en-IN/hi-IN if online supports)
                String sys = normalizeLocaleTag(Locale.getDefault().toLanguageTag());
                if (!sys.isEmpty() && (containsLocaleMatch(rep.onlineLanguages, sys) || containsLocaleMatch(rep.installedOnDevice, sys))) {
                    rep.selectedLocale = sys;
                    rep.languageSupportStatus = "fallback_auto_locale";
                } else if (containsLocaleMatch(rep.onlineLanguages, "en-US") || containsLocaleMatch(rep.installedOnDevice, "en-US")) {
                    rep.selectedLocale = "en-US";
                    rep.languageSupportStatus = "fallback_auto_locale";
                }
            } else {
                rep.languageSupportStatus = inCanDownload ? "model_missing" : "unsupported";
                rep.humanMessage = "Requested language (" + rep.requestedLocale + ") is not listed by " + rep.selectedEngine + ".";
            }

            // CRITICAL FIX FOR ERROR 12: Enable language detection/switch ONLY when BOTH en-IN & hi-IN
            // are verified supported by the active engine AND not explicitly single-language locked!
            if ("auto".equals(languageMode) && Build.VERSION.SDK_INT >= 33) {
                List<String> pool = strictOnDevice ? rep.installedOnDevice : (!rep.onlineLanguages.isEmpty() ? rep.onlineLanguages : rep.installedOnDevice);
                boolean hasEn = containsLocaleMatch(pool, "en-IN") || containsLocaleMatch(pool, "en-US");
                boolean hasHi = containsLocaleMatch(pool, "hi-IN");
                rep.allowLangDetection = hasEn && hasHi && attemptIndex == 0;
                // Only enable API 34 language switch if offline/online explicitly backs multi-lang switch safely
                rep.allowLangSwitch = Build.VERSION.SDK_INT >= 34 && hasEn && hasHi && strictOnDevice && containsLocaleMatch(rep.installedOnDevice, "hi-IN") && attemptIndex == 0;
            }
        } else {
            // Safe conservative defaults when Android < 33 or checkRecognitionSupport times out:
            // Do NOT send risky API 34 EXTRA_ENABLE_LANGUAGE_SWITCH unverified (prevents Error 12 on OEMs!)
            rep.allowLangDetection = false;
            rep.allowLangSwitch = false;
            rep.languageSupportStatus = "unknown";
        }

        return rep;
    }

    private static SupportReport queryAndroid13Support(Context ctx, ComponentName comp, boolean onDevice, String localeTag) {
        if (Build.VERSION.SDK_INT < 33) return null;
        final SupportReport res = new SupportReport();
        final CountDownLatch latch = new CountDownLatch(1);
        final SpeechRecognizer[] holder = new SpeechRecognizer[1];
        try {
            Intent probe = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            probe.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            if (!localeTag.isEmpty()) probe.putExtra(RecognizerIntent.EXTRA_LANGUAGE, localeTag);
            if (onDevice) probe.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);

            SpeechRecognizer sr = (onDevice && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx))
                    ? SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
                    : (comp != null ? SpeechRecognizer.createSpeechRecognizer(ctx, comp) : SpeechRecognizer.createSpeechRecognizer(ctx));
            holder[0] = sr;
            sr.checkRecognitionSupport(probe, Executors.newSingleThreadExecutor(), new RecognitionSupportCallback() {
                @Override public void onSupportResult(RecognitionSupport support) {
                    if (support != null) {
                        if (support.getInstalledOnDeviceLanguages() != null) res.installedOnDevice.addAll(support.getInstalledOnDeviceLanguages());
                        if (support.getSupportedOnDeviceLanguages() != null) res.supportedOnDevice.addAll(support.getSupportedOnDeviceLanguages());
                        if (support.getOnlineLanguages() != null) res.onlineLanguages.addAll(support.getOnlineLanguages());
                    }
                    latch.countDown();
                }
                @Override public void onError(int error) {
                    latch.countDown();
                }
            });
            latch.await(550, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
        } finally {
            try { if (holder[0] != null) holder[0].destroy(); } catch (Throwable ignored) { }
        }
        return res;
    }

    public static String describeError(int code, SupportReport cap) {
        String loc = cap != null ? cap.selectedLocale : "";
        String eng = cap != null ? cap.selectedEngine : "speech engine";
        switch (code) {
            case SpeechRecognizer.ERROR_CLIENT: // 5
                return "Speech engine (" + eng + ") interrupted or rejected audio extras. Switching to compatible recognizer.";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED: // 12
                return "Selected language (" + loc + ") is unsupported by " + eng
                        + ". Try switching to Auto or another installed speech language pack.";
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE: // 13
                return "Language model for " + loc + " is currently unavailable offline/online. Connect to internet or download the speech pack in Android Settings.";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: // 8
                return "Speech recognizer is busy — resetting session cleanly.";
            case SpeechRecognizer.ERROR_SERVER_DISCONNECTED: // 11
                return "Android speech service disconnected — recovering recognizer.";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: // 9
                return "Microphone permission is needed so EVOXA can hear you.";
            case SpeechRecognizer.ERROR_AUDIO: // 3
                return "Microphone capture failed. Make sure no other app is using the microphone.";
            case SpeechRecognizer.ERROR_NETWORK: // 2
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: // 1
                return "Network unavailable for online speech recognition. Switch to On-Device mode or check your connection.";
            case SpeechRecognizer.ERROR_NO_MATCH: // 7
                return "No matching words recognized — try speaking slightly slower or closer to the mic.";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: // 6
                return "Didn't hear any speech before timeout — tap the mic to try again.";
            default:
                return "Speech service error (" + code + ") on " + eng + " — tap Retry to recover cleanly.";
        }
    }
}
