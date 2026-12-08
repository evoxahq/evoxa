package ai.evoxa.app;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The target of a scheduled message's full-screen notification. Because the
 * system starts this activity from the notification PendingIntent, the launch
 * is allowed even when Evoxa is closed. It wakes the screen, arms the
 * accessibility auto-send, and opens the prefilled WhatsApp chat; if the phone
 * is locked it asks for unlock first, then continues automatically.
 */
public class WhatsAppLaunchActivity extends Activity {

    private static final long PENDING_TTL_MS = 10 * 60 * 1000L;
    private static final long GIVE_UP_MS = 5 * 60 * 1000L;
    private static final long UNLOCK_POLL_MS = 500L;
    private static String activeId = null;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean launched = false;
    private boolean autoSend = true;
    private KeyguardManager keyguard = null;
    private String id = "";
    private String number = "";
    private String message = "";
    private String givenName = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        }
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED
                | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                | WindowManager.LayoutParams.FLAG_DISMISS_KEYGUARD);

        Intent src = getIntent();
        id = src == null ? "" : src.getStringExtra("id");
        number = src == null ? "" : src.getStringExtra("number");
        message = src == null ? "" : src.getStringExtra("message");
        givenName = src == null ? "" : src.getStringExtra("name");
        autoSend = src == null || src.getBooleanExtra("autoSend", true);

        if (id == null) id = "";
        if (number == null) number = "";
        if (message == null) message = "";
        if (givenName == null) givenName = "";

        // The alarm and the notification can both try to launch this activity for
        // the same schedule. Only one may drive the chat.
        if (activeId != null && activeId.equals(id)) {
            finish();
            return;
        }
        if (WhatsAppKit.wasSent(this, id)) {
            finish();
            return;
        }
        activeId = id;

        if (autoSend && WhatsAppKit.isAccessibilityEnabled(this)) {
            WhatsAppKit.armPending(this, id, number, givenName, message, PENDING_TTL_MS);
        }

        if (WhatsAppKit.installedPackage(this) == null) {
            // The alarm already posted a notification explaining this.
            finish();
            return;
        }

        keyguard = (KeyguardManager) getSystemService(KEYGUARD_SERVICE);
        if (keyguard != null && keyguard.isKeyguardLocked()) {
            showUnlockCard(keyguard);
            watchForUnlock();
            handler.postDelayed(new Runnable() {
                @Override public void run() {
                    if (!launched) {
                        // Keep the notification as the manual path; the chat is
                        // still one tap away after any later unlock.
                        finish();
                    }
                }
            }, GIVE_UP_MS);
        } else {
            launchChat();
        }
    }

    /**
     * The unlock can happen through our own prompt, the fingerprint sensor or a
     * PIN on the lock screen. The dismissal callback is not guaranteed for every
     * route, so keep checking and send as soon as the keyguard is gone.
     */
    private void watchForUnlock() {
        handler.postDelayed(new Runnable() {
            @Override public void run() {
                if (launched || isFinishing()) return;
                boolean locked = true;
                try {
                    locked = keyguard != null && keyguard.isKeyguardLocked();
                } catch (Exception ignored) { }
                if (!locked) {
                    launchChat();
                } else {
                    handler.postDelayed(this, UNLOCK_POLL_MS);
                }
            }
        }, UNLOCK_POLL_MS);
    }

    private void showUnlockCard(final KeyguardManager km) {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        int pad = dp(28);
        root.setPadding(pad, pad, pad, pad);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#F2070B14"));
        bg.setCornerRadius(dp(22));
        bg.setStroke(dp(1), Color.parseColor("#334A6BFF"));
        root.setBackground(bg);

        TextView kicker = new TextView(this);
        kicker.setText("EVOXA");
        kicker.setTextColor(Color.parseColor("#7C9DFF"));
        kicker.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        kicker.setLetterSpacing(0.18f);
        kicker.setGravity(Gravity.CENTER);

        TextView title = new TextView(this);
        title.setText("WhatsApp message ready");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        title.setGravity(Gravity.CENTER);
        title.setPadding(0, dp(10), 0, dp(4));

        TextView who = new TextView(this);
        who.setText("To " + (TextUtils.isEmpty(givenName) ? number : givenName));
        who.setTextColor(Color.parseColor("#B9C6E6"));
        who.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        who.setGravity(Gravity.CENTER);

        TextView body = new TextView(this);
        body.setText(message);
        body.setTextColor(Color.WHITE);
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        body.setGravity(Gravity.CENTER);
        body.setPadding(dp(4), dp(16), dp(4), dp(8));

        TextView hint = new TextView(this);
        hint.setText("Unlock to open the chat" + (isAutoSend() ? " and send." : "."));
        hint.setTextColor(Color.parseColor("#8C9BB8"));
        hint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        hint.setGravity(Gravity.CENTER);
        hint.setPadding(0, 0, 0, dp(18));

        Button unlock = new Button(this);
        unlock.setText("Unlock & send");
        unlock.setAllCaps(false);
        unlock.setTextColor(Color.WHITE);
        GradientDrawable ub = new GradientDrawable();
        ub.setColor(Color.parseColor("#3D6BFF"));
        ub.setCornerRadius(dp(24));
        unlock.setBackground(ub);
        unlock.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { askUnlock(km); }
        });

        TextView cancel = new TextView(this);
        cancel.setText("Not now");
        cancel.setTextColor(Color.parseColor("#8C9BB8"));
        cancel.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        cancel.setGravity(Gravity.CENTER);
        cancel.setPadding(0, dp(18), 0, 0);
        cancel.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { finish(); }
        });

        root.addView(kicker);
        root.addView(title);
        root.addView(who);
        root.addView(body);
        root.addView(hint);
        root.addView(unlock);
        root.addView(cancel);
        setContentView(root);

        askUnlock(km);
    }

    private boolean isAutoSend() {
        return WhatsAppKit.isAccessibilityEnabled(this);
    }

    private void askUnlock(KeyguardManager km) {
        try {
            km.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                @Override public void onDismissSucceeded() { launchChat(); }
                @Override public void onDismissCancelled() { /* card stays; user can retry */ }
                @Override public void onDismissError() { /* card stays; user can retry */ }
            });
        } catch (Exception ignored) { }
    }

    private void launchChat() {
        if (launched) return;
        launched = true;
        handler.removeCallbacksAndMessages(null);
        try {
            Intent chat = WhatsAppKit.chatIntent(this, number, message);
            if (chat != null) {
                startActivity(chat);
            }
        } catch (Exception ignored) { }
        finish();
        try { overridePendingTransition(0, 0); } catch (Exception ignored) { }
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (activeId != null && activeId.equals(id)) activeId = null;
        super.onDestroy();
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v,
                getResources().getDisplayMetrics()));
    }
}
