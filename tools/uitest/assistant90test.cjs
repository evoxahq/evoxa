/* EVOXA 9.0 — Full Local AI + Native Android Digital Assistant Verification Suite */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const PROJ = path.resolve(__dirname, '../..');
const ROOT = path.resolve(PROJ, 'app/assets');
const SRC = path.resolve(PROJ, 'app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.woff2': 'font/woff2'
};

function read(rel) {
  return fs.readFileSync(path.resolve(PROJ, rel), 'utf8');
}

function serve() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const u = decodeURIComponent(req.url.split('?')[0]);
      const f = u === '/' ? 'index.html' : u.replace(/^\//, '');
      let hit = null;
      for (const base of ROOTS) {
        const candidate = path.join(base, f);
        if (candidate.startsWith(base) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          hit = candidate;
          break;
        }
      }
      if (!hit) { res.writeHead(404); res.end('missing'); return; }
      const ext = path.extname(hit);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(hit).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, url: 'http://127.0.0.1:' + s.address().port }));
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function makeInstalledCatalog() {
  return {
    nativeAvailable: true,
    engine: 'llama.cpp',
    loadedModelId: 'qwen35-2b-q4',
    device: { totalRamMb: 8192, availRamMb: 4400, ramTierGb: 8, freeStorageBytes: 12000 * 1024 * 1024, cpuCores: 8, abis: 'arm64-v8a', nativeAvailable: true },
    models: [
      {
        id: 'qwen35-2b-q4', name: 'Qwen3.5 2B', quantization: 'Q4_K_M',
        ramTierGb: 6, state: 'ready', installed: true, loaded: true, active: true,
        supportsTools: true, supportsVision: false, defaultCtx: 4096
      }
    ]
  };
}

