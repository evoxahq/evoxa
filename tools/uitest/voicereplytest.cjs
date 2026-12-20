/* EVOXA — Live voice assistant replies must ALL reach the chat, complete.
 * Regression: native wiped the transcript builder at playback start and JS
 * only persisted at session end, so spoken replies vanished except the last
 * turn's tail ("Okay, take care" -> stored "care!").
 * Fix under test: per-turn liveAssistantFinal from native + JS persist on
 * final/LISTENING/INTERRUPTED, delta-accumulated per turn, exactly once.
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
  while (Date.now() - t0 < (timeoutMs || 5000)) {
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
const LISTENING = {
  sessionId: 99, voiceMode: 'auto', state: 'LISTENING', legacyUiState: 'listening',
  statusLabel: 'Listening', micActive: true, activeMicOwner: 'pcm_live_stream', muted: false,
  setupAckReceived: true, activeTransport: 'live_audio_bidi', liveModelRuntime: 'gemini-live-1',
  liveModelConfigured: 'gemini-live-1', liveApiVersion: 'v1beta', liveConnectionMethod: 'BidiGenerateContent',
  transport: 'bidi_generate_content_websocket', duplexPolicy: 'aec_full_duplex', fullDuplexVerified: true,
  voiceSessionActive: true
};

(async () => {
  // STATIC: native must not wipe transcript at playback start; must emit per-turn final.
  const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
  const pbSeg = mgr.slice(mgr.indexOf('onPlaybackStarted'), mgr.indexOf('onPlaybackLevel'));
  assert(!/currentAssistantResponse\.setLength\(0\)/.test(pbSeg), 'onPlaybackStarted must NOT wipe the transcript builder');
  assert((mgr.match(/emitAssistantFinalLocked\(sid,/g) || []).length >= 2, 'Native must emit assistant final on turnComplete and interruption');
  assert(/"liveAssistantFinal"/.test(mgr), 'Native must emit liveAssistantFinal bridge event');
  const appSrc = read('app/assets/js/app.js');
  assert(/B\.on\('liveAssistantFinal'/.test(appSrc), 'JS must handle liveAssistantFinal per turn');
  assert(/persistLiveAssistantBuffer\(st\);[\s\S]{0,40}S\.liveSessionActive = sessionActive \|\| !!S\.liveSessionActive && liveIsTransport;[\s\S]{0,200}stateName === 'LISTENING'/g.test(appSrc) || /stateName === 'LISTENING'\) \{\s*\/\/ A finished assistant turn/.test(appSrc), 'JS must persist assistant buffer on LISTENING transition');

  const { server, url } = await serve();
  try {
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(e.message));
    vc.on('error', (...a) => errors.push(a.join(' ')));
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
      voiceStartSession: () => JSON.stringify(Object.assign(liveStatus('auto', 'INITIALIZING'), { sessionId: 99, activeTransport: 'live_audio_bidi', voiceSessionActive: true })),
      voiceStopSession: () => {}, voiceInterrupt: () => {}, voiceSetMuted: () => {}, voiceLiveToolResult: () => {},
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
          facts: [], notes: [], tasks: [], threads: [], messages: []
        }));
      }
    });
    const w = dom.window;
    for (let i = 0; i < 80 && (!w.EvoxaUI || !w.EvoxaBridge); i++) await wait(60);
    await wait(300);
    const d = w.document;
    const $ = (id) => d.getElementById(id);

    function storedMessages() {
      try {
        const store = JSON.parse(w.localStorage.getItem('evoxa.store.v1'));
        const th = (store.threads || []).find((t) => t.id === store.activeThreadId) || (store.threads || [])[0];
        return th ? (th.messages || []) : (store.messages || []);
      } catch (e) { return []; }
    }
    const texts = () => storedMessages().map((m) => String(m.content || ''));
    const countExact = (t) => texts().filter((x) => x === t).length;
    const ev = (type, obj) => w.EvoxaNativeEvent(type, JSON.stringify(obj));

    $('btnVoice').click();
    await wait(150);
    assert.strictEqual($('voicePanel').hidden, false, 'Voice panel must open');
    ev('voiceSessionState', LISTENING);
    await wait(60);

    async function turn(turnId, userText, chunks, finalText, interrupted, expectedAssistant) {
      ev('liveTranscript', { sessionId: 99, turnId, text: userText, final: true });
      await wait(30);
      let cum = '';
      for (const delta of chunks) {
        cum += delta;
        ev('liveAssistantChunk', { sessionId: 99, turnId, delta, fullText: cum, runtimeModelId: 'gemini-live-1' });
        await wait(20);
      }
      if (finalText !== null && finalText !== undefined) {
        ev('liveAssistantFinal', { sessionId: 99, turnId, text: finalText, interrupted: !!interrupted, runtimeModelId: 'gemini-live-1' });
        await wait(30);
      }
      ev('voiceSessionState', LISTENING);
      await waitFor(() => countExact(expectedAssistant) >= 1, 'assistant reply persisted: ' + expectedAssistant);
      await wait(250); // give any duplicate persist a chance to appear (must not)
      assert.strictEqual(countExact(expectedAssistant), 1, 'Assistant reply must persist exactly once: ' + expectedAssistant);
    }

    // Turn 1 + 2: normal finals — the reported "Okay, take care" truncation case.
    await turn(1, 'hello there', ['Hello, ', 'nice to meet you.'], 'Hello, nice to meet you.', false, 'Hello, nice to meet you.');
    await turn(2, 'Okay.', ['Okay, ', 'take care!'], 'Okay, take care!', false, 'Okay, take care!');
    assert.strictEqual(countExact('care!'), 0, 'Reply must never be truncated to its tail');
    assert.strictEqual(countExact('take care!'), 0, 'Reply must never lose its head');

    // Turn 3: final event lost — LISTENING-transition fallback must still persist.
    await turn(3, 'another one', ['Fallback ', 'reply persisted.'], null, false, 'Fallback reply persisted.');

    // Turn 4: interrupted — partial reply persists once, marked Interrupted.
    await turn(4, 'interrupt me', ['Partial ', 'reply'], 'Partial reply', true, 'Partial reply');
    const partial = storedMessages().find((m) => m.role === 'assistant' && m.content === 'Partial reply');
    assert(partial && partial.state === 'Interrupted', 'Interrupted reply must persist with Interrupted state');

    // Full ordering: every user utterance AND every assistant reply, in order.
    const expected = [
      ['user', 'hello there'], ['assistant', 'Hello, nice to meet you.'],
      ['user', 'Okay.'], ['assistant', 'Okay, take care!'],
      ['user', 'another one'], ['assistant', 'Fallback reply persisted.'],
      ['user', 'interrupt me'], ['assistant', 'Partial reply']
    ];
    const actual = storedMessages()
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => [m.role, String(m.content || '')]);
    assert.deepStrictEqual(actual, expected, 'Chat must contain every voice turn in order, complete');

    // And they must be visible DOM bubbles, not just stored.
    const domTexts = Array.from(d.querySelectorAll('#messages .msg .bubble')).map((b) => b.textContent.trim());
    for (const [, t] of expected) assert.ok(domTexts.includes(t), 'DOM bubble missing: ' + t);

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('VOICE REPLY PERSISTENCE TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('VOICE REPLY TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
