package ai.evoxa.app;

import android.app.assist.AssistContent;
import android.app.assist.AssistStructure;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;
import android.text.InputType;
import android.view.View;
import android.widget.FrameLayout;

/**
 * Native Android VoiceInteractionSession for EVOXA 9.0.
 * Displays the standalone translucent EVOXA Assistant Overlay directly over the user's
 * current screen without ever opening MainActivity, receives authorized AssistStructure
 * and screenshots when enabled, and handles voice, camera, tools, and interruptions.
 */
public class EvoxaVoiceInteractionSession extends VoiceInteractionSession {

    private EvoxaAssistantHost host;
    private FrameLayout container;
    private boolean dismissKeepingWork = false;

    public EvoxaVoiceInteractionSession(Context context) {
        super(context);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        try { setTheme(R.style.Theme_Evoxa_Transparent); } catch (Throwable ignored) { }
        EvoxaCore.get(getContext()).setActiveSession(this);
        host = new EvoxaAssistantHost(getContext(), new EvoxaAssistantHost.HostCallbacks() {
            @Override
            public void onRequestDismiss(boolean keepBackgroundWork) {
                dismissKeepingWork = keepBackgroundWork;
                hide();
                if (!keepBackgroundWork) finish();
            }

            @Override
            public void onExpandChanged(boolean expanded) {
                // Layout inside fullscreen transparent session window already resizes smoothly in CSS
            }

            @Override
            public void onRequestCameraCapture() {
                AssistTriggerActivity.launchSubRequest(getContext(), AssistTriggerActivity.REQ_CAMERA);
            }

            @Override
            public void onRequestScreenCapture() {
                AssistTriggerActivity.launchSubRequest(getContext(), AssistTriggerActivity.REQ_SCREEN);
            }

            @Override
            public void onRequestPermissions(String[] perms) {
                AssistTriggerActivity.launchPermissionRequest(getContext(), perms);
            }
        });
    }

    @Override
    public View onCreateContentView() {
        container = host.createView();
        return container;
    }

    @Override
    public void onPrepareShow(Bundle args, int showFlags) {
        super.onPrepareShow(args, showFlags);
        setUiEnabled(true);
    }

    @Override
    public void onShow(Bundle args, int showFlags) {
        super.onShow(args, showFlags);
        String source = args != null ? args.getString("source", "system_assist") : "system_assist";
        String prompt = args != null ? args.getString("prompt", "") : "";
        boolean autoListen = args == null || args.getBoolean("autoListen", true);
        if (host != null) {
            host.onSessionShow(source, prompt, autoListen);
        }
    }

    @Override
    public void onHandleAssist(AssistState state) {
        super.onHandleAssist(state);
        if (state == null || host == null) return;
        processAssistData(state.getAssistStructure(), state.getAssistContent());
    }

    @Override
    public void onHandleAssist(Bundle data, AssistStructure structure, AssistContent content) {
        super.onHandleAssist(data, structure, content);
        if (host == null) return;
        processAssistData(structure, content);
    }

    @Override
    public void onHandleScreenshot(Bitmap screenshot) {
        super.onHandleScreenshot(screenshot);
        if (host != null && screenshot != null && EvoxaCore.get(getContext()).isAllowScreenContext()) {
            host.supplyScreenshotBitmap(screenshot);
        }
    }

    public void deliverExternalBitmap(String kind, Bitmap bmp) {
        if (host == null || bmp == null) return;
        if ("camera".equals(kind)) host.supplyCameraBitmap(bmp);
        else if ("screen".equals(kind)) host.supplyScreenshotBitmap(bmp);
    }

    private void processAssistData(AssistStructure structure, AssistContent content) {
        if (!EvoxaCore.get(getContext()).isAllowScreenContext()) return;
        StringBuilder sb = new StringBuilder();
        String title = "";
        if (structure != null) {
            int nWin = structure.getWindowNodeCount();
            for (int i = 0; i < nWin && sb.length() < 3500; i++) {
                AssistStructure.WindowNode wn = structure.getWindowNodeAt(i);
                if (wn == null) continue;
                if (title.isEmpty() && wn.getTitle() != null) title = wn.getTitle().toString();
                collectNodeText(wn.getRootViewNode(), sb);
            }
        }
        String webUrl = "";
        if (content != null && content.getWebUri() != null) {
            Uri u = content.getWebUri();
            webUrl = u != null ? u.toString() : "";
        }
        if (sb.length() > 0 || !webUrl.isEmpty()) {
            host.supplyAssistStructureText(title, webUrl, sb.toString().trim());
        }
    }

    private static void collectNodeText(AssistStructure.ViewNode node, StringBuilder sb) {
        if (node == null || sb.length() >= 3500) return;
        if (node.getVisibility() != View.VISIBLE) return;
        int it = node.getInputType();
        int variation = it & InputType.TYPE_MASK_VARIATION;
        int cls = it & InputType.TYPE_MASK_CLASS;
        boolean isPassword = (cls == InputType.TYPE_CLASS_TEXT &&
                (variation == InputType.TYPE_TEXT_VARIATION_PASSWORD
                        || variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
                        || variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD))
                || (cls == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        if (isPassword) return;

        CharSequence txt = node.getText();
        if (txt != null && txt.length() > 0) {
            String s = txt.toString().replaceAll("\\s+", " ").trim();
            if (!s.isEmpty()) {
                if (sb.length() > 0) sb.append('\n');
                sb.append(s);
            }
        } else if (node.getContentDescription() != null) {
            String cd = node.getContentDescription().toString().replaceAll("\\s+", " ").trim();
            if (!cd.isEmpty() && cd.length() < 120) {
                if (sb.length() > 0) sb.append('\n');
                sb.append(cd);
            }
        }
        int childCount = node.getChildCount();
        for (int i = 0; i < childCount && sb.length() < 3500; i++) {
            collectNodeText(node.getChildAt(i), sb);
        }
    }

    @Override
    public void onHide() {
        if (host != null) host.onHide();
        super.onHide();
    }

    @Override
    public void onDestroy() {
        EvoxaCore core = EvoxaCore.get(getContext());
        if (core.getActiveSession() == this) core.setActiveSession(null);
        if (host != null) {
            host.destroy(dismissKeepingWork);
            host = null;
        }
        super.onDestroy();
    }
}
