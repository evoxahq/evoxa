package ai.evoxa.app;

import android.Manifest;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.AlarmManager;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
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
    public static final String ACTION_WA_CANCEL = "ai.evoxa.app.WA_CANCEL";
    /** Fired the instant a send is armed so the accessibility service can start
     *  hunting for WhatsApp's composer immediately instead of waiting for an
     *  event that some WhatsApp builds never emit. */
    public static final String ACTION_WA_ARMED = "ai.evoxa.app.WA_ARMED";

    /** A schedule that fired while the phone was off/rebooting is still worth
     *  delivering for this long; older ones become a "missed" notification. */
    private static final long MISSED_GRACE_MS = 30 * 60 * 1000L;

    private static final String PREFS = "evoxa_whatsapp";
    private static final String K_PENDING = "pending";
    private static final String K_IDS = "schedule_ids";
    private static final String K_COUNTRY = "country_code";
    private static final String K_DIAG = "diag";
    private static final String K_SENT = "sent_";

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
        armPending(ctx, id, number, name, message, ttlMs, false);
    }

    /**
     * @param autoLaunch when true the accessibility service may open the chat
     *                   itself (it is bound by the system, so it is exempt from
     *                   background-activity-launch limits). Used for scheduled
     *                   sends that must fire with Evoxa closed.
     */
    public static void armPending(Context ctx, String id, String number, String name,
                                  String message, long ttlMs, boolean autoLaunch) {
        if (wasSent(ctx, id == null || id.isEmpty() ? "now" : id)) return;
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
            pending.put("autoLaunch", autoLaunch);
            prefs(ctx).edit().putString(K_PENDING, pending.toString()).apply();
        } catch (Exception ignored) { }
        // Wake the accessibility service right away. Some WhatsApp versions open
        // the chat without emitting a TYPE_WINDOW_STATE_CHANGED event, which used
        // to leave a send armed until it expired.
        try {
            Intent armed = new Intent(ACTION_WA_ARMED);
            armed.setPackage(ctx.getPackageName());
            ctx.sendBroadcast(armed);
        } catch (Exception ignored) { }
        try {
            JSONObject d = new JSONObject();
            d.put("stage", "armed");
            d.put("note", "waiting for WhatsApp composer");
            d.put("id", id == null ? "" : id);
            d.put("name", name == null ? "" : name);
            recordDiag(ctx, d);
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

            boolean exact = armAlarm(ctx, o);
            o.put("exact", exact);
            prefs(ctx).edit().putString("sched_" + id, o.toString()).apply();

            JSONObject out = new JSONObject(o.toString());
            out.put("ok", true);
            out.put("exact", exact);
            out.put("notifications", notificationsEnabled(ctx));
            out.put("fullScreen", canUseFullScreenIntent(ctx));
            if (!exact) out.put("needsExactPermission", true);
            return out.toString();
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":\"schedule-failed\",\"detail\":" + q(errMsg(e)) + "}";
        }
    }

    /**
     * Arms the system alarm for one stored schedule. setAlarmClock() is used
     * because it is never deferred by Doze and wakes the phone even when Evoxa
     * has been closed; if exact-alarm access is missing we degrade to an
     * inexact wake-up instead of failing.
     */
    private static boolean armAlarm(Context ctx, JSONObject o) {
        String id = o.optString("id", "");
        long at = o.optLong("at", 0L);
        if (id.isEmpty() || at <= 0L) return false;
        try {
            Intent i = new Intent(ctx, WhatsAppSendReceiver.class);
            i.setAction(ACTION_WA_SEND);
            i.putExtra("id", id);
            i.putExtra("number", o.optString("number", ""));
            i.putExtra("name", o.optString("name", ""));
            i.putExtra("message", o.optString("message", ""));
            i.putExtra("autoSend", o.optBoolean("autoSend", true));
            int req = id.hashCode() & 0x7fffffff;
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pi = PendingIntent.getBroadcast(ctx, req, i, flags);
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return false;

            if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                return false;
            }
            try {
                Intent show = new Intent(ctx, MainActivity.class);
                show.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                PendingIntent showPi = PendingIntent.getActivity(ctx, req + 1, show,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, showPi), pi);
                return true;
            } catch (SecurityException se) {
                try {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                    return true;
                } catch (SecurityException se2) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
                    return false;
                }
            }
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Recreates every future alarm from storage. Called at boot, after an app
     * update, when the clock changes, when Evoxa starts, and whenever the
     * schedule list is read. This is what makes schedules survive a reboot or
     * a force-stop that cleared AlarmManager.
     */
    public static void restoreAlarms(Context ctx) {
        Set<String> ids = new HashSet<>(prefs(ctx).getStringSet(K_IDS, new HashSet<String>()));
        Set<String> keep = new HashSet<>();
        long now = System.currentTimeMillis();
        for (String id : ids) {
            String raw = prefs(ctx).getString("sched_" + id, "");
            if (raw == null || raw.isEmpty()) continue;
            try {
                JSONObject o = new JSONObject(raw);
                long at = o.optLong("at", 0L);
                if (at <= 0L) {
                    prefs(ctx).edit().remove("sched_" + id).apply();
                    continue;
                }
                if (at > now + 1000L) {
                    keep.add(id);
                    armAlarm(ctx, o);
                } else if (now - at <= MISSED_GRACE_MS) {
                    fireScheduled(ctx, o);
                } else {
                    cancelSchedule(ctx, id);
                    notifyScheduled(ctx, o, false, "Missed scheduled message");
                }
            } catch (Exception ignored) { }
        }
        prefs(ctx).edit().putStringSet(K_IDS, keep).apply();
    }

    /**
     * Delivers one due schedule. The alarm receiver cannot start a background
     * activity directly on Android 10+, so with auto-send + an unlocked screen
     * we try a direct open and always post a notification whose PendingIntent
     * lets the system launch the chat (the allowed path). A locked phone gets
     * a full-screen notification that wakes the screen and asks for unlock.
     */
    public static synchronized void fireScheduled(Context ctx, JSONObject o) {
        String id = o.optString("id", "");
        String number = o.optString("number", "");
        String name = o.optString("name", "");
        String message = o.optString("message", "");
        boolean autoSend = o.optBoolean("autoSend", true);

        // Another path (receiver, restore, schedule list) may already have
        // fired or cancelled this one. At-most-once delivery matters here.
        if (id.isEmpty() || prefs(ctx).getString("sched_" + id, null) == null) return;
        cancelSchedule(ctx, id);

        String digits = waDigits(ctx, number);
        if (digits.length() < 5) {
            result(ctx, id, "failed", name);
            return;
        }
        if (installedPackage(ctx) == null) {
            notifyScheduled(ctx, o, false, "WhatsApp not installed");
            result(ctx, id, "failed", name);
            return;
        }

        boolean a11y = autoSend && isAccessibilityEnabled(ctx);
        boolean locked = isKeyguardLocked(ctx);
        boolean awake = isInteractive(ctx);
        boolean fullScreen = canUseFullScreenIntent(ctx);
        if (a11y) armPending(ctx, id, digits, name, message, 10 * 60 * 1000L, true);
        try {
            JSONObject d = new JSONObject();
            d.put("stage", "due");
            d.put("id", id);
            d.put("name", name == null ? "" : name);
            d.put("locked", locked);
            d.put("awake", awake);
            d.put("fullScreen", fullScreen);
            d.put("a11y", a11y);
            recordDiag(ctx, d);
        } catch (Exception ignored) { }

        // A locked, sleeping phone needs the screen on before any unlock card can
        // be seen. A short screen wake-up is the only thing an app can do without
        // the user's authentication.
        if (!awake) wakeScreen(ctx);

        // Post the delivery card first. While locked/asleep its full-screen
        // intent is the system-allowed way to bring the unlock card up.
        notifyScheduled(ctx, o, locked || !awake, null);

        // Preferred path when the user is already using the phone: the
        // accessibility service is bound by the system, so it is exempt from
        // background-activity-launch limits and can open WhatsApp with Evoxa
        // closed. It refuses to run while the keyguard is up.
        boolean opened = a11y && EvoxaA11yService.launchPendingChat(ctx);

        // The alarm broadcast itself carries a short background-activity-start
        // window, so a direct launch from the receiver is also allowed on most
        // builds. Fall back to it when the accessibility service is not live.
        if (!opened) {
            try {
                Intent launch = launchIntent(ctx, o, a11y);
                ctx.startActivity(launch);
                opened = true;
                try {
                    JSONObject d = new JSONObject();
                    d.put("stage", "launched");
                    d.put("note", "direct launch from alarm receiver");
                    d.put("id", id);
                    d.put("name", name == null ? "" : name);
                    recordDiag(ctx, d);
                } catch (Exception ignored) { }
            } catch (Exception directFail) {
                try {
                    JSONObject d = new JSONObject();
                    d.put("stage", "launch-failed");
                    d.put("note", errMsg(directFail));
                    d.put("id", id);
                    d.put("name", name == null ? "" : name);
                    recordDiag(ctx, d);
                } catch (Exception ignored) { }
            }
        }

        // Ask AlarmManager to start the same activity as a system-sent
        // PendingIntent too. On a locked/asleep phone this is the path that
        // reliably gets the unlock card on screen even if the direct launch was
        // silently dropped. The activity de-duplicates by schedule id.
        if (!opened || locked || !awake) {
            launchScheduledActivity(ctx, o, locked || !awake ? 700L : 1100L, a11y);
        }

        result(ctx, id, opened ? "opened" : "notified", name);
    }

    /**
     * Turns the screen on for a few seconds so a lock-screen delivery card is
     * visible. A secure keyguard still requires the user's unlock, but this makes
     * the prompt immediate instead of hidden behind a dark screen.
     */
    @SuppressWarnings("deprecation")
    private static void wakeScreen(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return;
            PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.FULL_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP
                            | PowerManager.ON_AFTER_RELEASE, "evoxa:wa-delivery");
            wl.acquire(8000L);
        } catch (Exception ignored) { }
    }

    /** Intent for our own launch activity that opens the prefilled chat. */
    private static Intent launchIntent(Context ctx, JSONObject o, boolean autoSend) {
        Intent open = new Intent(ctx, WhatsAppLaunchActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        open.putExtra("id", o.optString("id", ""));
        open.putExtra("number", o.optString("number", ""));
        open.putExtra("name", o.optString("name", ""));
        open.putExtra("message", o.optString("message", ""));
        open.putExtra("autoSend", autoSend);
        return open;
    }

    /**
     * Schedules the system to start {@link WhatsAppLaunchActivity} shortly from
     * now using an activity PendingIntent as the alarm operation. The system is
     * the sender, so this bypasses the background-activity-launch restriction
     * that stops a receiver calling startActivity() directly.
     */
    private static void launchScheduledActivity(Context ctx, JSONObject o, long delayMs,
                                                boolean autoSend) {
        try {
            Intent open = launchIntent(ctx, o, autoSend);
            int req = (o.optString("id", "launch").hashCode() & 0x7fffffff) + 3;
            PendingIntent pi = PendingIntent.getActivity(ctx, req, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            long at = System.currentTimeMillis() + Math.max(250L, delayMs);
            try {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } catch (SecurityException se) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Exception ignored) { }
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
                if (at <= 0L) {
                    prefs(ctx).edit().remove("sched_" + id).apply();
                    continue;
                }
                if (at <= now + 1000L) {
                    if (now - at <= MISSED_GRACE_MS) {
                        fireScheduled(ctx, o);
                    } else {
                        cancelSchedule(ctx, id);
                        notifyScheduled(ctx, o, false, "Missed scheduled message");
                    }
                    continue;
                }
                // Re-arm on every read: cheap, and it restores alarms lost to a
                // force-stop or an OEM cleanup while Evoxa was closed.
                keep.add(id);
                armAlarm(ctx, o);
                arr.put(o);
            } catch (Exception ignored) { }
        }
        prefs(ctx).edit().putStringSet(K_IDS, keep).apply();
        try {
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("schedules", arr);
            out.put("now", now);
            out.put("notifications", notificationsEnabled(ctx));
            out.put("fullScreen", canUseFullScreenIntent(ctx));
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
            cancelNotification(ctx, id);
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
            o.put("notifications", notificationsEnabled(ctx));
            o.put("fullScreen", canUseFullScreenIntent(ctx));
            o.put("battery", isBatteryUnrestricted(ctx));
            o.put("overlay", canDrawOverlays(ctx));
            o.put("countryCode", prefs(ctx).getString(K_COUNTRY, ""));
            JSONObject p = pending(ctx);
            o.put("pending", p == null ? JSONObject.NULL : p);
            JSONObject last = lastDiag(ctx);
            o.put("last", last == null ? JSONObject.NULL : last);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false}";
        }
    }

    // ------------------------------------------------------------ diagnostics

    /** Records one auto-send observation so the user can see, in-app, exactly
     *  how far the send got without needing a computer or logcat. */
    public static void recordDiag(Context ctx, JSONObject entry) {
        try {
            if (entry == null) return;
            entry.put("at", System.currentTimeMillis());
            JSONArray arr;
            try {
                arr = new JSONArray(prefs(ctx).getString(K_DIAG, "[]"));
            } catch (Exception e) {
                arr = new JSONArray();
            }
            // Newest first, capped so prefs stay tiny.
            JSONArray next = new JSONArray();
            next.put(entry);
            for (int i = 0; i < arr.length() && next.length() < 14; i++) next.put(arr.get(i));
            prefs(ctx).edit().putString(K_DIAG, next.toString()).apply();
        } catch (Exception ignored) { }
    }

    public static JSONObject lastDiag(Context ctx) {
        try {
            JSONArray arr = new JSONArray(prefs(ctx).getString(K_DIAG, "[]"));
            return arr.length() == 0 ? null : arr.getJSONObject(0);
        } catch (Exception e) {
            return null;
        }
    }

    /** Full auto-send state for the in-app diagnostics card. */
    public static String diagnostics(Context ctx) {
        try {
            JSONObject o = new JSONObject();
            o.put("ok", true);
            o.put("a11y", isAccessibilityEnabled(ctx));
            o.put("service", EvoxaA11yService.isConnected());
            o.put("overlay", canDrawOverlays(ctx));
            o.put("notifications", notificationsEnabled(ctx));
            o.put("fullScreen", canUseFullScreenIntent(ctx));
            JSONObject p = pending(ctx);
            o.put("pending", p == null ? JSONObject.NULL : p);
            try {
                JSONArray arr = new JSONArray(prefs(ctx).getString(K_DIAG, "[]"));
                o.put("events", arr);
            } catch (Exception e) {
                o.put("events", new JSONArray());
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false}";
        }
    }

    public static void clearDiagnostics(Context ctx) {
        try { prefs(ctx).edit().remove(K_DIAG).apply(); } catch (Exception ignored) { }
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

    /** Notifications are how a scheduled message surfaces when the process is dead. */
    public static void openNotificationSettings(Context ctx) {
        try {
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            i.putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            openAppDetails(ctx);
        }
    }

    /** Android 14+ special access that lets a locked phone show the chat instantly. */
    public static void openFullScreenSettings(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                Intent i = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT,
                        Uri.parse("package:" + ctx.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } else {
                openNotificationSettings(ctx);
            }
        } catch (Exception e) {
            openAppDetails(ctx);
        }
    }

    /**
     * "Display over other apps" is one of the few permissions Android grants an
     * exemption for background activity starts. With it, a scheduled message can
     * open WhatsApp immediately even when Evoxa is in the background.
     */
    public static boolean canDrawOverlays(Context ctx) {
        try {
            return Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(ctx);
        } catch (Exception e) {
            return false;
        }
    }

    public static void openOverlaySettings(Context ctx) {
        try {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            openAppDetails(ctx);
        }
    }

    /** Stops aggressive OEM battery savers from cancelling alarms after a swipe. */
    public static void openBatterySettings(Context ctx) {
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                    Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception e) {
            try {
                Intent i = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(i);
            } catch (Exception ignored) {
                openAppDetails(ctx);
            }
        }
    }

    private static void openAppDetails(Context ctx) {
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + ctx.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(i);
        } catch (Exception ignored) { }
    }

    public static boolean notificationsEnabled(Context ctx) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm == null || nm.areNotificationsEnabled();
        } catch (Exception e) {
            return true;
        }
    }

    public static boolean canUseFullScreenIntent(Context ctx) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
                return nm != null && nm.canUseFullScreenIntent();
            }
            return true;
        } catch (Exception e) {
            return true;
        }
    }

    public static boolean isBatteryUnrestricted(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
        } catch (Exception e) {
            return true;
        }
    }

    private static boolean isKeyguardLocked(Context ctx) {
        try {
            KeyguardManager km = (KeyguardManager) ctx.getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isKeyguardLocked();
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isInteractive(Context ctx) {
        try {
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            return pm == null || pm.isInteractive();
        } catch (Exception e) {
            return true;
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

    /**
     * True when this schedule already produced a confirmed send very recently.
     * Prevents the alarm, the notification and the launch activity from sending
     * the same message twice if the user taps while auto-send is finishing.
     */
    public static boolean wasSent(Context ctx, String id) {
        if (id == null || id.isEmpty() || "now".equals(id)) return false;
        try {
            long at = prefs(ctx).getLong(K_SENT + id, 0L);
            return at > 0L && System.currentTimeMillis() - at < 15 * 60 * 1000L;
        } catch (Exception e) {
            return false;
        }
    }

    public static void result(Context ctx, String id, String status, String name) {
        try {
            // Keep the delivery card for opened/notified/timeout/failed: it is
            // the only way back into the chat when Evoxa is dead. Only a
            // confirmed send makes the card obsolete.
            if ("sent".equals(status)) {
                cancelNotification(ctx, id);
                if (id != null && !id.isEmpty() && !"now".equals(id)) {
                    prefs(ctx).edit().putLong(K_SENT + id, System.currentTimeMillis()).apply();
                }
            }
            try {
                JSONObject d = new JSONObject();
                d.put("stage", "result");
                d.put("id", id == null ? "" : id);
                d.put("status", status == null ? "" : status);
                d.put("name", name == null ? "" : name);
                recordDiag(ctx, d);
            } catch (Exception ignored) { }
            Intent i = new Intent(ACTION_WA_RESULT);
            i.setPackage(ctx.getPackageName());
            i.putExtra("id", id == null ? "" : id);
            i.putExtra("status", status == null ? "" : status);
            i.putExtra("name", name == null ? "" : name);
            ctx.sendBroadcast(i);
        } catch (Exception ignored) { }
    }

    /**
     * Posts the delivery card. The content/full-screen PendingIntent points at
     * WhatsAppLaunchActivity, so the launch is performed by the system and is
     * therefore allowed from the background (and over the lock screen).
     */
    public static void notifyScheduled(Context ctx, JSONObject o, boolean urgent, String titleOverride) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel("evoxa_wa", "WhatsApp messages",
                        NotificationManager.IMPORTANCE_HIGH);
                ch.setDescription("Scheduled WhatsApp messages");
                ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                nm.createNotificationChannel(ch);
            }
            String id = o.optString("id", "");
            String number = o.optString("number", "");
            String name = o.optString("name", "");
            String message = o.optString("message", "");
            String who = name == null || name.isEmpty() ? "contact" : name;
            boolean installed = installedPackage(ctx) != null;

            Intent open = new Intent(ctx, WhatsAppLaunchActivity.class);
            open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                    | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            open.putExtra("id", id);
            open.putExtra("number", number);
            open.putExtra("name", name);
            open.putExtra("message", message);
            open.putExtra("autoSend", o.optBoolean("autoSend", true)
                    && isAccessibilityEnabled(ctx));
            int req = id.isEmpty() ? 0 : (id.hashCode() & 0x7fffffff);
            PendingIntent pi = PendingIntent.getActivity(ctx, req, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            Intent cancel = new Intent(ctx, WhatsAppSendReceiver.class);
            cancel.setAction(ACTION_WA_CANCEL);
            cancel.putExtra("id", id);
            PendingIntent cancelPi = PendingIntent.getBroadcast(ctx, req + 2, cancel,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

            String title;
            if (titleOverride != null && !titleOverride.isEmpty()) {
                title = titleOverride;
            } else if (!installed) {
                title = "WhatsApp not installed";
            } else if (isKeyguardLocked(ctx)) {
                title = "WhatsApp message to " + who;
            } else {
                title = "Scheduled message to " + who;
            }
            String body = message.isEmpty() ? "Tap to open the chat" : message;
            if (!installed) body = "Message to " + who + ": " + message;

            Notification.Builder b = new Notification.Builder(ctx, "evoxa_wa")
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(title)
                    .setContentText(body)
                    .setStyle(new Notification.BigTextStyle().bigText(body))
                    .setCategory(Notification.CATEGORY_MESSAGE)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setPriority(Notification.PRIORITY_MAX)
                    .setAutoCancel(true)
                    .setContentIntent(pi)
                    .addAction(new Notification.Action.Builder(
                            Icon.createWithResource(ctx, R.drawable.ic_notification),
                            installed ? "Open chat" : "Open Evoxa", pi).build())
                    .addAction(new Notification.Action.Builder(
                            Icon.createWithResource(ctx, R.drawable.ic_notification),
                            "Cancel", cancelPi).build());

            // Only while locked/off does this need to take over the screen; if
            // the system denies it, the same card stays as a heads-up alert.
            if (urgent && canUseFullScreenIntent(ctx)) {
                b.setFullScreenIntent(pi, true);
            }
            nm.notify(notifId(id), b.build());
        } catch (Exception ignored) { }
    }

    public static void cancelNotification(Context ctx, String id) {
        try {
            NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(notifId(id));
        } catch (Exception ignored) { }
    }

    private static int notifId(String id) {
        int h = id == null ? 0 : id.hashCode();
        return 0x57410000 | (h & 0xFFFF);
    }

    // --------------------------------------------------------------- helpers

    public static boolean isAccessibilityEnabled(Context ctx) {
        // Two independent checks: the secure setting is authoritative even
        // while the service is still binding, and the manager check confirms
        // the service is actually live.
        try {
            String component = ctx.getPackageName() + "/" + EvoxaA11yService.class.getName();
            String enabled = Settings.Secure.getString(ctx.getContentResolver(),
                    Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            if (enabled != null && enabled.toLowerCase(Locale.ROOT)
                    .contains(component.toLowerCase(Locale.ROOT))) {
                return true;
            }
        } catch (Exception ignored) { }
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
