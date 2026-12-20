/* EVOXA 10.2 — Continuous Voice Intelligence, Gemini Live Integration,
 * Dual-Brain Mode Routing, Anti-Loop Silence Stability & Privacy Test Suite */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');

const PROJ = path.resolve(__dirname, '../..');
const ROOT = path.join(PROJ, 'app/assets');
const SRC = path.join(PROJ, 'app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

function read(rel) {
  return fs.readFileSync(path.join(PROJ, rel), 'utf8');
}

function serve() {
  const s = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/') p = '/index.html';
    let f = null;
    for (const r of ROOTS) {
      const c = path.join(r, p);
      if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; }
    }
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve({ server: s, url: 'http://127.0.0.1:' + s.address().port })));
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const { server, url } = await serve();
  try {
    // 1. NATIVE ARCHITECTURE & SOURCE VERIFICATION
    const sessionMgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
    const audioIn = read('app/src/ai/evoxa/app/voice/AudioInputController.java');
    const liveClient = read('app/src/ai/evoxa/app/voice/GeminiLiveClient.java');
    const respAudio = read('app/src/ai/evoxa/app/voice/ResponseAudioController.java');
    const coreJava = read('app/src/ai/evoxa/app/EvoxaCore.java');
    const mainJava = read('app/src/ai/evoxa/app/MainActivity.java');
    const assistJava = read('app/src/ai/evoxa/app/EvoxaAssistantHost.java');

    assert(/releaseAllAndConfirmTeardown/.test(audioIn) && /activeLeaseId/.test(audioIn),
      'AudioInputController must enforce exclusive single mic lease + confirmed teardown');
    assert(/BidiGenerateContent/.test(liveClient) && /sessionResumption/.test(liveClient) && /inputAudioTranscription/.test(liveClient),
      'GeminiLiveClient must target official BidiGenerateContent with sessionResumption and transcription');
    assert(/stopAndCancelAll/.test(respAudio) && /openLiveAudioStream/.test(respAudio),
      'ResponseAudioController must centralize TTS + 24kHz Live AudioTrack with cancellation fencing');
    assert(/setPreemptOtherMicOwnerHook/.test(coreJava) && /setPreemptLegacyHearingHook/.test(coreJava),
      'EvoxaCore must enforce mutual exclusion between HearingEngine and VoiceSessionManager');
    assert(/voiceStartSession/.test(mainJava) && /voiceStartSession/.test(assistJava),
      'MainActivity & EvoxaAssistantHost must expose 10.2 voice session bridge methods');
    assert(/LiveModelRegistry\.validate/.test(liveClient) && /onSetupComplete/.test(liveClient),
      'GeminiLiveClient must validate model/transport via registry before connecting and gate readiness on setupComplete');
    assert(/VoiceSessionState\.LIVE_SETUP_PENDING/.test(sessionMgr) && /setupAckReceived/.test(sessionMgr),
      'Session manager must gate LIVE_CONNECTED on setup acknowledgement');
    const htmlSrc = read('app/assets/index.html');
    const appSrc = read('app/assets/js/app.js');
    assert(!/gemini-2\.0-flash-live-001|gemini-live-2\.5-flash-native-audio|gemini-2\.5-flash-native-audio-preview/.test(htmlSrc),
      'Voice UI HTML must not hardcode obsolete Live model options');
    assert(!/gemini-2\.0-flash-live-001|gemini-2\.5-flash-native-audio-preview-12-2025/.test(appSrc.replace(/gemini-live-1/g, '')),
      'app.js must not hardcode retired Live model IDs as defaults');
    assert(!/realtimeInput[\s\S]{0,80}mediaChunks/.test(liveClient),
      'GeminiLiveClient must use realtimeInput.audio, not deprecated mediaChunks');

    // Run JVM unit suite as part of EVOXA 10.2 verification
    const jvmOut = execFileSync('bash', ['-c',
      'mkdir -p "${TMPDIR:-/tmp}/v102_jvm" && ' +
      'javac -source 8 -target 8 -Xlint:-options -cp tools/android.jar -d "${TMPDIR:-/tmp}/v102_jvm" ' +
      'tools/uitest/jvm_stubs/org/json/*.java app/src/ai/evoxa/app/voice/VoiceMode.java ' +
      'app/src/ai/evoxa/app/voice/VoiceSessionState.java app/src/ai/evoxa/app/voice/VoiceErrorCategory.java ' +
      'app/src/ai/evoxa/app/voice/LiveModelRegistry.java app/src/ai/evoxa/app/voice/VoiceActivityDetector.java ' +
      'app/src/ai/evoxa/app/voice/SpeechTurnManager.java app/src/ai/evoxa/app/voice/RecognitionOrLiveAudioRouter.java ' +
      'app/src/ai/evoxa/app/voice/IntelligenceRouter.java app/src/ai/evoxa/app/voice/GeminiLiveClient.java ' +
      'tools/uitest/VoiceEngineJavaTests.java && ' +
      'java -cp "${TMPDIR:-/tmp}/v102_jvm:tools/android.jar" VoiceEngineJavaTests'
    ], { cwd: PROJ, encoding: 'utf8' });
    assert(/VOICE_ENGINE_JAVA_TESTS PASS/.test(jvmOut), 'VoiceEngineJavaTests must pass on JVM: ' + jvmOut);
    console.log('1/4 Native Architecture & JVM Suite PASS -> ' + jvmOut.trim());

    // 2. UI MODES, GEMINI LIVE BIDI FLOW, SILENCE ANTI-LOOP & PRIVACY TESTS
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(e.message));
    vc.on('error', (...args) => errors.push(args.map((x) => (x && x.stack) ? x.stack : String(x)).join(' ')));

    const liveModelsFixture = [
      {
        provider: 'google', modelId: 'gemini-live-1', apiVersion: 'v1beta',
        transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent',
        inputModalities: ['TEXT', 'AUDIO', 'IMAGE', 'VIDEO'], outputModalities: ['AUDIO', 'TEXT'],
        audioFormat: 'audio/pcm;rate=16000 -> audio/pcm;rate=24000',
        inputAudioFormat: 'audio/pcm;rate=16000', outputAudioFormat: 'audio/pcm;rate=24000',
        inputSampleRateHz: 16000, outputSampleRateHz: 24000,
        accountTierRequirements: 'free_and_paid', availabilityStatus: 'available',
        deprecationStatus: 'stable_ga', shutdownDate: '', lastVerificationTimestamp: '2026-12-18T00:00:00Z',
        selectableForBidi: true, bidiCompatible: true, isDefault: true,
        replacementModelId: '', incompatibilityReason: ''
      },
      {
        provider: 'google', modelId: 'gemini-4-live', apiVersion: 'v1beta',
        transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent',
        inputModalities: ['TEXT', 'AUDIO', 'IMAGE', 'VIDEO'], outputModalities: ['AUDIO', 'TEXT'],
        audioFormat: 'audio/pcm;rate=16000 -> audio/pcm;rate=24000',
        inputAudioFormat: 'audio/pcm;rate=16000', outputAudioFormat: 'audio/pcm;rate=24000',
        inputSampleRateHz: 16000, outputSampleRateHz: 24000,
        accountTierRequirements: 'free_and_paid', availabilityStatus: 'available',
        deprecationStatus: 'stable_ga', shutdownDate: '', lastVerificationTimestamp: '2026-12-18T00:00:00Z',
        selectableForBidi: true, bidiCompatible: true, isDefault: false,
        replacementModelId: '', incompatibilityReason: ''
      },
      {
        provider: 'google', modelId: 'gemini-live-duplex-1', apiVersion: 'v1beta',
        transport: 'live_interactions_websocket', connectionMethod: 'LiveInteractions',
        inputModalities: ['TEXT', 'AUDIO'], outputModalities: ['AUDIO', 'TEXT'],
        audioFormat: 'audio/pcm;rate=16000 -> audio/pcm;rate=24000',
        inputAudioFormat: 'audio/pcm;rate=16000', outputAudioFormat: 'audio/pcm;rate=24000',
        inputSampleRateHz: 16000, outputSampleRateHz: 24000,
        accountTierRequirements: 'free_and_paid', availabilityStatus: 'available',
        deprecationStatus: 'stable_ga', shutdownDate: '', lastVerificationTimestamp: '2026-12-18T00:00:00Z',
        selectableForBidi: false, bidiCompatible: false, isDefault: false,
        replacementModelId: 'gemini-live-1', incompatibilityReason: 'Live Interactions only; not BidiGenerateContent.'
      },
      {
        provider: 'google', modelId: 'gemini-2.0-flash-live-001', apiVersion: 'v1beta',
        transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent',
        inputModalities: ['TEXT', 'AUDIO'], outputModalities: ['AUDIO'],
        audioFormat: 'audio/pcm;rate=16000 -> audio/pcm;rate=24000',
        inputAudioFormat: 'audio/pcm;rate=16000', outputAudioFormat: 'audio/pcm;rate=24000',
        inputSampleRateHz: 16000, outputSampleRateHz: 24000,
        accountTierRequirements: 'free_and_paid', availabilityStatus: 'retired',
        deprecationStatus: 'retired', shutdownDate: '', lastVerificationTimestamp: '2026-12-18T00:00:00Z',
        selectableForBidi: false, bidiCompatible: false, isDefault: false,
        replacementModelId: 'gemini-live-1', incompatibilityReason: 'Retired.'
      }
    ];
    const registryFixture = {
      defaultModel: 'gemini-live-1', apiVersion: 'v1beta',
      transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent',
      models: liveModelsFixture
    };
    const statusExtras = (mode, state) => ({
      ok: true, voiceMode: mode || 'auto', state: state || 'IDLE',
      liveModels: liveModelsFixture, defaultLiveModel: 'gemini-live-1',
      liveApiVersion: 'v1beta', liveTransport: 'bidi_generate_content_websocket',
      liveConnectionMethod: 'BidiGenerateContent', liveModelConfigured: 'gemini-live-1',
      liveModelRuntime: '', setupAckReceived: false, activeTransport: 'idle',
      fallbackOptions: ['eco', 'offline']
    });

    let currentNativeMode = 'auto';
    const nativeCalls = {
      voiceConfigures: [],
      modeSwitches: [],
      voiceStarts: [],
      voiceStops: [],
      interrupts: [],
      mutes: [],
      toolResults: [],
      legacyStarts: [],
      legacyStops: 0,
      waSends: []
    };

    const dom = await JSDOM.fromURL(url + '/', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(win) {
        const g = { addColorStop() {} };
        win.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
          get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {}
        });
        win.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
        win.SpeechSynthesisUtterance = function () {};
        win.AudioContext = function () { return { state: 'running', currentTime: 0, destination: {}, resume() {}, createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }), createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }) }; };
        win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          onboarded: true,
          settings: {
            provider: 'gemini',
            voiceMode: 'auto',
            autoUseLive: true,
            keys: { gemini: 'AIzaTestLiveKey123' },
            routingPolicy: 'automatic',
            speak: true,
            voiceLoop: true,
            bargeIn: true,
            hearing: { engineMode: 'auto', preferredLang: 'auto', patienceMode: 'balanced' }
          },
          messages: [], facts: [], notes: [], tasks: [], threads: []
        }));
        win.EvoxaNative = {
          ping: () => 'pong',
          deviceInfo: () => JSON.stringify({ model: 'Pixel Test', android: '14', battery: 90, network: 'wifi', tts: true }),
          voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false }),
          voices: () => '[]',
          keepAwake: () => {},
          vibrate: () => {},
          stopSpeaking: () => {},
          configureTts: () => {},
          setBargeIn: () => {},
          setContinuous: () => {},
          hearingConfigure: () => '{}',
          hearingDiagnostics: () => JSON.stringify({ micPermission: true, state: 'idle', audio: { fullDuplexSupported: true } }),
          hearingStart: (src) => { nativeCalls.legacyStarts.push(src); },
          hearingStop: () => { nativeCalls.legacyStops++; },
          sendWhatsapp: (num, name, msg) => {
            nativeCalls.waSends.push({ num, name, msg });
            return JSON.stringify({ ok: true, status: 'sent', message: 'Sent WhatsApp message to ' + name });
          },
          whatsappContacts: (q) => JSON.stringify({ ok: true, matches: [{ name: 'Maa', number: '+919876543210' }] }),
          voiceModels: () => JSON.stringify(registryFixture),
          voiceSessionConfigure: (raw) => {
            const cfg = JSON.parse(raw);
            nativeCalls.voiceConfigures.push(cfg);
            if (cfg.voiceMode) currentNativeMode = cfg.voiceMode;
            return JSON.stringify(statusExtras(currentNativeMode, 'IDLE'));
          },
          voiceSwitchMode: (m, startNow) => { nativeCalls.modeSwitches.push({ m, startNow }); currentNativeMode = m; return JSON.stringify(statusExtras(m, 'IDLE')); },
          voiceStartSession: (ui, cont) => { nativeCalls.voiceStarts.push({ ui, cont }); return JSON.stringify(Object.assign(statusExtras('live', 'INITIALIZING'), { sessionId: 101, voiceMode: 'live' })); },
          voiceStopSession: (r) => { nativeCalls.voiceStops.push(r); },
          voiceInterrupt: (r) => { nativeCalls.interrupts.push(r); },
          voiceSetMuted: (m) => { nativeCalls.mutes.push(!!m); },
          voiceLiveToolResult: (sid, cid, name, resJson) => { nativeCalls.toolResults.push({ sid, cid, name, res: JSON.parse(resJson) }); }
        };
      }
    });

    const w = dom.window;
    const doc = w.document;
    for (let i = 0; i < 100 && !w.EvoxaUI; i++) await wait(100);
    await wait(1200);

    // Open the integrated Voice sheet inside Chat and verify 4 mode pills & notification privacy default OFF
    w.EvoxaUI.openVoice();
    await wait(60);
    assert.strictEqual(doc.getElementById('voicePanel').hidden, false, 'Inline Voice panel must open in Chat');
    const modePills = Array.from(doc.querySelectorAll('#voiceModeBar .voice-mode-pill')).map((b) => b.dataset.voiceMode);
    assert.deepStrictEqual(modePills, ['auto', 'live', 'eco', 'offline'], 'All 4 voice mode pills must be rendered');
    assert.strictEqual(doc.getElementById('swNotifReadEnabled').getAttribute('aria-checked'), 'false', 'Notification summary opt-in must default OFF');
    assert.strictEqual(doc.getElementById('swNotifWa').getAttribute('aria-checked'), 'false', 'WhatsApp notification read must default OFF');

    // Live model selector must be driven by native registry, never obsolete hardcoded options
    const modelSel = doc.getElementById('geminiLiveModelSel');
    const modelIds = Array.from(modelSel.options).map((o) => o.value);
    assert.deepStrictEqual(modelIds, ['gemini-live-1', 'gemini-4-live'],
      'Only registry-verified selectable Bidi models should populate the selector: ' + JSON.stringify(modelIds));
    assert.strictEqual(modelSel.value, 'gemini-live-1', 'Default registry model should be selected');
    assert(/BidiGenerateContent/.test(doc.getElementById('geminiLiveModelInfo').textContent), 'Model info must show verified connection method');

    // Switch to Live mode and tap orb -> invokes Gemini Live via EvoxaVoiceSessionManager
    doc.querySelector('#voiceModeBar [data-voice-mode="live"]').click();
    await wait(40);
    doc.getElementById('voiceBigMic').click();
    await wait(80);
    assert.strictEqual(nativeCalls.voiceStarts.length, 1, 'Live session started on integrated Voice sheet orb tap');
    assert.strictEqual(nativeCalls.voiceStarts[0].ui, 'chat_composer');

    // CONNECTING / LIVE_SETUP_PENDING must not show READY, Listening, or an active mic
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 101, voiceMode: 'live', state: 'LIVE_SETUP_PENDING', legacyUiState: 'connecting',
      statusLabel: 'Waiting for Live setup acknowledgement', micActive: false, muted: false,
      setupAckReceived: false, activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
      liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta',
      liveConnectionMethod: 'BidiGenerateContent', transport: 'bidi_generate_content_websocket'
    }));
    await wait(40);
    assert.strictEqual(doc.getElementById('voiceMicBadge').textContent, 'Mic Off', 'Mic must be Off while setup pending');
    assert(/setup pending/.test(doc.getElementById('voiceRuntimeMeta').textContent), 'Runtime meta must show setup pending');
    assert(!/Ready/.test(doc.getElementById('voiceState').textContent), 'Setup pending must never show Ready');
    assert(!/live|listening/i.test(doc.getElementById('voiceState').dataset.state), 'State dataset must not claim connected/listening before setupComplete');

    // LISTENING without genuinely active mic must NOT render Listening
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 101, voiceMode: 'live', state: 'LISTENING', legacyUiState: 'listening',
      statusLabel: 'Listening', micActive: false, muted: false, setupAckReceived: true,
      activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
      liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta',
      liveConnectionMethod: 'BidiGenerateContent', transport: 'bidi_generate_content_websocket'
    }));
    await wait(40);
    assert.strictEqual(doc.getElementById('voiceMicBadge').textContent, 'Mic Off', 'Inactive mic must show Mic Off');
    assert(!/Listening/.test(doc.getElementById('voiceState').textContent), 'Must not show Listening when micActive is false');

    // Simulate Live state -> LISTENING (genuine mic active) -> SPEECH -> progressive transcript -> streaming assistant -> tool call with confirmation
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 101, voiceMode: 'live', state: 'LISTENING', legacyUiState: 'listening',
      statusLabel: 'Listening', micActive: true, activeMicOwner: 'pcm_live_stream', muted: false,
      setupAckReceived: true, activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
      liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta',
      liveConnectionMethod: 'BidiGenerateContent', transport: 'bidi_generate_content_websocket',
      duplexPolicy: 'aec_full_duplex', fullDuplexVerified: true
    }));
    await wait(40);
    assert.strictEqual(doc.getElementById('voiceMicBadge').textContent, 'Mic Live · pcm_live_stream');
    assert(/setup ack ✓/.test(doc.getElementById('voiceRuntimeMeta').textContent), 'Runtime meta must show setup ack and runtime model');
    assert(/gemini-live-1/.test(doc.getElementById('voiceRuntimeMeta').textContent), 'Runtime meta must show actual runtime model');
    assert(/AEC Duplex/.test(doc.getElementById('voicePrivacyBadge').textContent), 'Duplex indicator must reflect AEC verified state');

    // Zero fake waveform animation when micActive=false
    w.EvoxaNativeEvent('rms', JSON.stringify({ v: 8, level: 0.8, micActive: false }));
    const wfFirstScale = doc.querySelector('#voiceWaveform i').style.transform;
    assert.strictEqual(wfFirstScale, 'scaleY(0.140)', 'Waveform must flatten to 0.140 when micActive is false');

    // Simulate progressive user transcript & assistant response & tool call
    w.EvoxaNativeEvent('liveTranscript', JSON.stringify({ sessionId: 101, turnId: 2, text: 'Flashlight on karo', final: false }));
    await wait(30);
    assert.strictEqual(doc.getElementById('voiceLastUserText').textContent, 'Flashlight on karo');
    w.EvoxaNativeEvent('liveTranscript', JSON.stringify({ sessionId: 101, turnId: 2, text: 'Flashlight on karo', final: true }));
    await wait(30);
    w.EvoxaNativeEvent('liveAssistantChunk', JSON.stringify({ sessionId: 101, turnId: 2, delta: 'Flashlight on kar diya hai.', fullText: 'Flashlight on kar diya hai.' }));
    await wait(30);
    assert.strictEqual(doc.getElementById('voiceLastBotText').textContent, 'Flashlight on kar diya hai.');

    // Consequential tool call (whatsapp_send) in Live mode MUST open confirmation modal and wait
    w.EvoxaNativeEvent('liveToolCall', JSON.stringify({
      sessionId: 101,
      calls: [{ id: 'call_wa_1', name: 'whatsapp_send', args: { to: 'Maa', message: 'Reached safely' } }]
    }));
    await wait(80);
    assert.strictEqual(doc.getElementById('modal').hidden, false, 'Consequential whatsapp_send in Live mode MUST trigger confirmation dialog');
    assert.strictEqual(nativeCalls.waSends.length, 0, 'Must NOT send WhatsApp before user clicks Confirm');
    doc.getElementById('modalCancel').click();
    await wait(80);
    assert.strictEqual(nativeCalls.waSends.length, 0, 'Declining confirmation must NOT send WhatsApp');
    assert.strictEqual(nativeCalls.toolResults[0].res.cancelled, true, 'Cancelled confirmation returned honestly to Gemini Live');

    // Interrupt & End Session
    doc.getElementById('voiceInterrupt').click();
    await wait(40);
    assert(nativeCalls.interrupts.length >= 1, 'Interrupt button dispatches native voiceInterrupt');
    doc.getElementById('voiceEndSession').click();
    await wait(50);
    assert.strictEqual(nativeCalls.voiceStops.length >= 1, true, 'End session stops native Live session and mic');

    // Structured error handling: permanent invalid model is non-retryable, offers Eco/Offline, never claims success
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 102, voiceMode: 'live', state: 'CONNECTION_FAILED', legacyUiState: 'error',
      statusLabel: 'Invalid or unavailable model', micActive: false, muted: false,
      setupAckReceived: false, activeTransport: 'live_audio_bidi', liveModelConfigured: 'gemini-2.0-flash-live-001',
      activeEngineLabel: 'No active engine',
      errorCategory: 'invalid_or_unavailable_model', errorTitle: 'Invalid or unavailable model',
      errorMessage: 'Model is retired or unsupported for BidiGenerateContent.',
      errorSuggestion: 'Select a verified Live model.', errorRetryable: false,
      fallbackOptions: ['eco', 'offline'], fallbackActive: false
    }));
    await wait(40);
    assert.strictEqual(doc.getElementById('voiceErrorBanner').hidden, false, 'Error banner must show for failed Live session');
    assert(/Invalid or unavailable model/.test(doc.getElementById('voiceErrTitle').textContent), 'Banner must show categorized title');
    assert.strictEqual(doc.getElementById('voiceRetryBtn').hidden, true, 'Permanent model error must not offer Retry');
    assert.strictEqual(doc.getElementById('voiceEcoBtn').hidden, false, 'Eco fallback offered');
    assert.strictEqual(doc.getElementById('voiceOfflineBtn').hidden, false, 'Offline fallback offered');
    assert(!/ready|listening/i.test(doc.getElementById('voiceState').dataset.state), 'Failed session must never show success');
    doc.getElementById('voiceOfflineBtn').click();
    await wait(220);
    assert.strictEqual(doc.getElementById('voiceErrorBanner').hidden, true, 'Switching to Offline dismisses Live error banner');
    assert.strictEqual(w.localStorage.getItem('evoxa.store.v1') && JSON.parse(w.localStorage.getItem('evoxa.store.v1')).settings.voiceMode, 'offline',
      'Explicit Offline fallback updates selected mode');
    // Restore Live mode for remaining legacy checks
    doc.querySelector('#voiceModeBar [data-voice-mode="live"]').click();
    await wait(40);

    // 3. ECO SILENCE STABILITY: empty STT event MUST NOT schedule endless SpeechRecognizer restart loop!
    doc.querySelector('#voiceModeBar [data-voice-mode="eco"]').click();
    await wait(40);
    const beforeEcoStarts = nativeCalls.legacyStarts.length;
    doc.getElementById('voiceBigMic').click();
    await wait(80);
    assert.strictEqual(nativeCalls.legacyStarts.length, beforeEcoStarts + 1, 'Eco mode starts 1 recognition session');
    w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'listening', wake: false }));
    await wait(40);
    w.EvoxaNativeEvent('stt', JSON.stringify({ state: 'empty', wake: false }));
    await wait(900); // wait longer than old 420ms restart delay!
    assert.strictEqual(nativeCalls.legacyStarts.length, beforeEcoStarts + 1,
      'DEFECT #1/#2 FIX: Empty silence timeout in Eco mode MUST NOT auto-restart SpeechRecognizer!');

    // 4. STRICT OFFLINE / LOCAL_ONLY PRIVACY: switching to offline blocks Gemini Live start
    doc.querySelector('#voiceModeBar [data-voice-mode="offline"]').click();
    await wait(50);
    assert(/Local Only/.test(doc.getElementById('voicePrivacyBadge').textContent), 'Offline mode shows Local Only badge');
    const liveStartsBeforeOffline = nativeCalls.voiceStarts.length;
    doc.getElementById('voiceBigMic').click();
    await wait(80);
    assert.strictEqual(nativeCalls.voiceStarts.length, liveStartsBeforeOffline, 'Offline mode NEVER starts cloud Gemini Live');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('2/4 UI Modes, Live Bidi, Confirmation Gating & Anti-Loop Silence Tests PASS');
    console.log('3/4 Offline/Local-Only Privacy Guard & Waveform Zero-Idle Check PASS');
    console.log('4/4 ALL EVOXA 10.2 CONTINUOUS VOICE TESTS PASSED');
  } finally {
    try { dom.window.close(); } catch {}
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('VOICE102 TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
