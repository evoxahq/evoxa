package ai.evoxa.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;

import ai.evoxa.app.hearing.EvoxaHearingEngine;
import ai.evoxa.app.voice.EvoxaVoiceSessionManager;
import ai.evoxa.app.voice.LiveModelRegistry;
import ai.evoxa.app.voice.ResponseAudioController;
import ai.evoxa.app.voice.VoiceMode;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.util.Log;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.net.HttpURLConnection;
import java.util.ArrayList;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Shared overlay WebView + Native Bridge host for EVOXA 9.0 Digital Assistant.
 * Runs inside EvoxaVoiceInteractionSession or AssistTriggerActivity completely
 * independently of MainActivity while reusing EvoxaCore and evoxa.local storage.
 */
public final class EvoxaAssistantHost {

    public interface HostCallbacks {
        void onRequestDismiss(boolean keepBackgroundWork);
        void onExpandChanged(boolean expanded);
        void onRequestCameraCapture();
        void onRequestScreenCapture();
        void onRequestPermissions(String[] perms);
    }

    private static final String TAG = "EvoxaAssist";
    private static final String HOST = "evoxa.local";

    private final Context ctx;
    private final HostCallbacks callbacks;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final EvoxaCore core;
    private final Map<String, HttpURLConnection> httpConns = new ConcurrentHashMap<>();
    private final ExecutorService llmExecutor = Executors.newSingleThreadExecutor();
    private final AtomicLong llmGenSeq = new AtomicLong(0L);

    private FrameLayout root;
    private FrameLayout offscreenAiHost;
    private WebView web;
    private BrowserEngine browserEngine;
    private TextToSpeech tts;

    private volatile boolean pageReady = false;
    private volatile boolean ttsReady = false;
    private volatile boolean speaking = false;
    private volatile boolean recognizing = false;
    private volatile boolean manualWant = false;
    private volatile boolean expanded = false;
    private volatile long speakSeq = 0L;
    private volatile String lastUtteranceId = "";
    private float ttsRate = 0.98f;
    private float ttsPitch = 0.95f;
    private String ttsVoice = "";

    private String pendingSource = "assist";
    private String pendingPrompt = "";
    private boolean pendingAutoListen = true;

    // Ephemeral screen/camera context supplied during active session
    private volatile String assistScreenText = "";
    private volatile String assistWebUrl = "";
    private volatile String assistScreenTitle = "";
    private volatile String screenShotB64 = "";
    private volatile String cameraPhotoB64 = "";

    private final EvoxaVoiceSessionManager.EventSink assistVoiceSink = (eventName, payload) -> {
        if (payload != null) emit(eventName, payload.toString());
    };

    public EvoxaAssistantHost(Context ctx, HostCallbacks callbacks) {
        this.ctx = ctx;
        this.callbacks = callbacks;
        this.core = EvoxaCore.get(ctx);
        this.core.voiceSession().addEventSink(assistVoiceSink);
    }

