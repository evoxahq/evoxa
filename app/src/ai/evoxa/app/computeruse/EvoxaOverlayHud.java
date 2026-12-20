/*
 * EVOXA 10.0 — Skydive Live Floating HUD & Click-Through Annotation Layer
 * Adapted with MIT attribution for Freefall x-draw semantics (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Displays:
 * 1) Transparent click-through annotation layer highlighting target UI elements (circle, box, arrow, label, step).
 *    Automatically avoids password/secure bounding rects and clears immediately on Emergency Stop.
 * 2) Sleek floating Skydive Live HUD pill with state badge, active app lock, Pause/Resume, and prominent STOP button.
 */
public final class EvoxaOverlayHud {

    public interface HudCallbacks {
        void onEmergencyStop();
        void onTogglePause(boolean paused);
        void onSteerPromptRequested();
    }

    public static final class AnnotationItem {
        public String shape = "box"; // circle | box | arrow | label | step
        public int x1, y1, x2, y2, radius;
        public String label = "";
        public int stepNum = 0;
        public int color = 0xFF7C4DFF;
        public long expiresAtMs = 0L;
    }

    private static final EvoxaOverlayHud INSTANCE = new EvoxaOverlayHud();

    public static EvoxaOverlayHud get() {
        return INSTANCE;
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<AnnotationItem> annotations = new ArrayList<>();
    private final List<Rect> secureMasks = new ArrayList<>();

    private WindowManager wm;
    private AnnotationCanvasView canvasView;
    private LinearLayout hudPill;
    private TextView hudStateTv;
    private TextView hudDetailTv;
    private TextView hudPauseBtn;
    private WindowManager.LayoutParams hudParams;

    private boolean visible = false;
    private boolean paused = false;
    private String currentState = "Idle";
    private String currentDetail = "Ready";
    private HudCallbacks callbacks;

    private EvoxaOverlayHud() { }

    public void setCallbacks(HudCallbacks cb) {
        this.callbacks = cb;
    }

    public boolean canShowOverlay(Context ctx, boolean a11yConnected) {
        if (a11yConnected) return true;
        if (Build.VERSION.SDK_INT >= 23) {
            return ctx != null && Settings.canDrawOverlays(ctx);
        }
        return true;
    }

    public void showOrUpdateHud(final Context ctx, final boolean a11yConnected,
                                final String state, final String detail, final boolean isPaused) {
        this.currentState = state == null ? "Observing" : state;
        this.currentDetail = detail == null ? "" : detail;
        this.paused = isPaused;
        if (ctx == null) return;
        main.post(new Runnable() {
            @Override public void run() {
                try {
                    ensureAttached(ctx, a11yConnected);
                    refreshHudTexts();
                } catch (Throwable ignored) { }
            }
        });
    }

    public void showAnnotations(final Context ctx, final boolean a11yConnected,
                                final List<AnnotationItem> items, final List<Rect> secureRects) {
        synchronized (annotations) {
            annotations.clear();
            if (items != null) annotations.addAll(items);
            secureMasks.clear();
            if (secureRects != null) secureMasks.addAll(secureRects);
        }
        if (ctx == null) return;
        main.post(new Runnable() {
            @Override public void run() {
                try {
                    ensureAttached(ctx, a11yConnected);
                    if (canvasView != null) {
                        canvasView.setVisibility(View.VISIBLE);
                        canvasView.invalidate();
                    }
                } catch (Throwable ignored) { }
            }
        });
        main.removeCallbacks(fadeCheckRunnable);
        main.postDelayed(fadeCheckRunnable, 400L);
    }

    public void clearAnnotations() {
        synchronized (annotations) {
            annotations.clear();
        }
        main.post(new Runnable() {
            @Override public void run() {
                if (canvasView != null) {
                    canvasView.invalidate();
                }
            }
        });
    }

    public void dismissAll() {
        clearAnnotations();
        visible = false;
        main.post(new Runnable() {
            @Override public void run() {
                try {
                    if (wm != null && canvasView != null && canvasView.isAttachedToWindow()) {
                        wm.removeViewImmediate(canvasView);
                    }
                } catch (Throwable ignored) { }
                try {
                    if (wm != null && hudPill != null && hudPill.isAttachedToWindow()) {
                        wm.removeViewImmediate(hudPill);
                    }
                } catch (Throwable ignored) { }
                canvasView = null;
                hudPill = null;
            }
        });
    }

    public JSONObject getSnapshotState() {
        JSONObject o = new JSONObject();
        try {
            o.put("visible", visible);
            o.put("paused", paused);
            o.put("state", currentState);
            o.put("detail", currentDetail);
            synchronized (annotations) {
                o.put("activeAnnotations", annotations.size());
                JSONArray arr = new JSONArray();
                for (int i = 0; i < annotations.size(); i++) {
                    AnnotationItem a = annotations.get(i);
                    JSONObject item = new JSONObject();
                    item.put("shape", a.shape);
                    item.put("label", a.label);
                    item.put("x1", a.x1);
                    item.put("y1", a.y1);
                    arr.put(item);
                }
                o.put("annotations", arr);
            }
        } catch (Exception ignored) { }
        return o;
    }

    private final Runnable fadeCheckRunnable = new Runnable() {
        @Override public void run() {
            long now = System.currentTimeMillis();
            boolean changed = false;
            boolean anyRemaining = false;
            synchronized (annotations) {
                for (int i = annotations.size() - 1; i >= 0; i--) {
                    AnnotationItem it = annotations.get(i);
                    if (it.expiresAtMs > 0L && now >= it.expiresAtMs) {
                        annotations.remove(i);
                        changed = true;
                    } else {
                        anyRemaining = true;
                    }
                }
            }
            if (changed && canvasView != null) canvasView.invalidate();
            if (anyRemaining) main.postDelayed(this, 450L);
        }
    };

    private void ensureAttached(Context ctx, boolean a11yConnected) {
        if (!canShowOverlay(ctx, a11yConnected)) return;
        if (wm == null) wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
        if (wm == null) return;

        int winType;
        if (a11yConnected && Build.VERSION.SDK_INT >= 22) {
            winType = WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY;
        } else if (Build.VERSION.SDK_INT >= 26) {
            winType = WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
        } else {
            winType = WindowManager.LayoutParams.TYPE_SYSTEM_ALERT;
        }

        if (canvasView == null) {
            canvasView = new AnnotationCanvasView(ctx);
            WindowManager.LayoutParams cp = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    winType,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                            | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            cp.gravity = Gravity.TOP | Gravity.START;
            wm.addView(canvasView, cp);
        }

        if (hudPill == null) {
            buildHudPill(ctx);
            hudParams = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    winType,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT);
            hudParams.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            hudParams.y = dp(ctx, 42);
            wm.addView(hudPill, hudParams);
        }
        visible = true;
    }

