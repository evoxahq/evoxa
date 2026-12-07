package ai.evoxa.app;

import android.Manifest;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.ContactsContract;
import android.provider.Settings;
import android.telephony.TelephonyManager;
import android.view.accessibility.AccessibilityManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * WhatsApp helpers: contact lookup, opening a chat with a prefilled message,
 * optional accessibility auto-send, and AlarmManager-backed scheduled sends.
 *
 * Nothing here uploads contact data. Contacts are read only when the user asks
 * to message someone and are never stored outside the phone.
 */
public final class WhatsAppKit {

    public static final String ACTION_WA_SEND = "ai.evoxa.app.WA_SEND";
    public static final String ACTION_WA_RESULT = "ai.evoxa.app.WA_RESULT";

    private static final String PREFS = "evoxa_whatsapp";
    private static final String K_PENDING = "pending";
    private static final String K_IDS = "schedule_ids";
    private static final String K_COUNTRY = "country_code";

    private static final String WA = "com.whatsapp";
    private static final String WA_BUSINESS = "com.whatsapp.w4b";

    private WhatsAppKit() { }

    // ------------------------------------------------------------- contacts

    public static boolean hasContactsPermission(Context ctx) {
        return ctx.checkSelfPermission(Manifest.permission.READ_CONTACTS)
                == PackageManager.PERMISSION_GRANTED;
    }