    public FrameLayout createView() {
        root = new FrameLayout(ctx);
        root.setBackgroundColor(Color.TRANSPARENT);

        offscreenAiHost = new FrameLayout(ctx);
        offscreenAiHost.setClickable(false);
        offscreenAiHost.setFocusable(false);
        offscreenAiHost.setAlpha(0f);
        FrameLayout.LayoutParams aiLp = new FrameLayout.LayoutParams(
                dp(360), dp(640), Gravity.TOP | Gravity.START);
        root.addView(offscreenAiHost, aiLp);

        web = new WebView(ctx);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new AssistBridge(), "EvoxaNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return EvoxaHttpHelper.serveLocalAsset(ctx, HOST, request, "/assistant.html");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                emit("ready", "{\"native\":true,\"assistant\":true}");
                deliverPendingLaunch();
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                main.post(() -> {
                    boolean audio = ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                    boolean cam = ctx.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                    ArrayList<String> grant = new ArrayList<>();
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && audio) grant.add(r);
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && cam) grant.add(r);
                    }
                    if (grant.isEmpty()) request.deny();
                    else request.grant(grant.toArray(new String[0]));
                });
            }

            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                Log.d(TAG, "assist-js: " + m.message());
                return true;
            }
        });

        FrameLayout.LayoutParams wLp = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        root.addView(web, wLp);

        initTts();
        web.loadUrl("https://" + HOST + "/assistant.html");
        return root;
    }

    public void onSessionShow(String source, String prompt, boolean autoListen) {
        this.pendingSource = source != null ? source : "assist";
        this.pendingPrompt = prompt != null ? prompt : "";
        this.pendingAutoListen = autoListen;
        if (pageReady) {
            deliverPendingLaunch();
        }
    }

    public void supplyAssistStructureText(String title, String webUrl, String text) {
        this.assistScreenTitle = title != null ? title : "";
        this.assistWebUrl = webUrl != null ? webUrl : "";
        this.assistScreenText = text != null ? text : "";
        emitAssistContextUpdated();
    }

    public void supplyScreenshotBitmap(Bitmap bmp) {
        if (bmp == null) return;
        new Thread(() -> {
            String b64 = encodeDownscaledJpeg(bmp, 1024, 78);
            if (!b64.isEmpty()) {
                screenShotB64 = b64;
                emit("screenCaptured", "{\"ok\":true,\"source\":\"assist\",\"size\":" + b64.length() + "}");
                emitAssistContextUpdated();
            }
        }, "evoxa-assist-scr").start();
    }

    public void supplyCameraBitmap(Bitmap bmp) {
        if (bmp == null) return;
        new Thread(() -> {
            String b64 = encodeDownscaledJpeg(bmp, 1024, 82);
            if (!b64.isEmpty()) {
                cameraPhotoB64 = b64;
                emit("cameraCaptured", "{\"ok\":true,\"size\":" + b64.length() + "}");
            }
        }, "evoxa-assist-cam").start();
    }

    private static String encodeDownscaledJpeg(Bitmap src, int maxDim, int quality) {
        try {
            int w = src.getWidth();
            int h = src.getHeight();
            if (w <= 0 || h <= 0) return "";
            float scale = Math.min(1f, (float) maxDim / Math.max(w, h));
            int tw = Math.max(1, Math.round(w * scale));
            int th = Math.max(1, Math.round(h * scale));
            Bitmap scaled = (scale < 1f) ? Bitmap.createScaledBitmap(src, tw, th, true) : src;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            scaled.compress(Bitmap.CompressFormat.JPEG, quality, bos);
            if (scaled != src) scaled.recycle();
            return Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
        } catch (Throwable t) {
            return "";
        }
    }

    private void emitAssistContextUpdated() {
        try {
            JSONObject o = new JSONObject();
            o.put("hasScreenText", !assistScreenText.isEmpty());
            o.put("screenTitle", assistScreenTitle);
            o.put("webUrl", assistWebUrl);
            o.put("hasScreenshot", !screenShotB64.isEmpty());
            emit("assistContext", o.toString());
        } catch (Exception ignored) { }
    }

    private void deliverPendingLaunch() {
        try {
            JSONObject o = new JSONObject();
            o.put("source", pendingSource);
            o.put("prompt", pendingPrompt);
            o.put("autoListen", pendingAutoListen);
            o.put("hasScreenText", !assistScreenText.isEmpty());
            o.put("hasScreenshot", !screenShotB64.isEmpty());
            emit("assistLaunch", o.toString());
            pendingPrompt = "";
            pendingAutoListen = false;
        } catch (Exception ignored) { }
    }

    public void onHide() {
        stopListeningInternal();
        stopSpeakingInternal();
        core.voiceSession().endSession("assistant_overlay_hidden");
        cameraPhotoB64 = "";
        screenShotB64 = "";
        assistScreenText = "";
        assistWebUrl = "";
        assistScreenTitle = "";
    }

    public void destroy(boolean keepBackgroundWorkers) {
        onHide();
        core.voiceSession().removeEventSink(assistVoiceSink);
        if (!keepBackgroundWorkers) {
            llmGenSeq.incrementAndGet();
            LlmEngine eng = core.llm();
            if (eng instanceof LlamaCppEngine) ((LlamaCppEngine) eng).cancel();
            EvoxaHttpHelper.abortAll(httpConns);
        }
        if (tts != null) {
            try { tts.shutdown(); } catch (Exception ignored) { }
            tts = null;
        }
        core.hearing().stopSession(false);
        if (browserEngine != null) {
            try { browserEngine.destroy(); } catch (Exception ignored) { }
            browserEngine = null;
        }
        if (web != null) {
            try { web.destroy(); } catch (Exception ignored) { }
            web = null;
        }
    }

    private synchronized void ensureBrowserEngine() {
        if (browserEngine != null || offscreenAiHost == null) return;
        browserEngine = new BrowserEngine(ctx, offscreenAiHost, offscreenAiHost, new BrowserEngine.EventSink() {
            @Override public void emitEvent(String type, String rawJson) {
                EvoxaAssistantHost.this.emit(type, rawJson);
            }
        });
    }

    private void emit(final String type, final String rawJson) {
        final WebView wv = web;
        if (wv == null) return;
        main.post(() -> {
            if (web == null) return;
            String js = "window.EvoxaNativeEvent&&window.EvoxaNativeEvent("
                    + JSONObject.quote(type) + "," + JSONObject.quote(rawJson) + ");";
            web.evaluateJavascript(js, null);
        });
    }

    private int dp(int v) {
        return Math.round(v * ctx.getResources().getDisplayMetrics().density);
    }

    private void initTts() {
        try {
            tts = new TextToSpeech(ctx.getApplicationContext(), status -> {
                ttsReady = (status == TextToSpeech.SUCCESS);
                if (ttsReady && tts != null) {
                    tts.setLanguage(Locale.getDefault());
                    tts.setSpeechRate(ttsRate);
                    tts.setPitch(ttsPitch);
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String utteranceId) {
                            speaking = true;
                            core.hearing().notifyTtsState(true);
                            core.hearing().startBargeMonitor("digital_assistant");
                            emit("tts", "{\"state\":\"start\"}");
                        }
                        @Override public void onDone(String utteranceId) {
                            if (utteranceId != null && utteranceId.equals(lastUtteranceId)) {
                                speaking = false;
                                core.hearing().notifyTtsState(false);
                                core.hearing().stopBargeMonitor();
                                emit("tts", "{\"state\":\"done\"}");
                            }
                        }
                        @Override public void onError(String utteranceId) {
                            speaking = false;
                            core.hearing().notifyTtsState(false);
                            core.hearing().stopBargeMonitor();
                            emit("tts", "{\"state\":\"done\"}");
                        }
                    });
                }
            });
        } catch (Throwable ignored) { }
    }

    private void stopSpeakingInternal() {
        speakSeq++;
        speaking = false;
        lastUtteranceId = "";
        core.hearing().notifyTtsState(false);
        core.hearing().stopBargeMonitor();
        core.audio().stopAndCancelAll("assistant_stop");
        main.post(() -> {
            if (tts != null) {
                try { tts.stop(); } catch (Exception ignored) { }
            }
        });
        emit("tts", "{\"state\":\"stopped\"}");
    }

    private final EvoxaHearingEngine.Sink assistHearingSink = new EvoxaHearingEngine.Sink() {
        @Override public void onState(EvoxaHearingEngine.State st, String ui, long sid, Bundle meta) {
            recognizing = (st == EvoxaHearingEngine.State.LISTENING
                    || st == EvoxaHearingEngine.State.SPEECH_DETECTED
                    || st == EvoxaHearingEngine.State.MIC_READY);
            try {
                JSONObject o = new JSONObject();
                o.put("state", st.wire);
                o.put("uiSource", ui);
                o.put("sessionId", sid);
                emit("hearingState", o.toString());
                if (st == EvoxaHearingEngine.State.REQUESTING_PERMISSION) {
                    if (callbacks != null) callbacks.onRequestPermissions(new String[]{Manifest.permission.RECORD_AUDIO});
                    emit("stt", "{\"state\":\"permission\"}");
                } else if (st == EvoxaHearingEngine.State.CHECKING_LANGUAGE) {
                    emit("stt", "{\"state\":\"checking_language\",\"wake\":false}");
                } else if (st == EvoxaHearingEngine.State.RECOVERING) {
                    emit("stt", "{\"state\":\"recovering\",\"wake\":false}");
                } else if (st == EvoxaHearingEngine.State.LISTENING || st == EvoxaHearingEngine.State.MIC_READY) {
                    emit("stt", "{\"state\":\"listening\",\"wake\":false}");
                } else if (st == EvoxaHearingEngine.State.SPEECH_DETECTED) {
                    emit("stt", "{\"state\":\"speech\",\"wake\":false}");
                } else if (st == EvoxaHearingEngine.State.TRANSCRIBING || st == EvoxaHearingEngine.State.PROCESSING) {
                    emit("stt", "{\"state\":\"processing\",\"wake\":false}");
                } else if (st == EvoxaHearingEngine.State.IDLE || st == EvoxaHearingEngine.State.INTERRUPTED || st == EvoxaHearingEngine.State.COMPLETED) {
                    emit("stt", "{\"state\":\"idle\",\"wake\":false,\"sessionId\":" + sid + ",\"completed\":" + (st == EvoxaHearingEngine.State.COMPLETED) + "}");
                } else if (st == EvoxaHearingEngine.State.BARGE_IN_PENDING) {
                    emit("stt", "{\"state\":\"bargein\",\"confirmed\":false,\"pending\":true,\"sessionId\":" + sid + "}");
                } else if (st == EvoxaHearingEngine.State.BARGE_IN_REJECTED) {
                    emit("stt", "{\"state\":\"bargein_rejected\",\"confirmed\":false,\"sessionId\":" + sid + "}");
                }
            } catch (Exception ignored) { }
        }
        @Override public void onPartial(String text, long sid, String dl) {
            try {
                JSONObject o = new JSONObject();
                o.put("text", text);
                o.put("final", false);
                o.put("sessionId", sid);
                o.put("detectedLang", dl != null ? dl : "");
                emit("speech", o.toString());
            } catch (Exception ignored) { }
        }
        @Override public void onFinal(JSONObject payload) {
            try {
                emit("stt", "{\"state\":\"done\",\"wake\":false}");
                payload.put("final", true);
                emit("speech", payload.toString());
            } catch (Exception ignored) { }
        }
        @Override public void onAudioLevel(float levelNorm, double dbFs, String vadState) {
            emit("rms", "{\"v\":" + String.format(Locale.US, "%.2f", levelNorm * 10f)
                    + ",\"level\":" + String.format(Locale.US, "%.3f", levelNorm)
                    + ",\"dbFs\":" + Math.round(dbFs) + ",\"vad\":" + JSONObject.quote(vadState) + "}");
        }
        @Override public void onQualityWarning(String code, String message) {
            emit("hearingQuality", "{\"code\":" + JSONObject.quote(code) + ",\"message\":" + JSONObject.quote(message) + "}");
        }
        @Override public void onError(int code, String reason, String ui, long sid) {
            recognizing = false;
            manualWant = false;
            emit("stt", "{\"state\":\"error\",\"code\":" + code + ",\"reason\":" + JSONObject.quote(reason) + ",\"wake\":false}");
        }
        @Override public void onWakeHeard(String fullText, String cmd) { }
        @Override public void onBargeIn(String ui) {
            speakSeq++;
            speaking = false;
            lastUtteranceId = "";
            core.hearing().notifyTtsState(false);
            core.hearing().stopBargeMonitor();
            main.post(() -> {
                if (tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
            });
            emit("tts", "{\"state\":\"stopped\",\"barge\":true}");
            emit("stt", "{\"state\":\"bargein\",\"wake\":false,\"confirmed\":true}");
            startListeningInternal();
        }
    };

    private void startListeningInternal() {
        stopSpeakingInternal();
        manualWant = true;
        core.hearing().startSession("digital_assistant", false, true, assistHearingSink);
    }

    private void stopListeningInternal() {
        manualWant = false;
        recognizing = false;
        core.hearing().stopSession(true);
    }

    private void runLocalGenerate(String jsonReq) {
        String id = "loc_" + System.currentTimeMillis();
        String modelId = "";
        String system = "";
        String messagesJson = "[]";
        String prompt = "";
        int maxTokens = 512;
        float temp = 0.7f;
        try {
            JSONObject r = new JSONObject(jsonReq == null ? "{}" : jsonReq);
            if (!r.optString("id", "").isEmpty()) id = r.optString("id");
            modelId = r.optString("modelId", "");
            system = r.optString("system", "");
            messagesJson = r.optString("messages", "[]");
            prompt = r.optString("prompt", "");
            maxTokens = r.optInt("maxTokens", 512);
            temp = (float) r.optDouble("temperature", 0.7);
        } catch (Exception ignored) { }

        final String reqId = id;
        final String targetId = modelId.isEmpty() ? core.models().getActiveModelId() : modelId;
        final String sysF = system;
        final String msgsF = messagesJson;
        final String promptF = prompt;
        final int maxF = maxTokens;
        final float tempF = temp;
        final long myGen = llmGenSeq.incrementAndGet();

        llmExecutor.execute(() -> {
            if (llmGenSeq.get() != myGen) return;
            LlmEngine eng = core.llm();
            if (!(eng instanceof LlamaCppEngine)) {
                emit("llm", "{\"id\":" + JSONObject.quote(reqId) + ",\"type\":\"error\",\"message\":\"On-device engine unavailable\"}");
                return;
            }
            LlamaCppEngine le = (LlamaCppEngine) eng;
            try {
                if (!le.isReady() || !targetId.equals(le.getLoadedModelId())) {
                    emit("llm", "{\"id\":" + JSONObject.quote(reqId) + ",\"type\":\"status\",\"status\":\"loading\"}");
                    le.loadModel(targetId, core.models().getPreferredContext(), core.models().getPreferredThreads());
                }
                if (llmGenSeq.get() != myGen) return;
                le.generateChat(targetId, sysF, msgsF, promptF, maxF, tempF, new LlmEngine.Callback() {
                    @Override public void onToken(String token) {
                        if (llmGenSeq.get() != myGen) return;
                        try {
                            JSONObject o = new JSONObject();
                            o.put("id", reqId);
                            o.put("type", "token");
                            o.put("text", token);
                            emit("llm", o.toString());
                        } catch (Exception ignored) { }
                    }
                    @Override public void onDone(String fullText, int tokens, long firstTokenMs) {
                        if (llmGenSeq.get() != myGen) return;
                        try {
                            JSONObject o = new JSONObject();
                            o.put("id", reqId);
                            o.put("type", "done");
                            o.put("text", fullText);
                            o.put("tokens", tokens);
                            o.put("firstTokenMs", firstTokenMs);
                            o.put("totalMs", 0L);
                            o.put("tokensPerSec", le.getLastTokensPerSec());
                            o.put("modelId", targetId);
                            emit("llm", o.toString());
                        } catch (Exception ignored) { }
                    }
                    @Override public void onError(String code, String message) {
                        try {
                            JSONObject o = new JSONObject();
                            o.put("id", reqId);
                            o.put("type", "error");
                            o.put("code", code);
                            o.put("message", message);
                            emit("llm", o.toString());
                        } catch (Exception ignored) { }
                    }
                });
            } catch (Exception e) {
                emit("llm", "{\"id\":" + JSONObject.quote(reqId) + ",\"type\":\"error\",\"code\":\"native\",\"message\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}");
            }
        });
    }

    public class AssistBridge {

        @JavascriptInterface public String ping() { return "pong"; }
        @JavascriptInterface public boolean isAssistantOverlay() { return true; }
        @JavascriptInterface public String info() { return EvoxaDeviceHelper.deviceInfoJson(ctx, ttsReady); }
        @JavascriptInterface public String deviceInfo() { return EvoxaDeviceHelper.deviceInfoJson(ctx, ttsReady); }
        @JavascriptInterface public String getCoarseLocation() { return EvoxaDeviceHelper.getCoarseLocation(ctx); }

        @JavascriptInterface public boolean hasMic() {
            return ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        }
        @JavascriptInterface public boolean hasCamera() {
            return ctx.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface public void startListen() { startListeningInternal(); }
        @JavascriptInterface public void listen() { startListeningInternal(); }
        @JavascriptInterface public void stopListen() { stopListeningInternal(); }
        @JavascriptInterface public void stopListening() { stopListeningInternal(); }
        @JavascriptInterface public void setContinuous(boolean on) { }
        @JavascriptInterface public String hearingConfigure(String json) {
            try { core.hearing().configure(new JSONObject(json == null ? "{}" : json)); } catch (Exception ignored) { }
            return core.hearing().getDiagnosticsJson().toString();
        }
        @JavascriptInterface public void hearingStart(String uiSource, boolean wake, boolean handsFree) {
            stopSpeakingInternal();
            core.hearing().startSession(uiSource, wake, handsFree, assistHearingSink);
        }
        @JavascriptInterface public void hearingStop(boolean cancel) { core.hearing().stopSession(cancel); }
        @JavascriptInterface public String voiceModels() {
            return LiveModelRegistry.toJson().toString();
        }
        @JavascriptInterface public String voiceSessionConfigure(String json) {
            try {
                return core.voiceSession().configure(new JSONObject(json == null ? "{}" : json)).toString();
            } catch (Exception e) {
                return "{}";
            }
        }
        @JavascriptInterface public String voiceSwitchMode(String mode, boolean startNow) {
            return core.voiceSession().switchMode(VoiceMode.fromString(mode), startNow).toString();
        }
        @JavascriptInterface public String voiceStartSession(String uiSource, boolean continuousFollowUp) {
            stopSpeakingInternal();
            return core.voiceSession().startSession(uiSource != null ? uiSource : "digital_assistant", continuousFollowUp).toString();
        }
        @JavascriptInterface public void voiceStopSession(String reason) {
            core.voiceSession().endSession(reason != null ? reason : "assistant_stop");
        }
        @JavascriptInterface public void voiceInterrupt(String reason) {
            core.voiceSession().requestManualInterrupt(reason);
        }
        @JavascriptInterface public void voiceSetMuted(boolean muted) {
            core.voiceSession().setMuted(muted);
        }
        @JavascriptInterface public void voiceLiveToolResult(long sessionId, String callId, String name, String resultJson) {
            core.voiceSession().deliverLiveToolResult(sessionId, callId, name, resultJson);
        }
        @JavascriptInterface public String hearingDiagnostics() { return core.hearing().getDiagnosticsJson().toString(); }
        @JavascriptInterface public void hearingRunDiagnosticTest() { core.hearing().runDiagnosticSampleTest(assistHearingSink); }

        @JavascriptInterface public void speak(String text) {
            if (text == null || text.trim().isEmpty()) return;
            stopListeningInternal();
            final long seq = ++speakSeq;
            speaking = true;
            EmotionTagParser.Parsed parsed = EmotionTagParser.parse(text);
            String clean = parsed.text.replaceAll("\\*+|`+|#+", "").replaceAll("\\s+", " ").trim();
            if (clean.length() > 3600) clean = clean.substring(0, 3600);
            String langTag = Locale.getDefault().toLanguageTag();
            // Route through centralized ResponseAudioController so MainActivity & Overlay never play dual TTS!
            core.audio().speakText(clean, langTag, ttsRate, ttsPitch, ttsVoice, new ResponseAudioController.PlaybackListener() {
                @Override public void onPlaybackStarted(long playbackGenId, String utteranceId) {
                    if (seq != speakSeq) return;
                    speaking = true;
                    core.hearing().notifyTtsState(true);
                    core.hearing().startBargeMonitor("digital_assistant");
                    emit("tts", "{\"state\":\"start\"}");
                }
                @Override public void onPlaybackLevel(long playbackGenId, float levelNorm, double rmsDb) { }
                @Override public void onPlaybackCompleted(long playbackGenId, String utteranceId) {
                    if (seq != speakSeq) return;
                    speaking = false;
                    core.hearing().notifyTtsState(false);
                    core.hearing().stopBargeMonitor();
                    emit("tts", "{\"state\":\"done\"}");
                }
                @Override public void onPlaybackInterrupted(long playbackGenId, String reason) {
                    if (seq != speakSeq) return;
                    speaking = false;
                    core.hearing().notifyTtsState(false);
                    core.hearing().stopBargeMonitor();
                    emit("tts", "{\"state\":\"stopped\"}");
                }
                @Override public void onPlaybackError(long playbackGenId, String message) {
                    if (seq != speakSeq) return;
                    speaking = false;
                    core.hearing().notifyTtsState(false);
                    core.hearing().stopBargeMonitor();
                    emit("tts", "{\"state\":\"done\"}");
                }
            });
        }

        @JavascriptInterface public void stopSpeaking() { stopSpeakingInternal(); }
        @JavascriptInterface public void stopSpeak() { stopSpeakingInternal(); }
        @JavascriptInterface public void configureTts(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                ttsRate = (float) o.optDouble("rate", ttsRate);
                ttsPitch = (float) o.optDouble("pitch", ttsPitch);
                ttsVoice = o.optString("voice", ttsVoice);
                if (ttsReady && tts != null) {
                    tts.setSpeechRate(ttsRate);
                    tts.setPitch(ttsPitch);
                    if (!ttsVoice.isEmpty()) {
                        for (Voice v : tts.getVoices()) {
                            if (v.getName().equals(ttsVoice)) { tts.setVoice(v); break; }
                        }
                    }
                }
            } catch (Exception ignored) { }
        }

        @JavascriptInterface public String httpStart(String id, String url, String method, String headersJson, String body) {
            EvoxaHttpHelper.startHttp(httpConns, (t, j) -> emit(t, j), id, url, method, headersJson, body);
            return "{\"ok\":true}";
        }
        @JavascriptInterface public void httpAbort(String id) { EvoxaHttpHelper.abortHttp(httpConns, id); }

        @JavascriptInterface public String llmStatus() {
            LlmEngine eng = core.llm();
            String loadedId = eng instanceof LlamaCppEngine ? ((LlamaCppEngine) eng).getLoadedModelId() : "";
            double tps = eng instanceof LlamaCppEngine ? ((LlamaCppEngine) eng).getLastTokensPerSec() : 0.0;
            long ftMs = eng instanceof LlamaCppEngine ? ((LlamaCppEngine) eng).getLastFirstTokenMs() : 0L;
            return core.models().buildCatalogSnapshotJson(
                    ctx, LlamaCppEngine.isNativeAvailable(), loadedId,
                    "", "", -1L, 0L, 0L,
                    tps, ftMs).toString();
        }
        @JavascriptInterface public String llmCatalog() { return llmStatus(); }
        @JavascriptInterface public String llmSelectModel(String id) {
            core.models().setActiveModelId(id);
            return "{\"ok\":true}";
        }
        @JavascriptInterface public String llmLoadModel(String id) {
            try {
                LlmEngine eng = core.llm();
                if (eng instanceof LlamaCppEngine) {
                    ((LlamaCppEngine) eng).loadModel(id, core.models().getPreferredContext(), core.models().getPreferredThreads());
                }
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
            }
        }
        @JavascriptInterface public String llmUnloadModel() {
            LlmEngine eng = core.llm();
            if (eng instanceof LlamaCppEngine) ((LlamaCppEngine) eng).unload();
            return "{\"ok\":true}";
        }
        @JavascriptInterface public void llmStop() {
            llmGenSeq.incrementAndGet();
            LlmEngine eng = core.llm();
            if (eng instanceof LlamaCppEngine) ((LlamaCppEngine) eng).cancel();
        }
        @JavascriptInterface public String llmGenerateChat(String json) {
            runLocalGenerate(json);
            return "{\"ok\":true}";
        }

        // Native Web Intelligence / AI Overview headless support inside background assistant
        @JavascriptInterface public String browserInspect(String reqId, String url, boolean isGoogleSearch, int timeoutMs) {
            main.post(() -> {
                ensureBrowserEngine();
                if (browserEngine != null) browserEngine.aiInspect(reqId, url, isGoogleSearch, timeoutMs);
            });
            return "{\"ok\":true}";
        }
        @JavascriptInterface public void browserAiAbort(String reqId) {
            if (browserEngine != null) browserEngine.aiAbort(reqId);
        }

        // Screen Context & Camera (explicitly user-invoked / consented only)
        @JavascriptInterface public String assistantStatus() {
            return core.assistantStatusJson().toString();
        }
        @JavascriptInterface public String assistantScreenContext() {
            try {
                JSONObject o = new JSONObject();
                boolean allowed = core.isAllowScreenContext();
                o.put("allowed", allowed);
                o.put("hasScreenText", allowed && !assistScreenText.isEmpty());
                o.put("screenTitle", allowed ? assistScreenTitle : "");
                o.put("webUrl", allowed ? assistWebUrl : "");
                o.put("screenText", allowed ? assistScreenText : "");
                o.put("hasScreenshot", allowed && !screenShotB64.isEmpty());
                o.put("screenshotBase64", allowed ? screenShotB64 : "");
                return o.toString();
            } catch (Exception e) {
                return "{\"allowed\":false}";
            }
        }
        @JavascriptInterface public void requestScreenSnapshot() {
            if (!core.isAllowScreenContext()) {
                emit("screenCaptured", "{\"ok\":false,\"error\":\"Screen context is turned off in Assistant settings.\"}");
                return;
            }
            if (!screenShotB64.isEmpty()) {
                emit("screenCaptured", "{\"ok\":true,\"source\":\"assist\",\"size\":" + screenShotB64.length() + "}");
                return;
            }
            if (callbacks != null) callbacks.onRequestScreenCapture();
        }
        @JavascriptInterface public String consumeCameraPhoto() {
            String out = cameraPhotoB64;
            cameraPhotoB64 = "";
            return out;
        }
        @JavascriptInterface public void requestCameraCapture() {
            if (!core.isAllowCamera()) {
                emit("cameraCaptured", "{\"ok\":false,\"error\":\"Camera understanding is turned off in Assistant settings.\"}");
                return;
            }
            if (ctx.checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                if (callbacks != null) callbacks.onRequestPermissions(new String[]{Manifest.permission.CAMERA});
                emit("cameraCaptured", "{\"ok\":false,\"permissionRequired\":true,\"error\":\"Camera permission required.\"}");
                return;
            }
            if (callbacks != null) callbacks.onRequestCameraCapture();
        }

        // Actions
        @JavascriptInterface public String openApp(String q) { return EvoxaDeviceHelper.findAndLaunch(ctx, q); }
        @JavascriptInterface public String appAction(String json) { return AppActions.handle(ctx, json); }
        @JavascriptInterface public String capability(String tool, String json) {
            try {
                JSONObject a = new JSONObject(json == null || json.trim().isEmpty() ? "{}" : json);
                return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(ctx, tool, a);
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"bad-args\"}";
            }
        }
        @JavascriptInterface public String playYouTubeAt(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                return EvoxaDeviceHelper.playYouTube(ctx, o.optString("query", ""), o.optString("url", ""));
            } catch (Exception e) { return "{\"ok\":false}"; }
        }
        @JavascriptInterface public String playSpotify(String q) { return EvoxaDeviceHelper.playSpotify(ctx, q); }
        @JavascriptInterface public String openMaps(String q) { return EvoxaDeviceHelper.openMaps(ctx, q); }
        @JavascriptInterface public String openUrl(String u) { return EvoxaDeviceHelper.openUrl(ctx, u); }
        @JavascriptInterface public String dial(String n) { return EvoxaDeviceHelper.dial(ctx, n); }
        @JavascriptInterface public String sms(String n, String b) { return EvoxaDeviceHelper.sms(ctx, n, b); }
        @JavascriptInterface public String setAlarm(int h, int m, String l) { return EvoxaDeviceHelper.setAlarm(ctx, h, m, l); }
        @JavascriptInterface public String setTimer(int s, String l) { return EvoxaDeviceHelper.setTimer(ctx, s, l); }
        @JavascriptInterface public String torch(boolean on) { return EvoxaDeviceHelper.setTorch(ctx, on); }
        @JavascriptInterface public String setVolume(int p) { return EvoxaDeviceHelper.setVolume(ctx, p); }
        @JavascriptInterface public void copy(String t) { EvoxaDeviceHelper.copy(ctx, t); }
        @JavascriptInterface public void vibrate(int ms) { EvoxaDeviceHelper.vibrate(ctx, ms); }

        @JavascriptInterface public String whatsappContacts(String q) { return WhatsAppKit.contacts(ctx, q, 12); }
        @JavascriptInterface public String whatsappSend(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                return WhatsAppKit.send(ctx, o.optString("number", ""), o.optString("name", ""), o.optString("message", ""), o.optBoolean("autoSend", true), o.optString("id", "now"));
            } catch (Exception e) { return "{\"ok\":false}"; }
        }

        @JavascriptInterface public void dismiss(boolean keepWork) {
            if (callbacks != null) main.post(() -> callbacks.onRequestDismiss(keepWork));
        }
        @JavascriptInterface public void setExpanded(boolean exp) {
            expanded = exp;
            if (callbacks != null) main.post(() -> callbacks.onExpandChanged(exp));
        }
        @JavascriptInterface public void openFullApp(String tab) {
            try {
                Intent i = new Intent(ctx, MainActivity.class);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                if (tab != null && !tab.isEmpty()) i.putExtra("open_tab", tab);
                ctx.startActivity(i);
                if (callbacks != null) main.post(() -> callbacks.onRequestDismiss(false));
            } catch (Exception ignored) { }
        }
    }
}
