/* EVOXA — Device navigation must work in EVERY mode:
 * - Live declarations include nav_home/nav_back/nav_recents + screen tools.
 * - Native Live system instruction tells the model to CALL tools (never refuse).
 * - Typed/Eco/pill turns: deterministic nav fast-actions (no brain round trip).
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
for (const tool of ['nav_home', 'nav_back', 'nav_recents', 'tap_text', 'type_text', 'scroll_screen', 'see_screen', 'open_url']) {
  assert(new RegExp("name: '" + tool + "'").test(appJs), 'Live declarations must include tool ' + tool);
}
assert(/case 'tap_text':/.test(appJs) && /case 'see_screen':/.test(appJs), 'JS execTool must handle tap/see-screen Live calls');
assert(/capFast\('nav_home', \{\}\)/.test(appJs), 'Typed nav fast-action must exist for home');
const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/CALL the matching tool immediately/.test(mgr), 'Live instruction must tell the model to call tools');
assert(/Never say you cannot press buttons/.test(mgr), 'Live instruction must override the refusal persona');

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
    const capCalls = [];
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
      capability: (tool, json) => {
        capCalls.push({ tool, json: JSON.parse(json || '{}') });
        const msgs = { nav_home: 'Went home.', nav_back: 'Went back.', nav_recents: 'Opened recent apps.' };
        return JSON.stringify({ ok: true, message: msgs[tool] || 'Done.', data: {} });
      },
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

    async function sendText(text) {
      $('input').value = text;
      $('btnSend').click();
      await waitFor(() => bubbleTexts().length >= 2, 'reply for: ' + text);
      await wait(150);
    }

    await sendText('go home');
    assert.ok(capCalls.some((c) => c.tool === 'nav_home'), 'Typed "go home" must call nav_home capability deterministically');
    assert.ok(bubbleTexts().some((t) => /Went home/.test(t)), 'Reply must confirm the home action');
    assert.strictEqual(httpStarts, 0, 'Nav fast-action must not fall through to the brain');

    await sendText('go back');
    assert.ok(capCalls.some((c) => c.tool === 'nav_back'), 'Typed "go back" must call nav_back capability');

    await sendText('open recent apps');
    assert.ok(capCalls.some((c) => c.tool === 'nav_recents'), 'Typed "open recent apps" must call nav_recents capability');
    assert.strictEqual(httpStarts, 0, 'All nav commands must stay deterministic (no brain round trip)');

    assert.strictEqual(errors.length, 0, 'Zero JSDOM runtime errors expected: ' + JSON.stringify(errors));
    console.log('NAV MODE PARITY TESTS PASSED');
  } finally {
    if (server.closeAllConnections) server.closeAllConnections();
    server.close();
  }
  process.exit(0);
})().catch((e) => {
  console.error('NAV TEST FAILED:', e && e.stack ? e.stack : e);
  process.exit(1);
});
