package ai.evoxa.app;

import android.Manifest;
import android.app.ActivityManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.location.Location;
import android.location.LocationManager;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.StatFs;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.AlarmClock;
import android.speech.SpeechRecognizer;
import android.util.DisplayMetrics;

import org.json.JSONObject;

import java.util.List;
import java.util.Locale;

/**
 * Shared context-agnostic device action and telemetry helpers usable from
 * both MainActivity and the standalone Digital Assistant session/overlay.
 */
public final class EvoxaDeviceHelper {

    private EvoxaDeviceHelper() { }

    public static String q(String s) {
        return JSONObject.quote(s == null ? "" : s);
    }

    public static String errMsg(Throwable e) {
        String m = e == null ? null : e.getMessage();
        return (m == null || m.isEmpty()) ? (e == null ? "unknown" : e.getClass().getSimpleName()) : m;
    }

    public static void startIntent(Context ctx, Intent i) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(i);
    }

    public static String deviceInfoJson(Context ctx, boolean ttsReady) {
        try {
            JSONObject o = new JSONObject();
            o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
            o.put("device", Build.DEVICE);
            o.put("android", Build.VERSION.RELEASE);
            o.put("sdk", Build.VERSION.SDK_INT);

            BatteryManager bm = (BatteryManager) ctx.getSystemService(Context.BATTERY_SERVICE);
            int pct = bm != null ? bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) : -1;
            o.put("battery", pct);
            Intent batt = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            boolean charging = batt != null && batt.getIntExtra(BatteryManager.EXTRA_STATUS, -1) != BatteryManager.BATTERY_STATUS_DISCHARGING;
            o.put("charging", charging);

            ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                o.put("ramFree", mi.availMem / (1024 * 1024));
                o.put("ramTotal", mi.totalMem / (1024 * 1024));
            }

            StatFs stat = new StatFs(ctx.getFilesDir().getAbsolutePath());
            o.put("storageFree", stat.getAvailableBytes() / (1024L * 1024 * 1024));
            o.put("storageTotal", stat.getTotalBytes() / (1024L * 1024 * 1024));

            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            String net = "offline";
            if (cm != null) {
                NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
                if (nc != null) {
                    if (nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) net = "wifi";
                    else if (nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) net = "mobile";
                    else if (nc.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) net = "ethernet";
                    else net = "connected";
                }
            }
            o.put("network", net);

            AudioManager audio = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (audio != null) {
                int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                int cur = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
                o.put("volume", Math.round(cur * 100f / Math.max(1, max)));
            }

            DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
            o.put("screen", dm.widthPixels + "x" + dm.heightPixels);
            o.put("density", dm.density);
            o.put("uptime", SystemClock.elapsedRealtime() / 60000);
            o.put("locale", Locale.getDefault().toLanguageTag());
            o.put("tts", ttsReady);
            o.put("speech", SpeechRecognizer.isRecognitionAvailable(ctx));
            o.put("time", System.currentTimeMillis());
            o.put("timezone", java.util.TimeZone.getDefault().getID());
            o.put("tzOffset", java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000);
            return o.toString();
        } catch (Exception e) {
            return "{\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String findAndLaunch(Context ctx, String query) {
        try {
            if (query == null || query.trim().isEmpty()) return "{\"ok\":false,\"error\":\"empty query\"}";
            String raw = query.trim();
            String qq = raw.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
            PackageManager pm = ctx.getPackageManager();
            Intent main = new Intent(Intent.ACTION_MAIN, null);
            main.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = pm.queryIntentActivities(main, 0);
            String bestPkg = null;
            String bestLabel = null;
            int bestScore = -1;
            for (ResolveInfo ri : apps) {
                ApplicationInfo ai = ri.activityInfo.applicationInfo;
                String label = String.valueOf(pm.getApplicationLabel(ai));
                String labelN = label.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
                String pkg = ai.packageName.toLowerCase(Locale.ROOT);
                int score = -1;
                if (labelN.equals(qq) || pkg.equals(qq)) score = 100;
                else if (labelN.startsWith(qq) || qq.startsWith(labelN)) score = 85;
                else if (labelN.contains(qq)) score = 70;
                else if (qq.contains(labelN) && labelN.length() > 2) score = 60;
                else {
                    String[] qparts = qq.split(" ");
                    int hits = 0;
                    for (String qp : qparts) {
                        if (qp.length() > 3 && !"app".equals(qp) && !"com".equals(qp) && labelN.contains(qp)) hits++;
                    }
                    if (hits > 0) score = 40 + hits * 10;
                }
                if (score > bestScore) {
                    bestScore = score;
                    bestPkg = ri.activityInfo.packageName;
                    bestLabel = label;
                }
            }
            if (bestPkg != null && bestScore >= 40) {
                Intent launch = pm.getLaunchIntentForPackage(bestPkg);
                if (launch != null) {
                    startIntent(ctx, launch);
                    return "{\"ok\":true,\"app\":" + q(bestLabel) + ",\"package\":" + q(bestPkg) + "}";
                }
            }
            return "{\"ok\":false,\"error\":\"No installed app matched " + raw + "\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String playYouTube(Context ctx, String query, String directUrl) {
        String qstr = query == null ? "" : query.trim();
        String durl = directUrl == null ? "" : directUrl.trim();
        if (qstr.isEmpty() && durl.isEmpty()) return "{\"ok\":false,\"error\":\"empty query\"}";
        if (!durl.isEmpty() && (durl.startsWith("https://") || durl.startsWith("http://"))) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(durl));
                i.setPackage("com.google.android.youtube");
                startIntent(ctx, i);
                return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"video\"}";
            } catch (Exception ignored) { }
            try {
                startIntent(ctx, new Intent(Intent.ACTION_VIEW, Uri.parse(durl)));
                return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"video-web\"}";
            } catch (Exception ignored) { }
        }
        try {
            Intent i = new Intent(Intent.ACTION_SEARCH);
            i.setPackage("com.google.android.youtube");
            i.putExtra("query", qstr);
            startIntent(ctx, i);
            return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"search\"}";
        } catch (Exception ignored) { }
        try {
            Uri web = Uri.parse("https://www.youtube.com/results?search_query=" + Uri.encode(qstr));
            startIntent(ctx, new Intent(Intent.ACTION_VIEW, web));
            return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"web\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String playSpotify(Context ctx, String query) {
        String qstr = query == null ? "" : query.trim();
        if (qstr.isEmpty()) return "{\"ok\":false,\"error\":\"empty query\"}";
        String enc = Uri.encode(qstr);
        try {
            startIntent(ctx, new Intent(Intent.ACTION_VIEW, Uri.parse("spotify:search:" + enc)));
            return "{\"ok\":true,\"app\":\"Spotify\",\"query\":" + q(qstr) + "}";
        } catch (Exception ignored) { }
        try {
            startIntent(ctx, new Intent(Intent.ACTION_VIEW, Uri.parse("https://open.spotify.com/search/" + enc)));
            return "{\"ok\":true,\"app\":\"Spotify\",\"query\":" + q(qstr) + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String openMaps(Context ctx, String query) {
        String qstr = query == null ? "" : query.trim();
        Uri uri = qstr.isEmpty() ? Uri.parse("geo:0,0") : Uri.parse("geo:0,0?q=" + Uri.encode(qstr));
        try {
            startIntent(ctx, new Intent(Intent.ACTION_VIEW, uri));
            return "{\"ok\":true,\"query\":" + q(qstr) + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String openUrl(Context ctx, String url) {
        try {
            String u = url == null ? "" : url.trim();
            if (!u.startsWith("http://") && !u.startsWith("https://")) u = "https://" + u;
            startIntent(ctx, new Intent(Intent.ACTION_VIEW, Uri.parse(u)));
            return "{\"ok\":true}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String dial(Context ctx, String number) {
        try {
            startIntent(ctx, new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(number))));
            return "{\"ok\":true}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"dial failed\"}";
        }
    }

    public static String sms(Context ctx, String number, String body) {
        try {
            Intent i = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + Uri.encode(number)));
            i.putExtra("sms_body", body == null ? "" : body);
            startIntent(ctx, i);
            return "{\"ok\":true}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"sms failed\"}";
        }
    }

    public static String setAlarm(Context ctx, int hour, int minute, String label) {
        try {
            Intent i = new Intent(AlarmClock.ACTION_SET_ALARM);
            i.putExtra(AlarmClock.EXTRA_HOUR, hour);
            i.putExtra(AlarmClock.EXTRA_MINUTES, minute);
            i.putExtra(AlarmClock.EXTRA_MESSAGE, label == null ? "Evoxa" : label);
            i.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
            startIntent(ctx, i);
            return "{\"ok\":true,\"alarm\":\"" + hour + ":" + minute + "\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"no alarm app\"}";
        }
    }

    public static String setTimer(Context ctx, int seconds, String label) {
        try {
            Intent i = new Intent(AlarmClock.ACTION_SET_TIMER);
            i.putExtra(AlarmClock.EXTRA_LENGTH, seconds);
            i.putExtra(AlarmClock.EXTRA_MESSAGE, label == null ? "Evoxa timer" : label);
            i.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
            startIntent(ctx, i);
            return "{\"ok\":true,\"seconds\":" + seconds + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"no timer app\"}";
        }
    }

    public static String setTorch(Context ctx, boolean on) {
        try {
            CameraManager cm = (CameraManager) ctx.getSystemService(Context.CAMERA_SERVICE);
            if (cm != null) {
                for (String id : cm.getCameraIdList()) {
                    Boolean avail = cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
                    if (avail != null && avail) {
                        cm.setTorchMode(id, on);
                        return "{\"ok\":true,\"on\":" + on + "}";
                    }
                }
            }
            return "{\"ok\":false,\"error\":\"no flashlight\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    public static String setVolume(Context ctx, int pct) {
        try {
            AudioManager am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            int target = Math.max(0, Math.min(max, Math.round(pct * max / 100f)));
            am.setStreamVolume(AudioManager.STREAM_MUSIC, target, 0);
            return "{\"ok\":true,\"volume\":" + Math.round(target * 100f / Math.max(1, max)) + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"volume failed\"}";
        }
    }

    public static void copy(Context ctx, String text) {
        try {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Evoxa", text));
        } catch (Exception ignored) { }
    }

    public static void vibrate(Context ctx, int ms) {
        try {
            Vibrator v = (Vibrator) ctx.getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null && v.hasVibrator()) {
                if (Build.VERSION.SDK_INT >= 26) {
                    v.vibrate(VibrationEffect.createOneShot(Math.max(10, Math.min(200, ms)), VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    v.vibrate(ms);
                }
            }
        } catch (Exception ignored) { }
    }

    public static String getCoarseLocation(Context ctx) {
        try {
            if (ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                return "{\"ok\":false,\"permissionRequired\":true}";
            }
            LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
            if (lm == null) return "{\"ok\":false,\"error\":\"unavailable\"}";
            Location best = null;
            for (String prov : lm.getProviders(true)) {
                Location l = lm.getLastKnownLocation(prov);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            }
            if (best == null) return "{\"ok\":false,\"error\":\"no cached fix\"}";
            return "{\"ok\":true,\"lat\":" + best.getLatitude() + ",\"lon\":" + best.getLongitude() + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }
}