    /** Returns {"ok":true,"contacts":[{name,number,digits,label,contactId}]} */
    public static String contacts(Context ctx, String query, int limit) {
        if (!hasContactsPermission(ctx)) {
            return "{\"ok\":false,\"error\":\"permission\"}";
        }
        String q = query == null ? "" : query.trim();
        if (q.isEmpty()) return "{\"ok\":true,\"contacts\":[]}";

        List<JSONObject> found = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        Cursor c = null;
        try {
            Uri uri = Uri.withAppendedPath(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_FILTER_URI, Uri.encode(q));
            String[] projection = {
                    ContactsContract.CommonDataKinds.Phone.CONTACT_ID,
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME,
                    ContactsContract.CommonDataKinds.Phone.NUMBER,
                    ContactsContract.CommonDataKinds.Phone.TYPE,
                    ContactsContract.CommonDataKinds.Phone.LABEL
            };
            c = ctx.getContentResolver().query(uri, projection, null, null, null);
            if (c != null) {
                int idCol = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.CONTACT_ID);
                int nameCol = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                int numCol = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                int typeCol = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.TYPE);
                int labelCol = c.getColumnIndex(ContactsContract.CommonDataKinds.Phone.LABEL);
                while (c.moveToNext() && found.size() < 60) {
                    String name = nameCol >= 0 ? c.getString(nameCol) : "";
                    String number = numCol >= 0 ? c.getString(numCol) : "";
                    if (number == null) number = "";
                    String digits = waDigits(ctx, number);
                    if (digits.length() < 5) continue;
                    String key = digits + "|" + (name == null ? "" : name.toLowerCase(Locale.ROOT));
                    if (!seen.add(key)) continue;

                    int type = typeCol >= 0 ? c.getInt(typeCol) : 0;
                    String custom = labelCol >= 0 ? c.getString(labelCol) : null;
                    String label = "";
                    try {
                        CharSequence tl = ContactsContract.CommonDataKinds.Phone.getTypeLabel(
                                ctx.getResources(), type, custom);
                        label = tl == null ? "" : tl.toString();
                    } catch (Exception ignored) { }

                    JSONObject o = new JSONObject();
                    o.put("name", name == null ? "" : name);
                    o.put("number", number);
                    o.put("digits", digits);
                    o.put("label", label);
                    o.put("contactId", idCol >= 0 ? c.getLong(idCol) : 0L);
                    found.add(o);
                }
            }
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"lookup\",\"detail\":" + q(errMsg(e)) + "}";
        } finally {
            if (c != null) try { c.close(); } catch (Exception ignored) { }
        }

        final String ql = q.toLowerCase(Locale.ROOT);
        final String qd = digitsOnly(q);
        Collections.sort(found, new Comparator<JSONObject>() {
            @Override public int compare(JSONObject a, JSONObject b) {
                return score(b) - score(a);
            }
            private int score(JSONObject o) {
                String n = o.optString("name", "").toLowerCase(Locale.ROOT);
                String d = o.optString("digits", "");
                if (!qd.isEmpty() && d.equals(qd)) return 100;
                if (!qd.isEmpty() && d.endsWith(qd)) return 90;
                if (n.equals(ql)) return 80;
                if (n.startsWith(ql)) return 60;
                if (n.contains(ql)) return 40;
                return 0;
            }
        });

        int cap = Math.min(found.size(), Math.max(1, Math.min(limit, 20)));
        JSONArray arr = new JSONArray();
        for (int i = 0; i < cap; i++) arr.put(found.get(i));
        try {
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("contacts", arr);
            return out.toString();
        } catch (Exception e) {
            return "{\"ok\":true,\"contacts\":[]}";
        }
    }

    // ----------------------------------------------------------------- send

    public static String send(Context ctx, String number, String name, String message,
                              boolean autoSend, String scheduleId) {
        String digits = waDigits(ctx, number);
        if (digits.length() < 5) {
            return "{\"ok\":false,\"error\":\"bad-number\"}";
        }
        String msg = message == null ? "" : message;

        String pkg = installedPackage(ctx);
        if (pkg == null) {
            return "{\"ok\":false,\"error\":\"whatsapp-missing\",\"number\":" + q(digits) + "}";
        }

        boolean a11y = autoSend && isAccessibilityEnabled(ctx);
        if (a11y) {
            armPending(ctx, scheduleId == null ? "now" : scheduleId, digits, name, msg, 120000L);
        }

        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setPackage(pkg);
        intent.setData(Uri.parse("whatsapp://send?phone=" + digits
                + "&text=" + Uri.encode(msg)));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);

        try {
            ctx.startActivity(intent);
        } catch (Exception first) {
            try {
                Intent alt = new Intent(Intent.ACTION_VIEW);
                alt.setPackage(pkg);
                alt.setData(Uri.parse("https://wa.me/" + digits
                        + "?text=" + Uri.encode(msg)));
                alt.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
                ctx.startActivity(alt);
            } catch (Exception second) {
                clearPending(ctx, scheduleId);
                return "{\"ok\":false,\"error\":\"open-failed\",\"detail\":" + q(errMsg(second)) + "}";
            }
        }

        if (a11y) {
            try {
                AccessibilityManager am = (AccessibilityManager)
                        ctx.getSystemService(Context.ACCESSIBILITY_SERVICE);
                if (am != null) {
                    am.sendAccessibilityEvent(android.view.accessibility.AccessibilityEvent
                            .obtain(android.view.accessibility.AccessibilityEvent.TYPE_ANNOUNCEMENT));
                }
            } catch (Exception ignored) { }
        }

        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("mode", a11y ? "auto" : "chat");
            o.put("number", digits);
            o.put("name", name == null ? "" : name);
            o.put("package", pkg);
            o.put("autoSend", a11y);
            if (autoSend && !a11y) o.put("needsAccessibility", true);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":true,\"mode\":\"chat\"}";
        }
    }

    /** Builds the WhatsApp chat intent used by sends and scheduled notifications. */
    public static Intent chatIntent(Context ctx, String number, String message) {
        String digits = waDigits(ctx, number);
        String pkg = installedPackage(ctx);
        if (digits.length() < 5 || pkg == null) return null;
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setPackage(pkg);
        intent.setData(Uri.parse("whatsapp://send?phone=" + digits
                + "&text=" + Uri.encode(message == null ? "" : message)));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return intent;
    }

    /** Arms the accessibility auto-send record. Public so the alarm receiver can
     *  queue a send that the user opens later from the notification. */
    public static void armPending(Context ctx, String id, String number, String name,
                                  String message, long ttlMs) {
        try {
            long now = System.currentTimeMillis();
            JSONObject pending = new JSONObject();
            pending.put("id", id == null || id.isEmpty() ? "now" : id);
            pending.put("number", waDigits(ctx, number));
            pending.put("digits", waDigits(ctx, number));
            pending.put("name", name == null ? "" : name);
            pending.put("message", message == null ? "" : message);
            pending.put("armedAt", now);
            pending.put("expiresAt", now + Math.max(15000L, ttlMs));
            prefs(ctx).edit().putString(K_PENDING, pending.toString()).apply();
        } catch (Exception ignored) { }
    }

    // -------------------------------------------------------------- schedule

    public static String schedule(Context ctx, String number, String name, String message,
                                  long triggerAt, boolean autoSend) {
        String digits = waDigits(ctx, number);
        if (digits.length() < 5) return "{\"ok\":false,\"error\":\"bad-number\"}";
        if (triggerAt < System.currentTimeMillis() + 1000L) triggerAt = System.currentTimeMillis() + 2000L;

        String id = "wa" + Long.toString(System.currentTimeMillis(), 36)
                + Integer.toString((int) (Math.random() * 1296), 36);
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("number", digits);
            o.put("name", name == null ? "" : name);
            o.put("message", message == null ? "" : message);
            o.put("at", triggerAt);
            o.put("autoSend", autoSend);
            o.put("createdAt", System.currentTimeMillis());

            prefs(ctx).edit().putString("sched_" + id, o.toString())
                    .putStringSet(K_IDS, idsWith(ctx, id)).apply();

            Intent i = new Intent(ctx, WhatsAppSendReceiver.class);
            i.setAction(ACTION_WA_SEND);
            i.putExtra("id", id);
            i.putExtra("number", digits);
            i.putExtra("name", o.optString("name", ""));
            i.putExtra("message", o.optString("message", ""));
            i.putExtra("autoSend", autoSend);
            int req = id.hashCode() & 0x7fffffff;
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(ctx, req, i, flags);
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return "{\"ok\":false,\"error\":\"no-alarm-service\"}";

            boolean exact = true;
            if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                exact = false;
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
            } else {
                try {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
                } catch (SecurityException se) {
                    exact = false;
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAt, pi);
                }
            }

            o.put("exact", exact);
            prefs(ctx).edit().putString("sched_" + id, o.toString()).apply();

            JSONObject out = new JSONObject(o.toString());
            out.put("ok", true);
            if (!exact) out.put("needsExactPermission", true);
            return out.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"schedule-failed\",\"detail\":" + q(errMsg(e)) + "}";
        }
    }

    public static String listSchedules(Context ctx) {
        JSONArray arr = new JSONArray();
        long now = System.currentTimeMillis();
        Set<String> ids = new HashSet<>(prefs(ctx).getStringSet(K_IDS, new HashSet<String>()));
        Set<String> keep = new HashSet<>();
        for (String id : ids) {
            String raw = prefs(ctx).getString("sched_" + id, "");
            if (raw == null || raw.isEmpty()) continue;
            try {
                JSONObject o = new JSONObject(raw);
                long at = o.optLong("at", 0L);
                if (at > 0 && at < now - 86400000L) {
                    prefs(ctx).edit().remove("sched_" + id).apply();
                    cancelAlarm(ctx, id);
                    continue;
                }
                keep.add(id);
                arr.put(o);
            } catch (Exception ignored) { }
        }
        prefs(ctx).edit().putStringSet(K_IDS, keep).apply();
        try {
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("schedules", arr);
            out.put("now", now);
            return out.toString();
        } catch (Exception e) {
            return "{\"ok\":true,\"schedules\":[]}";
        }
    }

    public static String cancelSchedule(Context ctx, String id) {
        if (id == null || id.isEmpty()) return "{\"ok\":false,\"error\":\"missing-id\"}";
        boolean existed = prefs(ctx).getString("sched_" + id, null) != null;
        prefs(ctx).edit().remove("sched_" + id).apply();
        Set<String> keep = new HashSet<>(prefs(ctx).getStringSet(K_IDS, new HashSet<String>()));
        keep.remove(id);
        prefs(ctx).edit().putStringSet(K_IDS, keep).apply();
        cancelAlarm(ctx, id);
        return existed ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"not-found\"}";
    }

    public static String cancelAll(Context ctx) {
        Set<String> ids = new HashSet<>(prefs(ctx).getStringSet(K_IDS, new HashSet<String>()));
        SharedPreferences.Editor ed = prefs(ctx).edit();
        for (String id : ids) {
            ed.remove("sched_" + id);
            cancelAlarm(ctx, id);
        }
        ed.putStringSet(K_IDS, new HashSet<String>()).apply();
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("cancelled", ids.size());
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":true}";
        }
    }

    private static void cancelAlarm(Context ctx, String id) {
        try {
            Intent i = new Intent(ctx, WhatsAppSendReceiver.class);
            i.setAction(ACTION_WA_SEND);
            int req = id.hashCode() & 0x7fffffff;
            PendingIntent pi = PendingIntent.getBroadcast(ctx, req, i,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) am.cancel(pi);
            pi.cancel();
        } catch (Exception ignored) { }
    }

    // --------------------------------------------------------------- status

    public static String status(Context ctx) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("contacts", hasContactsPermission(ctx));
            o.put("whatsapp", isInstalled(ctx, WA));
            o.put("business", isInstalled(ctx, WA_BUSINESS));
            o.put("a11y", isAccessibilityEnabled(ctx));
            boolean exact = true;
            if (Build.VERSION.SDK_INT >= 31) {
                AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
                exact = am == null || am.canScheduleExactAlarms();
            }
            o.put("exactAlarms", exact);
            o.put("countryCode", prefs(ctx).getString(K_COUNTRY, ""));
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false}";
        }
    }

    public static void setCountryCode(Context ctx, String code) {
        String d = digitsOnly(code == null ? "" : code);
        prefs(ctx).edit().putString(K_COUNTRY, d).apply();
    }

    /** Opens the system screen that lets the user grant exact-alarm access. */
    public static void openExactAlarmSettings(Context ctx) {
        try {
            Intent i;
            if (Build.VERSION.SDK_INT >= 31) {
                i = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                        Uri.parse("package:" + ctx.getPackageName()));
            } else {
                i = new Intent(Settings.ACTION_SETTINGS);
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored) { }
        }
    }

    // ------------------------------------------------------- pending auto-send

    public static JSONObject pending(Context ctx) {
        try {
            String raw = prefs(ctx).getString(K_PENDING, "");
            if (raw == null || raw.isEmpty()) return null;
            JSONObject o = new JSONObject(raw);
            if (o.optLong("expiresAt", 0L) < System.currentTimeMillis()) {
                prefs(ctx).edit().remove(K_PENDING).apply();
                return null;
            }
            return o;
        } catch (Exception e) {
            return null;
        }
    }

    public static void clearPending(Context ctx, String id) {
        try {
            JSONObject o = pending(ctx);
            if (o == null || id == null || id.equals(o.optString("id", ""))) {
                prefs(ctx).edit().remove(K_PENDING).apply();
            }
        } catch (Exception ignored) { }
    }

    public static void result(Context ctx, String id, String status, String name) {
        try {
            Intent i = new Intent(ACTION_WA_RESULT);
            i.setPackage(ctx.getPackageName());
            i.putExtra("id", id == null ? "" : id);
            i.putExtra("status", status == null ? "" : status);
            i.putExtra("name", name == null ? "" : name);
            ctx.sendBroadcast(i);
        } catch (Exception ignored) { }
    }

    public static void notifyScheduled(Context ctx, String id, String number,
                                       String name, String message, boolean opened) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel("evoxa_wa", "WhatsApp messages",
                        NotificationManager.IMPORTANCE_HIGH);
                ch.setDescription("Scheduled WhatsApp messages");
                nm.createNotificationChannel(ch);
            }
            String who = name == null || name.isEmpty() ? "contact" : name;
            boolean installed = installedPackage(ctx) != null;
            Intent open = chatIntent(ctx, number, message);
            if (open == null) {
                open = new Intent(ctx, MainActivity.class);
                open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            }
            int req = id == null ? 0 : (id.hashCode() & 0x7fffffff);
            PendingIntent pi = PendingIntent.getActivity(ctx, req, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            String title;
            String body;
            if (!installed) {
                title = "WhatsApp not installed";
                body = "Message to " + who + ": " + message;
            } else if (opened) {
                title = "WhatsApp message ready";
                body = "To " + who + ": " + message;
            } else {
                title = "Scheduled message to " + who;
                body = message + " — tap to open the chat";
            }
            Notification n = new Notification.Builder(ctx, "evoxa_wa")
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .build();
            nm.notify((int) (System.currentTimeMillis() % 100000), n);
        } catch (Exception ignored) { }
    }

    // --------------------------------------------------------------- helpers

    public static boolean isAccessibilityEnabled(Context ctx) {
        try {
            AccessibilityManager am = (AccessibilityManager)
                    ctx.getSystemService(Context.ACCESSIBILITY_SERVICE);
            if (am == null) return false;
            List<AccessibilityServiceInfo> list =
                    am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK);
            for (AccessibilityServiceInfo i : list) {
                if (i.getId() != null && i.getId().contains("EvoxaA11yService")) return true;
            }
        } catch (Exception ignored) { }
        return false;
    }

    public static boolean isWhatsAppInstalled(Context ctx) {
        return installedPackage(ctx) != null;
    }

    public static String installedPackage(Context ctx) {
        if (isInstalled(ctx, WA)) return WA;
        if (isInstalled(ctx, WA_BUSINESS)) return WA_BUSINESS;
        return null;
    }

    private static boolean isInstalled(Context ctx, String pkg) {
        try {
            ctx.getPackageManager().getPackageInfo(pkg, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    public static String waDigits(Context ctx, String raw) {
        if (raw == null) return "";
        String text = raw.trim();
        String cc = digitsOnly(prefs(ctx).getString(K_COUNTRY, ""));
        String d = digitsOnly(text);
        if (d.isEmpty()) return "";
        if (text.startsWith("00")) d = d.substring(2);
        if (text.startsWith("+")) return d;

        // A locally dialled number: use the configured country code when we can.
        if (!cc.isEmpty()) {
            if (d.startsWith("0")) d = d.substring(1);
            if (!d.startsWith(cc) && d.length() <= 11) d = cc + d;
            return d;
        }

        // Best effort without a configured prefix: try E.164 via the SIM/network.
        try {
            TelephonyManager tm = (TelephonyManager) ctx.getSystemService(Context.TELEPHONY_SERVICE);
            String iso = tm == null ? "" : tm.getNetworkCountryIso();
            if (iso == null || iso.isEmpty()) iso = tm == null ? "" : tm.getSimCountryIso();
            if (iso != null && !iso.isEmpty()) {
                String e164 = android.telephony.PhoneNumberUtils.formatNumberToE164(text,
                        iso.toUpperCase(Locale.ROOT));
                if (e164 != null && e164.length() > 3) return digitsOnly(e164);
            }
        } catch (Exception ignored) { }
        return d;
    }

    public static String digitsOnly(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= '0' && c <= '9') b.append(c);
        }
        return b.toString();
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static Set<String> idsWith(Context ctx, String id) {
        Set<String> ids = new HashSet<>(prefs(ctx).getStringSet(K_IDS, new HashSet<String>()));
        ids.add(id);
        return ids;
    }

    private static String q(String s) {
        return JSONObject.quote(s == null ? "" : s);
    }

    private static String errMsg(Exception e) {
        if (e == null) return "unknown";
        String m = e.getMessage();
        return m == null || m.trim().isEmpty() ? e.getClass().getSimpleName() : m;
    }
}
