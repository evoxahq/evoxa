/* EVOXA 10.3 — Integrated Chat Voice Sheet + AI & Models Destination Verification Suite */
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

function read(rel) { return fs.readFileSync(path.join(PROJ, rel), 'utf8'); }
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
  const { server, url } = await serve();
  try {
    // 1. STATIC STRUCTURE CHECKS
    const html = read('app/assets/index.html');
    const css = read('app/assets/css/app.css');
    assert(!/id="viewVoice"|data-dest-view="voice"|data-dest="voice"|id="btnNavVoice"/.test(html),
      'Old Voice destination/nav must be replaced');
    assert(/id="viewModels"[^>]*data-dest-view="models"/.test(html.replace(/\s+/g, ' ').replace(/data-dest-view="models" id="viewModels"/, 'id="viewModels" data-dest-view="models"')) ||
      /data-dest-view="models"[^>]*id="viewModels"/.test(html), 'AI & Models destination must exist');
    assert(/id="btnNavModels"[^>]*data-dest="models"/.test(html), 'Bottom nav must target AI & Models');
    assert(/\.voice-panel\s*\{[\s\S]*?position:\s*relative/.test(css), 'Voice panel must be an inline relative panel inside Chat');
    assert(!/\.voice-panel\s*\{[^}]*position:\s*fixed/.test(css), 'Voice panel must NOT be a fixed full-screen overlay/page');
    assert(!/id="btnMic"/.test(html), 'Old composer mic button must be removed completely');
    assert(/id="btnVoice"[^>]*aria-controls="voicePanel"/.test(html), 'Dedicated composer Voice button must control the inline panel');
    assert(/\.voice-panel\s*\{[^}]*max-height:\s*none/.test(css) && !/\.voice-panel\s*\{[^}]*overflow-y:\s*auto/.test(css), 'Voice panel must size to content with NO internal scrolling');

    // 2. RUNTIME
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(e.message));
    vc.on('error', (...a) => errors.push(a.join(' ')));

    const logs = { voiceStarts: [], voiceStops: [], configures: [], hearingStarts: [], hearingStops: 0 };
    let winMain = null;
    const native = {
      ping: () => 'pong',
      info: () => JSON.stringify({ model: 'Pixel Test', android: '14', sdk: 34, battery: 90, ramFree: 4096, storageFree: 42, network: 'wifi', timezone: 'Asia/Kolkata', tts: true, speech: true }),
      voices: () => '[]',
      voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, listening: false, systemStt: false }),
      requestMic: () => 'granted',
      hasMic: () => true,
      copy: () => {}, paste: () => '',
      setSystemBarsLight: () => {}, commandBar: () => {}, keepAwake: () => {}, vibrate: () => {},
      configureTts: () => {}, setBargeIn: () => {}, setContinuous: () => {}, setSystemStt: () => {},
      speak: () => {}, stopSpeak: () => {}, stopSpeaking: () => {}, wake: () => {}, pauseWake: () => {},
      hearingConfigure: (raw) => {
        const o = JSON.parse(raw || '{}');
        logs.configures.push(o);
        return JSON.stringify({
          micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true,
          state: 'idle', uiSource: 'chat_composer', engineMode: o.engineMode || 'auto',
          audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true }
        });
      },
      hearingStart: (src, wake, hf) => { logs.hearingStarts.push({ src, wake: !!wake, hf: !!hf }); return 'started'; },
      hearingStop: () => { logs.hearingStops++; return true; },
      hearingDiagnostics: () => JSON.stringify({
        micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true,
        uiSource: 'chat_composer', state: 'idle', engineMode: 'auto',
        audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true }
      }),
      voiceModels: () => JSON.stringify(REGISTRY),
      voiceSessionConfigure: (raw) => {
        const cfg = JSON.parse(raw || '{}');
        logs.configures.push(cfg);
        return JSON.stringify(liveStatus(cfg.voiceMode || 'auto', 'IDLE'));
      },
      voiceStartSession: (ui, cont) => {
        logs.voiceStarts.push({ ui, cont: !!cont });
        return JSON.stringify(Object.assign(liveStatus('auto', 'INITIALIZING'), {
          sessionId: 77, activeTransport: 'live_audio_bidi', voiceSessionActive: true
        }));
      },
      voiceStopSession: (reason) => { logs.voiceStops.push(String(reason || 'user_stop')); },
      voiceInterrupt: () => {}, voiceSetMuted: () => {}, voiceLiveToolResult: () => {},
      httpStart: () => JSON.stringify({ ok: true }), httpAbort: () => {}
    };

    const dom = await JSDOM.fromURL(url + '/index.html', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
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
    winMain = dom.window;
    for (let i = 0; i < 60 && (!winMain.EvoxaUI || !winMain.EvoxaOpenTab || !winMain.EvoxaBridge); i++) await wait(60);
    await wait(250);
    const w = winMain;
    const d = w.document;
    const $ = (id) => d.getElementById(id);

    const dupIds = Array.from(d.querySelectorAll('[id]')).map((e) => e.id).filter((id, i, arr) => arr.indexOf(id) !== i);
    assert.deepStrictEqual(Array.from(new Set(dupIds)), [], 'No duplicate IDs allowed after canonical brain-panel mounting');

    // 3. NAV: Voice replaced by AI & Models, exactly 5 destinations
    const navBtns = Array.from(d.querySelectorAll('#dock .nav-btn'));
    assert.strictEqual(navBtns.length, 5, 'Bottom nav must have exactly 5 destinations');
    assert.deepStrictEqual(navBtns.map((b) => b.dataset.dest), ['chat', 'models', 'web', 'activity', 'settings']);
    assert.strictEqual($('btnNavVoice'), null, 'Old Voice nav button must not exist');
    assert.strictEqual($('viewVoice'), null, 'Old Voice destination must not exist');
    assert.ok($('btnNavModels'), 'AI & Models nav button must exist');
    assert.ok($('viewModels'), 'AI & Models destination must exist');
    assert.ok($('viewModels').contains($('modelsBrainMount')), 'AI & Models page must contain its brain mount');

    // 4. AI & MODELS DESTINATION: renders full brain content in the new page
    $('btnNavModels').click();
    await wait(100);
    assert.strictEqual(d.body.dataset.dest, 'models');
    assert.strictEqual($('viewModels').hidden, false, 'AI & Models view must show');
    assert($('btnNavModels').classList.contains('active'), 'AI nav button must be active');
    assert(/AI & Models/.test($('viewModels').textContent), 'AI & Models heading must render');
    assert($('modelsBrainMount').contains($('brainPanelContent')), 'Brain panel must mount into AI & Models page');
    ['localDeviceCard', 'localModelsList', 'providerList', 'agentBrainList', 'routingPolicy', 'customEpSection', 'customList', 'btnAddCustom'].forEach((id) => {
      assert.ok($(id), 'AI & Models page missing #' + id);
      assert.ok($('modelsBrainMount').contains($(id)), '#' + id + ' must be inside AI & Models page');
    });
    assert.strictEqual(Array.from(d.querySelectorAll('#brainPanelContent')).length, 1, 'Exactly one canonical brain panel node');

    // 5. SETTINGS STILL HAS AI & MODELS PANEL (same canonical node moved, never duplicated)
    $('btnNavSettings').click();
    await wait(100);
    assert.strictEqual(d.body.dataset.dest, 'settings');
    assert($('settingsBrainMount').contains($('brainPanelContent')), 'Brain panel must move back into Settings');
    assert.strictEqual(Array.from(d.querySelectorAll('#brainPanelContent')).length, 1, 'Brain panel must not duplicate in Settings');
    const brainTab = d.querySelector('#tabs .tab-btn[data-tab="brain"]');
    assert.ok(brainTab, 'Settings must keep the AI & Models (brain) category');
    brainTab.click();
    await wait(60);
    assert($('settingsBrainMount').classList.contains('active'), 'Settings brain panel must activate');
    assert($('settingsBrainMount').contains($('localModelsList')), 'Settings AI & Models controls must remain available');
    assert.strictEqual($('settingsBrainMount').contains($('brainPanelContent')), true);

    // Back to AI & Models page moves the same canonical node again
    $('btnNavModels').click();
    await wait(80);
    assert($('modelsBrainMount').contains($('brainPanelContent')), 'Brain panel must return to AI & Models page');
    assert.strictEqual(Array.from(d.querySelectorAll('#brainPanelContent')).length, 1);

    // EvoxaOpenTab aliases
    w.EvoxaOpenTab('models');
    await wait(40);
    assert.strictEqual(d.body.dataset.dest, 'models', 'EvoxaOpenTab(models) must open AI & Models page');
    w.EvoxaOpenTab('voice');
    await wait(80);
    assert.strictEqual(d.body.dataset.dest, 'settings', 'EvoxaOpenTab(voice) stays compatible and opens Voice settings');
    assert(d.querySelector('.panel[data-panel="voice"]').classList.contains('active'), 'Voice settings panel must activate');

    // 6. INLINE VOICE PANEL INSIDE CHAT (no separate voice page)
    $('btnNavChat').click();
    await wait(80);
    assert.strictEqual(d.body.dataset.dest, 'chat');
    assert($('viewChat').contains($('voicePanel')), 'Voice panel must live inside Chat view');
    assert.strictEqual($('voicePanel').hidden, true, 'Voice panel must start hidden');
    // Reference-only panel: waveform + Listening pill + four controls (+ error overlay, close, tap target)
    ['voiceBigMic', 'voiceWaveform', 'voiceState', 'voiceErrorBanner', 'voiceMuteToggle',
      'voiceHandsFreeToggle', 'voiceSwitchLangBtn', 'voiceSettings2',
      'voiceInterrupt', 'voiceRetryBtn', 'voiceEcoBtn', 'voiceOfflineBtn', 'voicePanelClose'].forEach((id) => {
      assert.ok($('voicePanel').contains($(id)), 'Reference Voice feature #' + id + ' must be inside inline Chat voice panel');
    });
    // Everything else moved to Settings -> Voice & Audio (no scrolling panel)
    const settingsVoicePanel = d.querySelector('.panel[data-panel="voice"]');
    ['voiceModeBar', 'voiceTelemetryStrip', 'voiceTitle', 'voiceRuntimeMeta', 'voiceLiveTranscript',
      'voiceTurnFeed', 'voiceQuickLang', 'voiceEndSession', 'voiceMicBadge', 'voiceBrainBadge', 'voicePrivacyBadge'].forEach((id) => {
      assert.ok(!($('voicePanel') && $('voicePanel').contains($(id))), '#' + id + ' must NOT be inside the scrolling Chat voice panel');
      assert.ok(settingsVoicePanel.contains($(id)), '#' + id + ' must be moved into Settings Voice & Audio');
    });
    assert.deepStrictEqual(
      Array.from(d.querySelectorAll('#voiceModeBar .voice-mode-pill')).map((b) => b.dataset.voiceMode),
      ['auto', 'live', 'eco', 'offline'], 'All 4 voice mode pills must be preserved in Settings Voice & Audio');

    // Chat Voice button opens the inline panel in place and starts Live through the voice session manager in Auto+Live-ready
    $('btnVoice').click();
    await wait(140);
    assert.strictEqual($('voicePanel').hidden, false, 'Chat Voice button must open the inline voice panel in place');
    assert.strictEqual($('btnVoice').getAttribute('aria-expanded'), 'true', 'Voice button must report the panel as expanded');
    assert.strictEqual(d.body.dataset.dest, 'chat', 'Opening voice must stay on the Chat page (no separate voice page)');
    assert(d.body.classList.contains('voice-open'), 'Body must track voice panel open state');
    assert.strictEqual(logs.voiceStarts.length, 1, 'Auto Live-ready Chat mic must start EvoxaVoiceSessionManager session');
    assert.strictEqual(logs.voiceStarts[0].ui, 'chat_composer', 'Chat voice must use chat_composer uiSource');
    assert.strictEqual(logs.hearingStarts.length, 0, 'Live-routed Chat voice must not also start legacy STT');

    // Native LISTENING with active mic is reflected truthfully in Chat voice panel + mic button
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 77, voiceMode: 'auto', state: 'LISTENING', legacyUiState: 'listening',
      statusLabel: 'Listening', micActive: true, activeMicOwner: 'pcm_live_stream', muted: false,
      setupAckReceived: true, activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
      liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta',
      liveConnectionMethod: 'BidiGenerateContent', transport: 'bidi_generate_content_websocket',
      duplexPolicy: 'aec_full_duplex', fullDuplexVerified: true
    }));
    await wait(60);
    assert(/Mic Live/.test($('voiceMicBadge').textContent), 'Voice panel mic badge must show live microphone');
    assert($('btnVoice').classList.contains('listening'), 'Composer Voice button must reflect listening state');
    assert.strictEqual($('btnVoiceLabel').textContent, 'Listening', 'Composer Voice button label must show Listening state');
    assert(/gemini-live-1/.test($('voiceRuntimeMeta').textContent), 'Runtime meta must show selected Live model');

    // Closing the inline panel stops the active session and clears listening UI
    $('voicePanelClose').click();
    await wait(80);
    assert.strictEqual($('voicePanel').hidden, true, 'Close button must hide voice panel');
    assert(!d.body.classList.contains('voice-open'), 'Body class must clear on voice panel close');
    assert(logs.voiceStops.length >= 1, 'Closing active voice panel must stop native voice session');
    assert(!$('btnVoice').classList.contains('listening'), 'Closing voice panel must clear listening state');

    // Hardware back closes the voice panel before leaving Chat
    w.EvoxaUI.openVoice();
    await wait(40);
    assert.strictEqual($('voicePanel').hidden, false);
    assert.strictEqual(w.EvoxaUI.back(), true, 'Back must be consumed by open voice panel');
    assert.strictEqual($('voicePanel').hidden, true, 'Back must close voice panel');

    // Voice settings shortcut inside panel routes to Settings -> Voice
    w.EvoxaUI.openVoice();
    await wait(40);
    $('voiceSettings2').click();
    await wait(80);
    assert.strictEqual(d.body.dataset.dest, 'settings', 'Voice settings shortcut must open Settings');
    assert(d.querySelector('.panel[data-panel="voice"]').classList.contains('active'), 'Voice settings panel must activate');
    assert.strictEqual($('voicePanel').hidden, true, 'Voice panel must close when navigating away');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('EVOXA 10.3 INTEGRATED VOICE + AI & MODELS TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('INTEGRATED103 TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