function makeNativeStub(opts) {
  opts = opts || {};
  const nativeLogs = {
    roleRequested: 0,
    openSettingsCount: 0,
    batteryCount: 0,
    invokeOverlayCalls: [],
    llmGenerateCalls: [],
    llmStopCount: 0,
    stopSpeakCount: 0,
    httpStarts: [],
    httpAborts: [],
    configuredPrefs: [],
    alarms: [],
    screenReqCount: 0,
    camReqCount: 0,
    expandedCalls: [],
    dismissCalls: [],
    openFullAppTabs: []
  };
  const assistState = {
    isDefaultAssistant: false,
    roleAvailable: true,
    currentDefaultLabel: 'Google',
    voiceInteractionServiceBound: false,
    sessionActive: false,
    micGranted: true,
    cameraGranted: true,
    screenContextSupported: true,
    screenAssistReady: true,
    wakeEnabled: false,
    wakePhrase: 'Hey EVOXA',
    autoSpeak: true,
    allowScreen: true,
    allowCamera: true,
    batteryOptimizationIgnored: false,
    hotwordLimitationNote: 'Hardware hotword limited; foreground wake service supported.'
  };

  let winRef = null;
  const native = {
    _logs: nativeLogs,
    _state: assistState,
    setWindow: (w) => { winRef = w; },
    ping: () => 'pong',
    isAssistantOverlay: () => !!opts.overlay,
    info: () => JSON.stringify({ model: 'Pixel Test', android: '14', sdk: 34, battery: 90, ramFree: 4096, storageFree: 42, network: 'wifi', timezone: 'Asia/Kolkata', tts: true, speech: true }),
    deviceInfo: () => native.info(),
    voices: () => '[]',
    listen: () => { if (winRef && winRef.EvoxaNativeEvent) winRef.EvoxaNativeEvent('stt', JSON.stringify({ state: 'listening' })); },
    stopListening: () => { if (winRef && winRef.EvoxaNativeEvent) winRef.EvoxaNativeEvent('stt', JSON.stringify({ state: 'idle' })); },
    speak: () => { },
    stopSpeak: () => { nativeLogs.stopSpeakCount++; },
    stopSpeaking: () => { nativeLogs.stopSpeakCount++; },
    configureTts: () => { },
    voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, listening: false, wake: assistState.wakeEnabled }),
    requestMic: () => 'granted',
    wake: (on) => { assistState.wakeEnabled = !!on; },
    pauseWake: () => { },
    setSystemStt: () => { },
    setContinuous: () => { },
    setBargeIn: () => { },
    setBusy: () => { },
    commandBar: () => { },
    keepAwake: () => { },
    vibrate: () => { },
    hasMic: () => true,
    hasCamera: () => true,
    copy: () => {},
    paste: () => '',
    setSystemBarsLight: () => {},
    toast: () => { },
    setAlarm: (h, m, l) => { nativeLogs.alarms.push({ h, m, l }); return JSON.stringify({ ok: true }); },
    assistantStatus: () => JSON.stringify(assistState),
    assistantConfigure: (raw) => {
      const o = JSON.parse(raw || '{}');
      nativeLogs.configuredPrefs.push(o);
      Object.assign(assistState, o);
      return JSON.stringify(assistState);
    },
    assistantRequestRole: () => {
      nativeLogs.roleRequested++;
      assistState.isDefaultAssistant = true;
      assistState.currentDefaultLabel = 'EVOXA';
      if (winRef && winRef.EvoxaNativeEvent) winRef.EvoxaNativeEvent('assistantStatus', JSON.stringify(assistState));
      return true;
    },
    assistantOpenSettings: () => { nativeLogs.openSettingsCount++; return true; },
    assistantInvokeOverlay: (src, prompt, autoListen) => { nativeLogs.invokeOverlayCalls.push({ src, prompt, autoListen }); },
    assistantBatterySettings: () => { nativeLogs.batteryCount++; return true; },
    assistantScreenContext: () => JSON.stringify({
      allowed: true,
      hasScreenText: true,
      screenTitle: 'Wikipedia - Avengers: Doomsday',
      webUrl: 'https://en.wikipedia.org/wiki/Avengers:_Doomsday',
      screenText: 'Avengers: Doomsday releases in India on 17 December 2026 and US on 18 December 2026.',
      hasScreenshot: false,
      screenshotBase64: ''
    }),
    requestScreenSnapshot: () => { nativeLogs.screenReqCount++; },
    requestCameraCapture: () => { nativeLogs.camReqCount++; },
    consumeCameraPhoto: () => '',
    dismiss: (keep) => { nativeLogs.dismissCalls.push(!!keep); },
    setExpanded: (exp) => { nativeLogs.expandedCalls.push(!!exp); },
    openFullApp: (tab) => { nativeLogs.openFullAppTabs.push(String(tab || 'chat')); },
    llmStatus: () => JSON.stringify(makeInstalledCatalog()),
    llmCatalog: () => JSON.stringify(makeInstalledCatalog()),
    llmGenerateChat: (raw) => {
      const req = JSON.parse(raw || '{}');
      nativeLogs.llmGenerateCalls.push(req);
      setTimeout(() => {
        if (!winRef || !winRef.EvoxaNativeEvent) return;
        const txt = opts.localReply
          ? opts.localReply(req, nativeLogs.llmGenerateCalls.length)
          : 'Based on verified screen & search sources, Avengers: Doomsday releases in India on 17 December 2026 (https://en.wikipedia.org/wiki/Avengers:_Doomsday).';
        winRef.EvoxaNativeEvent('llm', JSON.stringify({ id: req.id, type: 'token', text: txt }));
        winRef.EvoxaNativeEvent('llm', JSON.stringify({ id: req.id, type: 'done', text: txt, tokens: 24, firstTokenMs: 42, tokensPerSec: 19.5, modelId: req.modelId }));
      }, 25);
      return JSON.stringify({ ok: true });
    },
    llmStop: () => { nativeLogs.llmStopCount++; },
    httpStart: (id, url, method, headers, body) => {
      nativeLogs.httpStarts.push({ id, url, method });
      setTimeout(() => {
        if (!winRef || !winRef.EvoxaNativeEvent) return;
        if (url.indexOf('duckduckgo') >= 0 || url.indexOf('bing') >= 0 || url.indexOf('wikipedia') >= 0 || url.indexOf('noozra') >= 0) {
          winRef.EvoxaNativeEvent('http', JSON.stringify({
            id,
            status: 200,
            body: '<html><head><title>Avengers Doomsday India Release Date</title></head><body><div class="result"><a class="result__a" href="https://timesofindia.indiatimes.com/entertainment/doomsday">Avengers Doomsday India release 17 December 2026</a><p class="result__snippet">Avengers: Doomsday releases in India on 17 December 2026 across theaters.</p></div></body></html>'
          }));
        } else {
          winRef.EvoxaNativeEvent('http', JSON.stringify({ id, status: 503, error: 'Blocked in unit test (should never be cloud-called in local_only)' }));
        }
      }, 15);
      return JSON.stringify({ ok: true });
    },
    httpAbort: (id) => { nativeLogs.httpAborts.push(id); }
  };
  return native;
}

