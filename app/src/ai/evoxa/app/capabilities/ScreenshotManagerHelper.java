package ai.evoxa.app.capabilities;

import android.accessibilityservice.AccessibilityService;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ColorSpace;
import android.graphics.ImageFormat;
import android.hardware.HardwareBuffer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;

import ai.evoxa.app.EvoxaA11yService;

import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;

/**
 * Module 7 — Screenshot. Primary path (API 30+): the Accessibility
 * service's {@code takeScreenshot()} into a software Bitmap, saved as PNG
 * to Pictures/Evoxa in MediaStore. Fallback (API 28–29): the framework
 * GLOBAL_ACTION_TAKE_SCREENSHOT, then the newest MediaStore screenshot.
 * Older versions report exactly which permission is missing. With
 * {@code analyze=true} a downscaled JPEG preview is returned as base64 so
 * a vision-capable brain can describe the screen immediately.
 */
public final class ScreenshotManagerHelper {

    private ScreenshotManagerHelper() { }

    public static CapabilityResult capture(Context ctx, boolean analyzeWithVision) {
        boolean a11y = CapabilityPermissionsChecker.isAccessibilityReady();
        if (!a11y) {
            return CapabilityResult.permissionRequired("ACCESSIBILITY",
                    android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS,
                    "Screenshots need Evoxa's Accessibility service. Enable \"Evoxa\" in "
                            + "Accessibility settings, then ask for a screenshot again.");
        }
        if (Build.VERSION.SDK_INT >= 30) {
            String[] serviceError = new String[1];
            Bitmap bitmap = captureViaServiceBitmap(serviceError);
            if (bitmap != null) {
                return saveBitmap(ctx, bitmap, analyzeWithVision);
            }
            // Primary API refused (e.g. an OEM without canTakeScreenshot
            // support wired up): fall back to the framework global action,
            // which still writes the PNG on most Android 11+ builds.
            CapabilityResult fallback = captureViaGlobalAction(ctx, analyzeWithVision);
            if (fallback.isSuccess()) return fallback;
            return CapabilityResult.failure("Screenshot failed: "
                    + (serviceError[0] == null ? "service unavailable" : serviceError[0])
                    + ". Also tried the system screenshot fallback.");
        }
        if (Build.VERSION.SDK_INT >= 28) {
            return captureViaGlobalAction(ctx, analyzeWithVision);
        }
        return CapabilityResult.failure(
                "Screenshots need Android 9 or newer on this phone (Accessibility screenshot API).");
    }

