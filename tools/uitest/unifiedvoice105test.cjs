/* EVOXA 10.3 — Unified Chat+Voice verification:
 * - bounded wake-word retry/backoff (no infinite ~5s SpeechRecognizer restart loop)
 * - Settings "Voice & Audio" migration + honest background listening restrictions
 * - lifecycle interruption handling (call, screen lock, audio route loss)
 * - voice + text share one conversation/thread and persistence
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const PROJ = path.resolve(__dirname, '../..');
const ROOT = path.join(PROJ, 'app/assets');
const SRC = path.join(PROJ, 'app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };
const read = (rel) => fs.readFileSync(path.join(PROJ, rel), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function serve() {
  const s = http.createServer((req, res) => {
    let p = decodeURIComponent((req.url || '/').split('?')[0]);
    if (p === '/') p = '/index.html';
    let f = null;
    for (const r of ROOTS) {
      const c = path.join(r, p);
      if (c.startsWith(r) && fs.existsSync(c) && fs.statSync(c).isFile()) { f = c; break; }
    }
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve({ server: s, url: 'http://127.0.0.1:' + s.address().port })));
}

function applyJsdomEnv(win) {
  const g = { addColorStop() {} };
  win.HTMLCanvasElement.prototype.getContext = () =>
    new Proxy({}, { get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {} });
  win.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
  win.SpeechSynthesisUtterance = function (t) { this.text = t; };
  win.SpeechRecognition = function () { this.start = () => {}; this.stop = () => {}; this.abort = () => {}; };
  win.webkitSpeechRecognition = win.SpeechRecognition;
  win.AudioContext = function () {
    return {
      currentTime: 0, state: 'running', destination: {}, resume() {},
      createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }),
      createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } })
    };
  };
  win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
  win.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
  win.cancelAnimationFrame = (id) => clearTimeout(id);
}

const LIVE_MODEL = {
  provider: 'google', modelId: 'gemini-live-1', apiVersion: 'v1beta',
  transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent',
  inputModalities: ['TEXT', 'AUDIO'], outputModalities: ['AUDIO', 'TEXT'],
  audioFormat: 'audio/pcm;rate=16000 -> audio/pcm;rate=24000',
  inputAudioFormat: 'audio/pcm;rate=16000', outputAudioFormat: 'audio/pcm;rate=24000',
  inputSampleRateHz: 16000, outputSampleRateHz: 24000,
  accountTierRequirements: 'free_and_paid', availabilityStatus: 'available',
  deprecationStatus: 'stable_ga', shutdownDate: '', lastVerificationTimestamp: '2026-12-18T00:00:00Z',
  selectableForBidi: true, bidiCompatible: true, isDefault: true,
  replacementModelId: '', incompatibilityReason: ''
};
const REGISTRY = {
  defaultModel: 'gemini-live-1', apiVersion: 'v1beta',
  transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent',
  models: [LIVE_MODEL]
};
const liveStatus = (mode, state) => ({
  ok: true, voiceMode: mode || 'auto', state: state || 'IDLE',
  liveModels: [LIVE_MODEL], defaultLiveModel: 'gemini-live-1',
  liveApiVersion: 'v1beta', liveTransport: 'bidi_generate_content_websocket',
  liveConnectionMethod: 'BidiGenerateContent', liveModelConfigured: 'gemini-live-1',
  liveModelRuntime: '', setupAckReceived: false, activeTransport: 'idle',
  fallbackOptions: ['eco', 'offline']
});

(async () => {
  // 1. STATIC: bounded wake-word retries (no infinite restart loop)
  const engine = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
  assert(/MAX_WAKE_FAILURE_STREAK\s*=\s*5/.test(engine), 'Hearing engine must cap consecutive wake failures');
  assert(/wakeAutoStopped/.test(engine) && /scheduleWakeRestart/.test(engine), 'Hearing engine must own bounded wake restart scheduling');
  assert(!/main\.postDelayed\(\(\) -> \{\s*if \(sid == activeSessionId && wakeMode\) startSession\(/.test(engine),
    'Hearing engine must not unconditionally restart wake listening after every error');
  assert(/WAKE_MAX_BACKOFF_MS/.test(engine) && /wakeRestartScheduled/.test(engine), 'Wake backoff and diagnostics must be exposed');
  assert(!/catch[\s\S]{0,80}scheduleWakeRestart\(650\)/.test(read('app/src/ai/evoxa/app/MainActivity.java')),
    'Legacy MainActivity wake path must use bounded failure scheduling');
  const bridge = read('app/assets/js/bridge.js');
  assert(/webWakeFailures/.test(bridge) && /wake_stopped_repeated_errors/.test(bridge), 'Web fallback wake must bound retries too');

  // 2. STATIC: Settings Voice & Audio + honest background restriction note
  const html = read('app/assets/index.html');
  assert(/<b>Voice &amp; Audio<\/b>/.test(html), 'Settings must expose a Voice & Audio section');
  assert(/<h3>Voice &amp; Audio<\/h3>/.test(html), 'Voice panel heading must be Voice & Audio');
  assert(/voiceBackgroundNote/.test(html) && /never claims background listening works when Android blocks it/.test(html),
    'Settings must honestly describe background-listening restrictions');
  assert(!/data-dest="voice"|data-dest-view="voice"|id="btnNavVoice"/.test(html), 'No separate Voice destination may exist');
  assert(!/id="btnMic"/.test(html) && !/btnMic/.test(read('app/assets/js/app.js')) && !/\.composer-mic/.test(read('app/assets/css/app.css')), 'Old composer mic button must be removed from HTML, JS and CSS');
  assert(/id="btnVoice"[^>]*aria-controls="voicePanel"/.test(html), 'Composer must have a dedicated Voice button for the inline panel');
  assert(/\.voice-panel\s*\{[^}]*position:\s*relative/.test(read('app/assets/css/app.css')) && !/\.voice-panel\s*\{[^}]*position:\s*fixed/.test(read('app/assets/css/app.css')), 'Voice interface must be an inline panel inside Chat, not a fixed overlay page');
  assert(/class="voice-panel" id="voicePanel" hidden role="region"/.test(html), 'Voice panel must be a non-modal region, not a dialog page');
  const spectrumHtml = (html.match(/<div class="voice-spectrum"[\s\S]*?<\/div>/) || [''])[0];
  assert((spectrumHtml.match(/<i><\/i>/g) || []).length >= 96, 'Reference waveform needs a dense bar field (96+ bars)');
  const cssAll = read('app/assets/css/app.css');
  assert(/#176dff/.test(cssAll) && /#ff398b/.test(cssAll), 'Waveform bars must span blue -> purple -> pink like the reference');
  assert(/\.voice-state \{[\s\S]*?#3a285d/.test(cssAll), 'Listening pill must be the dark glowing gradient pill');
  assert(/grid-template-columns: repeat\(4, 1fr\)/.test(cssAll), 'Four voice controls must sit in one reference-style row');
  assert(/body\.theme-light \.composer-voice \{[\s\S]*?#e9e1fc/.test(cssAll), 'Composer Voice pill must be lavender in light mode');
  assert(/\.voice-panel \{[^}]*max-height:\s*none/.test(cssAll) && !/\.voice-panel \{[^}]*overflow-y:\s*auto/.test(cssAll), 'Whole voice UI must fit on screen with NO internal panel scrolling');
  assert(/body\.voice-open \.stage/.test(cssAll), 'Stage must shrink when voice opens so everything fits without scrolling');

  // 3. STATIC: lifecycle guards
  const mainJava = read('app/src/ai/evoxa/app/MainActivity.java');
  assert(/registerVoiceLifecycleReceiver/.test(mainJava), 'MainActivity must register lifecycle interruption receiver');
  ['ACTION_SCREEN_OFF', 'ACTION_AUDIO_BECOMING_NOISY', 'ACTION_HEADSET_PLUG', 'ACTION_PHONE_STATE_CHANGED'].forEach((a) => {
    assert(mainJava.indexOf(a) >= 0, 'Lifecycle receiver must handle ' + a);
  });
  assert(/handleVoiceLifecycleInterruption/.test(mainJava) && /endSession\(reason\)/.test(mainJava),
    'Interruption must end the shared voice session');
  assert(/READ_PHONE_STATE/.test(read('app/AndroidManifest.xml')), 'Manifest must allow optional phone-state call detection');
  assert(/B\.on\('voiceLifecycle'/.test(read('app/assets/js/app.js')), 'Chat UI must surface native lifecycle interruptions');

  // 4. RUNTIME: shared conversation, lifecycle banner, settings migration
  const { server, url } = await serve();
  try {
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(e.message));
    vc.on('error', (...a) => errors.push(a.join(' ')));

    const logs = { voiceStarts: [], voiceStops: [] };
    const native = {
      ping: () => 'pong',
      info: () => JSON.stringify({ model: 'Pixel Test', android: '14', sdk: 34, battery: 90, ramFree: 4096, storageFree: 42, network: 'wifi', timezone: 'Asia/Kolkata', tts: true, speech: true }),
      voices: () => '[]',
      voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, listening: false, systemStt: false }),
      requestMic: () => 'granted',
      hasMic: () => true,
      torch: () => JSON.stringify({ ok: true, on: true }),
      copy: () => {}, paste: () => '', setSystemBarsLight: () => {}, commandBar: () => {}, keepAwake: () => {}, vibrate: () => {},
      configureTts: () => {}, setBargeIn: () => {}, setContinuous: () => {}, setSystemStt: () => {},
      speak: () => {}, stopSpeak: () => {}, stopSpeaking: () => {}, wake: () => {}, pauseWake: () => {},
      hearingConfigure: () => JSON.stringify({
        micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true,
        state: 'idle', uiSource: 'chat_composer', engineMode: 'auto',
        audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true }
      }),
      hearingStart: () => 'started', hearingStop: () => true,
      hearingDiagnostics: () => JSON.stringify({
        micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true,
        uiSource: 'chat_composer', state: 'idle', engineMode: 'auto',
        audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true }
      }),
      voiceModels: () => JSON.stringify(REGISTRY),
      voiceSessionConfigure: (raw) => {
        const cfg = JSON.parse(raw || '{}');
        return JSON.stringify(liveStatus(cfg.voiceMode || 'auto', 'IDLE'));
      },
      voiceStartSession: (ui, cont) => {
        logs.voiceStarts.push({ ui, cont: !!cont });
        return JSON.stringify(Object.assign(liveStatus('auto', 'INITIALIZING'), {
          sessionId: 88, activeTransport: 'live_audio_bidi', voiceSessionActive: true
        }));
      },
      voiceStopSession: (reason) => { logs.voiceStops.push(String(reason || 'user_stop')); },
      voiceInterrupt: () => {}, voiceSetMuted: () => {}, voiceLiveToolResult: () => {},
      httpStart: () => JSON.stringify({ ok: true }), httpAbort: () => {}
    };

    const dom = await JSDOM.fromURL(url + '/index.html', {
      runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
      beforeParse(win) {
        applyJsdomEnv(win);
        win.EvoxaNative = native;
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          onboarded: true,
          settings: {
            provider: 'auto', routingPolicy: 'automatic', voiceMode: 'auto', autoUseLive: true,
            keys: { gemini: 'AIzaTestLiveKey123' },
            speak: false, voiceLoop: false, bargeIn: true,
            hearing: { engineMode: 'auto', preferredLang: 'auto', patienceMode: 'balanced' }
          },
          facts: [], notes: [], tasks: [], threads: []
        }));
      }
    });
    const w = dom.window;
    for (let i = 0; i < 60 && (!w.EvoxaUI || !w.EvoxaOpenTab || !w.EvoxaBridge); i++) await wait(60);
    await wait(250);
    const d = w.document;
    const $ = (id) => d.getElementById(id);

    // Settings -> Voice & Audio panel and honest background note
    $('btnNavSettings').click();
    await wait(60);
    w.EvoxaOpenTab('voice');
    await wait(80);
    const voicePanel = d.querySelector('.panel[data-panel="voice"]');
    assert(voicePanel && voicePanel.classList.contains('active'), 'Voice & Audio settings panel must open');
    assert(/Voice & Audio/.test(voicePanel.textContent), 'Panel must be titled Voice & Audio');
    assert($('voiceBackgroundNote') && /foreground service/.test($('voiceBackgroundNote').textContent),
      'Background restrictions must be shown honestly in settings');

    // Back to Chat: send a text turn
    $('btnNavChat').click();
    await wait(80);
    $('input').value = 'turn on the flashlight';
    $('btnSend').click();
    for (let i = 0; i < 60 && ($('btnSend').classList.contains('is-stop') || d.querySelectorAll('#messages .msg').length < 2); i++) await wait(100);
    await wait(300);
    const afterText = d.querySelectorAll('#messages .msg').length;
    assert(afterText >= 2, 'Text turn must add user + reply messages');

    // Start voice in the same Chat; transcript must persist into the same thread
    $('btnVoice').click();
    await wait(140);
    assert.strictEqual($('voicePanel').hidden, false, 'Chat mic must open integrated voice panel');
    assert(logs.voiceStarts.length >= 1, 'Voice session must start from Chat');
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 88, voiceMode: 'auto', state: 'LISTENING', legacyUiState: 'listening',
      statusLabel: 'Listening', micActive: true, activeMicOwner: 'pcm_live_stream', muted: false,
      setupAckReceived: true, activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
      liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta',
      liveConnectionMethod: 'BidiGenerateContent', transport: 'bidi_generate_content_websocket',
      duplexPolicy: 'aec_full_duplex', fullDuplexVerified: true, voiceSessionActive: true
    }));
    await wait(60);
    assert($('btnVoice').classList.contains('listening'), 'Mic must show listening state');
    assert(/Listening/.test($('voiceState').textContent), 'Centered Listening pill must show the listening state');
    assert.strictEqual($('btnVoiceLabel').textContent, 'Listening', 'Composer Voice pill must mirror the listening state');
    w.EvoxaNativeEvent('liveTranscript', JSON.stringify({ text: 'voice note in the same thread', final: true }));
    await wait(400);
    const stored = JSON.parse(w.localStorage.getItem('evoxa.store.v1'));
    const active = (stored.threads || []).find((t) => t.id === stored.activeThreadId);
    assert(active && active.messages && active.messages.length >= 3,
      'Voice transcript and text turns must share the active conversation thread');
    assert(active.messages.some((m) => /voice note in the same thread/.test(m.content || '')),
      'Voice transcript must be persisted in thread history');
    assert(active.messages.some((m) => /flashlight/i.test(m.content || '')),
      'Earlier text turn must remain in the same thread');

    // Lifecycle interruption event pauses UI and surfaces reason
    w.EvoxaNativeEvent('voiceLifecycle', JSON.stringify({ interrupted: true, reason: 'phone_call', detail: 'Phone call in progress.' }));
    await wait(80);
    assert.strictEqual($('voiceErrorBanner').hidden, false, 'Lifecycle interruption must show the Chat voice banner');
    assert(/phone call/i.test($('voiceErrTitle').textContent), 'Banner must explain the phone-call interruption');
    assert(!$('btnVoice').classList.contains('listening'), 'Interruption must clear the listening mic indicator');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('UNIFIED VOICE 10.3 TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('UNIFIED VOICE 10.3 TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
