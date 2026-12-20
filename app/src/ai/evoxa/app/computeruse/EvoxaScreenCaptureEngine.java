/*
 * EVOXA 10.0 — Adaptive Screen Capture & Change-Gating Engine
 * Adapted with MIT attribution from Freefall capture/gate.py (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.DisplayMetrics;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.List;

/**
 * Adaptive screen perception engine managing both:
 * 1) ChangeGate perceptual diffing (suppresses duplicate frames unless heartbeat expires),
 * 2) Password/secure-field rectangle masking before any image leaves native Android,
 * 3) Persistent VirtualDisplay / MediaProjection session lifecycle with clean teardown.
 */
public final class EvoxaScreenCaptureEngine {

    /** Freefall ChangeGate equivalent: suppress redundant static frames until UI changes or heartbeat elapses. */
    public static final class ChangeGate {
        private final double threshold;
        private final long heartbeatMs;
        private byte[] lastLuma = null;
        private long lastKeptMs = 0L;

        public ChangeGate(double threshold, long heartbeatMs) {
            this.threshold = threshold;
            this.heartbeatMs = heartbeatMs;
        }

        public synchronized GateResult evaluate(Bitmap bmp, long nowMs) {
            if (bmp == null || bmp.isRecycled()) {
                return new GateResult(false, false, 0.0);
            }
            byte[] curr = toGrayThumb96x60(bmp);
            double score = meanAbsDiff(lastLuma, curr);
            boolean changed = score >= threshold;
            boolean heartbeat = lastKeptMs == 0L || (nowMs - lastKeptMs) >= heartbeatMs;
            boolean keep = changed || heartbeat;
            if (keep) {
                lastLuma = curr;
                lastKeptMs = nowMs;
            }
            return new GateResult(keep, changed, score);
        }

        public synchronized void reset() {
            lastLuma = null;
            lastKeptMs = 0L;
        }

        public static byte[] toGrayThumb96x60(Bitmap bmp) {
            Bitmap scaled = Bitmap.createScaledBitmap(bmp, 96, 60, false);
            byte[] out = new byte[96 * 60];
            int[] pixels = new int[96 * 60];
            scaled.getPixels(pixels, 0, 96, 0, 0, 96, 60);
            for (int i = 0; i < pixels.length; i++) {
                int c = pixels[i];
                int r = (c >> 16) & 0xff;
                int g = (c >> 8) & 0xff;
                int b = c & 0xff;
                out[i] = (byte) ((77 * r + 150 * g + 29 * b) >> 8);
            }
            if (scaled != bmp) scaled.recycle();
            return out;
        }

        public static double meanAbsDiff(byte[] a, byte[] b) {
            if (a == null || b == null || a.length != b.length) return 255.0;
            long sum = 0L;
            for (int i = 0; i < a.length; i++) {
                sum += Math.abs((a[i] & 0xff) - (b[i] & 0xff));
            }
            return sum / (double) a.length;
        }
    }

    public static final class GateResult {
        public final boolean keep;
        public final boolean changed;
        public final double diffScore;

        GateResult(boolean keep, boolean changed, double diffScore) {
            this.keep = keep;
            this.changed = changed;
            this.diffScore = diffScore;
        }
    }

    public interface FrameListener {
        void onFrameAccepted(String base64Jpeg, int width, int height, double diffScore, boolean changed);
        void onProjectionStopped(String reason);
    }

    private static final EvoxaScreenCaptureEngine INSTANCE = new EvoxaScreenCaptureEngine();

    public static EvoxaScreenCaptureEngine get() {
        return INSTANCE;
    }

    private final ChangeGate changeGate = new ChangeGate(1.5, 2200L);
    private final Handler handler = new Handler(Looper.getMainLooper());
    private MediaProjection projection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private volatile boolean active = false;
    private volatile String lastFrameBase64 = "";
    private volatile long lastFrameAtMs = 0L;
    private volatile int lastCaptureW = 0;
    private volatile int lastCaptureH = 0;
    private volatile int framesCaptured = 0;
    private volatile int framesSkipped = 0;
    private volatile int maxEdge = 768;
    private volatile int jpegQuality = 68;
    private volatile long minIntervalMs = 700L;
    private FrameListener listener;
    private List<Rect> secureMasks;

    private EvoxaScreenCaptureEngine() { }

    public void setMaxEdge(int edge) {
        this.maxEdge = Math.max(360, Math.min(1280, edge));
    }

    public void setMinIntervalMs(long ms) {
        this.minIntervalMs = Math.max(250L, Math.min(4000L, ms));
    }

    public void setSecureMasks(List<Rect> rects) {
        this.secureMasks = rects;
    }

    public void setFrameListener(FrameListener l) {
        this.listener = l;
    }

    public boolean isProjectionActive() {
        return active && projection != null;
    }

    public String getLastFrameBase64() {
        return lastFrameBase64;
    }

    public long getLastFrameAtMs() {
        return lastFrameAtMs;
    }

