package ai.evoxa.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.DisplayMetrics;

import java.nio.ByteBuffer;

/**
 * Lightweight translucent Assistant Activity used for:
 * 1) Android ACTION_ASSIST / ACTION_VOICE_COMMAND / background Wake-Word invocation
 *    when VoiceInteractionSession is not active (NEVER launches MainActivity).
 * 2) User-consented Camera photo capture (ACTION_IMAGE_CAPTURE) or MediaProjection
 *    screen capture requested explicitly from VoiceInteractionSession.
 */
public class AssistTriggerActivity extends Activity {

    public static final String EXTRA_MODE = "assist_mode";
    public static final String REQ_OVERLAY = "overlay";
    public static final String REQ_CAMERA = "camera_only";
    public static final String REQ_SCREEN = "screen_only";
    public static final String REQ_SKYDIVE_PROJECTION = "skydive_projection";
    public static final String REQ_PERMS = "perms_only";
    public static final String EXTRA_PERMS = "perms";

    private static final int CODE_CAMERA = 9001;
    private static final int CODE_SCREEN = 9002;
    private static final int CODE_PERMS = 9003;

    private EvoxaAssistantHost host;
    private String mode = REQ_OVERLAY;

    public static void launchSubRequest(Context ctx, String reqMode) {
        try {
            Intent i = new Intent(ctx, AssistTriggerActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
            i.putExtra(EXTRA_MODE, reqMode);
            ctx.startActivity(i);
        } catch (Exception ignored) { }
    }

    public static void launchPermissionRequest(Context ctx, String[] perms) {
        try {
            Intent i = new Intent(ctx, AssistTriggerActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
            i.putExtra(EXTRA_MODE, REQ_PERMS);
            i.putExtra(EXTRA_PERMS, perms);
            ctx.startActivity(i);
        } catch (Exception ignored) { }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        mode = intent != null && intent.hasExtra(EXTRA_MODE) ? intent.getStringExtra(EXTRA_MODE) : REQ_OVERLAY;

        if (REQ_CAMERA.equals(mode)) {
            startCameraIntent();
            return;
        }
        if (REQ_SCREEN.equals(mode) || REQ_SKYDIVE_PROJECTION.equals(mode)) {
            startScreenCaptureConsent();
            return;
        }
        if (REQ_PERMS.equals(mode)) {
            String[] ps = intent != null ? intent.getStringArrayExtra(EXTRA_PERMS) : null;
            if (ps != null && ps.length > 0) {
                requestPermissions(ps, CODE_PERMS);
            } else {
                finish();
            }
            return;
        }

        // Full standalone Assistant Overlay mode (never opens MainActivity)
        EvoxaCore.get(this).setActiveAssistActivity(this);
        host = new EvoxaAssistantHost(this, new EvoxaAssistantHost.HostCallbacks() {
            @Override public void onRequestDismiss(boolean keepBackgroundWork) {
                finish();
            }
            @Override public void onExpandChanged(boolean expanded) { }
            @Override public void onRequestCameraCapture() { startCameraIntent(); }
            @Override public void onRequestScreenCapture() { startScreenCaptureConsent(); }
            @Override public void onRequestPermissions(String[] perms) {
                if (perms != null && perms.length > 0) requestPermissions(perms, CODE_PERMS);
            }
        });
        setContentView(host.createView());
        handleOverlayIntent(intent);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (REQ_OVERLAY.equals(mode) && host != null) {
            handleOverlayIntent(intent);
        }
    }

    private void handleOverlayIntent(Intent intent) {
        if (host == null) return;
        String src = intent != null ? intent.getStringExtra("source") : null;
        if (src == null && intent != null && Intent.ACTION_ASSIST.equals(intent.getAction())) src = "action_assist";
        String prompt = intent != null ? intent.getStringExtra("prompt") : "";
        boolean autoListen = intent == null || intent.getBooleanExtra("autoListen", true);
        host.onSessionShow(src != null ? src : "assist_activity", prompt != null ? prompt : "", autoListen);
    }

    private void startCameraIntent() {
        try {
            Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            startActivityForResult(cam, CODE_CAMERA);
        } catch (Throwable t) {
            if (REQ_CAMERA.equals(mode)) finish();
        }
    }

    private void startScreenCaptureConsent() {
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            if (mpm != null) {
                startActivityForResult(mpm.createScreenCaptureIntent(), CODE_SCREEN);
                return;
            }
        } catch (Throwable ignored) { }
        if (REQ_SCREEN.equals(mode) || REQ_SKYDIVE_PROJECTION.equals(mode)) finish();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == CODE_CAMERA) {
            Bitmap bmp = null;
            if (resultCode == RESULT_OK && data != null && data.getExtras() != null) {
                Object raw = data.getExtras().get("data");
                if (raw instanceof Bitmap) bmp = (Bitmap) raw;
            }
            if (bmp != null) {
                if (REQ_CAMERA.equals(mode)) {
                    EvoxaVoiceInteractionSession sess = EvoxaCore.get(this).getActiveSession();
                    if (sess != null) sess.deliverExternalBitmap("camera", bmp);
                } else if (host != null) {
                    host.supplyCameraBitmap(bmp);
                }
            }
            if (REQ_CAMERA.equals(mode)) finish();
            return;
        }
        if (requestCode == CODE_SCREEN) {
            if (resultCode == RESULT_OK && data != null) {
                final int rc = resultCode;
                final Intent resData = data;
                if (REQ_SKYDIVE_PROJECTION.equals(mode)) {
                    EvoxaService.runWithProjectionService(this, () -> {
                        ai.evoxa.app.computeruse.EvoxaScreenCaptureEngine.get().startProjection(
                                getApplicationContext(), rc, resData);
                        finish();
                    });
                } else {
                    EvoxaService.runWithProjectionService(this, () -> captureSingleMediaProjectionFrame(rc, resData));
                }
            } else {
                if (REQ_SCREEN.equals(mode) || REQ_SKYDIVE_PROJECTION.equals(mode)) finish();
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (REQ_PERMS.equals(mode)) {
            finish();
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    private void captureSingleMediaProjectionFrame(int resultCode, Intent data) {
        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            final MediaProjection mp = mpm != null ? mpm.getMediaProjection(resultCode, data) : null;
            if (mp == null) {
                if (REQ_SCREEN.equals(mode)) finish();
                return;
            }
            DisplayMetrics dm = getResources().getDisplayMetrics();
            final int w = Math.max(360, dm.widthPixels / 2);
            final int h = Math.max(640, dm.heightPixels / 2);
            final ImageReader reader = ImageReader.newInstance(w, h, android.graphics.PixelFormat.RGBA_8888, 2);
            final VirtualDisplay vd = mp.createVirtualDisplay(
                    "evoxa_screen", w, h, dm.densityDpi,
                    DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                    reader.getSurface(), null, null);
            final Handler hnd = new Handler(Looper.getMainLooper());
            reader.setOnImageAvailableListener(r -> {
                Image img = null;
                try {
                    img = r.acquireLatestImage();
                    if (img != null) {
                        Image.Plane[] planes = img.getPlanes();
                        ByteBuffer buf = planes[0].getBuffer();
                        int pixelStride = planes[0].getPixelStride();
                        int rowStride = planes[0].getRowStride();
                        int rowPadding = rowStride - pixelStride * w;
                        Bitmap full = Bitmap.createBitmap(w + rowPadding / pixelStride, h, Bitmap.Config.ARGB_8888);
                        full.copyPixelsFromBuffer(buf);
                        Bitmap cropped = Bitmap.createBitmap(full, 0, 0, w, h);
                        if (full != cropped) full.recycle();
                        if (REQ_SCREEN.equals(mode)) {
                            EvoxaVoiceInteractionSession sess = EvoxaCore.get(this).getActiveSession();
                            if (sess != null) sess.deliverExternalBitmap("screen", cropped);
                        } else if (host != null) {
                            host.supplyScreenshotBitmap(cropped);
                        }
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (img != null) img.close();
                    try { r.setOnImageAvailableListener(null, null); r.close(); } catch (Exception ignored) { }
                    try { vd.release(); } catch (Exception ignored) { }
                    try { mp.stop(); } catch (Exception ignored) { }
                    EvoxaService.stopProjectionService(AssistTriggerActivity.this);
                    if (REQ_SCREEN.equals(mode)) finish();
                }
            }, hnd);
        } catch (Throwable t) {
            EvoxaService.stopProjectionService(this);
            if (REQ_SCREEN.equals(mode)) finish();
        }
    }

    @Override
    protected void onDestroy() {
        EvoxaCore core = EvoxaCore.get(this);
        core.setActiveAssistActivity(null);
        if (host != null) {
            host.destroy(false);
            host = null;
        }
        super.onDestroy();
    }
}
