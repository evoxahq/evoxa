/* EVOXA — Pill conversations must show in Chats; native tool fallback.
 * 1) Static: native journal + sink install + drain bridge + deterministic ids
 *    + manager native tool execution when no JS sink is present.
 * 2) Runtime: journal entries drained at boot merge into the active thread
 *    (no duplicates); an Eco needsReply entry triggers exactly one send
 *    without duplicating the user bubble (alreadyAdded).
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
  while (Date.now() - t0 < (timeoutMs || 6000)) {
    if (fn()) return true;
    await wait(50);
  }
  assert.fail('Timed out waiting for: ' + label);
}

// STATIC
const journal = read('app/src/ai/evoxa/app/voice/PillConversationJournal.java');
assert(/hasOtherSinks/.test(journal), 'Journal must only record when no JS sink is present');
assert(/liveAssistantFinal/.test(journal) && /liveTranscript/.test(journal), 'Journal must record Live user+assistant turns');
assert(/needsReply/.test(journal), 'Journal must flag Eco turns needing a deferred reply');
const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/hasOtherSinks\(EventSink self\)/.test(mgr), 'Manager must expose sink-presence queries');
assert(/executeNativeLiveTool/.test(mgr) && /EvoxaCapabilityRouter\.handle/.test(mgr), 'Manager must execute Live tools natively via the capability router');
assert(/isConsequentialNativeTool/.test(mgr) && /deliverLiveToolResult\(fSid, callId, name, result\)/.test(mgr), 'Native fallback must gate consequential tools and deliver results');
assert(/executeComputerUseAction/.test(mgr) && /inspectCurrentScreen/.test(mgr), 'Native fallback must support tap/screen-inspect via accessibility');
assert(/PillConversationJournal\.install/.test(read('app/src/ai/evoxa/app/EvoxaCore.java')), 'Core must install the journal sink');
assert(/drainPillJournal/.test(read('app/src/ai/evoxa/app/MainActivity.java')), 'Bridge must expose journal drain');
const appJs = read('app/assets/js/app.js');
assert(/lv_' \+ d\.sessionId \+ '_' \+ d\.turnId \+ '_user'/.test(appJs) || /'lv_' \+ d\.sessionId/.test(appJs), 'JS must persist live turns with deterministic ids matching the journal');
assert(/alreadyAdded/.test(appJs), 'JS send must support alreadyAdded for drained Eco turns');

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

(async () => {
  const now = Date.now();
  const journalEntries = [
    { id: 'lv_99_1_user', role: 'user', content: 'pill live question', ts: now - 3000, provider: '', model: '', state: 'Completed', needsReply: false },
    { id: 'lv_99_1_assistant', role: 'assistant', content: 'pill live answer', ts: now - 2000, provider: 'Gemini Live', model: 'gemini-live-1', state: 'Completed', needsReply: false },
    { id: 'lv_99_2_user', role: 'user', content: 'pill eco question', ts: now - 1000, provider: '', model: '', state: 'Completed', needsReply: true }
  ];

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
      drainPillJournal: () => JSON.stringify(journalEntries),
      hearingConfigure: () => JSON.stringify({ micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true, state: 'idle', uiSource: 'chat_composer', engineMode: 'auto', audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true } }),
      hearingStart: () => 'started', hearingStop: () => true,
      hearingDiagnostics: () => JSON.stringify({ micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true, uiSource: 'chat_composer', state: 'idle', engineMode: 'auto', audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true } }),
      voiceModels: () => JSON.stringify({ defaultModel: 'gemini-live-1', apiVersion: 'v1beta', transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent', models: [{ provider: 'google', modelId: 'gemini-live-1', apiVersion: 'v1beta', transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent', inputModalities: ['TEXT', 'AUDIO'], outputModalities: ['AUDIO', 'TEXT'], audioFormat: 'audio/pcm;rate=16000 -> audio/pcm;rate=24000', inputAudioFormat: 'audio/pcm;rate=16000', outputAudioFormat: 'audio/pcm;rate=24000', inputSampleRateHz: 16000, outputSampleRateHz: 24000, accountTierRequirements: 'free_and_paid', availabilityStatus: 'available', deprecationStatus: 'stable_ga', shutdownDate: '', lastVerificationTimestamp: '2026-12-18T00:00:00Z', selectableForBidi: true, bidiCompatible: true, isDefault: true, replacementModelId: '', incompatibilityReason: '' }] }),
      voiceSessionConfigure: () => JSON.stringify({ ok: true, voiceMode: 'auto', state: 'IDLE', liveModels: [], fallbackOptions: ['eco', 'offline'] }),
      voiceStartSession: () => JSON.stringify({ ok: true, voiceMode: 'auto', state: 'INITIALIZING', sessionId: 99, activeTransport: 'live_audio_bidi', voiceSessionActive: true, liveModels: [], fallbackOptions: [] }),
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
            provider: 'auto', routingPolicy: 'automatic', voiceMode: 'eco', autoUseLive: false,
            keys: {}, speak: false, voiceLoop: false, bargeIn: true,
            hearing: { engineMode: 'auto', preferredLang: 'auto', patienceMode: 'balanced' }
          },
          facts: [], notes: [], tasks: [], threads: [], messages: []
        }));
      }
    });
    const w = dom.window;
    for (let i = 0; i < 80 && (!w.EvoxaUI || !w.EvoxaBridge); i++) await wait(60);
    const d = w.document;

    await waitFor(() => d.querySelectorAll('#messages .msg .bubble').length >= 3, 'journal merge renders pill conversation');
    const domTexts = () => Array.from(d.querySelectorAll('#messages .msg .bubble')).map((b) => b.textContent.trim());
    assert.ok(domTexts().includes('pill live question'), 'Journaled Live user turn must appear in Chats');
    assert.ok(domTexts().includes('pill live answer'), 'Journaled Live assistant reply must appear in Chats');
    assert.strictEqual(domTexts().filter((t) => t === 'pill eco question').length, 1, 'Eco pill user turn must appear exactly once (alreadyAdded, no duplicate)');

    // The needsReply Eco turn must trigger exactly one send (assistant reply follows).
    await waitFor(() => {
      const bots = Array.from(d.querySelectorAll('#messages .msg.bot .bubble')).map((b) => b.textContent.trim());
      return bots.length >= 2; // live answer + eco reply
    }, 'eco needsReply triggers a reply on drain');
    assert.strictEqual(domTexts().filter((t) => t === 'pill eco question').length, 1, 'Eco user bubble must not duplicate after reply');

    // Draining again (visibility) must be idempotent.
    w.document.dispatchEvent(new w.Event('visibilitychange'));
    await wait(400);
    assert.strictEqual(domTexts().filter((t) => t === 'pill live answer').length, 1, 'Re-drain must not duplicate journal entries');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('PILL JOURNAL TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('PILL JOURNAL TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