    private void buildHudPill(final Context ctx) {
        LinearLayout bar = new LinearLayout(ctx);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        int padH = dp(ctx, 12);
        int padV = dp(ctx, 7);
        bar.setPadding(padH, padV, padH, padV);

        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xEE101322);
        bg.setCornerRadius(dp(ctx, 24));
        bg.setStroke(dp(ctx, 1), 0xFF7C4DFF);
        bar.setBackground(bg);

        hudStateTv = new TextView(ctx);
        hudStateTv.setTextColor(0xFFA78BFA);
        hudStateTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        hudStateTv.setPadding(0, 0, dp(ctx, 8), 0);
        bar.addView(hudStateTv);

        hudDetailTv = new TextView(ctx);
        hudDetailTv.setTextColor(0xFFF3F4F6);
        hudDetailTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        hudDetailTv.setMaxWidth(dp(ctx, 155));
        hudDetailTv.setSingleLine(true);
        hudDetailTv.setPadding(0, 0, dp(ctx, 10), 0);
        bar.addView(hudDetailTv);

        hudPauseBtn = new TextView(ctx);
        hudPauseBtn.setTextColor(0xFFFFFFFF);
        hudPauseBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        hudPauseBtn.setPadding(dp(ctx, 8), dp(ctx, 4), dp(ctx, 8), dp(ctx, 4));
        GradientDrawable pBg = new GradientDrawable();
        pBg.setColor(0xFF282E46);
        pBg.setCornerRadius(dp(ctx, 12));
        hudPauseBtn.setBackground(pBg);
        hudPauseBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                paused = !paused;
                refreshHudTexts();
                if (callbacks != null) callbacks.onTogglePause(paused);
            }
        });
        bar.addView(hudPauseBtn);

        TextView stopBtn = new TextView(ctx);
        stopBtn.setText("STOP");
        stopBtn.setTextColor(0xFFFFFFFF);
        stopBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        LinearLayout.LayoutParams sLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        sLp.leftMargin = dp(ctx, 6);
        stopBtn.setLayoutParams(sLp);
        stopBtn.setPadding(dp(ctx, 10), dp(ctx, 4), dp(ctx, 10), dp(ctx, 4));
        GradientDrawable sBg = new GradientDrawable();
        sBg.setColor(0xFFDC2626);
        sBg.setCornerRadius(dp(ctx, 12));
        stopBtn.setBackground(sBg);
        stopBtn.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                clearAnnotations();
                if (callbacks != null) callbacks.onEmergencyStop();
                dismissAll();
            }
        });
        bar.addView(stopBtn);

        // Allow dragging HUD anywhere vertically/horizontally so it never blocks controls
        bar.setOnTouchListener(new View.OnTouchListener() {
            private int initX, initY;
            private float downX, downY;
            private boolean moved;

            @Override
            public boolean onTouch(View v, MotionEvent event) {
                if (hudParams == null || wm == null) return false;
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        initX = hudParams.x;
                        initY = hudParams.y;
                        downX = event.getRawX();
                        downY = event.getRawY();
                        moved = false;
                        return false;
                    case MotionEvent.ACTION_MOVE:
                        int dx = Math.round(event.getRawX() - downX);
                        int dy = Math.round(event.getRawY() - downY);
                        if (Math.abs(dx) > 6 || Math.abs(dy) > 6) {
                            moved = true;
                            hudParams.x = initX + dx;
                            hudParams.y = initY + dy;
                            try { wm.updateViewLayout(hudPill, hudParams); } catch (Throwable ignored) { }
                            return true;
                        }
                        return false;
                    case MotionEvent.ACTION_UP:
                        if (!moved && callbacks != null) {
                            // Tapping detail text opens live steering bar
                        }
                        return moved;
                }
                return false;
            }
        });

        hudPill = bar;
    }

    private void refreshHudTexts() {
        if (hudStateTv != null) hudStateTv.setText("● " + currentState);
        if (hudDetailTv != null) hudDetailTv.setText(currentDetail);
        if (hudPauseBtn != null) hudPauseBtn.setText(paused ? "Resume" : "Pause");
    }

    private static int dp(Context ctx, int dp) {
        return Math.round(dp * ctx.getResources().getDisplayMetrics().density);
    }

    private final class AnnotationCanvasView extends View {
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

        AnnotationCanvasView(Context ctx) {
            super(ctx);
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setStrokeWidth(dp(ctx, 3));
            fillPaint.setStyle(Paint.Style.FILL);
            textPaint.setColor(Color.WHITE);
            textPaint.setTextSize(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 12, ctx.getResources().getDisplayMetrics()));
            pillPaint.setColor(0xE0181A2C);
            pillPaint.setStyle(Paint.Style.FILL);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            List<AnnotationItem> items;
            List<Rect> blocked;
            synchronized (annotations) {
                items = new ArrayList<>(annotations);
                blocked = new ArrayList<>(secureMasks);
            }
            for (int i = 0; i < items.size(); i++) {
                AnnotationItem a = items.get(i);
                if (overlapsSecure(a, blocked)) continue;

                strokePaint.setColor(a.color);
                fillPaint.setColor((a.color & 0x00FFFFFF) | 0x26000000);
                if ("circle".equals(a.shape)) {
                    int r = Math.max(24, a.radius);
                    canvas.drawCircle(a.x1, a.y1, r, fillPaint);
                    canvas.drawCircle(a.x1, a.y1, r, strokePaint);
                } else if ("arrow".equals(a.shape)) {
                    Path p = new Path();
                    p.moveTo(a.x1, a.y1);
                    p.lineTo(a.x2, a.y2);
                    canvas.drawPath(p, strokePaint);
                    canvas.drawCircle(a.x2, a.y2, 8, fillPaint);
                } else if ("step".equals(a.shape)) {
                    canvas.drawCircle(a.x1, a.y1, 20, pillPaint);
                    canvas.drawCircle(a.x1, a.y1, 20, strokePaint);
                    canvas.drawText(String.valueOf(a.stepNum), a.x1 - 7, a.y1 + 6, textPaint);
                } else {
                    RectF rf = new RectF(a.x1, a.y1, Math.max(a.x1 + 20, a.x2), Math.max(a.y1 + 20, a.y2));
                    canvas.drawRoundRect(rf, 16f, 16f, fillPaint);
                    canvas.drawRoundRect(rf, 16f, 16f, strokePaint);
                }

                if (a.label != null && !a.label.isEmpty()) {
                    float tw = textPaint.measureText(a.label);
                    float lx = Math.max(16f, a.x1);
                    float ly = Math.max(54f, a.y1 - 14f);
                    RectF tag = new RectF(lx - 10, ly - 26, lx + tw + 12, ly + 8);
                    canvas.drawRoundRect(tag, 12f, 12f, pillPaint);
                    canvas.drawText(a.label, lx, ly - 4, textPaint);
                }
            }
        }

        private boolean overlapsSecure(AnnotationItem a, List<Rect> blocked) {
            Rect ar = new Rect(Math.min(a.x1, a.x2) - 4, Math.min(a.y1, a.y2) - 4,
                    Math.max(a.x1, a.x2) + 4, Math.max(a.y1, a.y2) + 4);
            for (int i = 0; i < blocked.size(); i++) {
                if (Rect.intersects(ar, blocked.get(i))) return true;
            }
            return false;
        }
    }
}