(async () => {
  const { server, url } = await serve();
  try {
    // ------------------------------------------------------------------
    // 1. NATIVE MANIFEST, SERVICES, XML & VERSION 9.0 STATIC CHECKS
    // ------------------------------------------------------------------
    const manifest = read('app/AndroidManifest.xml');
    assert(/android:versionCode="(?:90|9[1-3]|1[01][0-9])"/.test(manifest) && /android:versionName="(?:9\.[0-3]|10\.[0-3](?:\.[0-9]+)?)"/.test(manifest), 'Manifest must declare current versionCode / versionName');
    assert(/android\.permission\.FOREGROUND_SERVICE_MEDIA_PROJECTION/.test(manifest), 'Manifest must declare FOREGROUND_SERVICE_MEDIA_PROJECTION');
    assert(/android\.intent\.action\.ASSIST/.test(manifest), 'Manifest must handle ACTION_ASSIST');
    assert(/android\.intent\.action\.VOICE_COMMAND/.test(manifest), 'Manifest must handle ACTION_VOICE_COMMAND');
    assert(/android\.service\.voice\.VoiceInteractionService/.test(manifest) && /BIND_VOICE_INTERACTION/.test(manifest), 'Manifest must expose VoiceInteractionService');
    assert(/EvoxaVoiceInteractionSessionService/.test(manifest), 'Manifest must declare EvoxaVoiceInteractionSessionService');
    assert(/android\.speech\.RecognitionService/.test(manifest), 'Manifest must expose EvoxaRecognitionService');
    assert(/foregroundServiceType="microphone\|mediaProjection"/.test(manifest), 'EvoxaService must declare microphone|mediaProjection foreground types');

    const visXml = read('app/res/xml/evoxa_voice_interaction.xml');
    assert(/voice-interaction-service/.test(visXml) && /EvoxaVoiceInteractionSessionService/.test(visXml) && /supportsAssist="true"/.test(visXml), 'evoxa_voice_interaction.xml missing sessionService/supportsAssist');

    const coreJava = read('app/src/ai/evoxa/app/EvoxaCore.java');
    assert(/RoleManager\.ROLE_ASSISTANT/.test(coreJava) && /invokeAssistantOverlay/.test(coreJava), 'EvoxaCore must integrate RoleManager.ROLE_ASSISTANT and overlay invocation');

    const visSessionJava = read('app/src/ai/evoxa/app/EvoxaVoiceInteractionSession.java');
    assert(/onHandleAssist/.test(visSessionJava) && /onHandleScreenshot/.test(visSessionJava) && /isPassword/.test(visSessionJava), 'VoiceInteractionSession must handle assist context/screenshot & mask password inputs');

    const assistCss = read('app/assets/css/assistant.css');
    assert(/body\.theme-light\s+\.as-sheet/.test(assistCss) && /background:\s*transparent\s*!important/.test(assistCss), 'assistant.css must provide translucent backdrop & Light Mode parity');

    // ------------------------------------------------------------------
    // 2. MAIN APP: 5 BOTTOM NAV TABS, SETTINGS -> DIGITAL ASSISTANT & LOCAL TOOLS
    // ------------------------------------------------------------------
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push('jsdom: ' + e.message));
    vc.on('error', (e) => errors.push(String(e)));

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

    const nativeMain = makeNativeStub({
      overlay: false,
      localReply: (req, n) => {
        if (n === 1) return '```json\n{"tool":"web_research","args":{"query":"Avengers Doomsday release date in India"}}\n```';
        return 'Avengers: Doomsday releases in India on 17 December 2026 according to Times of India (https://timesofindia.indiatimes.com/entertainment/doomsday).';
      }
    });

    const domMain = await JSDOM.fromURL(url + '/index.html', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(win) {
        applyJsdomEnv(win);
        win.EvoxaNative = nativeMain;
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          onboarded: true,
          settings: {
            provider: 'local:qwen35-2b-q4',
            routingPolicy: 'local_only',
            preferredLocalModel: 'qwen35-2b-q4',
            keys: { openai: 'sk-should-never-be-called', groq: 'gsk-should-never-be-called' },
            theme: 'dark'
          },
          facts: ['User lives in India'],
          notes: [],
          tasks: [],
          threads: []
        }));
      }
    });
    nativeMain.setWindow(domMain.window);
    for (let i = 0; i < 40 && typeof domMain.window.EvoxaOpenTab !== 'function'; i++) await sleep(100);
    assert.strictEqual(typeof domMain.window.EvoxaOpenTab, 'function', 'app.js must finish initializing EvoxaOpenTab (errors: ' + errors.join(' | ') + ')');

    const d = domMain.window.document;
    // Exact 5 bottom nav destinations preserved
    const navItems = Array.from(d.querySelectorAll('#dock .nav-btn'));
    assert.strictEqual(navItems.length, 5, 'Bottom nav must have exactly 5 destinations');
    assert.deepStrictEqual(navItems.map((b) => b.dataset.dest), ['chat', 'models', 'web', 'activity', 'settings'], 'Bottom nav destinations must stay Chat, AI & Models, Web, Activity, Settings');
    // Memory stays inside Settings
    assert.ok(d.querySelector('#btnSetMemory'), 'Memory entry must remain inside Settings');

    // Settings -> Digital Assistant panel
    const btnAssist = d.getElementById('btnSetAssistant');
    assert.ok(btnAssist, 'Settings menu must have Digital Assistant entry');
    domMain.window.EvoxaOpenTab('assistant');
    await sleep(60);
    assert.ok(d.getElementById('panelAssistant').classList.contains('active'), '#panelAssistant must activate');
    assert.strictEqual(d.getElementById('daRoleBadge').textContent.trim(), 'Available', 'Badge must start Available when RoleManager supported but not yet default');

    d.getElementById('btnDaSetDefault').click();
    await sleep(50);
    assert.strictEqual(nativeMain._logs.roleRequested, 1, 'Set Default button must invoke RoleManager.ROLE_ASSISTANT');
    assert.strictEqual(d.getElementById('daRoleBadge').textContent.trim(), 'Enabled', 'Badge must update to Enabled after role grant');

    d.getElementById('swDaWake').click();
    assert.strictEqual(nativeMain._state.wakeEnabled, true, 'Background Wake Word switch must arm EvoxaCore wake preference');
    d.getElementById('btnDaPreview').click();
    assert.strictEqual(nativeMain._logs.invokeOverlayCalls.length, 1, 'Preview Overlay button must invoke assistant overlay');

    // Verify AI tool extraction + Local Compact Prompt + strict local_only zero cloud calls
    const AI = domMain.window.EvoxaAI;
    const jsonExtracted = AI.extractTools('Sure, checking now:\n```json\n{"tool":"web_research","args":{"query":"latest weather"}}\n```');
    assert.strictEqual(jsonExtracted.calls.length, 1, 'AI.extractTools must parse fenced JSON tool calls from 4-bit local models');
    assert.strictEqual(jsonExtracted.calls[0].name, 'web_research');

    const bareExtracted = AI.extractTools('{"name":"alarm","arguments":{"hour":7,"minute":30}}');
    assert.strictEqual(bareExtracted.calls.length, 1, 'AI.extractTools must parse inline JSON tool calls for registered tools');
    assert.strictEqual(bareExtracted.calls[0].name, 'alarm');

    const chainLocalOnly = AI.chain({ provider: 'auto', routingPolicy: 'local_only', keys: { groq: 'gsk_123' } }, false);
    assert.ok(chainLocalOnly.length === 1 && chainLocalOnly[0].id === 'local', 'local_only routing must never include cloud providers');

    const compactSys = AI.buildCompactLocalSystem({ facts: ['User lives in India'], mode: 'brief' });
    assert.ok(compactSys.length < 1500 && compactSys.includes('web_research'), 'Compact local system prompt must fit small GGUF n_ctx while exposing core tools');

    const jarvisSynth = domMain.window.EvoxaJarvis.buildSynthesisContext({
      goal: 'Check Avengers release',
      steps: [{ id: 's1', title: 'Search', tool: 'web_research', status: 'Completed', output: { ok: true, results: [{ title: 'TOI', url: 'https://toi.example', snippet: '17 Dec 2026 India', opened: true, fullPassage: 'A'.repeat(2000) }] } }]
    }, { compact: true });
    assert.ok(jarvisSynth.prompt.indexOf('A'.repeat(900)) === -1, 'Compact Jarvis synthesis must bound passage excerpt length for 4-bit local context');

    // Multimodal privacy check: image on local_only must fail honestly WITHOUT calling cloud APIs
    let visionErr = null;
    try {
      await AI.stream({
        settings: { provider: 'local:qwen35-2b-q4', routingPolicy: 'local_only', keys: { gemini: 'AIzaTest', groq: 'gsk_Test' } },
        system: 'test',
        messages: [{ role: 'user', content: 'What is in this photo?' }],
        image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg=='
      });
    } catch (e) { visionErr = e; }
    assert.ok(visionErr && /multimodal vision projector|vision/i.test(visionErr.message), 'Local model with image must honestly report lack of vision projector without leaking to cloud');
    assert.strictEqual(nativeMain._logs.httpStarts.length, 0, 'Zero cloud HTTP calls allowed when local model refuses vision attachment');

    // ------------------------------------------------------------------
    // 3. STANDALONE TRANSLUCENT ASSISTANT OVERLAY (assistant.html)
    // ------------------------------------------------------------------
    const nativeOverlay = makeNativeStub({
      overlay: true,
      localReply: (req, idx) => idx === 1
        ? '<tool name="alarm">{"hour":6,"minute":45,"label":"Morning"}</tool>'
        : 'Done — alarm set for 06:45, plus your screen mentions 17 December 2026.'
    });

    const domAssist = await JSDOM.fromURL(url + '/assistant.html', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(win) {
        applyJsdomEnv(win);
        win.EvoxaNative = nativeOverlay;
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          onboarded: true,
          settings: { provider: 'local:qwen35-2b-q4', routingPolicy: 'local_only', theme: 'light' },
          facts: ['User lives in India'],
          notes: [],
          tasks: [],
          threads: []
        }));
      }
    });
    nativeOverlay.setWindow(domAssist.window);
    for (let i = 0; i < 30 && !domAssist.window.EvoxaAssistantOverlay; i++) await sleep(80);
    await sleep(120);

    const ad = domAssist.window.document;
    // Syncs theme cleanly from shared store
    assert.ok(ad.body.classList.contains('theme-light'), 'Assistant overlay must honor shared store theme-light');
    assert.ok(!ad.getElementById('asPrivacyBadge').hidden, 'LOCAL PRIVATE badge must appear when local model active (brain=' + ad.getElementById('asBrainLabel').textContent + ', errors=' + errors.join(' | ') + ')');

    // Expand / Collapse
    ad.getElementById('asBtnExpand').click();
    assert.ok(ad.body.classList.contains('as-expanded') && nativeOverlay._logs.expandedCalls[0] === true, 'Expand button must expand overlay');
    ad.getElementById('asBtnExpand').click();
    assert.ok(!ad.body.classList.contains('as-expanded') && nativeOverlay._logs.expandedCalls[1] === false, 'Collapse button must collapse overlay');

    // Keyboard mode + submit with Screen Context & native Alarm tool execution using shared Local Model
    ad.getElementById('asChipScreen').click();
    assert.strictEqual(nativeOverlay._logs.screenReqCount, 1, 'Share screen chip must request screen capture');

    ad.getElementById('asBtnKeyboard').click();
    assert.strictEqual(ad.getElementById('asTextDock').hidden, false, 'Keyboard button must open text dock');
    ad.getElementById('asInput').value = 'Summarize this screen and set alarm for 6:45 am';
    ad.getElementById('asBtnSend').click();
    await sleep(220);

    assert.ok(nativeOverlay._logs.llmGenerateCalls.length >= 1, 'Assistant overlay must invoke shared native local LLM runtime');
    assert.strictEqual(nativeOverlay._logs.alarms.length, 1, 'Assistant overlay must execute alarm action returned by local model');
    const savedStore = JSON.parse(domAssist.window.localStorage.getItem('evoxa.store.v1'));
    assert.ok(savedStore.threads.length >= 1 && savedStore.threads[0].id.indexOf('ast_') === 0, 'Overlay conversation must persist into shared evoxa.store.v1 threads');

    // Voice barge-in / Stop Interrupt cancels active work + TTS + native llmStop
    domAssist.window.EvoxaAssistantOverlay.state.busy = true;
    domAssist.window.EvoxaAssistantOverlay.state.speaking = true;
    ad.getElementById('asBtnMic').click();
    assert.ok(nativeOverlay._logs.stopSpeakCount >= 1 && nativeOverlay._logs.llmStopCount >= 1, 'Stop/Interrupt must cancel TTS and native LLM generation');
    assert.strictEqual(ad.getElementById('asStateLine').textContent, 'Interrupted', 'UI must show Interrupted state immediately');

    // Camera capture & Open Full EVOXA
    ad.getElementById('asChipCamera').click();
    assert.strictEqual(nativeOverlay._logs.camReqCount, 1, 'Camera chip must trigger native camera capture');
    ad.getElementById('asChipFull').click();
    assert.deepStrictEqual(nativeOverlay._logs.openFullAppTabs, ['chat'], 'Open app chip must open full EVOXA chat tab');

    assert.strictEqual(errors.length, 0, 'Expected zero runtime console errors: ' + errors.join('; '));
    console.log('ALL EVOXA 9.0 DIGITAL ASSISTANT + LOCAL AI VERIFICATION TESTS PASSED');
    try { domMain.window.close(); } catch (_) {}
    try { domAssist.window.close(); } catch (_) {}
    server.close();
    process.exit(0);
  } finally {
    server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
