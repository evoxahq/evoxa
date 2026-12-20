package ai.evoxa.app.voice;

import android.app.AlarmManager;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.util.Log;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import ai.evoxa.app.EvoxaCore;
import ai.evoxa.app.EvoxaService;
import ai.evoxa.app.MainActivity;

/**
 * Floating pill shown over other apps while a voice session runs in the
 * background — and permanently (always-on-top) when the header toggle is on.
 * Controls: Start/Interrupt (icon follows session state), Mute/Unmute,
 * Keyboard/Voice (expands an in-pill text input; sending works without
 * opening the app), End (confirmation, then ends session + removes pill).
 * Requires "Display over other apps"; without it the session still runs
 * in the background, just without this UI.
 */
public final class VoiceFloatingControls {

    private static final String TAG = "VoiceFloating";
    public static final String PREFS = "evoxa_floating";
    public static final String KEY_ENABLED = "enabled";
    public static final String KEY_PENDING_TEXT = "pending_text";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static VoiceFloatingControls instance;
    private static volatile String lastState = "never-shown";

    /** Last show/hide outcome, surfaced in voice-session diagnostics. */
    public static String diagnostics() {
        return lastState;
    }

    /**
     * Temporarily makes the pill window pass-through so injected accessibility
     * taps under it reach the app (the pill sits exactly where close/menu
     * icons live). Restored right after the gesture completes.
     */
    public static void setOverlayTouchable(boolean touchable) {
        MAIN.post(() -> {
            VoiceFloatingControls inst = instance;
            if (inst != null) inst.applyTouchable(touchable);
        });
    }

    private void applyTouchable(boolean touchable) {
        if (root == null || lp == null || wm == null) return;
        if (touchable) {
            lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        } else {
            lp.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
        }
        try { wm.updateViewLayout(root, lp); } catch (Throwable ignored) { }
    }

    public static void noteState(String state) {
        if (state != null && !state.isEmpty()) lastState = state;
    }

