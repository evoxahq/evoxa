package ai.evoxa.app.voice;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.widget.TextView;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Live on-screen arrow cursor: glides to the exact target element, dwells,
 * then the tap/scroll/type gesture fires at that spot — so actions are
 * visibly performed where the user asked, not teleported. Purely visual:
 * if the overlay permission is missing it silently no-ops and the real
 * gesture still runs.
 */
public final class VisualCursor {

    private static final String TAG = "VisualCursor";
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private static VisualCursor instance;
    private static volatile float curX = -100000f;
    private static volatile float curY = -100000f;

    private final Context appCtx;
    private final WindowManager wm;
    private final int sizePx;
    private TextView view;
    private WindowManager.LayoutParams lp;
    private ValueAnimator animator;
    private boolean showing = false;

    private VisualCursor(Context ctx) {
        this.appCtx = ctx.getApplicationContext();
        this.wm = (WindowManager) appCtx.getSystemService(Context.WINDOW_SERVICE);
        float density = appCtx.getResources().getDisplayMetrics().density;
        this.sizePx = Math.max(24, Math.round(44f * density));
    }

    private static synchronized VisualCursor get(Context ctx) {
        if (instance == null) instance = new VisualCursor(ctx);
        return instance;
    }

    /**
     * Moves the arrow so its tip sits on (targetCxPx, targetCyPx) and blocks
     * (off the main thread) until arrival. Returns false when the visual
     * cursor cannot be shown — callers still perform the real gesture.
     */
    public static boolean animateTo(Context ctx, int targetCxPx, int targetCyPx) {
        try {
            return get(ctx).animateToInternal(targetCxPx, targetCyPx);
        } catch (Throwable t) {
            Log.w(TAG, "cursor move failed", t);
            return false;
        }
    }

    private boolean animateToInternal(int targetCxPx, int targetCyPx) {
        if (wm == null || !Settings.canDrawOverlays(appCtx)) return false;
        float destX = clampDest(targetCxPx - sizePx * 0.80f, true);
        float destY = clampDest(targetCyPx - sizePx * 0.20f, false);
        boolean onMain = Looper.myLooper() == MAIN.getLooper();
        CountDownLatch latch = new CountDownLatch(1);
        MAIN.post(() -> {
            try {
                ensureView();
                if (view == null) { latch.countDown(); return; }
                view.animate().alpha(1f).setDuration(110L).start();
                boolean first = curX < -50000f;
                if (first) {
                    curX = destX;
                    curY = destY;
                    applyPos();
                    latch.countDown();
                    return;
                }
                if (animator != null) animator.cancel();
                float fromX = curX;
                float fromY = curY;
                double dist = Math.hypot(destX - fromX, destY - fromY);
                long dur = (long) Math.max(180.0, Math.min(650.0, 180.0 + dist * 0.35));
                animator = ValueAnimator.ofFloat(0f, 1f);
                animator.setDuration(dur);
                animator.setInterpolator(new DecelerateInterpolator());
                animator.addUpdateListener(a -> {
                    float t = (Float) a.getAnimatedValue();
                    curX = fromX + (destX - fromX) * t;
                    curY = fromY + (destY - fromY) * t;
                    applyPos();
                });
                animator.addListener(new AnimatorListenerAdapter() {
                    @Override public void onAnimationEnd(Animator animation) { latch.countDown(); }
                    @Override public void onAnimationCancel(Animator animation) { latch.countDown(); }
                });
                animator.start();
            } catch (Throwable t) {
                Log.w(TAG, "cursor animate failed", t);
                latch.countDown();
            }
        });
        if (onMain) {
            // Cannot block the main thread waiting for its own animation.
            return true;
        }
        try {
            return latch.await(1300L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /** Fire-and-forget glide along a swipe path (start point assumed current). */
    public static void followPath(Context ctx, int fromCx, int fromCy, int toCx, int toCy, long durationMs) {
        try {
            get(ctx).followPathInternal(fromCx, fromCy, toCx, toCy, durationMs);
        } catch (Throwable ignored) { }
    }

    private void followPathInternal(int fromCx, int fromCy, int toCx, int toCy, long durationMs) {
        if (wm == null || !Settings.canDrawOverlays(appCtx)) return;
        float destX = clampDest(toCx - sizePx * 0.80f, true);
        float destY = clampDest(toCy - sizePx * 0.20f, false);
        MAIN.post(() -> {
            try {
                ensureView();
                if (view == null) return;
                if (animator != null) animator.cancel();
                float fromX = clampDest(fromCx - sizePx * 0.80f, true);
                float fromY = clampDest(fromCy - sizePx * 0.20f, false);
                curX = fromX;
                curY = fromY;
                applyPos();
                animator = ValueAnimator.ofFloat(0f, 1f);
                animator.setDuration(Math.max(60L, durationMs));
                animator.addUpdateListener(a -> {
                    float t = (Float) a.getAnimatedValue();
                    curX = fromX + (destX - fromX) * t;
                    curY = fromY + (destY - fromY) * t;
                    applyPos();
                });
                animator.start();
            } catch (Throwable ignored) { }
        });
    }

    public static void hideSoon(Context ctx) {
        try { get(ctx).hideSoonInternal(); } catch (Throwable ignored) { }
    }

    public static void hideNow(Context ctx) {
        try { get(ctx).hideNowInternal(); } catch (Throwable ignored) { }
    }

    private void hideSoonInternal() {
        MAIN.postDelayed(this::hideNowInternal, 380L);
    }

    private synchronized void hideNowInternal() {
        if (animator != null) {
            try { animator.cancel(); } catch (Throwable ignored) { }
            animator = null;
        }
        if (view != null && wm != null) {
            try { wm.removeView(view); } catch (Throwable ignored) { }
            view = null;
        }
        showing = false;
        curX = -100000f;
        curY = -100000f;
    }

    private void ensureView() {
        if (view != null) return;
        view = new TextView(appCtx);
        view.setText("➤");
        view.setTextSize(30f);
        view.setTextColor(Color.WHITE);
        view.setShadowLayer(7f, 0f, 2f, 0xFF8B5CF6);
        view.setGravity(Gravity.CENTER);
        view.setRotation(-45f);
        view.setIncludeFontPadding(false);
        lp = new WindowManager.LayoutParams(
                sizePx, sizePx,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.START;
        lp.x = Math.round(Math.max(0f, curX));
        lp.y = Math.round(Math.max(0f, curY));
        wm.addView(view, lp);
        showing = true;
    }

    private void applyPos() {
        if (view == null || lp == null || wm == null) return;
        lp.x = Math.round(curX);
        lp.y = Math.round(curY);
        try { wm.updateViewLayout(view, lp); } catch (Throwable ignored) { }
    }

    private float clampDest(float v, boolean horizontal) {
        try {
            android.util.DisplayMetrics dm = appCtx.getResources().getDisplayMetrics();
            int max = (horizontal ? dm.widthPixels : dm.heightPixels) - sizePx;
            if (max < 0) return 0f;
            return Math.max(0f, Math.min((float) max, v));
        } catch (Throwable t) {
            return Math.max(0f, v);
        }
    }
}