    private static Bitmap captureViaServiceBitmap(final String[] errorOut) {
        final CountDownLatch latch = new CountDownLatch(1);
        final Bitmap[] result = new Bitmap[1];
        final String[] error = new String[1];
        Executor mainExecutor = new Executor() {
            @Override public void execute(Runnable command) {
                new Handler(Looper.getMainLooper()).post(command);
            }
        };
        boolean started = EvoxaA11yService.captureScreenshot(mainExecutor,
                new AccessibilityService.TakeScreenshotCallback() {
                    @Override
                    public void onSuccess(AccessibilityService.ScreenshotResult screenshotResult) {
                        HardwareBuffer buffer = null;
                        try {
                            buffer = screenshotResult.getHardwareBuffer();
                            ColorSpace cs = screenshotResult.getColorSpace();
                            Bitmap hardware = Bitmap.wrapHardwareBuffer(buffer, cs);
                            if (hardware != null) {
                                result[0] = hardware.copy(Bitmap.Config.ARGB_8888, false);
                                if (result[0] == null) result[0] = hardware;
                            }
                        } catch (Throwable t) {
                            error[0] = t.getMessage() == null ? "convert failed" : t.getMessage();
                        } finally {
                            if (buffer != null) {
                                try { buffer.close(); } catch (Throwable ignored) { }
                            }
                            latch.countDown();
                        }
                    }

                    @Override
                    public void onFailure(int errorCode) {
                        error[0] = "screenshot failed (" + errorCode + ")";
                        latch.countDown();
                    }
                });
        if (!started) {
            errorOut[0] = "The Accessibility service could not start a screenshot "
                    + "(this phone may not expose the screenshot callback).";
            return null;
        }
        try {
            if (!latch.await(6, TimeUnit.SECONDS)) {
                errorOut[0] = "Screenshot timed out.";
                return null;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            errorOut[0] = "Screenshot interrupted.";
            return null;
        }
        if (result[0] == null) {
            errorOut[0] = error[0] == null ? "unknown error" : error[0];
            return null;
        }
        return result[0];
    }

    private static CapabilityResult captureViaGlobalAction(Context ctx, boolean analyze) {
        long beforeSec = System.currentTimeMillis() / 1000L;
        if (!EvoxaA11yService.performGlobalActionByName("take_screenshot")) {
            return CapabilityResult.failure("The Accessibility service refused to take a screenshot.");
        }
        // The system writes the PNG asynchronously; poll MediaStore briefly.
        for (int attempt = 0; attempt < 6; attempt++) {
            try { Thread.sleep(450L); } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
            Uri uri = latestScreenshotSince(ctx, beforeSec - 3);
            if (uri != null) {
                CapabilityResult base = savedResult(ctx, uri, null, analyze);
                return base;
            }
        }
        return CapabilityResult.failure(
                "Screenshot was taken by the system, but I could not locate the saved file yet. "
                        + "Check Pictures/Screenshots.");
    }

    private static CapabilityResult saveBitmap(Context ctx, Bitmap bitmap, boolean analyze) {
        String stamp = new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date());
        String name = "evoxa_screenshot_" + stamp + ".png";
        Uri collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
        ContentValues values = FileManagerHelper.screenshotValues(name);
        Uri uri = null;
        OutputStream out = null;
        try {
            uri = ctx.getContentResolver().insert(collection, values);
            if (uri == null) return CapabilityResult.failure("Could not create the screenshot file.");
            out = ctx.getContentResolver().openOutputStream(uri, "w");
            if (out == null) return CapabilityResult.failure("Could not write the screenshot file.");
            boolean ok = bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
            if (!ok) return CapabilityResult.failure("Could not encode the screenshot as PNG.");
            return savedResult(ctx, uri, name, analyze, bitmap);
        } catch (Exception e) {
            return CapabilityResult.failure("Saving the screenshot failed: "
                    + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()));
        } finally {
            if (out != null) {
                try { out.close(); } catch (Exception ignored) { }
            }
            try { bitmap.recycle(); } catch (Throwable ignored) { }
        }
    }

    private static CapabilityResult savedResult(Context ctx, Uri uri, String name, boolean analyze) {
        return savedResult(ctx, uri, name, analyze, null);
    }

    private static CapabilityResult savedResult(Context ctx, Uri uri, String name,
                                                boolean analyze, Bitmap source) {
        String displayName = name;
        if (displayName == null) {
            try { displayName = uri.getLastPathSegment(); } catch (Exception ignored) { }
        }
        String message = "Screenshot saved to Pictures/Evoxa as " + displayName + ".";
        java.util.Map<String, Object> data = CapabilityResult.data(
                "uri", uri.toString(),
                "path", "Pictures/Evoxa/" + (displayName == null ? "" : displayName),
                "fileName", displayName == null ? "" : displayName);
        if (analyze) {
            String b64 = (source != null)
                    ? previewBase64(source)
                    : previewBase64FromUri(ctx, uri);
            if (b64 != null && !b64.isEmpty()) {
                data.put("imageBase64", b64);
                data.put("imageMime", "image/jpeg");
                message += " A downscaled preview is attached for vision analysis.";
            } else {
                data.put("imageBase64", "");
                message += " (No preview could be encoded for vision analysis.)";
            }
        }
        return CapabilityResult.success(message, data);
    }

    private static String previewBase64(Bitmap source) {
        Bitmap scaled = null;
        try {
            int maxDim = 512;
            int w = source.getWidth();
            int h = source.getHeight();
            if (w <= 0 || h <= 0) return null;
            float scale = Math.min(1f, maxDim / (float) Math.max(w, h));
            scaled = scale < 1f
                    ? Bitmap.createScaledBitmap(source, Math.max(1, Math.round(w * scale)),
                            Math.max(1, Math.round(h * scale)), true)
                    : source;
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            if (!scaled.compress(Bitmap.CompressFormat.JPEG, 60, baos)) return null;
            return Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable t) {
            return null;
        } finally {
            if (scaled != null && scaled != source) {
                try { scaled.recycle(); } catch (Throwable ignored) { }
            }
        }
    }

    private static String previewBase64FromUri(Context ctx, Uri uri) {
        Bitmap decoded = null;
        try {
            decoded = MediaStore.Images.Media.getBitmap(ctx.getContentResolver(), uri);
            if (decoded == null) return null;
            return previewBase64(decoded);
        } catch (Throwable t) {
            return null;
        } finally {
            if (decoded != null) {
                try { decoded.recycle(); } catch (Throwable ignored) { }
            }
        }
    }

    private static Uri latestScreenshotSince(Context ctx, long sinceSec) {
        Cursor cursor = null;
        try {
            String[] projection = {
                    MediaStore.Images.Media._ID,
                    MediaStore.Images.Media.DATE_ADDED
            };
            String selection = MediaStore.Images.Media.DATE_ADDED + " >= ?";
            String[] args = { String.valueOf(sinceSec) };
            cursor = ctx.getContentResolver().query(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI, projection,
                    selection, args, MediaStore.Images.Media.DATE_ADDED + " DESC");
            if (cursor != null && cursor.moveToFirst()) {
                long id = cursor.getLong(0);
                return ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
            }
        } catch (Throwable ignored) { }
        finally {
            if (cursor != null) {
                try { cursor.close(); } catch (Throwable ignored) { }
            }
        }
        return null;
    }

    /** Kept for callers that prefer an explicit intent copy; unused by the router. */
    static Intent viewIntent(Uri uri) {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "image/png");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return intent;
    }
}
