/* EVOXA — Layout-command anchoring + cross/close icon taps + honest screen reads.
 * Regressions from field transcript:
 *  - "Describe the full screen..." was hijacked by the fullscreen fast-action.
 *  - "Click the cross button/icon" failed dispatch (no close synonyms).
 *  - Unlabeled icons were guessed as search/cast instead of reported honestly.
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
const appJs = read('app/assets/js/app.js');
assert(/isLayoutCmd/.test(appJs) && /layoutFullRe/.test(appJs), 'Layout commands must be anchored whole-utterance matches');
assert(!/if \(\/\\bfull \?screen\\b\|/.test(appJs), 'Old substring fullscreen hijack must be gone');
const matcher = read('app/src/ai/evoxa/app/computeruse/EvoxaElementMatcher.java');
assert(/close-synonym-exact/.test(matcher), 'Matcher must resolve cross/close icon synonyms');
const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/put\("id", n\.shortId\(\)\)/.test(mgr), 'see_screen must include resource ids for unlabeled icons');
assert(/instead of guessing it is search, cast/.test(mgr), 'Live instruction must forbid guessing unlabeled icons');
assert(/without narrating before the tool result/.test(mgr), 'Live instruction must suppress pre-tool narration');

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
  const { server, url } = await serve();
  try {
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push(e.message));
    vc.on('error', (...a) => errors.push(a.join(' ')));
    let httpStarts = 0;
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
      capability: (tool, json) => JSON.stringify({ ok: true, message: 'Done.', data: {} }),
      hearingConfigure: () => JSON.stringify({ micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true, state: 'idle', uiSource: 'chat_composer', engineMode: 'auto', audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true } }),
      hearingStart: () => 'started', hearingStop: () => true,
      hearingDiagnostics: () => JSON.stringify({ micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: true, uiSource: 'chat_composer', state: 'idle', engineMode: 'auto', audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', fullDuplexSupported: true } }),
      voiceModels: () => JSON.stringify({ defaultModel: 'gemini-live-1', apiVersion: 'v1beta', transport: 'bidi_generate_content_websocket', connectionMethod: 'BidiGenerateContent', models: [] }),
      voiceSessionConfigure: () => JSON.stringify({ ok: true, voiceMode: 'eco', state: 'IDLE', liveModels: [], fallbackOptions: ['offline'] }),
      voiceStartSession: () => JSON.stringify({ ok: true, voiceMode: 'eco', state: 'INITIALIZING', sessionId: 7, voiceSessionActive: true, liveModels: [], fallbackOptions: [] }),
      voiceStopSession: () => {}, voiceInterrupt: () => {}, voiceSetMuted: () => {}, voiceLiveToolResult: () => {},
      drainPillJournal: () => '[]',
      httpStart: () => { httpStarts++; return JSON.stringify({ ok: true }); }, httpAbort: () => {}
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
    for (let i = 0; i < 80 && (!w.EvoxaUI); i++) await wait(60);
    await wait(300);
    const d = w.document;
    const $ = (id) => d.getElementById(id);
    const bubbleTexts = () => Array.from(d.querySelectorAll('#messages .msg .bubble')).map((b) => b.textContent.trim());

    // A pure layout command still works deterministically (no brain round trip).
    const httpBefore0 = httpStarts;
    $('input').value = 'fullscreen';
    $('btnSend').click();
    await waitFor(() => bubbleTexts().length >= 2, 'layout command reply');
    await wait(200);
    assert.strictEqual(httpStarts, httpBefore0, 'Pure layout command must stay deterministic (no http)');
    assert.ok(bubbleTexts().some((t) => /3D companion is off|Chat expanded/.test(t)), 'Pure fullscreen command must produce the layout response');

    // Descriptive request mentioning "full screen" must NOT be hijacked by layout fast-action.
    const httpBefore = httpStarts;
    $('input').value = 'Describe the full screen in detail that what are your seeing, all texts, buttons, elements, icons, etc. everything';
    $('btnSend').click();
    await waitFor(() => httpStarts > httpBefore || bubbleTexts().length >= 4, 'describe request reaches the brain');
    await wait(300);
    assert.ok(!bubbleTexts().some((t) => /3D companion is off/.test(t)), 'Describe request must not trigger the layout unavailable message');
    assert.ok(httpStarts > httpBefore, 'Describe request must fall through to the brain (http started)');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('LAYOUT+TAP REGRESSION TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('LAYOUT+TAP TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
