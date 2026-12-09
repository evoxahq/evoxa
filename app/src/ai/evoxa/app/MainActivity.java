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
import android.content.ComponentName;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.hardware.camera2.CameraManager;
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
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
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
    private AvatarController avatar;
    private TtsLipSync voice;
    private Runnable synthFallback;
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

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, HttpURLConnection> httpConns = new ConcurrentHashMap<>();
    private long lastRms = 0L;
    private String torchId = null;

    private Runnable wakeRestart = null;
    private Runnable listenStart = null;

    private static final int REQ_MIC = 43;
    private static final int REQ_VOICE_INPUT = 44;
    private static final int REQ_CONTACTS = 45;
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
        public void onProgress(long bytes, long total, int percent) {
            emit("model", "{\"state\":\"downloading\",\"bytes\":" + bytes
                    + ",\"total\":" + total + ",\"percent\":" + percent + "}");
        }

        @Override
        public void onState(String state) {
            emit("model", modelStatusJson());
        }

        @Override
        public void onError(String code, String message) {
            try {
                JSONObject o = new JSONObject(modelStatusJson());
                JSONObject err = new JSONObject();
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
        loadVoicePrefs();
        getWindow().setStatusBarColor(Color.parseColor("#04060C"));
        getWindow().setNavigationBarColor(Color.parseColor("#04060C"));

        web = new VrmAvatarView(this);
        setContentView(web);
        avatar = new AvatarController(web);
        web.addJavascriptInterface(avatar, "EvoxaAvatarNative");
        web.addJavascriptInterface(new Bridge(), "EvoxaNative");

        modelStore = new ModelStore(this);
        llm = EngineFactory.create(this, modelStore);
        modelDownloader = new ModelDownloader(this, modelStore, modelListener);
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
                main.postDelayed(new Runnable() {
                    @Override public void run() { deliverPendingLaunch(); }
                }, 320);
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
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

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (wakeWant && !speaking) startWake();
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
                }
            } else if (requestCode == REQ_MIC) {
                pendingMicStart = false;
                pendingWakeStart = false;
                emit("stt", "{\"state\":\"denied\"}");
            }
        }
        if (requestCode == REQ_CONTACTS) {
            boolean granted = checkSelfPermission(Manifest.permission.READ_CONTACTS)
                    == PackageManager.PERMISSION_GRANTED;
            emit("contacts", "{\"granted\":" + granted + "}");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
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
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onPause() {
        resumed = false;
        // Keep wake-word listening alive in the background via the foreground
        // service. Manual listening still stops normally, except while a
        // permission prompt or the system voice screen is on top of us.
        if (!wakeWant && !continuousListen && !pendingMicStart && !pendingWakeStart && !systemDialogOpen) {
            stopSpeechRecognition();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (diagRx != null) {
            try {
                unregisterReceiver(diagRx);
            } catch (Exception ignored) {
            }
            diagRx = null;
        }
        try { unregisterReceiver(stopRx); } catch (Exception ignored) { }
        try { unregisterReceiver(waRx); } catch (Exception ignored) { }
        stopBargeMonitor();
        if (modelDownloader != null) modelDownloader.cancel();
        if (llm != null) {
            try {
                llm.close();
            } catch (Exception ignored) {
            }
        }
        llmWork.shutdownNow();
        stopSpeechRecognition();
        stopWakeService();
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
                voice = new TtsLipSync(MainActivity.this, tts, avatar, new TtsLipSync.Listener() {
                    @Override public void onStart() {
                        if (synthFallback != null) { main.removeCallbacks(synthFallback); synthFallback = null; }
                        speaking = true;
                        if (avatar != null) avatar.setState("speaking");
                        startBargeMonitor();
                        emit("tts", "{\"state\":\"start\"}");
                    }
                    @Override public void onDone() {
                        stopBargeMonitor();
                        speaking = false;
                        if (avatar != null) avatar.stopSpeak();
                        emit("tts", "{\"state\":\"done\"}");
                    }
                    @Override public void onError(String message) {
                        stopBargeMonitor();
                        speaking = false;
                        if (avatar != null) avatar.stopSpeak();
                        emit("tts", "{\"state\":\"error\"}");
                    }
                });
                try {
                    int r = tts.setLanguage(Locale.UK);
                    if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                        tts.setLanguage(Locale.US);
                    }
                    tts.setSpeechRate(ttsRate);
                    tts.setPitch(ttsPitch);
                } catch (Exception ignored) { }
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {
                        if (TtsLipSync.isSynthId(id)) return;
                        if (!id.equals(lastUtteranceId)) return;
                        startBargeMonitor();
                        emit("tts", "{\"state\":\"start\"}");
                    }
                    @Override public void onDone(String id) {
                        if (TtsLipSync.isSynthId(id)) {
                            if (voice != null) voice.onSynthDone(id);
                            return;
                        }
                        if (!id.equals(lastUtteranceId)) return;
                        stopBargeMonitor();
                        speaking = false;
                        emit("tts", "{\"state\":\"done\"}");
                    }
                    @Override public void onError(String id) {
                        if (TtsLipSync.isSynthId(id)) {
                            if (voice != null) voice.onSynthError(id);
                            return;
                        }
                        if (!id.equals(lastUtteranceId)) return;
                        stopBargeMonitor();
                        speaking = false;
                        emit("tts", "{\"state\":\"error\"}");
                    }
                    @Override public void onStop(String id, boolean interrupted) {
                        if (TtsLipSync.isSynthId(id)) {
                            if (voice != null) voice.onSynthError(id);
                            return;
                        }
                        if (!id.equals(lastUtteranceId)) return;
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
    private synchronized void startBargeMonitor() {
        if (!bargeInEnabled || systemStt || !hasMic() || !continuousListen) return;
        if (!speaking && !busy) return;
        if (bargeMonitorRunning) return;
        bargeMonitorRunning = true;
        Thread t = new Thread(() -> {
            final int rate = 16000;
            AudioRecord rec = null;
            try {
                int min = AudioRecord.getMinBufferSize(rate,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                int bufSize = Math.max(min, rate / 5 * 2);
                // The recognizer can still hold the mic right after it is
                // cancelled. Retry for up to ~3 s instead of giving up on the
                // first "unavailable" and losing barge-in for the whole turn.
                boolean recording = false;
                int attempt = 0;
                for (; attempt < 20; attempt++) {
                    if (!bargeMonitorRunning || (!speaking && !busy)) return;
                    try {
                        rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                                rate, AudioFormat.CHANNEL_IN_MONO,
                                AudioFormat.ENCODING_PCM_16BIT, bufSize);
                        if (rec.getState() == AudioRecord.STATE_INITIALIZED) {
                            rec.startRecording();
                            if (rec.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                                recording = true;
                                break;
                            }
                        }
                    } catch (Exception ignored) { }
                    try { if (rec != null) rec.release(); } catch (Exception ignored) { }
                    rec = null;
                    Thread.sleep(150);
                }
                if (!recording || rec == null) {
                    logStt("barge-in unavailable after " + attempt + " tries");
                    return;
                }
                logStt("barge-in mic ready after " + attempt + " tries");
                bargeRecord = rec;
                short[] frame = new short[800]; // 50 ms
                double floor = 0;
                int floorFrames = 0;
                int loudFrames = 0;
                long started = SystemClock.elapsedRealtime();
                while (bargeMonitorRunning && (speaking || busy)) {
                    int n = rec.read(frame, 0, frame.length);
                    if (n <= 0) { Thread.sleep(30); continue; }
                    double sum = 0;
                    for (int i = 0; i < n; i++) {
                        double v = frame[i];
                        sum += v * v;
                    }
                    double rms = Math.sqrt(sum / Math.max(1, n));
                    if (floorFrames < 10) {
                        floor = (floor * floorFrames + rms) / (++floorFrames);
                        continue;
                    }
                    // Give the first third of a second to settle after TTS starts.
                    if (SystemClock.elapsedRealtime() - started < 400) continue;
                    double threshold = Math.max(1000, floor * 1.7 + 400);
                    if (rms > threshold) {
                        loudFrames++;
                        if (loudFrames >= 3) { // ~150 ms of continuous voice
                            logStt("barge-in detected rms=" + (int) rms
                                    + " floor=" + (int) floor);
                            triggerBargeIn();
                            return;
                        }
                    } else {
                        loudFrames = 0;
                        // Slowly track the room / echo floor.
                        floor = floor * 0.97 + rms * 0.03;
                    }
                }
            } catch (Exception e) {
                logStt("barge-in error: " + e.getMessage());
            } finally {
                try { if (rec != null) rec.stop(); } catch (Exception ignored) { }
                try { if (rec != null) rec.release(); } catch (Exception ignored) { }
                bargeRecord = null;
                bargeMonitorRunning = false;
            }
        }, "evoxa-barge");
        t.setDaemon(true);
        t.start();
    }

    private synchronized void stopBargeMonitor() {
        bargeMonitorRunning = false;
        AudioRecord rec = bargeRecord;
        if (rec != null) {
            try { rec.stop(); } catch (Exception ignored) { }
        }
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
            if (voice != null) voice.stop();
            continuousListen = true;
            if (wasSpeaking) emit("tts", "{\"state\":\"stopped\",\"barge\":true}");
            emit("stt", "{\"state\":\"bargein\",\"wake\":false}");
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
            if (voice != null) voice.stop();
            EmotionTagParser.Parsed parsed = EmotionTagParser.parse(text);
            String clean = cleanForSpeech(parsed.text);
            if (clean.length() > 3800) clean = clean.substring(0, 3800) + ". Message truncated.";
            if (avatar != null) {
                if (!parsed.emotion.isEmpty()) {
                    avatar.setEmotion(parsed.emotion);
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
            Bundle params = new Bundle();
            final String utteranceId = "evoxa-" + seq + "-" + SystemClock.elapsedRealtime();
            lastUtteranceId = utteranceId;
            boolean synth = voice != null && voice.speak(clean, params, utteranceId);
            if (synth) {
                emit("tts", "{\"state\":\"preparing\",\"chars\":" + clean.length() + "}");
                final String fallbackText = clean;
                final Bundle fallbackParams = params;
                synthFallback = new Runnable() {
                    @Override public void run() {
                        if (seq != speakSeq || !speaking) return;
                        if (voice != null && voice.isPlaying()) return;
                        if (voice != null) voice.stop();
                        tts.speak(fallbackText, TextToSpeech.QUEUE_FLUSH, fallbackParams, utteranceId);
                        emit("tts", "{\"state\":\"queued\",\"chars\":" + fallbackText.length() + "}");
                    }
                };
                main.postDelayed(synthFallback, 6500);
            } else {
                tts.speak(clean, TextToSpeech.QUEUE_FLUSH, params, utteranceId);
                emit("tts", "{\"state\":\"queued\",\"chars\":" + clean.length() + "}");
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
                    long delay = 350;
                    if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) delay = 280;
                    else if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) delay = 900;
                    else if (error == SpeechRecognizer.ERROR_AUDIO) delay = 1200;
                    else if (error == SpeechRecognizer.ERROR_NETWORK || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) delay = 900;
                    scheduleWakeRestart(delay);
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
                            scheduleWakeRestart(300);
                        }
                        return;
                    }
                    manualWant = false;
                    emit("stt", "{\"state\":\"done\",\"wake\":false}");
                    emit("speech", "{\"text\":" + q(text) + ",\"final\":true}");
                    return;
                }
                if (wakeMode && wakeWant && !speaking) {
                    scheduleWakeRestart(350);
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
        wakeWant = false;
        wakeMode = false;
        manualWant = false;
        clearRestarts();
        cancelRecognizer();
        if (!hadWake) {
            startWake();
            return;
        }
        emit("wake", "{\"command\":" + q(command) + ",\"heard\":" + q(text) + "}");
    }

    private void startWake() {
        runMain(() -> {
            initRecognizer();
            if (recognizer == null) return;
            if (!hasMic()) {
                pendingWakeStart = true;
                pendingMicStart = false;
                requestMicPermission();
                return;
            }
            manualWant = false;
            wakeWant = true;
            wakeMode = true;
            startWakeService();
            scheduleListenStart(0);
        });
    }

    private void startListening() {
        runMain(() -> {
            initRecognizer();
            if (recognizer == null) return;
            if (!hasMic()) {
                pendingMicStart = true;
                pendingWakeStart = false;
                requestMicPermission();
                return;
            }
            wakeWant = false;
            wakeMode = false;
            manualWant = true;
            listenRetries = 0;
            manualNoMatch = 0;
            startTries = 0;
            if (continuousListen) startContinuousService();
            boolean wasSpeaking = speaking;
            if (speaking) {
                stopBargeMonitor();
                speakSeq++;
                speaking = false;
                lastUtteranceId = "";
                if (tts != null) { try { tts.stop(); } catch (Exception ignored) { } }
                if (voice != null) voice.stop();
                emit("tts", "{\"state\":\"stopped\"}");
            }
            if (systemStt) {
                launchSystemVoiceInput();
                return;
            }
            // A wake session may still own the recognizer. Cancel it first and
            // leave a gap so its late callback cannot be read as this request.
            if (recognizing) {
                cancelRecognizer();
                scheduleListenStart(220);
            } else if (wasSpeaking) {
                // Some TTS engines keep the audio path busy briefly after stop,
                // which makes the recognizer hear silence and return NO_MATCH.
                lastCancelMs = SystemClock.elapsedRealtime();
                scheduleListenStart(320);
            } else {
                scheduleListenStart(0);
            }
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
                scheduleWakeRestart(650);
            } else if (manualWant) {
                manualWant = false;
                emit("stt", "{\"state\":\"error\",\"code\":9,\"wake\":false}");
            }
        }
    }

    private void startContinuousService() {
        try {
            Intent i = new Intent(this, EvoxaService.class);
            i.putExtra("continuous", true);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (Exception ignored) { }
    }

    private void startWakeService() {
        try {
            Intent i = new Intent(this, EvoxaService.class);
            i.putExtra("continuous", false);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (Exception ignored) { }
    }

    private void stopWakeService() {
        try { stopService(new Intent(this, EvoxaService.class)); } catch (Exception ignored) { }
    }

    private void scheduleWakeRestart(long delay) {
        if (wakeRestart != null) main.removeCallbacks(wakeRestart);
        wakeRestart = () -> {
            wakeRestart = null;
            if (wakeWant && wakeMode && !speaking && !recognizing) startSessionNow();
        };
        main.postDelayed(wakeRestart, delay);
    }

    private void cancelRecognizer() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) { }
        }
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
                    br.close();
                    emit("httpBody", "{\"id\":" + q(id) + ",\"status\":" + code + ",\"body\":" + q(sb.toString()) + "}");
                    emit("httpDone", "{\"id\":" + q(id) + ",\"status\":" + code + "}");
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
                    // token overlap
                    String[] qparts = qq.split(" ");
                    int hits = 0;
                    for (String qp : qparts) { if (qp.length() > 2 && labelN.contains(qp)) hits++; }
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
            if (bestPkg == null || bestScore < 40) {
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
            JSONObject o = new JSONObject();
            o.put("engine", llm == null ? "none" : llm.id());
            o.put("engineReady", llm != null && llm.isReady());
            o.put("model", ModelSpec.ID);
            o.put("state", modelStore == null ? ModelStore.MISSING : modelStore.state());
            o.put("bytes", modelStore == null ? 0L : modelStore.bytes());
            o.put("expected", ModelSpec.SIZE);
            o.put("sha256", ModelSpec.SHA256);
            o.put("url", ModelSpec.URL);
            o.put("ramMb", ramMb);
            o.put("minRamMb", ModelSpec.MIN_RAM_MB);
            o.put("canRunOnDevice", ramMb >= ModelSpec.MIN_RAM_MB);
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
            return o.toString();
        } catch (Exception e) {
            return "{\"type\":\"done\"}";
        }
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
        public String deviceInfo() { return deviceInfoJson(); }

        @JavascriptInterface
        public void speak(String text) { doSpeak(text); }

        @JavascriptInterface
        public void stopSpeaking() {
            stopBargeMonitor();
            speakSeq++;
            speaking = false;
            lastUtteranceId = "";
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
            logStt("bargeIn=" + on);
        }

        @JavascriptInterface
        public void setBusy(boolean on) {
            busy = on;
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
        public String info() { return deviceInfoJson(); }

        // ------------------------------------------------- on-device brain API

        @JavascriptInterface
        public String llmStatus() { return modelStatusJson(); }

        @JavascriptInterface
        public void llmDownload() {
            if (modelDownloader != null) modelDownloader.start();
        }

        @JavascriptInterface
        public void llmCancel() {
            if (modelDownloader != null) modelDownloader.cancel();
        }

        @JavascriptInterface
        public void llmDelete() {
            if (modelDownloader != null) modelDownloader.cancel();
            if (modelStore != null) modelStore.clear();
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
                maxTokens = Math.max(1, Math.min(1024, o.optInt("maxTokens", 256)));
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
        public void llmStop() {
            if (llm != null) llm.cancel();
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
