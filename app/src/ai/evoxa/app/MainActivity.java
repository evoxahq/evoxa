package ai.evoxa.app;

import android.Manifest;
import android.app.Activity;
import android.app.ActivityManager;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Context;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.graphics.Rect;
import android.hardware.camera2.CameraManager;
import android.location.Location;
import android.location.LocationManager;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.AlarmClock;
import android.provider.Settings;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.telephony.TelephonyManager;

import ai.evoxa.app.hearing.EvoxaHearingEngine;
import ai.evoxa.app.voice.EvoxaVoiceSessionManager;
import ai.evoxa.app.voice.LiveModelRegistry;
import ai.evoxa.app.voice.VoiceMode;
import ai.evoxa.app.voice.VoiceSessionState;
import ai.evoxa.app.voice.VoiceFloatingControls;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.WindowInsets;
import android.view.WindowInsetsAnimation;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

public class MainActivity extends Activity {

    private static final String TAG = "Evoxa";
    private static final String HOST = "evoxa.local";
    private static final int REQ_PERMS = 42;

    private VrmAvatarView web;
    private android.widget.FrameLayout manualBrowserHost;
    private android.widget.FrameLayout offscreenAiHost;
    private BrowserEngine browserEngine;
    private AvatarController avatar;
    private TtsLipSync voice;
    private Runnable speakStartTimeout;
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private float ttsRate = 0.98f;
    private float ttsPitch = 0.95f;
    private String ttsVoice = "";
    private volatile long speakSeq = 0L;
    private volatile String lastUtteranceId = "";

    private SpeechRecognizer recognizer;
    private volatile boolean recognizing = false;
    private boolean wakeWant = false;
    private boolean wakeMode = false;
    private boolean manualWant = false;
    private int listenRetries = 0;
    private long lastCancelMs = 0L;
    private boolean pendingMicStart = false;
    private boolean pendingWakeStart = false;
    private volatile boolean speaking = false;
    private boolean resumed = false;
    /** A command typed from the notification (or a shortcut) waiting for the
     *  WebView to be ready. */
    private String pendingCommand = null;
    private boolean pendingVoiceCommand = false;
    private boolean pendingFocusInput = false;
    private boolean pageReady = false;
    private static volatile MainActivity sInstance = null;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, HttpURLConnection> httpConns = new ConcurrentHashMap<>();
    private long lastRms = 0L;
    private String torchId = null;

    private Runnable wakeRestart = null;
    private Runnable listenStart = null;
    private int wakeRestartFailures = 0;
    private static final int MAX_WAKE_RESTART_FAILURES = 5;
    private BroadcastReceiver lifecycleRx = null;
    private volatile boolean callInProgress = false;

    private static final int REQ_MIC = 43;
    private static final int REQ_VOICE_INPUT = 44;
    private static final int REQ_CONTACTS = 45;
    private static final int REQ_MEDIA_FILES = 46;
    private static final int REQ_FILE_CHOOSER = 47;
    private static final int REQ_LOCATION = 48;
    private static final int REQ_ROLE_ASSISTANT = 49;
    private ValueCallback<Uri[]> filePathCallback;
    private int lastKbPx = -1;
    private int lastTopInsetCss = -1;
    private int lastBotInsetCss = -1;
    private ViewTreeObserver.OnGlobalLayoutListener imeLayoutListener;
    static final String ACTION_STOP = "ai.evoxa.app.STOP";
    private static final String VOICE_PREFS = "evoxa_voice";
    private static final String K_SYSTEM_STT = "system_stt";

    /** True when the embedded recognizer cannot hear this phone and requests
     *  are handed to the system voice-input screen instead. Persisted. */
    private boolean systemStt = false;
    private boolean systemDialogOpen = false;
    private int manualNoMatch = 0;
    private int startTries = 0;
    private boolean heardAudio = false;
    private volatile boolean continuousListen = false;
    private int continuousMisses = 0;
    private volatile boolean busy = false;
    private volatile boolean bargeInEnabled = true;
    private volatile boolean bargeMonitorRunning = false;
    private volatile AudioRecord bargeRecord = null;
    private long sessionStartMs = 0L;
    private String engineName = "default";
    private final ArrayDeque<String> sttLog = new ArrayDeque<>();

    // ------------------------------------------------------------- on-device brain

    private ModelStore modelStore;
    private ModelDownloader modelDownloader;
    private LlmEngine llm;
    private volatile boolean llmLoaded = false;
    private final ExecutorService llmWork = Executors.newSingleThreadExecutor();
    private final AtomicLong llmSeq = new AtomicLong(0L);
    private BroadcastReceiver diagRx;