    public synchronized boolean startProjection(Context ctx, int resultCode, Intent data) {
        stopProjection("restarting");
        if (ctx == null || data == null) return false;
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) ctx.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) return false;
            projection = mpm.getMediaProjection(resultCode, data);
            if (projection == null) return false;

            DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
            int screenW = Math.max(360, dm.widthPixels);
            int screenH = Math.max(640, dm.heightPixels);
            float scale = Math.min(1.0f, maxEdge / (float) Math.max(screenW, screenH));
            final int capW = Math.max(240, Math.round(screenW * scale));
            final int capH = Math.max(320, Math.round(screenH * scale));
            lastCaptureW = capW;
            lastCaptureH = capH;

            projection.registerCallback(new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopProjection("user_or_system_revoked");
                }
            }, handler);

            imageReader = ImageReader.newInstance(capW, capH, PixelFormat.RGBA_8888, 2);
            imageReader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
                private long lastProcessed = 0L;

                @Override
                public void onImageAvailable(ImageReader reader) {
                    if (!active) return;
                    Image img = null;
                    try {
                        img = reader.acquireLatestImage();
                        if (img == null) return;
                        long now = System.currentTimeMillis();
                        if (now - lastProcessed < minIntervalMs) {
                            return;
                        }
                        lastProcessed = now;
                        Bitmap raw = imageToBitmap(img, capW, capH);
                        if (raw != null) {
                            processFrame(raw, screenW, screenH, now);
                            if (!raw.isRecycled()) raw.recycle();
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        if (img != null) {
                            try { img.close(); } catch (Exception ignored) { }
                        }
                    }
                }
            }, handler);

            virtualDisplay = projection.createVirtualDisplay(
                    "evoxa_skydive_cap", capW, capH, dm.densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    imageReader.getSurface(), null, handler);
            active = true;
            changeGate.reset();
            return true;
        } catch (Throwable t) {
            stopProjection("start_failed:" + t.getClass().getSimpleName());
            return false;
        }
    }

    /** Processes an externally supplied bitmap (e.g. from AccessibilityService.takeScreenshot). */
    public String acceptExternalBitmap(Bitmap bmp, int screenW, int screenH) {
        if (bmp == null || bmp.isRecycled()) return "";
        return processFrame(bmp, screenW, screenH, System.currentTimeMillis());
    }

    private String processFrame(Bitmap source, int origScreenW, int origScreenH, long nowMs) {
        GateResult g = changeGate.evaluate(source, nowMs);
        if (!g.keep) {
            framesSkipped++;
            return lastFrameBase64;
        }

        Bitmap working = downscaleAndMask(source, maxEdge, secureMasks, origScreenW, origScreenH);
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        working.compress(Bitmap.CompressFormat.JPEG, jpegQuality, baos);
        int w = working.getWidth();
        int h = working.getHeight();
        if (working != source && !working.isRecycled()) working.recycle();

        String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        lastFrameBase64 = b64;
        lastFrameAtMs = nowMs;
        framesCaptured++;
        FrameListener l = listener;
        if (l != null) {
            try { l.onFrameAccepted(b64, w, h, g.diffScore, g.changed); } catch (Throwable ignored) { }
        }
        return b64;
    }

    public static Bitmap downscaleAndMask(Bitmap source, int edgeCap, List<Rect> masks,
                                          int screenW, int screenH) {
        int w = source.getWidth();
        int h = source.getHeight();
        float s = Math.min(1.0f, edgeCap / (float) Math.max(w, h));
        int tw = Math.max(1, Math.round(w * s));
        int th = Math.max(1, Math.round(h * s));
        Bitmap out = (tw != w || th != h)
                ? Bitmap.createScaledBitmap(source, tw, th, true)
                : source.copy(Bitmap.Config.ARGB_8888, true);

        if (masks != null && !masks.isEmpty() && screenW > 0 && screenH > 0) {
            Canvas canvas = new Canvas(out);
            Paint paint = new Paint();
            paint.setColor(Color.BLACK);
            paint.setStyle(Paint.Style.FILL);
            float sx = tw / (float) screenW;
            float sy = th / (float) screenH;
            for (int i = 0; i < masks.size(); i++) {
                Rect mr = masks.get(i);
                if (mr == null || mr.width() <= 0 || mr.height() <= 0) continue;
                canvas.drawRect(mr.left * sx, mr.top * sy, mr.right * sx, mr.bottom * sy, paint);
            }
        }
        return out;
    }

    private static Bitmap imageToBitmap(Image img, int w, int h) {
        Image.Plane[] planes = img.getPlanes();
        if (planes == null || planes.length == 0) return null;
        ByteBuffer buf = planes[0].getBuffer();
        int pixelStride = planes[0].getPixelStride();
        int rowStride = planes[0].getRowStride();
        int rowPadding = rowStride - pixelStride * w;
        Bitmap full = Bitmap.createBitmap(w + Math.max(0, rowPadding / Math.max(1, pixelStride)), h, Bitmap.Config.ARGB_8888);
        full.copyPixelsFromBuffer(buf);
        if (full.getWidth() == w && full.getHeight() == h) return full;
        Bitmap cropped = Bitmap.createBitmap(full, 0, 0, w, h);
        full.recycle();
        return cropped;
    }

    public synchronized void stopProjection(String reason) {
        active = false;
        if (virtualDisplay != null) {
            try { virtualDisplay.release(); } catch (Exception ignored) { }
            virtualDisplay = null;
        }
        if (imageReader != null) {
            try { imageReader.setOnImageAvailableListener(null, null); imageReader.close(); } catch (Exception ignored) { }
            imageReader = null;
        }
        if (projection != null) {
            try { projection.stop(); } catch (Exception ignored) { }
            projection = null;
        }
        FrameListener l = listener;
        if (l != null && reason != null && !"restarting".equals(reason)) {
            try { l.onProjectionStopped(reason); } catch (Throwable ignored) { }
        }
    }

    public int getFramesCaptured() { return framesCaptured; }
    public int getFramesSkipped() { return framesSkipped; }
    public int getLastCaptureWidth() { return lastCaptureW; }
    public int getLastCaptureHeight() { return lastCaptureH; }
}
