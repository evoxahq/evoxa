/* EVOXA — Chat scroll pinning regression:
 * - App opens at the MOST RECENT message (bottom), even as layout settles.
 * - Opening the voice panel moves chats above it (re-pins to newest).
 * - New messages while the panel is open auto-scroll and stay visible.
 * - Closing the panel re-pins to newest.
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
async function waitFor(fn, label, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < (timeoutMs || 4000)) {
    if (fn()) return true;
    await wait(50);
  }
  assert.fail('Timed out waiting for: ' + label);
}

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
const REGISTRY = { defaultModel: 'gemini-live-1', apiVersion: 'v1beta', transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent', models: [LIVE_MODEL] };
const liveStatus = (mode, state) => ({
  ok: true, voiceMode: mode || 'auto', state: state || 'IDLE',
  liveModels: [LIVE_MODEL], defaultLiveModel: 'gemini-live-1',
  liveApiVersion: 'v1beta', liveTransport: 'bidi_generate_content_websocket',
  liveConnectionMethod: 'BidiGenerateContent', liveModelConfigured: 'gemini-live-1',
  liveModelRuntime: '', setupAckReceived: false, activeTransport: 'idle', fallbackOptions: ['eco', 'offline']
});

(async () => {
  // STATIC: settle pins + resize observer + panel pins exist
  const appSrc = read('app/assets/js/app.js');
  assert(/\[90, 320, 750, 1200\]/.test(appSrc), 'scrollChat must re-pin while layout settles');
  assert(/ResizeObserver/.test(appSrc) && /chatResizeObs/.test(appSrc), 'Messages resize observer must keep newest visible');
  assert(/MutationObserver/.test(appSrc) && /chatMutObs/.test(appSrc), 'Chat mutations must re-pin while following (streaming/previews/late growth)');
  assert(/followBottom/.test(appSrc), 'Voice follow-bottom mode must survive atBottom clobbering');
  assert(/voice-wave-decor/.test(read('app/assets/index.html')), 'Elegant ribbon decor SVG must sit behind the waveform');
  const openSeg = appSrc.slice(appSrc.indexOf('function openVoicePanel'), appSrc.indexOf('function closeVoicePanel'));
  assert(/chatNearBottom\(\)/.test(openSeg) && /scrollChat\(true, true\)/.test(openSeg), 'Opening voice panel must re-pin chats above it');
  const closeSeg = appSrc.slice(appSrc.indexOf('function closeVoicePanel'), appSrc.indexOf('function setState'));
  assert(/scrollChat\(true, true\)/.test(closeSeg), 'Closing voice panel must re-pin to newest');

  const seedMsgs = [];
  for (let i = 1; i <= 8; i++) {
    seedMsgs.push({ id: 'seed_u' + i, role: 'user', content: 'seed question ' + i, ts: Date.now() - (8 - i) * 60000 });
    seedMsgs.push({ id: 'seed_a' + i, role: 'assistant', content: 'seed answer ' + i, ts: Date.now() - (8 - i) * 60000 + 1000, state: 'Completed' });
  }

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
      requestMic: () => 'granted', hasMic: () => true,
      torch: () => JSON.stringify({ ok: true, on: true }),
      copy: () => {}, paste: () => '', setSystemBarsLight: () => {}, commandBar: () => {}, keepAwake: () => {}, vibrate: () => {},
      configureTts: () => {}, setBargeIn: () => {}, setContinuous: () => {}, setSystemStt: () => {},
      speak: () => {}, stopSpeak: () => {}, stopSpeaking: () => {}, wake: () => {}, pauseWake: () => {},
      hearingConfigure: () => JSON.stringify({ micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true, state: 'idle', uiSource: 'chat_composer', engineMode: 'auto', audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true } }),
      hearingStart: () => 'started', hearingStop: () => true,
      hearingDiagnostics: () => JSON.stringify({ micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true, uiSource: 'chat_composer', state: 'idle', engineMode: 'auto', audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true } }),
      voiceModels: () => JSON.stringify(REGISTRY),
      voiceSessionConfigure: (raw) => { const cfg = JSON.parse(raw || '{}'); return JSON.stringify(liveStatus(cfg.voiceMode || 'auto', 'IDLE')); },
      voiceStartSession: (ui, cont) => { logs.voiceStarts.push({ ui, cont: !!cont }); return JSON.stringify(Object.assign(liveStatus('auto', 'INITIALIZING'), { sessionId: 99, activeTransport: 'live_audio_bidi', voiceSessionActive: true })); },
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
          messages: seedMsgs, facts: [], notes: [], tasks: [], threads: []
        }));
      }
    });
    const w = dom.window;
    for (let i = 0; i < 80 && (!w.EvoxaUI || !w.EvoxaBridge); i++) await wait(60);
    await wait(300);
    const d = w.document;
    const $ = (id) => d.getElementById(id);
    const msgEl = $('messages');
    assert(msgEl, '#messages must exist');
    assert(d.querySelectorAll('#messages .msg').length >= 8, 'Seeded history must render');

    // Mock layout metrics (JSDOM has no layout): SH grows as content grows, CH shrinks when panel opens.
    let SH = 2000, CH = 400;
    Object.defineProperty(msgEl, 'scrollHeight', { configurable: true, get: () => SH });
    Object.defineProperty(msgEl, 'clientHeight', { configurable: true, get: () => CH });
    msgEl.scrollTop = 0;

    // 1) App open: most recent chat (bottom) — load/fonts/settle pin
    w.dispatchEvent(new w.Event('load'));
    await waitFor(() => msgEl.scrollTop === SH, 'initial bottom pin after load');
    assert.strictEqual(msgEl.scrollTop, SH, 'Chat must open at the most recent message (bottom)');

    // Late layout settle (insets/avatar/previews) must not strand the user mid-thread.
    msgEl.scrollTop = 500; // simulate growth leaving viewport mid-thread while still flagged at-bottom
    w.dispatchEvent(new w.Event('resize'));
    await waitFor(() => msgEl.scrollTop === SH, 'settle re-pin after resize');
    assert.strictEqual(msgEl.scrollTop, SH, 'Resize/settle must re-pin to bottom');

    // 2) Voice panel opens: messages move above it (viewport shrinks, newest stays visible)
    CH = 140;               // panel + shrunk stage eat ~260px of chat height
    msgEl.scrollTop = 1000; // stale mid position left behind by the shrink
    $('btnVoice').click();
    await wait(120);
    assert.strictEqual($('voicePanel').hidden, false, 'Voice panel must open from composer Voice button');
    await waitFor(() => msgEl.scrollTop === SH, 're-pin when voice panel opens');
    assert.strictEqual(msgEl.scrollTop, SH, 'Chats must move above the panel, newest visible');

    // Mark the mock Live session active so final transcripts persist as chat messages
    w.EvoxaNativeEvent('voiceSessionState', JSON.stringify({
      sessionId: 99, voiceMode: 'auto', state: 'LISTENING', legacyUiState: 'listening',
      statusLabel: 'Listening', micActive: true, activeMicOwner: 'pcm_live_stream', muted: false,
      setupAckReceived: true, activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
      liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta', liveConnectionMethod: 'BidiGenerateContent',
      transport: 'bidi_generate_content_websocket', duplexPolicy: 'aec_full_duplex', fullDuplexVerified: true,
      voiceSessionActive: true
    }));
    await wait(80);

    // 3) Ongoing conversation while panel open auto-scrolls in real time
    SH = 2450; // new message content grew the thread
    w.EvoxaNativeEvent('liveTranscript', JSON.stringify({ text: 'ongoing voice message while panel open', final: true }));
    await waitFor(() => msgEl.scrollTop === SH && $('voicePanel').hidden === false, 'auto-scroll for ongoing message with panel open');
    assert.strictEqual(msgEl.scrollTop, SH, 'New messages must auto-scroll and stay above the open panel');
    assert.strictEqual($('voicePanel').hidden, false, 'Panel must stay open during ongoing conversation');

    // 4) Closing the panel re-pins to newest in the restored viewport
    CH = 400;
    msgEl.scrollTop = 1200;
    $('voicePanelClose').click();
    await wait(80);
    assert.strictEqual($('voicePanel').hidden, true, 'Panel must hide on close');
    await waitFor(() => msgEl.scrollTop === SH, 're-pin when voice panel closes');
    assert.strictEqual(msgEl.scrollTop, SH, 'Closing panel must return to most recent message');

    // 5) Follow mode: at-bottom flag clobbered right after open + late DOM growth
    //    (previews/streaming paints) must still re-pin via MutationObserver.
    CH = 140;
    msgEl.scrollTop = 1000;
    $('btnVoice').click();
    await wait(120);
    assert.strictEqual($('voicePanel').hidden, false, 'Voice panel must reopen for follow-mode check');
    await waitFor(() => msgEl.scrollTop === SH, 're-pin on reopen');
    msgEl.scrollTop = 1500;
    msgEl.dispatchEvent(new w.Event('scroll')); // clobbers atBottom, followBottom must survive (pin guard)
    await wait(30);
    SH = 2750; // late content growth, no app scroll call involved
    const late = d.createElement('div');
    late.textContent = 'late preview growth';
    msgEl.appendChild(late);
    await waitFor(() => msgEl.scrollTop === SH, 'MutationObserver re-pin after late growth');
    assert.strictEqual($('voicePanel').hidden, false, 'Panel must stay open while following');
    $('voicePanelClose').click();
    await wait(80);
    assert.strictEqual($('voicePanel').hidden, true, 'Panel must hide at cleanup');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('CHAT SCROLL PINNING TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('CHAT SCROLL TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