    /** WhatsApp auto-send result from the accessibility helper. */
    private final BroadcastReceiver waRx = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            try {
                JSONObject o = new JSONObject();
                o.put("id", intent.getStringExtra("id"));
                o.put("status", intent.getStringExtra("status"));
                o.put("name", intent.getStringExtra("name"));
                emit("wa", o.toString());
            } catch (Exception ignored) { }
        }
    };

    /** Notification "Stop" action: end listening and silence TTS immediately. */
    private final BroadcastReceiver stopRx = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            runMain(() -> {
                continuousListen = false;
                continuousMisses = 0;
                manualNoMatch = 0;
                stopSpeechRecognitionInternal();
                speakSeq++;
                speaking = false;
                lastUtteranceId = "";
                stopBargeMonitor();
                EvoxaCore.get(MainActivity.this).audio().stopAndCancelAll("notification_stop");
                EvoxaCore.get(MainActivity.this).voiceSession().endSession("notification_stop");
                if (tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
                if (voice != null) voice.stop();
                emit("tts", "{\"state\":\"stopped\"}");
                emit("stt", "{\"state\":\"idle\",\"stop\":true}");
                logStt("stopped from notification");
            });
        }
    };

    private final ModelDownloader.Listener modelListener = new ModelDownloader.Listener() {
        @Override
        public void onProgress(String modelId, long bytes, long total, int percent, long speedBps) {
            emit("model", "{\"type\":\"progress\",\"modelId\":" + q(modelId)
                    + ",\"state\":\"downloading\",\"bytes\":" + bytes
                    + ",\"total\":" + total + ",\"percent\":" + percent
                    + ",\"speedBps\":" + speedBps + "}");
        }

        @Override
        public void onState(String modelId, String state) {
            emit("model", modelStatusJson());
        }

        @Override
        public void onError(String modelId, String code, String message) {
            try {
                JSONObject o = new JSONObject(modelStatusJson());
                JSONObject err = new JSONObject();
                err.put("modelId", modelId != null ? modelId : "");
                err.put("code", code);
                err.put("message", message);
                o.put("error", err);
                emit("model", o.toString());
            } catch (Exception e) {
                emit("model", modelStatusJson());
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        sInstance = this;
        loadVoicePrefs();
        configureEdgeToEdge();

        web = new VrmAvatarView(this);
        android.widget.FrameLayout rootContainer = new android.widget.FrameLayout(this);
        rootContainer.addView(web, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        offscreenAiHost = new android.widget.FrameLayout(this);
        offscreenAiHost.setClickable(false);
        offscreenAiHost.setFocusable(false);
        offscreenAiHost.setTranslationX(50000f);
        rootContainer.addView(offscreenAiHost, new android.widget.FrameLayout.LayoutParams(1080, 1600));
        manualBrowserHost = new android.widget.FrameLayout(this);
        manualBrowserHost.setVisibility(View.GONE);
        manualBrowserHost.setBackgroundColor(Color.WHITE);
        rootContainer.addView(manualBrowserHost, new android.widget.FrameLayout.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(rootContainer);
        browserEngine = new BrowserEngine(this, manualBrowserHost, offscreenAiHost, (type, json) -> emit(type, json));
        installKeyboardInsetObserver();
        avatar = new AvatarController(web);
        web.addJavascriptInterface(avatar, "EvoxaAvatarNative");
        web.addJavascriptInterface(new Bridge(), "EvoxaNative");

        EvoxaCore core = EvoxaCore.get(this);
        modelStore = core.models();
        llm = core.llm();
        modelDownloader = core.downloader(modelListener);
        registerDiagReceiver();
        // A force-stop clears every AlarmManager entry, so rebuild schedules
        // from storage whenever the app starts again.
        try { WhatsAppKit.restoreAlarms(this); } catch (Exception ignored) { }
        try {
            IntentFilter stopFilter = new IntentFilter(ACTION_STOP);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(stopRx, stopFilter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(stopRx, stopFilter);
            }
        } catch (Exception ignored) { }

        try {
            IntentFilter waFilter = new IntentFilter(WhatsAppKit.ACTION_WA_RESULT);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(waRx, waFilter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(waRx, waFilter);
            }
        } catch (Exception ignored) { }

        registerVoiceLifecycleReceiver();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u != null && HOST.equals(u.getHost())) {
                    String path = u.getPath();
                    if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                    try {
                        InputStream is = getAssets().open(path.substring(1));
                        String mime = mimeOf(path);
                        // Text assets are UTF-8; binary assets (VRM, fonts,
                        // images) must not be decoded or they arrive corrupt.
                        boolean text = mime.startsWith("text/") ||
                                mime.endsWith("javascript") || mime.endsWith("json") ||
                                mime.endsWith("xml");
                        return new WebResourceResponse(mime, text ? "utf-8" : null, is);
                    } catch (Exception e) {
                        return new WebResourceResponse("text/plain", "utf-8",
                                new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
                    }
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (u != null && HOST.equals(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u));
                } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                emit("ready", "{\"native\":true}");
                if (lastTopInsetCss >= 0 || lastBotInsetCss >= 0) {
                    emit("insets", "{\"top\":" + Math.max(0, lastTopInsetCss)
                            + ",\"bottom\":" + Math.max(0, lastBotInsetCss) + "}");
                }
                if (lastKbPx >= 0) {
                    emit("ime", "{\"height\":" + lastKbPx + ",\"visible\":" + (lastKbPx > 0) + "}");
                }
                main.postDelayed(new Runnable() {
                    @Override public void run() { deliverPendingLaunch(); }
                }, 320);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) { }
                    filePathCallback = null;
                }
                filePathCallback = callback;
                try {
                    String[] accepts = params != null ? params.getAcceptTypes() : null;
                    boolean wantImageOnly = false;
                    if (accepts != null && accepts.length > 0) {
                        boolean hasAny = false;
                        boolean allImage = true;
                        for (String a : accepts) {
                            if (a == null || a.trim().isEmpty()) continue;
                            hasAny = true;
                            if (!a.trim().toLowerCase(Locale.ROOT).startsWith("image/")) {
                                allImage = false;
                                break;
                            }
                        }
                        wantImageOnly = hasAny && allImage;
                    }
                    Intent intent = null;
                    if (wantImageOnly && Build.VERSION.SDK_INT >= 33) {
                        intent = new Intent("android.provider.action.PICK_IMAGES");
                        intent.setType("image/*");
                    } else if (wantImageOnly) {
                        intent = new Intent(Intent.ACTION_GET_CONTENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("image/*");
                    } else {
                        intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        intent.setType("*/*");
                    }
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    try {
                        Intent fallback = new Intent(Intent.ACTION_GET_CONTENT);
                        fallback.addCategory(Intent.CATEGORY_OPENABLE);
                        fallback.setType("*/*");
                        startActivityForResult(fallback, REQ_FILE_CHOOSER);
                        return true;
                    } catch (Exception ignored) {
                        if (filePathCallback != null) {
                            filePathCallback.onReceiveValue(null);
                            filePathCallback = null;
                        }
                        return false;
                    }
                }
            }
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean audio = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                    boolean video = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                    List<String> allow = new ArrayList<>();
                    for (String r : request.getResources()) {
                        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r) && audio) allow.add(r);
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r) && video) allow.add(r);
                    }
                    if (allow.isEmpty()) request.deny();
                    else request.grant(allow.toArray(new String[0]));
                });
            }

            @Override
            public boolean onConsoleMessage(android.webkit.ConsoleMessage msg) {
                Log.d(TAG, "console: " + msg.message() + " @" + msg.lineNumber());
                return true;
            }
        });

        // Assets ship inside the APK; never serve stale JS from the WebView cache
        // after an app update.
        web.clearCache(true);
        web.loadUrl("https://" + HOST + "/index.html");

        EvoxaCore.get(this).voiceSession().addEventSink(mainVoiceSink);
        handleLaunchIntent(getIntent());
        CommandNotifier.ensureIfEnabled(this);

        initTts();
        requestRuntimePermissions();
        createNotificationChannels();
    }

    private void requestRuntimePermissions() {
        List<String> ask = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 23) {
            if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
                ask.add(Manifest.permission.RECORD_AUDIO);
            if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED)
                ask.add(Manifest.permission.CAMERA);
        }
        if (Build.VERSION.SDK_INT >= 33 &&
                checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            ask.add("android.permission.POST_NOTIFICATIONS");
        }
        if (!ask.isEmpty()) requestPermissions(ask.toArray(new String[0]), REQ_PERMS);
    }

    private void createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel("evoxa", "Evoxa",
                    NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Evoxa reminders and alerts");
            nm.createNotificationChannel(ch);
        }
    }

    private static String mimeOf(String path) {
        String p = path.toLowerCase(Locale.ROOT);
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".vrm") || p.endsWith(".glb")) return "model/gltf-binary";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".woff")) return "font/woff";
        return "text/plain";
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleLaunchIntent(intent);
    }

    /**
     * Reads a command typed from the persistent notification (or a shortcut) and
     * queues it for the web app. RemoteInput replies arrive as intent results.
     */
    private void handleLaunchIntent(Intent intent) {
        if (intent == null) return;
        String command = intent.getStringExtra(CommandNotifier.EXTRA_COMMAND);
        boolean voice = intent.getBooleanExtra(CommandNotifier.EXTRA_MIC, false);
        boolean focus = intent.getBooleanExtra("evoxa_focus_input", false);
        String openTab = intent.getStringExtra("open_tab");
        if (openTab != null && !openTab.isEmpty()) {
            intent.removeExtra("open_tab");
            final String tabArg = openTab;
            main.postDelayed(() -> {
                if (web != null) {
                    web.evaluateJavascript("window.EvoxaOpenTab&&window.EvoxaOpenTab(" + JSONObject.quote(tabArg) + ")", null);
                }
            }, pageReady ? 80 : 650);
        }
        try {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            if (results != null) {
                CharSequence typed = results.getCharSequence(CommandNotifier.REPLY_KEY);
                if (typed != null && typed.toString().trim().length() > 0) {
                    command = typed.toString();
                }
            }
        } catch (Exception ignored) { }
        if (command != null && command.trim().length() > 0) pendingCommand = command.trim();
        if (voice) pendingVoiceCommand = true;
        if (focus) pendingFocusInput = true;
        try {
            android.content.SharedPreferences floatingPrefs =
                    getSharedPreferences(VoiceFloatingControls.PREFS, MODE_PRIVATE);
            String queued = floatingPrefs.getString(VoiceFloatingControls.KEY_PENDING_TEXT, "");
            if (pendingCommand == null && queued != null && !queued.trim().isEmpty()) {
                pendingCommand = queued.trim();
                floatingPrefs.edit().remove(VoiceFloatingControls.KEY_PENDING_TEXT).apply();
            }
        } catch (Exception ignored) { }

        // Consume once so a configuration change cannot replay the command.
        intent.removeExtra(CommandNotifier.EXTRA_COMMAND);
        intent.removeExtra(CommandNotifier.EXTRA_MIC);
        intent.removeExtra("evoxa_focus_input");
        try { intent.setClipData(null); } catch (Exception ignored) { }
        // Re-post so the inline reply field resets after a command was taken.
        if (pendingCommand != null || pendingVoiceCommand || pendingFocusInput) {
            CommandNotifier.ensureIfEnabled(this);
        }

        if ((pendingCommand != null || pendingVoiceCommand || pendingFocusInput) && pageReady) {
            main.postDelayed(new Runnable() {
                @Override public void run() { deliverPendingLaunch(); }
            }, 300);
        }
    }

    private void deliverPendingLaunch() {
        if (!pageReady || web == null) return;
        if (pendingCommand != null) {
            final String cmd = pendingCommand;
            pendingCommand = null;
            final String js = "window.EvoxaExternalCommand&&window.EvoxaExternalCommand("
                    + JSONObject.quote(cmd) + ")";
            web.post(new Runnable() {
                @Override public void run() { web.evaluateJavascript(js, null); }
            });
        }
        if (pendingVoiceCommand) {
            pendingVoiceCommand = false;
            main.postDelayed(new Runnable() {
                @Override public void run() { startListening(); }
            }, 500);
        }
        if (pendingFocusInput) {
            pendingFocusInput = false;
            web.post(new Runnable() {
                @Override public void run() {
                    web.evaluateJavascript(
                            "window.EvoxaFocusInput&&window.EvoxaFocusInput()", null);
                }
            });
        }
    }

    /** Delivers text typed in the floating pill into the live WebView chat without opening the app. */
    public static boolean deliverExternalCommandFromFloating(String text) {
        MainActivity a = sInstance;
        if (a == null || a.web == null || !a.pageReady || text == null || text.trim().isEmpty()) return false;
        final String cmd = text.trim();
        a.web.post(() -> {
            try {
                a.web.evaluateJavascript(
                        "window.EvoxaExternalCommand&&window.EvoxaExternalCommand(" + JSONObject.quote(cmd) + ")", null);
            } catch (Throwable ignored) { }
        });
        return true;
    }

    /**
     * Keeps an active voice session alive when the app leaves the foreground:
     * starts the microphone foreground service (which shows the floating
     * Interrupt/Mute/End controls) instead of tearing the session down.
     * Returns false when there is no preservable session.
     */
    private void startBackgroundVoiceService() {
        try {
            Intent bg = new Intent(this, EvoxaService.class);
            bg.setAction(EvoxaService.ACTION_BG_VOICE_START);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(bg);
            else startService(bg);
        } catch (Throwable t) {
            Log.w("Evoxa", "startBackgroundVoiceService failed", t);
        }
    }

    private boolean preserveVoiceSessionForBackground() {
        try {
            EvoxaVoiceSessionManager vs = EvoxaCore.get(this).voiceSession();
            long sid = vs.getActiveSessionId();
            VoiceSessionState st = vs.getState();
            boolean active = sid > 0L && st != null && st != VoiceSessionState.IDLE
                    && st != VoiceSessionState.CLOSED
                    && st != VoiceSessionState.CONNECTION_FAILED
                    && st != VoiceSessionState.MICROPHONE_FAILED;
            if (!active || !hasMic()) return false;
            startBackgroundVoiceService();
            // Show directly from the still-foreground activity as well: this is
            // the reliable trigger (service delivery is a backstop), and the
            // pill is guarded to a single instance.
            try { VoiceFloatingControls.show(this); } catch (Throwable ignored) { }
            return true;
        } catch (Throwable t) {
            Log.w("Evoxa", "preserveVoiceSessionForBackground failed", t);
            return false;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        EvoxaService.setMainVisible(true);
        try {
            if (VoiceFloatingControls.isPermanentEnabled(this)) VoiceFloatingControls.show(this);
        } catch (Throwable ignored) { }
        try {
            if (EvoxaCore.get(this).isWakeEnabled()) {
                // Only disarm a background wake service that is actually running. Sending a
                // stop startService() to a non-running service right before startWakeService()
                // races with startForegroundService() and can make the service stop itself
                // before startForeground(), which Android kills as a foreground-service timeout.
                if (EvoxaService.isBackgroundWakeArmed()) {
                    Intent disarm = new Intent(this, EvoxaService.class);
                    disarm.setAction(EvoxaService.ACTION_BG_WAKE_STOP);
                    startService(disarm);
                }
                wakeWant = true;
            }
        } catch (Exception ignored) { }
        if (wakeWant && !speaking) {
            // A preserved background session owns the mic: wake restart would
            // preempt and kill it. The session itself resumes wake on end.
            boolean sessionActive = false;
            try { sessionActive = EvoxaCore.get(this).voiceSession().getActiveSessionId() > 0L; }
            catch (Exception ignored) { }
            if (!sessionActive) startWake();
        }
        EvoxaVoiceSessionManager vs = EvoxaCore.get(this).voiceSession();
        vs.addEventSink(mainVoiceSink);
        vs.emitStatusToSinks();
        emit("assistantStatus", EvoxaCore.get(this).assistantStatusJson().toString());
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_MIC || requestCode == REQ_PERMS) {
            if (hasMic()) {
                if (pendingWakeStart) {
                    pendingWakeStart = false;
                    pendingMicStart = false;
                    startWake();
                } else if (pendingMicStart) {
                    pendingMicStart = false;
                    startListening();
                } else {
                    EvoxaVoiceSessionManager vs = EvoxaCore.get(MainActivity.this).voiceSession();
                    if (vs.isAwaitingMicPermission() || vs.getState() == VoiceSessionState.MICROPHONE_FAILED) {
                        vs.startSession(currentUiSource, pendingLiveContinuous || continuousListen);
                    }
                }
            } else if (requestCode == REQ_MIC) {
                pendingMicStart = false;
                pendingWakeStart = false;
                EvoxaVoiceSessionManager vs = EvoxaCore.get(MainActivity.this).voiceSession();
                if (vs.getActiveSessionId() > 0L || vs.isAwaitingMicPermission()
                        || vs.getState() == VoiceSessionState.MICROPHONE_FAILED) {
                    vs.onMicPermissionDenied("Microphone permission was denied.");
                }
                emit("stt", "{\"state\":\"denied\"}");
            }
        }
        if (requestCode == REQ_CONTACTS) {
            boolean granted = checkSelfPermission(Manifest.permission.READ_CONTACTS)
                    == PackageManager.PERMISSION_GRANTED;
            emit("contacts", "{\"granted\":" + granted + "}");
        }
        if (requestCode == REQ_LOCATION) {
            boolean granted = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED;
            emit("location", "{\"granted\":" + granted + "}");
        }
        if (requestCode == REQ_MEDIA_FILES) {
            boolean granted = ai.evoxa.app.capabilities.CapabilityPermissionsChecker
                    .hasMediaFilesAccess(MainActivity.this);
            emit("capabilityPerms", "{\"mediaFiles\":" + granted + "}");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
                    ClipData cd = data.getClipData();
                    int n = cd.getItemCount();
                    result = new Uri[n];
                    for (int i = 0; i < n; i++) result[i] = cd.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{ data.getData() };
                }
            }
            if (filePathCallback != null) {
                try { filePathCallback.onReceiveValue(result); } catch (Exception ignored) { }
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == REQ_VOICE_INPUT) {
            systemDialogOpen = false;
            manualWant = false;
            if (resultCode == RESULT_OK && data != null) {
                ArrayList<String> list = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                String text = (list != null && !list.isEmpty()) ? list.get(0) : null;
                if (text != null && !text.trim().isEmpty()) {
                    logStt("system result " + text.length() + " chars");
                    emit("stt", "{\"state\":\"done\",\"wake\":false}");
                    emit("speech", "{\"text\":" + q(text) + ",\"final\":true}");
                    return;
                }
            }
            logStt("system cancelled");
            emit("stt", "{\"state\":\"idle\"}");
            return;
        }
        if (requestCode == REQ_ROLE_ASSISTANT) {
            emit("assistantStatus", EvoxaCore.get(this).assistantStatusJson().toString());
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onPause() {
        resumed = false;
        EvoxaService.setMainVisible(false);
        boolean keepBgWake = EvoxaCore.get(this).isWakeEnabled();
        // An active voice session keeps working in the background under the
        // microphone foreground service (floating Interrupt/Mute/End shown by
        // the service); only the UI sink detaches. onResume reattaches it.
        boolean preserved = preserveVoiceSessionForBackground();
        EvoxaCore.get(this).voiceSession().removeEventSink(mainVoiceSink);
        if (!preserved) {
            EvoxaCore.get(this).voiceSession().endSession("activity_backgrounded");
        }
        if (preserved) {
            // Mic is owned by the preserved session: no wake recognizer, no legacy stop.
            wakeWant = false;
            wakeMode = false;
        } else if (keepBgWake && hasMic()) {
            // Transfer wake-word ownership to EvoxaService so "Hey EVOXA" works reliably in background
            // and opens the translucent Assistant Overlay rather than bringing MainActivity to front.
            wakeWant = false;
            wakeMode = false;
            stopSpeechRecognition();
            try {
                Intent bg = new Intent(this, EvoxaService.class);
                bg.setAction(EvoxaService.ACTION_BG_WAKE_START);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(bg);
                else startService(bg);
            } catch (Exception ignored) { }
        } else if (!wakeWant && !continuousListen && !pendingMicStart && !pendingWakeStart && !systemDialogOpen) {
            stopSpeechRecognition();
        }
        super.onPause();
    }

    private void configureEdgeToEdge() {
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            getWindow().setStatusBarContrastEnforced(false);
            getWindow().setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
            getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
    }

    private void applySystemBarAppearance(boolean light) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController ctrl = getWindow().getInsetsController();
            if (ctrl != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                ctrl.setSystemBarsAppearance(light ? mask : 0, mask);
            }
        } else {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (light) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
    }

    private void installKeyboardInsetObserver() {
        if (web == null) return;
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            updateInsetsFromWindowInsets(insets);
            if (Build.VERSION.SDK_INT >= 30) {
                return WindowInsets.CONSUMED;
            }
            return insets.consumeSystemWindowInsets();
        });
        if (Build.VERSION.SDK_INT >= 30) {
            web.setWindowInsetsAnimationCallback(new WindowInsetsAnimation.Callback(
                    WindowInsetsAnimation.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                @Override
                public WindowInsets onProgress(WindowInsets insets, List<WindowInsetsAnimation> runningAnimations) {
                    updateInsetsFromWindowInsets(insets);
                    return insets;
                }

                @Override
                public void onEnd(WindowInsetsAnimation animation) {
                    WindowInsets root = web.getRootWindowInsets();
                    if (root != null) updateInsetsFromWindowInsets(root);
                }
            });
        }
        imeLayoutListener = () -> {
            if (web == null) return;
            WindowInsets root = web.getRootWindowInsets();
            if (root != null) {
                updateInsetsFromWindowInsets(root);
            } else {
                updateKeyboardInsetFallback();
            }
        };
        web.getViewTreeObserver().addOnGlobalLayoutListener(imeLayoutListener);
    }

    private void updateInsetsFromWindowInsets(WindowInsets insets) {
        if (insets == null || web == null) return;
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;
        int topPx = 0;
        int navBotPx = 0;
        int rawKbPx = 0;
        if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets sysTop = insets.getInsets(
                    WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets sysNav = insets.getInsets(WindowInsets.Type.navigationBars());
            android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
            topPx = Math.max(0, sysTop.top);
            navBotPx = Math.max(0, sysNav.bottom);
            boolean imeVisible = insets.isVisible(WindowInsets.Type.ime())
                    || ime.bottom > navBotPx + Math.round(48f * density);
            rawKbPx = imeVisible ? Math.max(0, ime.bottom) : 0;
        } else {
            topPx = Math.max(0, insets.getSystemWindowInsetTop());
            navBotPx = Math.max(0, insets.getStableInsetBottom());
            int curBot = Math.max(0, insets.getSystemWindowInsetBottom());
            if (curBot > navBotPx + Math.round(72f * density)) {
                rawKbPx = curBot;
            }
        }
        publishSystemAndImeInsets(topPx, navBotPx, rawKbPx, density);
    }

    private void updateKeyboardInsetFallback() {
        if (web == null || web.getHeight() <= 0) return;
        Rect r = new Rect();
        web.getWindowVisibleDisplayFrame(r);
        int[] loc = new int[2];
        web.getLocationOnScreen(loc);
        int webBottom = loc[1] + web.getHeight();
        int rawKbPx = Math.max(0, webBottom - r.bottom);
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;
        int filtered = (rawKbPx >= Math.round(72f * density)) ? rawKbPx : 0;
        publishSystemAndImeInsets(Math.max(0, r.top), Math.max(0, lastBotInsetCss), filtered, density);
    }

    private void publishSystemAndImeInsets(int topPx, int navBotPx, int rawKbPx, float density) {
        int topCss = Math.max(0, Math.round(topPx / density));
        int botCss = Math.max(0, Math.round(navBotPx / density));
        int cssKb = (rawKbPx >= Math.round(48f * density)) ? Math.round(rawKbPx / density) : 0;
        if (topCss != lastTopInsetCss || botCss != lastBotInsetCss) {
            lastTopInsetCss = topCss;
            lastBotInsetCss = botCss;
            emit("insets", "{\"top\":" + topCss + ",\"bottom\":" + botCss + "}");
        }
        if (cssKb != lastKbPx) {
            lastKbPx = cssKb;
            emit("ime", "{\"height\":" + cssKb + ",\"visible\":" + (cssKb > 0) + "}");
        }
    }

    /**
     * Phone calls, headphone removal and screen lock must never leave a Live session or
     * TTS talking to an empty room. We tear the audio path down, report the reason to the
     * shared Chat UI, and leave wake-word ownership in a safe state.
     */
    private void registerVoiceLifecycleReceiver() {
        try {
            lifecycleRx = new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent intent) {
                    if (intent == null || intent.getAction() == null) return;
                    String action = intent.getAction();
                    if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                        handleVoiceLifecycleInterruption("screen_locked", "Screen turned off.");
                    } else if (AudioManager.ACTION_AUDIO_BECOMING_NOISY.equals(action)) {
                        handleVoiceLifecycleInterruption("audio_route_changed", "Headphones or audio output disconnected.");
                    } else if (Intent.ACTION_HEADSET_PLUG.equals(action)) {
                        if (intent.getIntExtra("state", 0) == 0) {
                            handleVoiceLifecycleInterruption("headset_disconnected", "Headset unplugged.");
                        }
                    } else if (TelephonyManager.ACTION_PHONE_STATE_CHANGED.equals(action)) {
                        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return;
                        String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
                        boolean active = TelephonyManager.EXTRA_STATE_RINGING.equals(state)
                                || TelephonyManager.EXTRA_STATE_OFFHOOK.equals(state);
                        if (active && !callInProgress) {
                            callInProgress = true;
                            handleVoiceLifecycleInterruption("phone_call", "Phone call in progress.");
                            pauseWakeForCall();
                        } else if (!active && callInProgress) {
                            callInProgress = false;
                            resumeWakeAfterCall();
                        }
                    }
                }
            };
            IntentFilter f = new IntentFilter();
            f.addAction(Intent.ACTION_SCREEN_OFF);
            f.addAction(AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            f.addAction(Intent.ACTION_HEADSET_PLUG);
            f.addAction(TelephonyManager.ACTION_PHONE_STATE_CHANGED);
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(lifecycleRx, f, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(lifecycleRx, f);
            }
        } catch (Throwable t) {
            lifecycleRx = null;
            Log.w("Evoxa", "voice lifecycle receiver unavailable", t);
        }
    }

    private void handleVoiceLifecycleInterruption(String reason, String detail) {
        try {
            EvoxaVoiceSessionManager vs = EvoxaCore.get(this).voiceSession();
            boolean hadVoice = vs.getActiveSessionId() > 0L || vs.getState() != VoiceSessionState.IDLE;
            if (hadVoice) vs.endSession(reason);
            boolean wasWake = wakeMode || wakeWant;
            boolean wasManual = manualWant;
            if (wasWake || wasManual) {
                wakeWant = false;
                wakeMode = false;
                manualWant = false;
                clearRestarts();
                EvoxaCore.get(this).hearing().stopSession(false);
            }
            stopBargeMonitor();
            speakSeq++;
            boolean wasSpeaking = speaking;
            speaking = false;
            lastUtteranceId = "";
            EvoxaCore.get(this).audio().stopAndCancelAll(reason);
            if (tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
            if (voice != null) { try { voice.stop(); } catch (Exception ignored) { } }
            if (wasSpeaking) emit("tts", "{\"state\":\"stopped\"}");
            if (hadVoice || wasSpeaking || wasWake || wasManual) {
                JSONObject o = new JSONObject();
                o.put("interrupted", true);
                o.put("reason", reason);
                o.put("detail", detail == null ? "" : detail);
                emit("voiceLifecycle", o.toString());
            }
        } catch (Throwable t) {
            Log.w("Evoxa", "voice lifecycle interruption handling failed", t);
        }
    }

    private void pauseWakeForCall() {
        try {
            if (!resumed) {
                Intent bg = new Intent(this, EvoxaService.class);
                bg.setAction(EvoxaService.ACTION_BG_WAKE_STOP);
                startService(bg);
            }
            EvoxaCore.get(this).hearing().stopSession(false);
        } catch (Throwable ignored) { }
    }

    private void resumeWakeAfterCall() {
        try {
            if (!EvoxaCore.get(this).isWakeEnabled() || !hasMic()) return;
            if (resumed) {
                startWake();
            } else {
                Intent bg = new Intent(this, EvoxaService.class);
                bg.setAction(EvoxaService.ACTION_BG_WAKE_START);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(bg);
                else startService(bg);
            }
        } catch (Throwable ignored) { }
    }

    @Override
    protected void onDestroy() {
        if (sInstance == this) sInstance = null;
        if (web != null && imeLayoutListener != null) {
            try { web.getViewTreeObserver().removeOnGlobalLayoutListener(imeLayoutListener); } catch (Exception ignored) { }
            imeLayoutListener = null;
        }
        if (filePathCallback != null) {
            try { filePathCallback.onReceiveValue(null); } catch (Exception ignored) { }
            filePathCallback = null;
        }
        if (diagRx != null) {
            try {
                unregisterReceiver(diagRx);
            } catch (Exception ignored) {
            }
            diagRx = null;
        }
        try { unregisterReceiver(stopRx); } catch (Exception ignored) { }
        try { unregisterReceiver(waRx); } catch (Exception ignored) { }
        if (lifecycleRx != null) {
            try { unregisterReceiver(lifecycleRx); } catch (Exception ignored) { }
            lifecycleRx = null;
        }
        stopBargeMonitor();
        EvoxaService.setMainVisible(false);
        if (llm != null) {
            try {
                // Keep shared EvoxaCore engine alive for background Assistant sessions; only cancel active gen
                llm.cancel();
            } catch (Exception ignored) { }
        }
        llmWork.shutdownNow();
        boolean preserved = preserveVoiceSessionForBackground();
        EvoxaCore.get(this).voiceSession().removeEventSink(mainVoiceSink);
        if (!preserved) {
            stopSpeechRecognition();
            EvoxaCore.get(this).voiceSession().endSession("activity_destroyed");
            if (EvoxaCore.get(this).isWakeEnabled() && hasMic()) {
                try {
                    Intent bg = new Intent(this, EvoxaService.class);
                    bg.setAction(EvoxaService.ACTION_BG_WAKE_START);
                    if (Build.VERSION.SDK_INT >= 26) startForegroundService(bg);
                    else startService(bg);
                } catch (Exception ignored) { }
            } else {
                stopWakeService();
            }
        }
        if (speakStartTimeout != null) {
            main.removeCallbacks(speakStartTimeout);
            speakStartTimeout = null;
        }
        if (voice != null) {
            voice.shutdown();
            voice = null;
        }
        if (tts != null) {
            tts.stop();
            tts.shutdown();
        }
        for (HttpURLConnection c : httpConns.values()) {
            try { c.disconnect(); } catch (Exception ignored) { }
        }
        httpConns.clear();
        if (browserEngine != null) {
            browserEngine.destroy();
            browserEngine = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.EvoxaUI?EvoxaUI.back():false", value -> {
            if (!"true".equals(value)) {
                finish();
            }
        });
    }

    // ---------------------------------------------------------------- events

    private void emit(String type, String json) {
        final String js = "window.EvoxaNativeEvent&&window.EvoxaNativeEvent("
                + JSONObject.quote(type) + "," + JSONObject.quote(json) + ");";
        web.post(() -> web.evaluateJavascript(js, null));
    }

    private static String q(String s) {
        return JSONObject.quote(s == null ? "" : s);
    }

    // ---------------------------------------------------------------- TTS

    private void initTts() {
        tts = new TextToSpeech(this, status -> {
            if (status == TextToSpeech.SUCCESS) {
                ttsReady = true;
                voice = new TtsLipSync(MainActivity.this, avatar);
                try {
                    int r = tts.setLanguage(Locale.UK);
                    if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(Locale.US);
                    }
                    tts.setSpeechRate(ttsRate);
                    tts.setPitch(ttsPitch);
                } catch (Exception ignored) { }
                if (voice != null) voice.configure(ttsRate, ttsPitch, ttsVoice);
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {
                        if (!id.equals(lastUtteranceId)) return;
                        EvoxaCore.get(MainActivity.this).hearing().notifyTtsState(true);
                        if (voice != null) voice.speechStarted(id);
                        startBargeMonitor();
                        emit("tts", "{\"state\":\"start\"}");
                    }
                    @Override public void onDone(String id) {
                        if (!id.equals(lastUtteranceId)) return;
                        EvoxaCore.get(MainActivity.this).hearing().notifyTtsState(false);
                        if (voice != null) voice.speechEnded();
                        stopBargeMonitor();
                        speaking = false;
                        emit("tts", "{\"state\":\"done\"}");
                    }
                    @Override public void onError(String id) {
                        if (!id.equals(lastUtteranceId)) return;
                        EvoxaCore.get(MainActivity.this).hearing().notifyTtsState(false);
                        if (voice != null) voice.speechEnded();
                        stopBargeMonitor();
                        speaking = false;
                        emit("tts", "{\"state\":\"error\"}");
                    }
                    @Override public void onStop(String id, boolean interrupted) {
                        if (!id.equals(lastUtteranceId)) return;
                        EvoxaCore.get(MainActivity.this).hearing().notifyTtsState(false);
                        if (voice != null) voice.speechEnded();
                        stopBargeMonitor();
                        speaking = false;
                        emit("tts", "{\"state\":\"stopped\"}");
                    }
                });
            } else {
                emit("tts", "{\"state\":\"unavailable\"}");
            }
        });
    }

    /**
     * Listens through the echo-cancelled voice-communication input while TTS is
     * speaking. A sustained loud signal that is clearly above the residual echo
     * floor means the user started talking over the answer: stop TTS and take
     * the turn. Everything is best-effort; if AudioRecord is unavailable the
     * feature silently disables itself.
     */
    private volatile String currentUiSource = "chat_composer";
    private volatile boolean pendingLiveContinuous = false;

    private final EvoxaVoiceSessionManager.EventSink mainVoiceSink = (eventName, payload) -> {
        if (payload != null) emit(eventName, payload.toString());
    };

    private final EvoxaHearingEngine.Sink mainHearingSink = new EvoxaHearingEngine.Sink() {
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
            } catch (Exception ignored) { }

            if (st == EvoxaHearingEngine.State.REQUESTING_PERMISSION) {
                pendingMicStart = true;
                requestMicPermission();
            } else if (st == EvoxaHearingEngine.State.CHECKING_LANGUAGE) {
                emit("stt", "{\"state\":\"checking_language\",\"wake\":" + wakeMode + "}");
            } else if (st == EvoxaHearingEngine.State.RECOVERING) {
                emit("stt", "{\"state\":\"recovering\",\"wake\":" + wakeMode + "}");
            } else if (st == EvoxaHearingEngine.State.LISTENING) {
                emit("stt", "{\"state\":\"listening\",\"wake\":" + wakeMode + "}");
            } else if (st == EvoxaHearingEngine.State.MIC_READY) {
                emit("stt", "{\"state\":\"ready\",\"wake\":" + wakeMode + "}");
            } else if (st == EvoxaHearingEngine.State.SPEECH_DETECTED) {
                emit("stt", "{\"state\":\"speech\",\"wake\":" + wakeMode + "}");
            } else if (st == EvoxaHearingEngine.State.TRANSCRIBING || st == EvoxaHearingEngine.State.PROCESSING) {
                if (!wakeMode) emit("stt", "{\"state\":\"processing\",\"wake\":false}");
            } else if (st == EvoxaHearingEngine.State.MIC_UNAVAILABLE) {
                manualWant = false;
                emit("stt", "{\"state\":\"muted\",\"wake\":false}");
            } else if (st == EvoxaHearingEngine.State.IDLE || st == EvoxaHearingEngine.State.INTERRUPTED || st == EvoxaHearingEngine.State.COMPLETED) {
                if ("diagnostic_test".equals(ui)) {
                    emit("hearingDiagDone", EvoxaCore.get(MainActivity.this).hearing().getDiagnosticsJson().toString());
                } else {
                    emit("stt", "{\"state\":\"idle\",\"sessionId\":" + sid + ",\"completed\":" + (st == EvoxaHearingEngine.State.COMPLETED) + "}");
                }
            } else if (st == EvoxaHearingEngine.State.BARGE_IN_PENDING) {
                emit("stt", "{\"state\":\"bargein\",\"confirmed\":false,\"pending\":true,\"sessionId\":" + sid + "}");
            } else if (st == EvoxaHearingEngine.State.BARGE_IN_REJECTED) {
                emit("stt", "{\"state\":\"bargein_rejected\",\"confirmed\":false,\"sessionId\":" + sid + "}");
            }
        }
        @Override public void onPartial(String text, long sid, String dl) {
            if (wakeMode) return;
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
            manualWant = false;
            try {
                emit("stt", "{\"state\":\"done\",\"wake\":false}");
                payload.put("final", true);
                emit("speech", payload.toString());
            } catch (Exception ignored) { }
        }
        @Override public void onAudioLevel(float levelNorm, double dbFs, String vadState) {
            emit("level", "{\"v\":" + String.format(Locale.US, "%.3f", levelNorm)
                    + ",\"dbFs\":" + Math.round(dbFs) + ",\"vad\":" + q(vadState) + "}");
        }
        @Override public void onQualityWarning(String code, String message) {
            logStt("quality: " + code + " - " + message);
            emit("hearingQuality", "{\"code\":" + q(code) + ",\"message\":" + q(message) + "}");
        }
        @Override public void onError(int error, String reason, String ui, long sid) {
            recognizing = false;
            manualWant = false;
            logStt("error " + error + ": " + reason);
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                emit("stt", "{\"state\":\"denied\"}");
            } else if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                emit("stt", "{\"state\":\"empty\",\"wake\":false,\"reason\":" + q(reason) + "}");
            } else {
                emit("stt", "{\"state\":\"error\",\"code\":" + error + ",\"reason\":" + q(reason) + ",\"wake\":" + wakeMode + "}");
            }
        }
        @Override public void onWakeHeard(String fullText, String command) {
            handleWakeTranscript(fullText);
        }
        @Override public void onBargeIn(String ui) {
            triggerBargeIn();
        }
    };

    private synchronized void startBargeMonitor() {
        if (!bargeInEnabled || systemStt || !hasMic() || !continuousListen) return;
        if (!speaking && !busy) return;
        bargeMonitorRunning = true;
        EvoxaCore.get(this).hearing().startBargeMonitor(currentUiSource);
    }

    private synchronized void stopBargeMonitor() {
        bargeMonitorRunning = false;
        EvoxaCore.get(this).hearing().stopBargeMonitor();
    }

    private void triggerBargeIn() {
        runMain(() -> {
            if (!speaking && !busy) return;
            boolean wasSpeaking = speaking;
            bargeMonitorRunning = false;
            speakSeq++;
            speaking = false;
            lastUtteranceId = "";
            if (wasSpeaking && tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
            EvoxaCore.get(this).audio().stopAndCancelAll("barge_in");
            if (voice != null) voice.stop();
            continuousListen = true;
            if (wasSpeaking) emit("tts", "{\"state\":\"stopped\",\"barge\":true}");
            emit("stt", "{\"state\":\"bargein\",\"wake\":false,\"confirmed\":true}");
            startListening();
        });
    }

    private void doSpeak(final String text) {
        if (text == null || text.trim().isEmpty()) return;
        cancelListeningForSpeech();
        final long seq = ++speakSeq;
        speaking = true;
        runOnUiThread(() -> {
            if (seq != speakSeq || !speaking) return;
            if (!ttsReady) {
                speaking = false;
                emit("tts", "{\"state\":\"unavailable\"}");
                return;
            }
            tts.stop();
            EvoxaCore.get(this).audio().stopAndCancelAll("main_tts_preempt");
            if (voice != null) voice.stop();
            EmotionTagParser.Parsed parsed = EmotionTagParser.parse(text);
            String clean = cleanForSpeech(parsed.text);
            if (clean.length() > 3800) clean = clean.substring(0, 3800) + ". Message truncated.";
            if (avatar != null) {
                if (!parsed.emotion.isEmpty()) {
                    avatar.setEmotion(parsed.emotion);
                }
                if (!parsed.actions.isEmpty()) {
                    for (EmotionTagParser.Action a : parsed.actions) {
                        avatar.doAction(a.name);
                    }
                }
                avatar.setState("speaking");
            }
            if (!ttsVoice.isEmpty()) {
                try {
                    for (Voice v : tts.getVoices()) {
                        if (v.getName().equals(ttsVoice)) { tts.setVoice(v); break; }
                    }
                } catch (Exception ignored) { }
            }
            final String speech = clean;
            Bundle params = new Bundle();
            final String utteranceId = "evoxa-" + seq + "-" + SystemClock.elapsedRealtime();
            lastUtteranceId = utteranceId;
            final boolean[] started = { false };
            final Runnable startNow = new Runnable() {
                @Override public void run() {
                    if (started[0] || seq != speakSeq) return;
                    started[0] = true;
                    if (speakStartTimeout != null) {
                        main.removeCallbacks(speakStartTimeout);
                        speakStartTimeout = null;
                    }
                    speaking = true;
                    tts.speak(speech, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
                    emit("tts", "{\"state\":\"queued\",\"chars\":" + speech.length() + "}");
                }
            };
            boolean preparing = voice != null && voice.prepare(speech, params, utteranceId,
                new TtsLipSync.Ready() {
                    @Override public void onReady(boolean framesReady) { startNow.run(); }
                });
            if (preparing) {
                emit("tts", "{\"state\":\"preparing\",\"chars\":" + clean.length() + "}");
                if (speakStartTimeout != null) main.removeCallbacks(speakStartTimeout);
                speakStartTimeout = startNow;
                // Never let a slow analyser delay the actual voice for long.
                main.postDelayed(speakStartTimeout, 900);
            } else {
                startNow.run();
            }
        });
    }

    private static String cleanForSpeech(String input) {
        String s = input;
        s = s.replaceAll("```[\\s\\S]*?```", " Code block omitted. ");
        s = s.replaceAll("`([^`]*)`", "$1");
        s = s.replaceAll("!\\[[^\\]]*\\]\\([^)]*\\)", " ");
        s = s.replaceAll("\\[([^\\]]*)\\]\\([^)]*\\)", "$1");
        s = s.replaceAll("#{1,6}\\s*", "");
        s = s.replaceAll("[*_>#|]", " ");
        s = s.replaceAll("(?m)^\\s*[-+]\\s+", " ");
        s = s.replaceAll("\\s+", " ");
        return s.trim();
    }

    // ---------------------------------------------------------------- STT

    private boolean hasMic() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean onMainThread() {
        return Looper.myLooper() == Looper.getMainLooper();
    }

    /** SpeechRecognizer must be created and driven from the main thread. */
    private void runMain(Runnable r) {
        if (onMainThread()) r.run();
        else main.post(r);
    }

    /** Some ROMs expose Android System Intelligence (AIS) as the default
     *  recognition service and it frequently answers ERROR_NO_MATCH. Prefer the
     *  Google app engine when installed, then other engines, and only fall back
     *  to AIS when it is the only recognizer on the phone. */
    private ComponentName preferredEngine() {
        ComponentName best = null;
        int bestScore = -1;
        StringBuilder seen = new StringBuilder();
        try {
            List<ResolveInfo> services = getPackageManager().queryIntentServices(
                    new Intent(RecognitionService.SERVICE_INTERFACE), 0);
            for (ResolveInfo ri : services) {
                if (ri.serviceInfo == null || ri.serviceInfo.packageName == null) continue;
                String pkg = ri.serviceInfo.packageName;
                String name = ri.serviceInfo.name;
                if (name == null) continue;
                int score;
                if (pkg.equals("com.google.android.googlequicksearchbox")) score = 100;
                else if (pkg.equals("com.google.android.tts")) score = 80;
                else if (pkg.contains("google") && !pkg.equals("com.google.android.as")) score = 60;
                else if (!pkg.contains("google")) score = 40;
                else score = 10; // com.google.android.as (AIS)
                if (seen.length() > 0) seen.append(", ");
                seen.append(pkg).append('/').append(name).append('=').append(score);
                if (score > bestScore) {
                    bestScore = score;
                    best = new ComponentName(pkg, name);
                }
            }
        } catch (Exception e) {
            logStt("recognizer query failed: " + e.getMessage());
        }
        logStt("recognizers " + (seen.length() == 0 ? "none" : seen));
        return best;
    }

    private void logStt(String msg) {
        Log.d("EvoxaStt", msg);
        String line = new java.text.SimpleDateFormat("HH:mm:ss", Locale.US)
                .format(new java.util.Date()) + "  " + msg;
        synchronized (sttLog) {
            sttLog.addLast(line);
            while (sttLog.size() > 40) sttLog.removeFirst();
        }
    }

    private void loadVoicePrefs() {
        try {
            systemStt = getSharedPreferences(VOICE_PREFS, MODE_PRIVATE)
                    .getBoolean(K_SYSTEM_STT, false);
        } catch (Exception ignored) { }
    }

    private void setSystemSttPref(boolean on) {
        systemStt = on;
        try {
            getSharedPreferences(VOICE_PREFS, MODE_PRIVATE).edit()
                    .putBoolean(K_SYSTEM_STT, on).apply();
        } catch (Exception ignored) { }
    }

    private String languageTag() {
        String lang = Locale.getDefault().toLanguageTag();
        if (lang == null || lang.isEmpty() || "und".equals(lang)) return "en-US";
        return lang;
    }

    private void initRecognizer() {
        if (recognizer != null) return;
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            emit("stt", "{\"state\":\"unavailable\",\"reason\":\"no-recognition-service\"}");
            return;
        }
        ComponentName engine = preferredEngine();
        try {
            recognizer = engine != null
                    ? SpeechRecognizer.createSpeechRecognizer(this, engine)
                    : SpeechRecognizer.createSpeechRecognizer(this);
            engineName = engine == null ? "default" : engine.flattenToShortString();
            logStt("engine " + engineName);
        } catch (Exception e) {
            // A pinned engine can be present but unusable. Fall back to the
            // platform default before giving up.
            try {
                recognizer = SpeechRecognizer.createSpeechRecognizer(this);
                engineName = "default";
                logStt("engine fallback default");
            } catch (Exception e2) {
                recognizer = null;
                emit("stt", "{\"state\":\"unavailable\",\"reason\":" + q(String.valueOf(e.getMessage())) + "}");
                return;
            }
        }
        recognizer.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle params) {
                startTries = 0;
                logStt("ready " + (wakeMode ? "wake" : "manual"));
                emit("stt", "{\"state\":\"ready\",\"wake\":" + wakeMode + "}");
            }
            @Override public void onBeginningOfSpeech() {
                listenRetries = 0;
                heardAudio = true;
                logStt("speech start");
                emit("stt", "{\"state\":\"speech\",\"wake\":" + wakeMode + "}");
            }
            @Override public void onRmsChanged(float rmsdB) {
                if (rmsdB > 1.5f) heardAudio = true;
                long now = SystemClock.elapsedRealtime();
                if (now - lastRms > 110) {
                    lastRms = now;
                    float level = Math.max(0f, Math.min(1f, (rmsdB + 2f) / 12f));
                    emit("level", "{\"v\":" + String.format(Locale.US, "%.3f", level) + "}");
                }
            }
            @Override public void onBufferReceived(byte[] buffer) { }
            @Override public void onEndOfSpeech() {
                if (!wakeMode && (!continuousListen || heardAudio)) {
                    emit("stt", "{\"state\":\"processing\",\"wake\":false}");
                }
            }
            @Override public void onError(int error) {
                recognizing = false;
                boolean wasManual = manualWant;
                boolean wasWake = wakeMode && wakeWant;
                if (!wasManual && !wasWake) return;
                long elapsed = SystemClock.elapsedRealtime() - sessionStartMs;
                logStt("error " + error + (wakeMode ? " wake" : " manual")
                        + " heard=" + heardAudio + " ms=" + elapsed);
                if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    wakeWant = false;
                    wakeMode = false;
                    manualWant = false;
                    emit("stt", "{\"state\":\"denied\"}");
                    return;
                }
                if (wakeMode && wakeWant && !speaking) {
                    boolean normalSilence = error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                    if (normalSilence) {
                        scheduleWakeRestart(280, false);
                    } else {
                        scheduleWakeRestart(0, true);
                    }
                    return;
                }
                if (manualWant && !speaking) {
                    boolean silenceEnd = error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                    if (continuousListen && silenceEnd && heardAudio) {
                        // The engine heard the room but produced no words. Keep
                        // the session open, but do not loop forever on a service
                        // that can never transcribe this phone.
                        continuousMisses++;
                        if (!systemStt && continuousMisses >= 10) {
                            continuousMisses = 0;
                            setSystemSttPref(true);
                            logStt("continuous miss limit -> system voice input");
                            emit("stt", "{\"state\":\"switching\",\"wake\":false}");
                            launchSystemVoiceInput();
                            return;
                        }
                        logStt("continuous restart #" + continuousMisses);
                        emit("stt", "{\"state\":\"listening\",\"wake\":false}");
                        scheduleListenStart(250);
                        return;
                    }
                    if (error == SpeechRecognizer.ERROR_NO_MATCH
                            || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                            || error == SpeechRecognizer.ERROR_AUDIO) {
                        manualNoMatch++;
                        boolean fastFail = elapsed < 900;
                        if (!systemStt && (fastFail || manualNoMatch >= 2)) {
                            // The embedded service is running but not turning
                            // speech into text. Hand the next request to the
                            // phone's own voice-input screen, which works even
                            // where SpeechRecognizer always says NO_MATCH.
                            setSystemSttPref(true);
                            manualNoMatch = 0;
                            logStt("switch to system voice input");
                            emit("stt", "{\"state\":\"switching\",\"wake\":false}");
                            launchSystemVoiceInput();
                            return;
                        }
                        if (!systemStt && manualNoMatch < 2) {
                            logStt("retry embedded");
                            emit("stt", "{\"state\":\"retry\",\"wake\":false}");
                            scheduleListenStart(380);
                            return;
                        }
                    }
                    if (systemStt) {
                        launchSystemVoiceInput();
                        return;
                    }
                    if (isTransient(error) && listenRetries < 2) {
                        listenRetries++;
                        long delay = error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY ? 750 : 380;
                        scheduleListenStart(delay);
                        return;
                    }
                }
                manualWant = false;
                emit("stt", "{\"state\":\"error\",\"code\":" + error + ",\"wake\":" + wakeMode + "}");
            }
            @Override public void onResults(Bundle results) {
                recognizing = false;
                if (!wakeMode && !manualWant) return;
                String text = firstResult(results);
                logStt("results " + (text == null ? 0 : text.length()) + " chars"
                        + (wakeMode ? " wake" : " manual"));
                if (text != null && !text.trim().isEmpty()) {
                    continuousMisses = 0;
                    if (wakeMode) {
                        if (matchesWake(text)) {
                            handleWakeTranscript(text);
                        } else if (wakeWant && !speaking) {
                            scheduleWakeRestart(300, false);
                        }
                        return;
                    }
                    manualWant = false;
                    emit("stt", "{\"state\":\"done\",\"wake\":false}");
                    emit("speech", "{\"text\":" + q(text) + ",\"final\":true}");
                    return;
                }
                if (wakeMode && wakeWant && !speaking) {
                    scheduleWakeRestart(350, false);
                } else if (!wakeMode) {
                    if (continuousListen) {
                        continuousMisses++;
                        if (!systemStt && continuousMisses >= 10) {
                            continuousMisses = 0;
                            setSystemSttPref(true);
                            logStt("continuous empty limit -> system voice input");
                            emit("stt", "{\"state\":\"switching\",\"wake\":false}");
                            launchSystemVoiceInput();
                            return;
                        }
                        logStt("continuous empty result #" + continuousMisses);
                        manualWant = true;
                        emit("stt", "{\"state\":\"listening\",\"wake\":false}");
                        scheduleListenStart(250);
                        return;
                    }
                    manualWant = false;
                    emit("stt", "{\"state\":\"empty\",\"wake\":false}");
                }
            }
            @Override public void onPartialResults(Bundle partialResults) {
                if (!wakeMode && !manualWant) return;
                String text = firstResult(partialResults);
                if (text == null || text.trim().isEmpty()) return;
                if (wakeMode) {
                    // Wait for the final result. Acting on a partial such as
                    // "Evoxa" would cut off "...play some music" mid-sentence.
                    return;
                }
                emit("speech", "{\"text\":" + q(text) + ",\"final\":false}");
            }
            @Override public void onEvent(int eventType, Bundle params) { }
        });
    }

    private static boolean isTransient(int error) {
        return error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                || error == SpeechRecognizer.ERROR_CLIENT
                || error == SpeechRecognizer.ERROR_NETWORK
                || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                || error == SpeechRecognizer.ERROR_AUDIO;
    }

    private static String firstResult(Bundle b) {
        if (b == null) return null;
        ArrayList<String> list = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (list != null && !list.isEmpty()) return list.get(0);
        return null;
    }

    private static boolean matchesWake(String text) {
        String t = " " + text.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ") + " ";
        return t.contains(" evoxa ") || t.contains(" evoksa ") || t.contains(" avoxa ")
                || t.contains(" avoksa ") || t.contains(" ivoxa ") || t.contains(" evoca ")
                || t.contains(" evoxer ") || t.contains(" evo x a ") || t.contains(" e voxa ")
                || t.contains(" hey evoxa ") || t.contains(" hi evoxa ") || t.contains(" ok evoxa ")
                || t.contains(" yo evoxa ") || t.contains(" evoke sa ") || t.contains(" e vox a ")
                || t.contains(" vox a ") || t.contains(" aivoxa ");
    }

    private static String stripWake(String text) {
        String lower = " " + text.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim() + " ";
        String[] keys = {"hey evoxa", "hi evoxa", "ok evoxa", "yo evoxa", "evoxa", "evoksa", "avoxa", "avoksa", "ivoxa", "evoca", "evoxer", "evoke sa", "e voxa", "vox a", "aivoxa"};
        for (String k : keys) {
            int i = lower.indexOf(" " + k + " ");
            if (i >= 0) {
                int orig = text.toLowerCase(Locale.ROOT).indexOf(k);
                if (orig < 0) orig = i;
                String after = text.substring(Math.min(text.length(), orig + k.length())).trim();
                after = after.replaceAll("^[,!.?\\-:]+\\s*", "");
                return after;
            }
        }
        String[] words = text.trim().split("\\s+", 3);
        if (words.length >= 2 && words[0].toLowerCase(Locale.ROOT).replaceAll("[^a-z]", "").contains("vox")) {
            String rest = text.trim().substring(words[0].length()).trim();
            return rest.replaceAll("^[,!.?\\-:]+\\s*", "");
        }
        return text;
    }

    private void handleWakeTranscript(String text) {
        if (!wakeMode && !wakeWant) return;
        String command = stripWake(text);
        boolean hadWake = matchesWake(text);
        if (hadWake) wakeRestartFailures = 0;
        wakeWant = false;
        wakeMode = false;
        manualWant = false;
        clearRestarts();
        cancelRecognizer();
        if (!hadWake) {
            startWake();
            return;
        }
        if (!resumed) {
            EvoxaCore.get(this).invokeAssistantOverlay("wake_word", command, command.isEmpty());
            return;
        }
        emit("wake", "{\"command\":" + q(command) + ",\"heard\":" + q(text) + "}");
    }

    private void startWake() {
        runMain(() -> {
            if (!hasMic()) {
                pendingWakeStart = true;
                pendingMicStart = false;
                requestMicPermission();
                return;
            }
            manualWant = false;
            wakeWant = true;
            wakeMode = true;
            wakeRestartFailures = 0;
            currentUiSource = "wake_word";
            startWakeService();
            EvoxaCore.get(this).hearing().startSession("wake_word", true, false, mainHearingSink);
        });
    }

    private void startListening() {
        startListeningForUi("voice_page", continuousListen);
    }

    private void startListeningForUi(String uiSource, boolean handsFree) {
        runMain(() -> {
            if (!hasMic()) {
                pendingMicStart = true;
                pendingWakeStart = false;
                requestMicPermission();
                return;
            }
            wakeWant = false;
            wakeMode = false;
            manualWant = true;
            currentUiSource = (uiSource != null && !uiSource.isEmpty()) ? uiSource : "chat_composer";
            continuousListen = handsFree;
            if (continuousListen) startContinuousService();
            if (speaking) {
                stopBargeMonitor();
                speakSeq++;
                speaking = false;
                lastUtteranceId = "";
                EvoxaCore.get(this).hearing().notifyTtsState(false);
                if (tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
                if (voice != null) voice.stop();
                emit("tts", "{\"state\":\"stopped\"}");
            }
            if (systemStt) {
                launchSystemVoiceInput();
                return;
            }
            EvoxaCore.get(this).hearing().startSession(currentUiSource, false, handsFree, mainHearingSink);
        });
    }

    private void requestMicPermission() {
        try {
            emit("stt", "{\"state\":\"permission\"}");
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        } catch (Exception e) {
            pendingMicStart = false;
            pendingWakeStart = false;
            emit("stt", "{\"state\":\"denied\"}");
        }
    }

    private void scheduleListenStart(long delay) {
        if (listenStart != null) main.removeCallbacks(listenStart);
        listenStart = () -> {
            listenStart = null;
            startSessionNow();
        };
        main.postDelayed(listenStart, Math.max(0, delay));
    }

    private void startSessionNow() {
        if (recognizer == null) return;
        if (recognizing) {
            if (manualWant && startTries < 6) {
                startTries++;
                scheduleListenStart(200);
            }
            return;
        }
        if (speaking) return;
        if (!hasMic()) {
            manualWant = false;
            emit("stt", "{\"state\":\"denied\"}");
            return;
        }
        try {
            AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
            if (am != null && am.isMicrophoneMute()) {
                manualWant = false;
                logStt("mic muted by system");
                emit("stt", "{\"state\":\"muted\",\"wake\":false}");
                return;
            }
        } catch (Exception ignored) { }
        long since = SystemClock.elapsedRealtime() - lastCancelMs;
        if (since < 140) {
            scheduleListenStart(140 - since);
            return;
        }
        try {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            if (wakeMode) {
                i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 950);
                i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 650);
                i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 650);
            }
            i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getPackageName());
            i.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false);
            heardAudio = false;
            sessionStartMs = SystemClock.elapsedRealtime();
            recognizer.startListening(i);
            recognizing = true;
            startTries = 0;
            logStt("start " + (wakeMode ? "wake" : "manual") + " lang=default");
            emit("stt", "{\"state\":\"listening\",\"wake\":" + wakeMode + "}");
        } catch (Exception e) {
            recognizing = false;
            if (wakeMode && wakeWant) {
                scheduleWakeRestart(650, true);
            } else if (manualWant) {
                manualWant = false;
                emit("stt", "{\"state\":\"error\",\"code\":9,\"wake\":false}");
            }
        }
    }

    private void startContinuousService() {
        if (!hasMic()) return;
        try {
            Intent i = new Intent(this, EvoxaService.class);
            i.putExtra("continuous", true);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (Exception ignored) { }
    }

    private void startWakeService() {
        if (!hasMic()) return;
        try {
            Intent i = new Intent(this, EvoxaService.class);
            i.putExtra("continuous", false);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (Exception ignored) { }
    }

    private void stopWakeService() {
        try {
            // NEVER stop the shared service while the permanent pill or a
            // background voice session needs it: legacy stop paths used to
            // kill the service (and the pill) on every app close.
            if (VoiceFloatingControls.isPermanentEnabled(this) || EvoxaService.isBackgroundVoiceActive()) {
                Intent keep = new Intent(this, EvoxaService.class);
                keep.setAction(EvoxaService.ACTION_FLOATING_START);
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(keep);
                else startService(keep);
                return;
            }
        } catch (Throwable ignored) { }
        try { stopService(new Intent(this, EvoxaService.class)); } catch (Exception ignored) { }
    }

    private void scheduleWakeRestart(long delay, boolean failure) {
        if (wakeRestart != null) {
            main.removeCallbacks(wakeRestart);
            wakeRestart = null;
        }
        long effectiveDelay = Math.max(0L, delay);
        if (failure) {
            wakeRestartFailures++;
            if (wakeRestartFailures > MAX_WAKE_RESTART_FAILURES) {
                wakeRestartFailures = 0;
                wakeMode = false;
                wakeWant = false;
                emit("stt", "{\"state\":\"error\",\"code\":9,\"wake\":true,\"reason\":\"wake_stopped_repeated_errors\"}");
                return;
            }
            effectiveDelay = Math.min(30000L, 800L * (1L << (wakeRestartFailures - 1)));
        } else if (wakeRestartFailures == 0) {
            effectiveDelay = Math.max(effectiveDelay, 600L);
        }
        wakeRestart = () -> {
            wakeRestart = null;
            if (wakeWant && wakeMode && !speaking && !recognizing) startSessionNow();
        };
        main.postDelayed(wakeRestart, effectiveDelay);
    }

    private void cancelRecognizer() {
        EvoxaCore.get(this).hearing().stopSession(false);
        recognizing = false;
        lastCancelMs = SystemClock.elapsedRealtime();
    }

    private void clearRestarts() {
        if (wakeRestart != null) {
            main.removeCallbacks(wakeRestart);
            wakeRestart = null;
        }
        if (listenStart != null) {
            main.removeCallbacks(listenStart);
            listenStart = null;
        }
    }

    private void stopSpeechRecognition() {
        runMain(this::stopSpeechRecognitionInternal);
    }

    private void stopSpeechRecognitionInternal() {
        stopBargeMonitor();
        busy = false;
        wakeWant = false;
        wakeMode = false;
        manualWant = false;
        pendingMicStart = false;
        pendingWakeStart = false;
        clearRestarts();
        cancelRecognizer();
        stopWakeService();
        emit("stt", "{\"state\":\"idle\"}");
    }

    private void pauseWakeInternal() {
        runMain(() -> {
            wakeWant = false;
            wakeMode = false;
            manualWant = false;
            clearRestarts();
            cancelRecognizer();
            emit("stt", "{\"state\":\"idle\"}");
        });
    }

    /**
     * Stops the current recognition session without killing the wake service.
     * Used when TTS starts, so speech does not feed back into recognition.
     */
    private void cancelListeningForSpeech() {
        runMain(() -> {
            wakeWant = false;
            wakeMode = false;
            manualWant = false;
            clearRestarts();
            cancelRecognizer();
        });
    }

    /** Opens the phone's own voice-input screen. This is the safety net for
     *  devices whose embedded SpeechRecognizer always answers ERROR_NO_MATCH. */
    private void launchSystemVoiceInput() {
        runMain(() -> {
            if (systemDialogOpen) return;
            manualWant = false;
            wakeWant = false;
            wakeMode = false;
            clearRestarts();
            cancelRecognizer();
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, languageTag());
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Speak your command");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            try {
                systemDialogOpen = true;
                startActivityForResult(i, REQ_VOICE_INPUT);
                logStt("system dialog opened");
                emit("stt", "{\"state\":\"system\",\"wake\":false}");
            } catch (ActivityNotFoundException e) {
                systemDialogOpen = false;
                setSystemSttPref(false);
                logStt("no system voice input activity");
                emit("stt", "{\"state\":\"error\",\"code\":7,\"wake\":false}");
            } catch (Exception e) {
                systemDialogOpen = false;
                setSystemSttPref(false);
                logStt("system dialog failed: " + e.getMessage());
                emit("stt", "{\"state\":\"error\",\"code\":7,\"wake\":false}");
            }
        });
    }

    // ---------------------------------------------------------------- HTTP

    private void httpStart(final String id, final String url, final String method,
                           final String headersJson, final String body) {
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setRequestMethod(method == null || method.isEmpty() ? "GET" : method);
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(180000);
                conn.setRequestProperty("Accept-Encoding", "identity");
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject h = new JSONObject(headersJson);
                    java.util.Iterator<String> keys = h.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        conn.setRequestProperty(k, h.optString(k));
                    }
                }
                if (body != null && !body.isEmpty() && !"GET".equalsIgnoreCase(method)) {
                    conn.setDoOutput(true);
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(bytes.length);
                    OutputStream os = conn.getOutputStream();
                    os.write(bytes);
                    os.flush();
                    os.close();
                }
                httpConns.put(id, conn);
                int code = conn.getResponseCode();
                String ct = conn.getContentType();
                boolean sse = ct != null && ct.toLowerCase(Locale.ROOT).contains("text/event-stream");
                InputStream is = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
                if (is == null) is = new ByteArrayInputStream(new byte[0]);

                if (sse) {
                    BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                    String line;
                    int n = 0;
                    while ((line = br.readLine()) != null) {
                        emit("httpLine", "{\"id\":" + q(id) + ",\"line\":" + q(line) + ",\"n\":" + (n++) + "}");
                    }
                    br.close();
                    emit("httpDone", "{\"id\":" + q(id) + ",\"status\":" + code + "}");
                } else {
                    StringBuilder sb = new StringBuilder();
                    BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8));
                    char[] buf = new char[8192];
                    int r;
                    while ((r = br.read(buf)) > 0) {
                        if (sb.length() > 4 * 1024 * 1024) break;
                        sb.append(buf, 0, r);
                    }
                    String ra = conn.getHeaderField("Retry-After");
                    String sid = conn.getHeaderField("Mcp-Session-Id");
                    br.close();
                    emit("httpBody", "{\"id\":" + q(id) + ",\"status\":" + code
                            + (ra != null ? ",\"retryAfter\":" + q(ra) : "")
                            + (sid != null ? ",\"mcpSessionId\":" + q(sid) : "")
                            + ",\"body\":" + q(sb.toString()) + "}");
                    emit("httpDone", "{\"id\":" + q(id) + ",\"status\":" + code
                            + (ra != null ? ",\"retryAfter\":" + q(ra) : "")
                            + (sid != null ? ",\"mcpSessionId\":" + q(sid) : "")
                            + "}");
                }
            } catch (Exception e) {
                emit("httpDone", "{\"id\":" + q(id) + ",\"error\":" + q(String.valueOf(e.getMessage())) + "}");
            } finally {
                httpConns.remove(id);
                if (conn != null) conn.disconnect();
            }
        }, "evoxa-http").start();
    }

    private void httpAbort(String id) {
        HttpURLConnection c = httpConns.remove(id);
        if (c != null) {
            try { c.disconnect(); } catch (Exception ignored) { }
        }
    }

    // ---------------------------------------------------------------- helpers

    private void toastMsg(final String text) {
        runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_SHORT).show());
    }

    private void startIntent(Intent i) {
        try {
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Exception e) {
            toastMsg("Could not open that");
        }
    }

    private String findAndLaunch(String query) {
        try {
            if (query == null || query.trim().isEmpty()) return "{\"ok\":false,\"error\":\"empty query\"}";
            String raw = query.trim();
            String qq = raw.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
            PackageManager pm = getPackageManager();
            Intent main = new Intent(Intent.ACTION_MAIN, null);
            main.addCategory(Intent.CATEGORY_LAUNCHER);
            List<ResolveInfo> apps = pm.queryIntentActivities(main, 0);
            String bestPkg = null;
            String bestLabel = null;
            int bestScore = -1;
            for (ResolveInfo ri : apps) {
                ApplicationInfo ai = ri.activityInfo.applicationInfo;
                String label = String.valueOf(pm.getApplicationLabel(ai));
                String labelN = label.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9 ]", " ").replaceAll("\\s+", " ").trim();
                String pkg = ai.packageName.toLowerCase(Locale.ROOT);
                int score = -1;
                if (labelN.equals(qq) || pkg.equals(qq)) score = 100;
                else if (labelN.startsWith(qq) || qq.startsWith(labelN)) score = 85;
                else if (labelN.contains(qq)) score = 70;
                else if (qq.contains(labelN) && labelN.length() > 2) score = 60;
                else {
                    // Token overlap, but only on meaningful tokens: matching on
                    // "com" turned "openai.com" into the Compass app.
                    String[] qparts = qq.split(" ");
                    int hits = 0;
                    for (String qp : qparts) {
                        if (qp.length() > 3 && !"app".equals(qp) && !"com".equals(qp)
                                && labelN.contains(qp)) hits++;
                    }
                    if (hits > 0) score = 40 + Math.min(20, hits * 10);
                }
                // common aliases
                if (qq.contains("youtube") && pkg.contains("youtube") && !pkg.contains("music")) score = Math.max(score, 95);
                if (qq.contains("youtube music") && pkg.contains("youtube.music")) score = 100;
                if (qq.contains("whatsapp") && pkg.contains("whatsapp")) score = Math.max(score, 95);
                if (qq.contains("chrome") && pkg.contains("chrome")) score = Math.max(score, 95);
                if (qq.contains("spotify") && pkg.contains("spotify")) score = Math.max(score, 95);
                if (qq.contains("instagram") && pkg.contains("instagram")) score = Math.max(score, 95);
                if (qq.contains("gmail") && pkg.contains("gm")) score = Math.max(score, 90);
                if (qq.contains("maps") && pkg.contains("maps")) score = Math.max(score, 95);
                if (qq.contains("settings") && pkg.contains("settings")) score = Math.max(score, 90);
                if (qq.contains("camera") && (pkg.contains("camera") || labelN.contains("camera"))) score = Math.max(score, 90);
                if (score > bestScore) {
                    bestScore = score; bestPkg = ai.packageName; bestLabel = label;
                }
            }
            if (bestPkg == null || bestScore < 60) {
                // fallback: try opening as Android intent action for common cases
                return "{\"ok\":false,\"error\":\"app not found\",\"query\":" + q(query) + "}";
            }
            Intent launch = pm.getLaunchIntentForPackage(bestPkg);
            if (launch == null) return "{\"ok\":false,\"error\":\"not launchable\"}";
            startIntent(launch);
            return "{\"ok\":true,\"app\":" + q(bestLabel) + ",\"package\":" + q(bestPkg) + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(String.valueOf(e.getMessage())) + "}";
        }
    }

    private static String errMsg(Exception e) {
        if (e == null) return "unknown error";
        String m = e.getMessage();
        if (m == null || m.trim().isEmpty()) m = e.getClass().getSimpleName();
        return m;
    }

    private String playYouTube(String query) {
        return playYouTube(query, "");
    }

    private String playYouTube(String query, String videoUrl) {
        final String qstr = query == null ? "" : query.trim();
        final String direct = videoUrl == null ? "" : videoUrl.trim();
        final String encoded = Uri.encode(qstr);
        final Uri watch = direct.isEmpty() ? null : Uri.parse(direct);
        final Uri searchWeb = Uri.parse("https://www.youtube.com/results?search_query=" + encoded);

        // 0) Direct watch URL (best: opens specific video)
        if (watch != null) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, watch);
                i.setPackage("com.google.android.youtube");
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"app_watch\"}";
            } catch (Exception ignored) {}
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, watch);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
                return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"watch\"}";
            } catch (Exception ignored) {}
        }

        if (qstr.isEmpty()) return "{\"ok\":false,\"error\":\"empty query\"}";

        // 1) YouTube app search intent
        try {
            Intent i = new Intent(Intent.ACTION_SEARCH);
            i.setPackage("com.google.android.youtube");
            i.putExtra("query", qstr);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"app_search\"}";
        } catch (Exception ignored) {}

        // 2) YouTube app direct results URL
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, searchWeb);
            i.setPackage("com.google.android.youtube");
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"app_results\"}";
        } catch (Exception ignored) {}

        // 3) Generic VIEW (lets Android choose YouTube/browser)
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, searchWeb);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"view\"}";
        } catch (Exception ignored) {}

        // 4) Browser chooser fallback
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, searchWeb);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            Intent chooser = Intent.createChooser(i, "Open YouTube");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(chooser);
            return "{\"ok\":true,\"app\":\"YouTube\",\"query\":" + q(qstr) + ",\"mode\":\"chooser\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    private String playSpotify(String query) {
        final String qstr = query == null ? "" : query.trim();
        if (qstr.isEmpty()) return "{\"ok\":false,\"error\":\"empty query\"}";
        final String encoded = Uri.encode(qstr);
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("spotify:search:" + encoded));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"app\":\"Spotify\",\"query\":" + q(qstr) + ",\"mode\":\"app\"}";
        } catch (Exception ignored) {}
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("https://open.spotify.com/search/" + encoded));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"app\":\"Spotify\",\"query\":" + q(qstr) + ",\"mode\":\"web\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    private String openMaps(String query) {
        final String qstr = query == null ? "" : query.trim();
        final Uri uri = qstr.isEmpty() ? Uri.parse("geo:0,0") : Uri.parse("geo:0,0?q=" + Uri.encode(qstr));
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"query\":" + q(qstr) + ",\"mode\":\"geo\"}";
        } catch (Exception ignored) {}
        try {
            Uri web = Uri.parse("https://www.google.com/maps/search/?api=1&query=" + Uri.encode(qstr));
            Intent i = new Intent(Intent.ACTION_VIEW, web);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
            return "{\"ok\":true,\"query\":" + q(qstr) + ",\"mode\":\"web\"}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
        }
    }

    private String deviceInfoJson() {
        try {
            JSONObject o = new JSONObject();
            o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
            o.put("device", Build.DEVICE);
            o.put("android", Build.VERSION.RELEASE);
            o.put("sdk", Build.VERSION.SDK_INT);

            BatteryManager bm = (BatteryManager) getSystemService(BATTERY_SERVICE);
            int pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            o.put("battery", pct);
            Intent batt = registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            boolean charging = batt != null && batt.getIntExtra(BatteryManager.EXTRA_STATUS, -1) != BatteryManager.BATTERY_STATUS_DISCHARGING;
            o.put("charging", charging);

            android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            o.put("ramFree", mi.availMem / (1024 * 1024));
            o.put("ramTotal", mi.totalMem / (1024 * 1024));

            StatFs stat = new StatFs(getFilesDir().getAbsolutePath());
            o.put("storageFree", (stat.getAvailableBytes() / (1024L * 1024 * 1024)));
            o.put("storageTotal", (stat.getTotalBytes() / (1024L * 1024 * 1024)));

            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            String net = "offline";
            if (cm != null) {
                NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
                if (nc != null) {
                    if (nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) net = "wifi";
                    else if (nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) net = "mobile";
                    else if (nc.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) net = "ethernet";
                    else net = "connected";
                }
            }
            o.put("network", net);

            AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
            int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            int cur = audio.getStreamVolume(AudioManager.STREAM_MUSIC);
            o.put("volume", Math.round(cur * 100f / Math.max(1, max)));

            DisplayMetrics dm = getResources().getDisplayMetrics();
            o.put("screen", dm.widthPixels + "x" + dm.heightPixels);
            o.put("density", dm.density);

            o.put("uptime", SystemClock.elapsedRealtime() / 60000);
            o.put("locale", Locale.getDefault().toLanguageTag());
            o.put("tts", ttsReady);
            o.put("speech", SpeechRecognizer.isRecognitionAvailable(this));
            o.put("time", System.currentTimeMillis());
            o.put("timezone", java.util.TimeZone.getDefault().getID());
            o.put("tzOffset", java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60000);
            return o.toString();
        } catch (Exception e) {
            return "{\"error\":" + q(String.valueOf(e.getMessage())) + "}";
        }
    }

    // ------------------------------------------------------- on-device model

    private void registerDiagReceiver() {
        diagRx = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                emit("model", modelStatusJson());
            }
        };
        IntentFilter f = new IntentFilter(DiagReceiver.ACTION_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(diagRx, f, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(diagRx, f);
        }
    }

    private int deviceRamMb() {
        try {
            ActivityManager am = (ActivityManager) getSystemService(ACTIVITY_SERVICE);
            ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(mi);
            int ram = (int) (mi.totalMem / (1024L * 1024L));
            int forced = DiagReceiver.forcedRamMb(this);
            return forced > 0 ? forced : ram;
        } catch (Exception e) {
            return 0;
        }
    }

    private String modelStatusJson() {
        try {
            int ramMb = deviceRamMb();
            String activeId = modelStore == null ? ModelSpec.ID : modelStore.getActiveModelId();
            ModelCatalog.Entry activeEntry = ModelCatalog.find(activeId);
            boolean nativeAvail = LlamaCppEngine.isNativeAvailable();
            String loadedId = (llm instanceof LlamaCppEngine) ? ((LlamaCppEngine) llm).getLoadedModelId() : "";
            double lastTps = (llm instanceof LlamaCppEngine) ? ((LlamaCppEngine) llm).getLastTokensPerSec() : 0.0;
            long lastFt = (llm instanceof LlamaCppEngine) ? ((LlamaCppEngine) llm).getLastFirstTokenMs() : 0L;

            JSONObject o;
            if (modelStore != null) {
                o = modelStore.buildCatalogSnapshotJson(
                        this,
                        nativeAvail,
                        loadedId,
                        modelDownloader != null ? modelDownloader.getActiveDownloadId() : "",
                        modelDownloader != null ? modelDownloader.getLiveState() : "",
                        modelDownloader != null ? modelDownloader.getLiveBytes() : -1L,
                        modelDownloader != null ? modelDownloader.getLiveTotal() : 0L,
                        modelDownloader != null ? modelDownloader.getLiveSpeedBps() : 0L,
                        lastTps,
                        lastFt
                );
            } else {
                o = new JSONObject();
            }

            o.put("engine", llm == null ? "none" : llm.id());
            o.put("engineReady", llm != null && llm.isReady());
            o.put("model", activeId);
            o.put("state", modelStore == null ? ModelStore.MISSING : modelStore.state());
            o.put("bytes", modelStore == null ? 0L : modelStore.bytes(activeId));
            o.put("expected", activeEntry != null ? activeEntry.sizeBytes : ModelSpec.SIZE);
            o.put("sha256", activeEntry != null ? activeEntry.sha256 : ModelSpec.SHA256);
            o.put("url", activeEntry != null ? activeEntry.url : ModelSpec.URL);
            o.put("ramMb", ramMb);
            o.put("minRamMb", activeEntry != null ? activeEntry.minRamMb : ModelSpec.MIN_RAM_MB);
            o.put("canRunOnDevice", ramMb >= (activeEntry != null ? activeEntry.minRamMb : ModelSpec.MIN_RAM_MB));
            o.put("debug", DiagReceiver.isDebuggable(this));
            o.put("busy", modelDownloader != null && modelDownloader.isRunning());
            JSONObject diag = new JSONObject();
            diag.put("forcedState", modelStore == null ? JSONObject.NULL : modelStore.diagState());
            diag.put("cloudOffline", DiagReceiver.cloudForcedOffline(this));
            o.put("diag", diag);
            return o.toString();
        } catch (Exception e) {
            return "{\"engine\":\"none\",\"state\":\"missing\",\"error\":" + q(String.valueOf(e.getMessage())) + "}";
        }
    }

    private String llmTokenJson(String id, String type, String text) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("type", type);
            o.put("text", text == null ? "" : text);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    private String llmDoneJson(String id, String full, int tokens, long firstTokenMs, long totalMs) {
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("type", "done");
            o.put("text", full == null ? "" : full);
            o.put("tokens", tokens);
            o.put("firstTokenMs", firstTokenMs);
            o.put("totalMs", totalMs);
            o.put("engine", llm.id());
            if (llm instanceof LlamaCppEngine) {
                o.put("tokensPerSec", ((LlamaCppEngine) llm).getLastTokensPerSec());
                o.put("modelId", ((LlamaCppEngine) llm).getLoadedModelId());
            }
            return o.toString();
        } catch (Exception e) {
            return "{\"type\":\"done\"}";
        }
    }

    private void llmStartChat(final String modelId, final String system, final String messagesJson,
                              final String prompt, final int maxTokens, final float temp, final String id) {
        llmWork.submit(() -> {
            final long started = SystemClock.elapsedRealtime();
            try {
                LlmEngine.Callback cb = new LlmEngine.Callback() {
                    @Override public void onToken(String token) { emit("llm", llmTokenJson(id, "token", token)); }
                    @Override public void onDone(String fullText, int tokenCount, long firstTokenMs) {
                        llmLoaded = true;
                        emit("llm", llmDoneJson(id, fullText, tokenCount, firstTokenMs, SystemClock.elapsedRealtime() - started));
                        emit("model", modelStatusJson());
                    }
                    @Override public void onError(String code, String message) {
                        try {
                            JSONObject o = new JSONObject();
                            o.put("id", id);
                            o.put("type", "error");
                            o.put("code", code);
                            o.put("message", message);
                            emit("llm", o.toString());
                        } catch (Exception ignored) { }
                    }
                };
                if (llm instanceof LlamaCppEngine) {
                    ((LlamaCppEngine) llm).generateChat(modelId, system, messagesJson, prompt, maxTokens, temp, cb);
                } else {
                    if (!llmLoaded) { llm.load(); llmLoaded = true; }
                    llm.generate(prompt, maxTokens, cb);
                }
            } catch (Exception e) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("id", id);
                    o.put("type", "error");
                    o.put("code", "native");
                    o.put("message", String.valueOf(e.getMessage()));
                    emit("llm", o.toString());
                } catch (Exception ignored) { }
            }
        });
    }

    private void llmStart(String prompt, int maxTokens, String id) {
        final String rid = id;
        final String p = prompt;
        final int cap = maxTokens;
        llmWork.submit(() -> {
            final long started = SystemClock.elapsedRealtime();
            try {
                if (!llmLoaded) {
                    llm.load();
                    llmLoaded = true;
                }
                llm.generate(p, cap, new LlmEngine.Callback() {
                    @Override
                    public void onToken(String token) {
                        emit("llm", llmTokenJson(rid, "token", token));
                    }

                    @Override
                    public void onDone(String fullText, int tokenCount, long firstTokenMs) {
                        emit("llm", llmDoneJson(rid, fullText, tokenCount, firstTokenMs,
                                SystemClock.elapsedRealtime() - started));
                    }

                    @Override
                    public void onError(String code, String message) {
                        try {
                            JSONObject o = new JSONObject();
                            o.put("id", rid);
                            o.put("type", "error");
                            o.put("code", code);
                            o.put("message", message);
                            emit("llm", o.toString());
                        } catch (Exception ignored) {
                        }
                    }
                });
            } catch (Exception e) {
                try {
                    JSONObject o = new JSONObject();
                    o.put("id", rid);
                    o.put("type", "error");
                    o.put("code", "native");
                    o.put("message", String.valueOf(e.getMessage()));
                    emit("llm", o.toString());
                } catch (Exception ignored) {
                }
            }
        });
    }

    // ---------------------------------------------------------------- bridge

    public class Bridge {

        @JavascriptInterface
        public String ping() { return "pong"; }

        @JavascriptInterface
        public void setSystemBarsLight(final boolean light) {
            runMain(() -> applySystemBarAppearance(light));
        }

        @JavascriptInterface
        public String deviceInfo() { return deviceInfoJson(); }

        @JavascriptInterface
        public String getCoarseLocation() {
            try {
                if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                        != PackageManager.PERMISSION_GRANTED) {
                    return "{\"ok\":false,\"permissionRequired\":true}";
                }
                LocationManager lm = (LocationManager) getSystemService(LOCATION_SERVICE);
                if (lm == null) return "{\"ok\":false,\"error\":\"unavailable\"}";
                Location best = null;
                for (String prov : lm.getProviders(true)) {
                    Location l = lm.getLastKnownLocation(prov);
                    if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
                }
                if (best == null) return "{\"ok\":false,\"error\":\"no cached fix\"}";
                return "{\"ok\":true,\"lat\":" + best.getLatitude() + ",\"lon\":" + best.getLongitude() + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + q(String.valueOf(e.getMessage())) + "}";
            }
        }

        @JavascriptInterface
        public void requestLocationPermission() {
            runMain(() -> {
                if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED) {
                    emit("location", "{\"granted\":true}");
                    return;
                }
                requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
            });
        }

        @JavascriptInterface
        public void speak(String text) { doSpeak(text); }

        @JavascriptInterface
        public void stopSpeaking() {
            stopBargeMonitor();
            speakSeq++;
            speaking = false;
            lastUtteranceId = "";
            EvoxaCore.get(MainActivity.this).audio().stopAndCancelAll("stop_speaking");
            runMain(() -> {
                if (tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
                if (voice != null) voice.stop();
            });
            emit("tts", "{\"state\":\"stopped\"}");
        }

        @JavascriptInterface
        public void configureTts(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                ttsRate = (float) o.optDouble("rate", ttsRate);
                ttsPitch = (float) o.optDouble("pitch", ttsPitch);
                ttsVoice = o.optString("voice", ttsVoice);
                if (ttsReady) {
                    tts.setSpeechRate(ttsRate);
                    tts.setPitch(ttsPitch);
                    if (!ttsVoice.isEmpty()) {
                        for (Voice v : tts.getVoices()) {
                            if (v.getName().equals(ttsVoice)) { tts.setVoice(v); break; }
                        }
                    }
                    if (voice != null) voice.configure(ttsRate, ttsPitch, ttsVoice);
                }
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String voices() {
            try {
                JSONArray arr = new JSONArray();
                if (ttsReady) {
                    for (Voice v : tts.getVoices()) {
                        JSONObject o = new JSONObject();
                        o.put("name", v.getName());
                        o.put("locale", v.getLocale().toString());
                        o.put("quality", v.getQuality());
                        o.put("network", v.isNetworkConnectionRequired());
                        arr.put(o);
                    }
                }
                return arr.toString();
            } catch (Exception e) {
                return "[]";
            }
        }

        @JavascriptInterface
        public String voiceStatus() {
            try {
                JSONObject o = new JSONObject();
                o.put("native", true);
                o.put("recognition", SpeechRecognizer.isRecognitionAvailable(MainActivity.this));
                o.put("mic", hasMic());
                o.put("tts", ttsReady);
                o.put("speaking", speaking);
                o.put("wake", wakeWant);
                o.put("listening", recognizing);
                o.put("systemStt", systemStt);
                o.put("continuous", continuousListen);
                o.put("bargeIn", bargeInEnabled);
                o.put("engine", engineName);
                try {
                    AudioManager am = (AudioManager) getSystemService(AUDIO_SERVICE);
                    o.put("micMute", am != null && am.isMicrophoneMute());
                } catch (Exception e) {
                    o.put("micMute", false);
                }
                o.put("voiceSession", EvoxaCore.get(MainActivity.this).voiceSession().getStatusJson());
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String requestMic() {
            if (hasMic()) return "granted";
            runOnUiThread(MainActivity.this::requestMicPermission);
            return "requested";
        }

        @JavascriptInterface
        public void listen() { startListening(); }

        @JavascriptInterface
        public void stopListening() { stopSpeechRecognition(); }

        @JavascriptInterface
        public void pauseWake() { pauseWakeInternal(); }

        @JavascriptInterface
        public void setSystemStt(boolean on) {
            runMain(() -> {
                setSystemSttPref(on);
                logStt("systemStt=" + on);
            });
        }

        @JavascriptInterface
        public void setContinuous(boolean on) {
            runMain(() -> {
                continuousListen = on;
                if (on) {
                    continuousMisses = 0;
                    startContinuousService();
                } else {
                    manualNoMatch = 0;
                    stopBargeMonitor();
                    if (wakeWant) startWakeService();
                    else stopWakeService();
                }
                logStt("continuous=" + on);
            });
        }

        @JavascriptInterface
        public void setBargeIn(boolean on) {
            bargeInEnabled = on;
            if (!on) stopBargeMonitor();
            try { EvoxaCore.get(MainActivity.this).hearing().configure(new JSONObject().put("bargeIn", on)); } catch (Exception ignored) { }
            logStt("bargeIn=" + on);
        }

        @JavascriptInterface
        public String hearingConfigure(String json) {
            try {
                EvoxaCore.get(MainActivity.this).hearing().configure(new JSONObject(json == null ? "{}" : json));
            } catch (Exception ignored) { }
            return EvoxaCore.get(MainActivity.this).hearing().getDiagnosticsJson().toString();
        }

        @JavascriptInterface
        public void hearingStart(String uiSource, boolean wake, boolean handsFree) {
            if (wake) startWake();
            else startListeningForUi(uiSource, handsFree);
        }

        @JavascriptInterface
        public void hearingStop(boolean cancel) {
            stopSpeechRecognition();
        }

        @JavascriptInterface
        public String hearingDiagnostics() {
            return EvoxaCore.get(MainActivity.this).hearing().getDiagnosticsJson().toString();
        }

        @JavascriptInterface
        public void hearingRunDiagnosticTest() {
            EvoxaCore.get(MainActivity.this).hearing().runDiagnosticSampleTest(mainHearingSink);
        }

        @JavascriptInterface
        public String voiceSessionConfigure(String json) {
            try {
                return EvoxaCore.get(MainActivity.this).voiceSession()
                        .configure(new JSONObject(json == null ? "{}" : json)).toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String voiceModels() {
            return LiveModelRegistry.toJson().toString();
        }

        @JavascriptInterface
        public String voiceSwitchMode(String mode, boolean startImmediately) {
            return EvoxaCore.get(MainActivity.this).voiceSession()
                    .switchMode(VoiceMode.fromString(mode), startImmediately).toString();
        }

        @JavascriptInterface
        public String voiceStartSession(String uiSource, boolean continuousFollowUp) {
            currentUiSource = (uiSource != null && !uiSource.isEmpty()) ? uiSource : "voice_page";
            pendingLiveContinuous = continuousFollowUp;
            EvoxaVoiceSessionManager vs = EvoxaCore.get(MainActivity.this).voiceSession();
            String res = vs.startSession(currentUiSource, continuousFollowUp).toString();
            // Start the microphone FGS NOW, while the app is still in the
            // foreground: starting it later from background/destroy is blocked
            // by Android, which left pills unshown and sessions stranded.
            if (vs.getActiveSessionId() > 0L) startBackgroundVoiceService();
            if (!hasMic()) {
                // Truthful permission flow: the manager reports MICROPHONE_FAILED/awaitingMicPermission,
                // and the Android runtime dialog is requested so a grant can restart the session.
                runOnUiThread(() -> {
                    if (!hasMic()) requestMicPermission();
                });
            }
            return res;
        }

        @JavascriptInterface
        public String drainPillJournal() {
            return ai.evoxa.app.voice.PillConversationJournal.drain(MainActivity.this);
        }

        @JavascriptInterface
        public String toggleFloatingPill(boolean on) {
            if (on) {
                try {
                    android.os.PowerManager pm = (android.os.PowerManager) getSystemService(POWER_SERVICE);
                    if (pm != null && !pm.isIgnoringBatteryOptimizations(getPackageName())) {
                        Intent req = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                                Uri.parse("package:" + getPackageName()));
                        req.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(req);
                    }
                    android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(ALARM_SERVICE);
                    if (Build.VERSION.SDK_INT >= 31 && am != null && !am.canScheduleExactAlarms()) {
                        Intent exact = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                                Uri.parse("package:" + getPackageName()));
                        exact.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(exact);
                    }
                } catch (Exception ignored) { }
            }
            boolean enabled = VoiceFloatingControls.setPermanentEnabled(MainActivity.this, on);
            emit("floatingPillState", "{\"enabled\":" + enabled + "}");
            return enabled ? "on" : "off";
        }

        @JavascriptInterface
        public boolean floatingPillEnabled() {
            return VoiceFloatingControls.isPermanentEnabled(MainActivity.this);
        }

        @JavascriptInterface
        public void requestOverlayPermission() {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(i);
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public void voiceStopSession(String reason) {
            EvoxaCore.get(MainActivity.this).voiceSession().endSession(reason);
            try {
                Intent stopBg = new Intent(MainActivity.this, EvoxaService.class);
                stopBg.setAction(EvoxaService.ACTION_BG_VOICE_STOP);
                startService(stopBg);
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public void voiceInterrupt(String reason) {
            EvoxaCore.get(MainActivity.this).voiceSession().requestManualInterrupt(reason);
        }

        @JavascriptInterface
        public void voiceSetMuted(boolean muted) {
            EvoxaCore.get(MainActivity.this).voiceSession().setMuted(muted);
        }

        @JavascriptInterface
        public void voiceSendText(String text) {
            EvoxaVoiceSessionManager vs = EvoxaCore.get(MainActivity.this).voiceSession();
            if (vs.getActiveSessionId() > 0L && vs.sendTextToLiveIfActive(text)) {
                emit("voiceTextAccepted", "{\"text\":" + q(text) + "}");
            }
        }

        @JavascriptInterface
        public void voiceLiveToolResult(long sessionId, String callId, String name, String resultJson) {
            EvoxaCore.get(MainActivity.this).voiceSession()
                    .deliverLiveToolResult(sessionId, callId, name, resultJson);
        }

        @JavascriptInterface
        public void voiceAudioStop() {
            EvoxaCore.get(MainActivity.this).audio().stopAndCancelAll("js_stop");
        }

        @JavascriptInterface
        public void setBusy(boolean on) {
            busy = on;
            EvoxaCore.get(MainActivity.this).hearing().notifyBusyState(on);
            if (on) startBargeMonitor();
            else if (!speaking) stopBargeMonitor();
            logStt("busy=" + on);
        }

        @JavascriptInterface
        public String voiceLog() {
            StringBuilder b = new StringBuilder();
            synchronized (sttLog) {
                for (String line : sttLog) b.append(line).append('\n');
            }
            return b.toString();
        }

        @JavascriptInterface
        public void wake(boolean on) {
            if (on) runOnUiThread(MainActivity.this::startWake);
            else stopSpeechRecognition();
        }

        @JavascriptInterface
        public String openApp(String query) { return findAndLaunch(query); }

        /** Deep in-app actions: incognito, Google search, alarms/timers, UI steps. */
        @JavascriptInterface
        public String appAction(String json) {
            return AppActions.handle(MainActivity.this, json);
        }

        /**
         * Native system capabilities (3.3): apps, browser, volume, brightness,
         * power, files, screenshot and clipboard, dispatched by tool name to
         * {@code ai.evoxa.app.capabilities.EvoxaCapabilityRouter}. Always
         * returns a CapabilityResult JSON string; never throws into JS.
         */
        @JavascriptInterface
        public String capability(String tool, String json) {
            JSONObject args;
            try {
                args = new JSONObject(json == null || json.trim().isEmpty() ? "{}" : json);
            } catch (Exception e) {
                args = new JSONObject();
            }
            return ai.evoxa.app.capabilities.EvoxaCapabilityRouter.handle(
                    MainActivity.this, tool, args);
        }

        /** READY / NEEDS_PERMISSION status for every capability. */
        @JavascriptInterface
        public String capabilityStatus() {
            return ai.evoxa.app.capabilities.CapabilityPermissionsChecker.statusJson(MainActivity.this);
        }

        /** Opens the exact Android Settings screen for a named permission. */
        @JavascriptInterface
        public String openCapabilitySettings(String name) {
            boolean opened = ai.evoxa.app.capabilities.CapabilityPermissionsChecker
                    .openSettings(MainActivity.this, name);
            return opened ? "{\"ok\":true}"
                    : "{\"ok\":false,\"error\":\"could not open settings\"}";
        }

        /** Runtime request for media/files access used by file search. */
        @JavascriptInterface
        public String requestMediaFiles() {
            final java.util.List<String> wanted = new java.util.ArrayList<>();
            if (Build.VERSION.SDK_INT >= 33) {
                wanted.add(Manifest.permission.READ_MEDIA_IMAGES);
                wanted.add(Manifest.permission.READ_MEDIA_VIDEO);
                wanted.add(Manifest.permission.READ_MEDIA_AUDIO);
            } else if (Build.VERSION.SDK_INT >= 23) {
                wanted.add(Manifest.permission.READ_EXTERNAL_STORAGE);
            }
            final java.util.List<String> missing = new java.util.ArrayList<>();
            for (String p : wanted) {
                if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
            }
            if (!missing.isEmpty()) {
                runOnUiThread(() -> requestPermissions(
                        missing.toArray(new String[0]), REQ_MEDIA_FILES));
            }
            return "{\"ok\":true,\"requested\":" + missing.size() + "}";
        }

        @JavascriptInterface
        public void commandBar(boolean on) {
            CommandNotifier.setEnabled(MainActivity.this, on);
        }

        @JavascriptInterface
        public String commandBarStatus() {
            try {
                JSONObject o = new JSONObject();
                o.put("ok", true);
                o.put("on", CommandNotifier.enabled(MainActivity.this));
                return o.toString();
            } catch (Exception e) {
                return "{\"ok\":true,\"on\":false}";
            }
        }

        // ------------------------------------------------------------ WhatsApp

        @JavascriptInterface
        public String whatsappContacts(String query) {
            return WhatsAppKit.contacts(MainActivity.this, query, 12);
        }

        @JavascriptInterface
        public void requestContacts() {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.READ_CONTACTS)
                        == PackageManager.PERMISSION_GRANTED) {
                    emit("contacts", "{\"granted\":true}");
                    return;
                }
                requestPermissions(new String[]{Manifest.permission.READ_CONTACTS}, REQ_CONTACTS);
            });
        }

        @JavascriptInterface
        public String whatsappSend(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                return WhatsAppKit.send(MainActivity.this,
                        o.optString("number", ""),
                        o.optString("name", ""),
                        o.optString("message", ""),
                        o.optBoolean("autoSend", true),
                        o.optString("id", "now"));
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"bad-request\"}";
            }
        }

        @JavascriptInterface
        public String whatsappSchedule(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                return WhatsAppKit.schedule(MainActivity.this,
                        o.optString("number", ""),
                        o.optString("name", ""),
                        o.optString("message", ""),
                        o.optLong("at", 0L),
                        o.optBoolean("autoSend", true));
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"bad-request\"}";
            }
        }

        @JavascriptInterface
        public String whatsappSchedules() { return WhatsAppKit.listSchedules(MainActivity.this); }

        @JavascriptInterface
        public String whatsappCancel(String id) {
            return WhatsAppKit.cancelSchedule(MainActivity.this, id);
        }

        @JavascriptInterface
        public String whatsappCancelAll() { return WhatsAppKit.cancelAll(MainActivity.this); }

        @JavascriptInterface
        public String whatsappStatus() { return WhatsAppKit.status(MainActivity.this); }

        @JavascriptInterface
        public String whatsappDiagnostics() { return WhatsAppKit.diagnostics(MainActivity.this); }

        @JavascriptInterface
        public void whatsappClearDiagnostics() { WhatsAppKit.clearDiagnostics(MainActivity.this); }

        @JavascriptInterface
        public void whatsappOpenOverlaySettings() {
            runOnUiThread(() -> WhatsAppKit.openOverlaySettings(MainActivity.this));
        }

        @JavascriptInterface
        public void whatsappSetCountry(String code) {
            WhatsAppKit.setCountryCode(MainActivity.this, code);
        }

        @JavascriptInterface
        public void whatsappOpenAlarmSettings() {
            runOnUiThread(() -> WhatsAppKit.openExactAlarmSettings(MainActivity.this));
        }

        @JavascriptInterface
        public void whatsappOpenNotificationSettings() {
            runOnUiThread(() -> WhatsAppKit.openNotificationSettings(MainActivity.this));
        }

        @JavascriptInterface
        public void whatsappOpenFullScreenSettings() {
            runOnUiThread(() -> WhatsAppKit.openFullScreenSettings(MainActivity.this));
        }

        @JavascriptInterface
        public void whatsappOpenBatterySettings() {
            runOnUiThread(() -> WhatsAppKit.openBatterySettings(MainActivity.this));
        }

        @JavascriptInterface
        public void whatsappOpenA11y() {
            runOnUiThread(() -> startIntent(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        }

        @JavascriptInterface
        public String playYouTube(String query) { return MainActivity.this.playYouTube(query); }

        @JavascriptInterface
        public String playYouTubeAt(String json) {
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                return MainActivity.this.playYouTube(o.optString("query", ""), o.optString("url", ""));
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + q(errMsg(e)) + "}";
            }
        }

        @JavascriptInterface
        public String playSpotify(String query) { return MainActivity.this.playSpotify(query); }

        @JavascriptInterface
        public String openMaps(String query) { return MainActivity.this.openMaps(query); }

        @JavascriptInterface
        public String openUrl(String url) {
            try {
                if (!url.startsWith("http://") && !url.startsWith("https://")) url = "https://" + url;
                startIntent(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + q(String.valueOf(e.getMessage())) + "}";
            }
        }

        @JavascriptInterface
        public String dial(String number) {
            try {
                startIntent(new Intent(Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(number))));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"dial failed\"}";
            }
        }

        @JavascriptInterface
        public String sms(String number, String body) {
            try {
                Intent i = new Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:" + Uri.encode(number)));
                i.putExtra("sms_body", body == null ? "" : body);
                startIntent(i);
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"sms failed\"}";
            }
        }

        @JavascriptInterface
        public String setAlarm(int hour, int minute, String label) {
            try {
                Intent i = new Intent(AlarmClock.ACTION_SET_ALARM);
                i.putExtra(AlarmClock.EXTRA_HOUR, hour);
                i.putExtra(AlarmClock.EXTRA_MINUTES, minute);
                i.putExtra(AlarmClock.EXTRA_MESSAGE, label == null ? "Evoxa" : label);
                i.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
                startIntent(i);
                return "{\"ok\":true,\"alarm\":\"" + hour + ":" + minute + "\"}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"no alarm app\"}";
            }
        }

        @JavascriptInterface
        public String setTimer(int seconds, String label) {
            try {
                Intent i = new Intent(AlarmClock.ACTION_SET_TIMER);
                i.putExtra(AlarmClock.EXTRA_LENGTH, seconds);
                i.putExtra(AlarmClock.EXTRA_MESSAGE, label == null ? "Evoxa timer" : label);
                i.putExtra(AlarmClock.EXTRA_SKIP_UI, true);
                startIntent(i);
                return "{\"ok\":true,\"seconds\":" + seconds + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"no timer app\"}";
            }
        }

        @JavascriptInterface
        public String remind(int seconds, String text) {
            try {
                Intent i = new Intent(MainActivity.this, ReminderReceiver.class);
                i.putExtra("text", text == null ? "Reminder" : text);
                int req = (int) (System.currentTimeMillis() % 1000000);
                PendingIntent pi = PendingIntent.getBroadcast(MainActivity.this, req, i,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                AlarmManager am = (AlarmManager) getSystemService(ALARM_SERVICE);
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP,
                        System.currentTimeMillis() + Math.max(5, seconds) * 1000L, pi);
                return "{\"ok\":true,\"in\":" + seconds + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"reminder failed\"}";
            }
        }

        @JavascriptInterface
        public String torch(boolean on) {
            try {
                CameraManager cm = (CameraManager) getSystemService(CAMERA_SERVICE);
                if (torchId == null) {
                    for (String id : cm.getCameraIdList()) {
                        Boolean avail = cm.getCameraCharacteristics(id)
                                .get(android.hardware.camera2.CameraCharacteristics.FLASH_INFO_AVAILABLE);
                        if (avail != null && avail) { torchId = id; break; }
                    }
                }
                if (torchId == null) return "{\"ok\":false,\"error\":\"no flash\"}";
                cm.setTorchMode(torchId, on);
                return "{\"ok\":true,\"on\":" + on + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"torch unavailable\"}";
            }
        }

        @JavascriptInterface
        public String volume(int percent) {
            try {
                AudioManager a = (AudioManager) getSystemService(AUDIO_SERVICE);
                int max = a.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                int v = Math.round(Math.max(0, Math.min(100, percent)) * max / 100f);
                a.setStreamVolume(AudioManager.STREAM_MUSIC, v, 0);
                return "{\"ok\":true,\"volume\":" + percent + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"volume failed\"}";
            }
        }

        @JavascriptInterface
        public String media(String action) {
            try {
                AudioManager a = (AudioManager) getSystemService(AUDIO_SERVICE);
                int key = android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE;
                if ("next".equals(action)) key = android.view.KeyEvent.KEYCODE_MEDIA_NEXT;
                else if ("prev".equals(action)) key = android.view.KeyEvent.KEYCODE_MEDIA_PREVIOUS;
                else if ("play".equals(action)) key = android.view.KeyEvent.KEYCODE_MEDIA_PLAY;
                else if ("pause".equals(action)) key = android.view.KeyEvent.KEYCODE_MEDIA_PAUSE;
                a.dispatchMediaKeyEvent(new android.view.KeyEvent(android.view.KeyEvent.ACTION_DOWN, key));
                a.dispatchMediaKeyEvent(new android.view.KeyEvent(android.view.KeyEvent.ACTION_UP, key));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"media failed\"}";
            }
        }

        @JavascriptInterface
        public void vibrate(int ms) {
            try {
                Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
                if (Build.VERSION.SDK_INT >= 26 && v.hasAmplitudeControl()) {
                    v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
                } else {
                    v.vibrate(ms);
                }
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public String notifyUser(String title, String body) {
            try {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                Notification n = new Notification.Builder(MainActivity.this, "evoxa")
                        .setSmallIcon(R.drawable.ic_notification)
                        .setContentTitle(title)
                        .setContentText(body)
                        .setStyle(new Notification.BigTextStyle().bigText(body))
                        .setAutoCancel(true)
                        .build();
                nm.notify((int) (System.currentTimeMillis() % 100000), n);
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"notifications blocked\"}";
            }
        }

        @JavascriptInterface
        public String copyText(String text) {
            try {
                android.content.ClipboardManager cb = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                cb.setPrimaryClip(android.content.ClipData.newPlainText("Evoxa", text));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public String readClipboard() {
            try {
                android.content.ClipboardManager cb = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                if (cb.hasPrimaryClip() && cb.getPrimaryClip().getItemCount() > 0) {
                    CharSequence t = cb.getPrimaryClip().getItemAt(0).coerceToText(MainActivity.this);
                    return "{\"ok\":true,\"text\":" + q(String.valueOf(t)) + "}";
                }
            } catch (Exception ignored) { }
            return "{\"ok\":false,\"text\":\"\"}";
        }

        @JavascriptInterface
        public String shareText(String text) {
            try {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_TEXT, text);
                startIntent(Intent.createChooser(i, "Share via Evoxa"));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public String openSettings(String which) {
            try {
                String action;
                switch (which == null ? "" : which) {
                    case "wifi": action = Settings.ACTION_WIFI_SETTINGS; break;
                    case "bluetooth": action = Settings.ACTION_BLUETOOTH_SETTINGS; break;
                    case "display": action = Settings.ACTION_DISPLAY_SETTINGS; break;
                    case "sound": action = Settings.ACTION_SOUND_SETTINGS; break;
                    case "battery": action = Intent.ACTION_POWER_USAGE_SUMMARY; break;
                    case "location": action = Settings.ACTION_LOCATION_SOURCE_SETTINGS; break;
                    case "accessibility": action = Settings.ACTION_ACCESSIBILITY_SETTINGS; break;
                    case "apps": {
                        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName()));
                        startIntent(i);
                        return "{\"ok\":true}";
                    }
                    default: action = Settings.ACTION_SETTINGS; break;
                }
                startIntent(new Intent(action));
                return "{\"ok\":true}";
            } catch (Exception e) {
                return "{\"ok\":false}";
            }
        }

        @JavascriptInterface
        public String apps() {
            try {
                PackageManager pm = getPackageManager();
                Intent main = new Intent(Intent.ACTION_MAIN, null);
                main.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> list = pm.queryIntentActivities(main, 0);
                Map<String, String> seen = new HashMap<>();
                for (ResolveInfo ri : list) {
                    String pkg = ri.activityInfo.applicationInfo.packageName;
                    if (!seen.containsKey(pkg)) {
                        seen.put(pkg, String.valueOf(pm.getApplicationLabel(ri.activityInfo.applicationInfo)));
                    }
                }
                List<Map.Entry<String, String>> entries = new ArrayList<>(seen.entrySet());
                Collections.sort(entries, new Comparator<Map.Entry<String, String>>() {
                    @Override public int compare(Map.Entry<String, String> a, Map.Entry<String, String> b) {
                        return a.getValue().compareToIgnoreCase(b.getValue());
                    }
                });
                JSONArray arr = new JSONArray();
                int cap = Math.min(entries.size(), 300);
                for (int i = 0; i < cap; i++) {
                    JSONObject o = new JSONObject();
                    o.put("label", entries.get(i).getValue());
                    o.put("package", entries.get(i).getKey());
                    arr.put(o);
                }
                return arr.toString();
            } catch (Exception e) {
                return "[]";
            }
        }

        @JavascriptInterface
        public void toast(String text) { toastMsg(text); }

        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public String httpStart(String id, String url, String method, String headersJson, String body) {
            MainActivity.this.httpStart(id, url, method, headersJson, body);
            return "{\"ok\":true}";
        }

        @JavascriptInterface
        public void httpAbort(String id) { MainActivity.this.httpAbort(id); }

        @JavascriptInterface
        public void browserSetViewport(int leftCss, int topCss, int widthCss, int heightCss, boolean visible) {
            if (browserEngine != null) browserEngine.setViewport(leftCss, topCss, widthCss, heightCss, visible);
        }

        @JavascriptInterface
        public void browserCreateTab(String tabId, String initialUrl) {
            if (browserEngine != null) browserEngine.createOrSelectTab(tabId, initialUrl);
        }

        @JavascriptInterface
        public void browserNavigate(String tabId, String url) {
            if (browserEngine != null) browserEngine.navigate(tabId, url);
        }

        @JavascriptInterface
        public void browserCloseTab(String tabId) {
            if (browserEngine != null) browserEngine.closeTab(tabId);
        }

        @JavascriptInterface
        public void browserBack(String tabId) {
            if (browserEngine != null) browserEngine.goBack(tabId);
        }

        @JavascriptInterface
        public void browserForward(String tabId) {
            if (browserEngine != null) browserEngine.goForward(tabId);
        }

        @JavascriptInterface
        public void browserReload(String tabId) {
            if (browserEngine != null) browserEngine.reload(tabId);
        }

        @JavascriptInterface
        public void browserStop(String tabId) {
            if (browserEngine != null) browserEngine.stop(tabId);
        }

        @JavascriptInterface
        public void browserSetDesktop(String tabId, boolean desktop) {
            if (browserEngine != null) browserEngine.setDesktopMode(tabId, desktop);
        }

        @JavascriptInterface
        public void browserClearData() {
            if (browserEngine != null) browserEngine.clearManualData();
        }

        @JavascriptInterface
        public String browserInspect(String reqId, String url, boolean isGoogleSearch, int timeoutMs) {
            if (browserEngine == null) return "{\"ok\":false,\"error\":\"unavailable\"}";
            browserEngine.aiInspect(reqId, url, isGoogleSearch, timeoutMs);
            return "{\"ok\":true}";
        }

        @JavascriptInterface
        public void browserAiAbort(String reqId) {
            if (browserEngine != null) browserEngine.aiAbort(reqId);
        }

        @JavascriptInterface
        public String info() { return deviceInfoJson(); }

        // ------------------------------------------------- on-device brain API

        @JavascriptInterface
        public String llmStatus() { return modelStatusJson(); }

        @JavascriptInterface
        public void llmDownload() {
            if (modelDownloader != null) modelDownloader.start();
        }

        @JavascriptInterface
        public void llmDownloadModel(String modelId, boolean acceptLicense) {
            if (modelStore != null && acceptLicense) modelStore.setLicenseAccepted(modelId, true);
            if (modelDownloader != null) modelDownloader.start(modelId);
        }

        @JavascriptInterface
        public void llmPauseModel(String modelId) {
            if (modelDownloader != null) modelDownloader.pause(modelId);
        }

        @JavascriptInterface
        public void llmCancel() {
            if (modelDownloader != null) modelDownloader.cancel();
        }

        @JavascriptInterface
        public void llmCancelModel(String modelId, boolean deletePart) {
            if (modelDownloader != null) modelDownloader.cancel(modelId, deletePart);
            emit("model", modelStatusJson());
        }

        @JavascriptInterface
        public void llmDelete() {
            if (modelDownloader != null) modelDownloader.cancel();
            if (modelStore != null) modelStore.clear();
            emit("model", modelStatusJson());
        }

        @JavascriptInterface
        public void llmDeleteModel(String modelId) {
            if (modelDownloader != null && modelDownloader.isRunning() && modelId.equals(modelDownloader.getActiveDownloadId())) {
                modelDownloader.cancel(modelId, true);
            }
            if (llm instanceof LlamaCppEngine && modelId.equals(((LlamaCppEngine) llm).getLoadedModelId())) {
                ((LlamaCppEngine) llm).unload();
                llmLoaded = false;
            }
            if (modelStore != null) modelStore.clearModel(modelId);
            emit("model", modelStatusJson());
        }

        @JavascriptInterface
        public void llmSelectModel(String modelId) {
            if (modelStore != null) modelStore.setActiveModelId(modelId);
            emit("model", modelStatusJson());
        }

        @JavascriptInterface
        public void llmLoadModel(String modelId) {
            if (modelStore != null && modelId != null && !modelId.isEmpty()) modelStore.setActiveModelId(modelId);
            llmWork.submit(() -> {
                try {
                    if (llm instanceof LlamaCppEngine) {
                        String id = (modelId != null && !modelId.isEmpty()) ? modelId : modelStore.getActiveModelId();
                        ((LlamaCppEngine) llm).loadModel(id, modelStore.getPreferredContext(), modelStore.getPreferredThreads());
                    } else if (llm != null) {
                        llm.load();
                    }
                    llmLoaded = true;
                    emit("model", modelStatusJson());
                } catch (Exception e) {
                    try {
                        JSONObject o = new JSONObject(modelStatusJson());
                        JSONObject err = new JSONObject();
                        err.put("modelId", modelId != null ? modelId : "");
                        err.put("code", "load");
                        err.put("message", String.valueOf(e.getMessage()));
                        o.put("error", err);
                        emit("model", o.toString());
                    } catch (Exception ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void llmUnloadModel() {
            if (llm instanceof LlamaCppEngine) {
                ((LlamaCppEngine) llm).unload();
                llmLoaded = false;
            }
            emit("model", modelStatusJson());
        }

        @JavascriptInterface
        public void llmSetPerf(int contextLen, int threads) {
            if (modelStore != null) modelStore.setPerfConfig(contextLen, threads);
            emit("model", modelStatusJson());
        }

        @JavascriptInterface
        public String llmGenerate(String json) {
            String prompt = "";
            int maxTokens = 256;
            String id = "r" + llmSeq.incrementAndGet();
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                prompt = o.optString("prompt", "");
                maxTokens = Math.max(1, Math.min(2048, o.optInt("maxTokens", 256)));
                id = o.optString("id", id);
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"bad-request\"}";
            }
            if (prompt.trim().isEmpty()) {
                return "{\"ok\":false,\"error\":\"empty-prompt\"}";
            }
            if (llm == null) {
                return "{\"ok\":false,\"error\":\"no-engine\"}";
            }
            llmStart(prompt, maxTokens, id);
            return "{\"ok\":true,\"id\":" + q(id) + ",\"engine\":" + q(llm.id()) + "}";
        }

        @JavascriptInterface
        public String llmGenerateChat(String json) {
            String modelId = "";
            String system = "";
            String messagesJson = "[]";
            String prompt = "";
            int maxTokens = 512;
            float temp = 0.7f;
            String id = "r" + llmSeq.incrementAndGet();
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                modelId = o.optString("modelId", "");
                system = o.optString("system", "");
                messagesJson = o.optString("messages", "[]");
                prompt = o.optString("prompt", "");
                maxTokens = Math.max(16, Math.min(2048, o.optInt("maxTokens", 512)));
                temp = (float) o.optDouble("temperature", 0.7);
                id = o.optString("id", id);
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":\"bad-request\"}";
            }
            if (llm == null) return "{\"ok\":false,\"error\":\"no-engine\"}";
            llmStartChat(modelId, system, messagesJson, prompt, maxTokens, temp, id);
            return "{\"ok\":true,\"id\":" + q(id) + ",\"engine\":" + q(llm.id()) + "}";
        }

        @JavascriptInterface
        public void llmStop() {
            if (llm != null) llm.cancel();
        }

        @JavascriptInterface
        public String assistantStatus() {
            return EvoxaCore.get(MainActivity.this).assistantStatusJson().toString();
        }

        @JavascriptInterface
        public String assistantConfigure(String json) {
            EvoxaCore core = EvoxaCore.get(MainActivity.this);
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                core.updatePrefs(o);
                if (o.has("wakeEnabled")) {
                    boolean en = o.optBoolean("wakeEnabled", false);
                    wakeWant = en;
                    if (en) {
                        if (hasMic()) {
                            if (resumed) startWake();
                            else {
                                Intent bg = new Intent(MainActivity.this, EvoxaService.class);
                                bg.setAction(EvoxaService.ACTION_BG_WAKE_START);
                                if (Build.VERSION.SDK_INT >= 26) startForegroundService(bg);
                                else startService(bg);
                            }
                        } else {
                            pendingWakeStart = true;
                            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                        }
                    } else {
                        wakeWant = false;
                        stopSpeechRecognition();
                        stopWakeService();
                    }
                }
            } catch (Exception ignored) { }
            String status = core.assistantStatusJson().toString();
            emit("assistantStatus", status);
            return status;
        }

        @JavascriptInterface
        public boolean assistantRequestRole() {
            runMain(() -> EvoxaCore.get(MainActivity.this).launchAssistantRolePicker(MainActivity.this, REQ_ROLE_ASSISTANT));
            return true;
        }

        @JavascriptInterface
        public boolean assistantOpenSettings() {
            runMain(() -> EvoxaCore.get(MainActivity.this).openSystemAssistantSettings(MainActivity.this));
            return true;
        }

        @JavascriptInterface
        public void assistantInvokeOverlay(String source, String prompt, boolean autoListen) {
            runMain(() -> EvoxaCore.get(MainActivity.this).invokeAssistantOverlay(source, prompt, autoListen));
        }

        @JavascriptInterface
        public boolean assistantBatterySettings() {
            runMain(() -> {
                try {
                    Intent i = new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:" + getPackageName()));
                    startActivity(i);
                } catch (Throwable t) {
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    } catch (Throwable ignored) { }
                }
            });
            return true;
        }

        @JavascriptInterface
        public String diagState() {
            try {
                JSONObject o = new JSONObject(modelStatusJson());
                o.put("debuggable", DiagReceiver.isDebuggable(MainActivity.this));
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        /** Debug builds only. {"state":"corrupt"|"missing"|"ready"|"clear","ramMb":2048,"cloudOffline":true,"clearAll":true} */
        @JavascriptInterface
        public String diagSet(String json) {
            if (!DiagReceiver.isDebuggable(MainActivity.this)) {
                return "{\"ok\":false,\"error\":\"release-build\"}";
            }
            try {
                JSONObject o = new JSONObject(json == null ? "{}" : json);
                Intent i = new Intent(DiagReceiver.ACTION);
                i.setPackage(getPackageName());
                if (o.has("state")) i.putExtra("state", o.optString("state"));
                if (o.has("ramMb")) i.putExtra("ramMb", o.optInt("ramMb", 0));
                if (o.has("cloudOffline")) i.putExtra("cloudOffline", o.optBoolean("cloudOffline"));
                if (o.optBoolean("clearAll", false)) i.putExtra("clearAll", true);
                sendBroadcast(i);
                return modelStatusJson();
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + q(String.valueOf(e.getMessage())) + "}";
            }
        }
    }
}