    public static boolean isPermanentEnabled(Context ctx) {
        try {
            return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_ENABLED, false);
        } catch (Throwable t) {
            return false;
        }
    }

    /**
     * Persists permanent mode and applies it now. Returns true only when the
     * pill is (or will be) on screen; false with permission missing leaves the
     * preference set so granting access + returning to the app lights it up.
     */
    public static boolean setPermanentEnabled(Context ctx, boolean on) {
        try {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, on).apply();
        } catch (Throwable ignored) { }
        if (!on) {
            hide(ctx);
            try {
                Intent i = new Intent(ctx, EvoxaService.class);
                i.setAction(EvoxaService.ACTION_FLOATING_STOP);
                ctx.startService(i);
            } catch (Throwable ignored) { }
            lastState = "disabled";
            return false;
        }
        if (!Settings.canDrawOverlays(ctx.getApplicationContext())) {
            lastState = "permission-missing";
            return false;
        }
        try {
            Intent i = new Intent(ctx, EvoxaService.class);
            i.setAction(EvoxaService.ACTION_FLOATING_START);
            if (android.os.Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Throwable t) {
            Log.w(TAG, "floating start failed", t);
        }
        show(ctx);
        scheduleWatchdog(ctx, 60_000L);
        return true;
    }

    /** Alarm survives process death (incl. Recents kill): restarts pill service. */
    public static void scheduleWatchdog(Context ctx, long delayMs) {
        scheduleWatchdog(ctx, delayMs, 0xF10A);
    }

    public static void scheduleWatchdog(Context ctx, long delayMs, int requestCode) {
        try {
            AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            Intent i = new Intent(ctx, FloatingRestoreReceiver.class);
            PendingIntent pi = PendingIntent.getBroadcast(ctx, requestCode, i,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            long at = System.currentTimeMillis() + Math.max(1000L, delayMs);
            if (android.os.Build.VERSION.SDK_INT >= 31 && am.canScheduleExactAlarms()) {
                am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            } else {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
            }
        } catch (Throwable t) {
            Log.w(TAG, "watchdog schedule failed", t);
        }
    }

    private final Context appCtx;
    private final WindowManager wm;
    private LinearLayout root;
    private WindowManager.LayoutParams lp;
    private TextView dotView;
    private TextView startIcon;
    private TextView startLabel;
    private TextView muteIcon;
    private TextView muteLabel;
    private TextView kbIcon;
    private TextView kbLabel;
    private LinearLayout inputRow;
    private EditText inputEdit;
    private boolean inputExpanded = false;
    private long shownSessionId = 0L;
    private boolean showing = false;

    private final EvoxaVoiceSessionManager.EventSink sink = new EvoxaVoiceSessionManager.EventSink() {
        @Override
        public void onSessionEvent(String eventName, JSONObject payload) {
            if (!"voiceSessionState".equals(eventName)) return;
            refreshState();
            EvoxaVoiceSessionManager vs = null;
            try { vs = EvoxaCore.get(appCtx).voiceSession(); } catch (Throwable ignored) { }
            if (vs != null && shownSessionId > 0L && vs.getActiveSessionId() <= 0L
                    && !isPermanentEnabled(appCtx)) {
                hide(appCtx);
                stopBackgroundVoiceService();
            }
        }
    };

    private VoiceFloatingControls(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.wm = (WindowManager) appCtx.getSystemService(Context.WINDOW_SERVICE);
    }

    public static void show(Context ctx) {
        if (ctx == null) return;
        MAIN.post(() -> {
            try {
                EvoxaVoiceSessionManager vs = EvoxaCore.get(ctx).voiceSession();
                if (vs.getActiveSessionId() <= 0L && !isPermanentEnabled(ctx)) { lastState = "no-active-session"; return; }
                if (instance == null) instance = new VoiceFloatingControls(ctx);
                instance.showInternal(vs);
            } catch (Throwable t) {
                Log.w(TAG, "floating controls unavailable", t);
            }
        });
    }

    public static void hide(Context ctx) {
        MAIN.post(() -> {
            VoiceFloatingControls inst = instance;
            if (inst != null) {
                inst.hideInternal();
                instance = null;
            }
        });
    }

    public static boolean isShowing() {
        return instance != null && instance.showing;
    }

    private void showInternal(EvoxaVoiceSessionManager vs) {
        if (showing && root != null && root.getWindowToken() != null) return;
        showing = false; // stale window (token gone): recreate below
        if (wm == null) { lastState = "no-window-manager"; return; }
        if (EvoxaService.isMainVisible() && !isPermanentEnabled(appCtx)) {
            // Foreground service is already running; the pill appears when the
            // app leaves the foreground (setMainVisible(false) re-triggers show).
            // Permanent mode deliberately shows even over our own app.
            lastState = "deferred-main-visible";
            return;
        }
        if (!Settings.canDrawOverlays(appCtx)) {
            lastState = "permission-missing";
            Log.i(TAG, "overlay permission not granted; background voice runs without floating controls");
            return;
        }
        shownSessionId = vs.getActiveSessionId();
        root = buildRoot(vs);
        lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.END;
        lp.x = dp(10);
        lp.y = dp(104);
        try {
            wm.addView(root, lp);
            showing = true;
            lastState = "showing";
            vs.addEventSink(sink);
            refreshState();
        } catch (Throwable t) {
            lastState = "failed:" + t;
            Log.w(TAG, "failed to add floating controls", t);
            root = null;
            showing = false;
        }
    }

    private void hideInternal() {
        VisualCursor.hideNow(appCtx);
        if (!showing) { lastState = "hidden"; return; }
        showing = false;
        lastState = "hidden";
        inputExpanded = false;
        try { EvoxaCore.get(appCtx).voiceSession().removeEventSink(sink); } catch (Throwable ignored) { }
        if (root != null && wm != null) {
            try { wm.removeView(root); } catch (Throwable ignored) { }
            root = null;
        }
        shownSessionId = 0L;
    }

    // ---------- UI construction ----------

    private LinearLayout buildRoot(EvoxaVoiceSessionManager vs) {
        LinearLayout bar = new LinearLayout(appCtx);
        bar.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.RECTANGLE);
        bg.setCornerRadius(dp(28));
        bg.setColor(0xE6171233);
        bg.setStroke(dp(1), 0x66A96CFF);
        bar.setBackground(bg);
        bar.setElevation(dp(8));
        bar.setPadding(dp(10), dp(7), dp(10), dp(7));

        LinearLayout row = new LinearLayout(appCtx);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        bar.addView(row);

        dotView = new TextView(appCtx);
        dotView.setText("●");
        dotView.setTextColor(0xFF6B688A);
        dotView.setTextSize(10f);
        dotView.setPadding(dp(7), dp(10), dp(3), dp(10));
        row.addView(dotView);
        attachDrag(dotView, bar);

        TextView[] startRefs = controlButton("▶", "Start", Color.WHITE, row);
        startIcon = startRefs[0];
        startLabel = startRefs[1];
        ((LinearLayout) startRefs[0].getParent()).setOnClickListener(v -> onStartInterruptTap());

        TextView[] muteRefs = controlButton("🔇", "Mute", Color.WHITE, row);
        muteIcon = muteRefs[0];
        muteLabel = muteRefs[1];
        ((LinearLayout) muteIcon.getParent()).setOnClickListener(v -> onMuteTap());

        TextView[] kbRefs = controlButton("⌨", "Keyboard", Color.WHITE, row);
        kbIcon = kbRefs[0];
        kbLabel = kbRefs[1];
        ((LinearLayout) kbIcon.getParent()).setOnClickListener(v -> onKeyboardTap());

        TextView[] endRefs = controlButton("✕", "End", 0xFFFDA4AF, row);
        ((LinearLayout) endRefs[0].getParent()).setOnClickListener(v -> confirmEnd(vs));

        inputRow = new LinearLayout(appCtx);
        inputRow.setOrientation(LinearLayout.HORIZONTAL);
        inputRow.setGravity(Gravity.CENTER_VERTICAL);
        inputRow.setPadding(dp(2), dp(8), dp(2), dp(2));
        inputRow.setVisibility(View.GONE);

        inputEdit = new EditText(appCtx);
        inputEdit.setHint("Ask Evoxa…");
        inputEdit.setHintTextColor(0xFF8E8BB8);
        inputEdit.setTextColor(Color.WHITE);
        inputEdit.setTextSize(14f);
        inputEdit.setSingleLine(true);
        inputEdit.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        inputEdit.setImeOptions(EditorInfo.IME_ACTION_SEND);
        GradientDrawable editBg = new GradientDrawable();
        editBg.setShape(GradientDrawable.RECTANGLE);
        editBg.setCornerRadius(dp(999));
        editBg.setColor(0x26FFFFFF);
        editBg.setStroke(dp(1), 0x33A96CFF);
        inputEdit.setBackground(editBg);
        inputEdit.setPadding(dp(14), dp(9), dp(14), dp(9));
        inputEdit.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                submitInput();
                return true;
            }
            return false;
        });
        LinearLayout.LayoutParams editLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        inputEdit.setLayoutParams(editLp);
        inputRow.addView(inputEdit);

        TextView sendBtn = new TextView(appCtx);
        sendBtn.setText("➤");
        sendBtn.setTextSize(16f);
        sendBtn.setTextColor(0xFFC4B5FD);
        sendBtn.setContentDescription("Send");
        sendBtn.setPadding(dp(12), dp(9), dp(8), dp(9));
        sendBtn.setOnClickListener(v -> submitInput());
        inputRow.addView(sendBtn);

        bar.addView(inputRow);
        return bar;
    }

    private TextView[] controlButton(String icon, String label, int iconColor, LinearLayout parent) {
        LinearLayout cell = new LinearLayout(appCtx);
        cell.setOrientation(LinearLayout.VERTICAL);
        cell.setGravity(Gravity.CENTER_HORIZONTAL);
        cell.setPadding(dp(9), dp(5), dp(9), dp(5));
        cell.setMinimumWidth(dp(56));
        cell.setForeground(appCtx.getTheme().obtainStyledAttributes(
                new int[]{android.R.attr.selectableItemBackgroundBorderless}).getDrawable(0));

        TextView iconView = new TextView(appCtx);
        iconView.setText(icon);
        iconView.setTextSize(18f);
        iconView.setTextColor(iconColor);
        iconView.setSingleLine(true);
        iconView.setIncludeFontPadding(false);
        iconView.setGravity(Gravity.CENTER);
        cell.addView(iconView);

        TextView labelView = new TextView(appCtx);
        labelView.setText(label);
        labelView.setTextSize(9.5f);
        labelView.setTextColor(0xFFB9B6D9);
        labelView.setSingleLine(true);
        labelView.setIncludeFontPadding(false);
        labelView.setGravity(Gravity.CENTER);
        cell.addView(labelView);

        parent.addView(cell);
        return new TextView[]{iconView, labelView};
    }

    private void attachDrag(View handle, View rootView) {
        handle.setOnTouchListener((view, ev) -> {
            WindowManager.LayoutParams params = (WindowManager.LayoutParams) rootView.getLayoutParams();
            if (params == null) return false;
            switch (ev.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    handle.setTag(new float[]{ev.getRawX(), ev.getRawY(), params.x, params.y});
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float[] start = (float[]) handle.getTag();
                    if (start == null) return true;
                    params.x = Math.round(start[2] - (ev.getRawX() - start[0]));
                    params.y = Math.round(start[3] + (ev.getRawY() - start[1]));
                    try { wm.updateViewLayout(rootView, params); } catch (Throwable ignored) { }
                    return true;
                default:
                    return true;
            }
        });
    }

    // ---------- Actions ----------

    private void onStartInterruptTap() {
        try {
            EvoxaVoiceSessionManager mgr = EvoxaCore.get(appCtx).voiceSession();
            if (mgr.getActiveSessionId() <= 0L) {
                mgr.startSession("chat_composer", true);
            } else {
                mgr.requestManualInterrupt("floating_interrupt");
            }
        } catch (Throwable t) {
            Log.w(TAG, "floating start/interrupt failed", t);
        }
        refreshState();
    }

    private void onMuteTap() {
        try {
            EvoxaVoiceSessionManager mgr = EvoxaCore.get(appCtx).voiceSession();
            boolean nowMuted = !mgr.getStatusJson().optBoolean("muted", false);
            mgr.setMuted(nowMuted);
        } catch (Throwable t) {
            Log.w(TAG, "floating mute failed", t);
        }
        refreshState();
    }

    private void onKeyboardTap() {
        if (inputExpanded) {
            collapseInput();
            // Back to voice mode without opening the app.
            try {
                EvoxaVoiceSessionManager mgr = EvoxaCore.get(appCtx).voiceSession();
                if (mgr.getActiveSessionId() <= 0L) mgr.startSession("chat_composer", true);
            } catch (Throwable t) {
                Log.w(TAG, "floating voice restart failed", t);
            }
            refreshState();
        } else {
            expandInput();
        }
    }

    private void expandInput() {
        if (root == null || lp == null) return;
        inputExpanded = true;
        inputRow.setVisibility(View.VISIBLE);
        lp.flags &= ~WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN
                | WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE;
        try { wm.updateViewLayout(root, lp); } catch (Throwable ignored) { }
        kbIcon.setText("🎤");
        kbLabel.setText("Voice");
        inputEdit.requestFocus();
        try {
            InputMethodManager imm = (InputMethodManager) appCtx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.showSoftInput(inputEdit, InputMethodManager.SHOW_IMPLICIT);
        } catch (Throwable ignored) { }
    }

    private void collapseInput() {
        if (root == null || lp == null) return;
        inputExpanded = false;
        try {
            InputMethodManager imm = (InputMethodManager) appCtx.getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null && inputEdit.getWindowToken() != null) {
                imm.hideSoftInputFromWindow(inputEdit.getWindowToken(), 0);
            }
        } catch (Throwable ignored) { }
        inputEdit.clearFocus();
        inputRow.setVisibility(View.GONE);
        lp.flags |= WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE;
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN;
        try { wm.updateViewLayout(root, lp); } catch (Throwable ignored) { }
        kbIcon.setText("⌨");
        kbLabel.setText("Keyboard");
    }

    private void submitInput() {
        String text = inputEdit.getText() == null ? "" : inputEdit.getText().toString().trim();
        if (text.isEmpty()) return;
        boolean delivered = false;
        try {
            delivered = MainActivity.deliverExternalCommandFromFloating(text);
        } catch (Throwable ignored) { }
        if (!delivered) {
            // App UI not alive (e.g. swiped from Recents): queue for next open.
            try {
                appCtx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                        .edit().putString(KEY_PENDING_TEXT, text).apply();
            } catch (Throwable ignored) { }
        }
        inputEdit.setText("");
        collapseInput();
        refreshState();
    }

    private void confirmEnd(EvoxaVoiceSessionManager vs) {
        collapseInputQuietly();
        try {
            AlertDialog dialog = new AlertDialog.Builder(appCtx)
                    .setTitle("End voice session?")
                    .setMessage("Evoxa will stop listening and speaking.")
                    .setPositiveButton("End session", (d, which) -> {
                        try { vs.endSession("floating_end"); } catch (Throwable ignored) { }
                        // End removes the pill entirely (incl. permanent mode).
                        setPermanentEnabled(appCtx, false);
                    })
                    .setNegativeButton("Cancel", null)
                    .create();
            if (dialog.getWindow() != null) {
                dialog.getWindow().setType(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY);
            }
            dialog.show();
        } catch (Throwable t) {
            Log.w(TAG, "end confirmation failed", t);
        }
    }

    private void collapseInputQuietly() {
        if (inputExpanded) collapseInput();
    }

    private void stopBackgroundVoiceService() {
        try {
            Intent i = new Intent(appCtx, EvoxaService.class);
            i.setAction(EvoxaService.ACTION_BG_VOICE_STOP);
            appCtx.startService(i);
        } catch (Throwable ignored) { }
    }

    // ---------- State ----------

    private void refreshState() {
        if (root == null) return;
        MAIN.post(() -> {
            if (root == null) return;
            try {
                EvoxaVoiceSessionManager mgr = EvoxaCore.get(appCtx).voiceSession();
                boolean active = mgr.getActiveSessionId() > 0L;
                boolean muted = mgr.getStatusJson().optBoolean("muted", false);
                if (startIcon != null) startIcon.setText(active ? "❚❚" : "▶");
                if (startLabel != null) startLabel.setText(active ? "Interrupt" : "Start");
                if (dotView != null) dotView.setTextColor(active ? 0xFFB344FF : 0xFF6B688A);
                if (muteIcon != null) muteIcon.setText(muted ? "🔊" : "🔇");
                if (muteLabel != null) muteLabel.setText(muted ? "Unmute" : "Mute");
                if (kbIcon != null && !inputExpanded) kbIcon.setText("⌨");
                if (kbLabel != null && !inputExpanded) kbLabel.setText("Keyboard");
            } catch (Throwable ignored) { }
        });
    }

    private int dp(float v) {
        float density = appCtx.getResources().getDisplayMetrics().density;
        return Math.max(1, Math.round(v * density));
    }
}
