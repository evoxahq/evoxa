/* EVOXA 9.1 — Advanced Hearing Intelligence Verification Suite
 * Measures real WER/CER on labeled corpus, tests Indian English & Hinglish code-switching,
 * verifies one unified EvoxaHearing / EvoxaHearingEngine pipeline across Chat Composer,
 * Voice Page, and Digital Assistant Overlay, plus audio quality & cancellation guards.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const PROJ = path.resolve(__dirname, '../..');
const ROOT = path.resolve(PROJ, 'app/assets');
const SRC = path.resolve(PROJ, 'app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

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
        const c = path.join(base, f);
        if (c.startsWith(base) && fs.existsSync(c) && fs.statSync(c).isFile()) { hit = c; break; }
      }
      if (!hit) { res.writeHead(404); res.end('missing'); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(hit)] || 'application/octet-stream' });
      fs.createReadStream(hit).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => resolve({ server: s, url: 'http://127.0.0.1:' + s.address().port }));
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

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
    // 1. STATIC ARCHITECTURE AUDIT CHECKS
    const metricsJava = read('app/src/ai/evoxa/app/hearing/AudioQualityMetrics.java');
    const preprocJava = read('app/src/ai/evoxa/app/hearing/AudioPreprocessor.java');
    const whisperJava = read('app/src/ai/evoxa/app/hearing/CloudWhisperRecognizer.java');
    const engineJava = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
    const coreJava = read('app/src/ai/evoxa/app/EvoxaCore.java');
    const mainJava = read('app/src/ai/evoxa/app/MainActivity.java');
    const assistJava = read('app/src/ai/evoxa/app/EvoxaAssistantHost.java');
    const svcJava = read('app/src/ai/evoxa/app/EvoxaService.java');
    const cssTxt = read('app/assets/css/app.css');

    assert(/AudioQualityMetrics/.test(metricsJava) && /clippedSamples/.test(metricsJava) && /noiseFloorDb/.test(metricsJava), 'AudioQualityMetrics missing required fields');
    assert(/AcousticEchoCanceler/.test(preprocJava) && /NoiseSuppressor/.test(preprocJava) && /resampleLinearMono/.test(preprocJava), 'AudioPreprocessor must support AEC/NS/AGC & resampling');
    assert(/clearSessionBuffer/.test(preprocJava) && /Arrays\.fill/.test(preprocJava), 'AudioPreprocessor must wipe transient RAM buffers');
    assert(/transcribeWav/.test(whisperJava), 'CloudWhisperRecognizer adapter must exist');
    assert(/EXTRA_AUDIO_SOURCE/.test(engineJava) && /EXTRA_ENABLE_LANGUAGE_DETECTION/.test(engineJava) && /EXTRA_BIASING_STRINGS/.test(engineJava), 'EvoxaHearingEngine must wire SDK audio pipe, lang detect & domain vocab');
    assert(/privacyLocalOnly/.test(engineJava) && /"on_device"\.equals\(engineMode\)/.test(engineJava), 'EvoxaHearingEngine must gate cloud calls strictly by privacy mode');
    assert(/hearing\(\)/.test(coreJava), 'EvoxaCore must own shared EvoxaHearingEngine');
    assert(/core\.hearing\(\)/.test(assistJava) && /EvoxaCore\.get\(.*?\)\.hearing\(\)/.test(mainJava) && /core\.hearing\(\)/.test(svcJava), 'MainActivity, EvoxaAssistantHost, and EvoxaService must all share EvoxaHearingEngine');
    assert(!/@keyframes specWave/.test(cssTxt), 'Fake CSS specWave decorative animation loop must be removed');

    // 2. LOAD MAIN APP + VOICE SETTINGS + CHAT COMPOSER IN JSDOM
    const errors = [];
    const vc = new VirtualConsole();
    vc.on('jsdomError', (e) => errors.push('jsdom: ' + e.message));
    vc.on('error', (e) => errors.push(String(e)));

    const logs = { configures: [], starts: [], stops: 0, diagTests: 0 };
    let winMain = null;
    const diagPayload = {
      micPermission: true,
      speechServiceAvailable: true,
      onDeviceSpeechAvailable: true,
      sessionId: 7,
      uiSource: 'voice_page',
      state: 'listening',
      engineMode: 'auto',
      selectedProvider: 'com.google.android.googlequicksearchbox',
      languageMode: 'auto',
      preferredLang: 'auto',
      scriptPref: 'mixed',
      patienceMode: 'balanced',
      detectedLanguage: 'en-IN',
      firstPartialLatencyMs: 140,
      finalLatencyMs: 520,
      lastErrorCode: 0,
      retryCount: 0,
      privacyLocalOnly: false,
      audio: {
        sampleRateHz: 16000,
        channelCount: 1,
        encoding: 'PCM_16BIT',
        bufferSizeBytes: 6400,
        audioSource: 'VOICE_RECOGNITION',
        inputRoute: 'Built-in Mic',
        dbFs: -22.5,
        noiseFloorDb: -54.0,
        clippedSamples: 0,
        aecActive: true,
        nsActive: true,
        agcActive: true,
        fullDuplexSupported: true,
        vadState: 'SPEECH',
        warningCode: '',
        warningMessage: ''
      }
    };

    const nativeMain = {
      ping: () => 'pong',
      info: () => JSON.stringify({ model: 'Pixel Test', android: '14', sdk: 34, battery: 90, ramFree: 4096, storageFree: 42, network: 'wifi', timezone: 'Asia/Kolkata', tts: true, speech: true }),
      voices: () => '[]',
      voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true, speaking: false, listening: false }),
      requestMic: () => 'granted',
      hasMic: () => true,
      hasCamera: () => true,
      copy: () => {},
      paste: () => '',
      setSystemBarsLight: () => {},
      commandBar: () => {},
      keepAwake: () => {},
      configureTts: () => {},
      setBargeIn: () => {},
      setContinuous: () => {},
      setSystemStt: () => {},
      vibrate: () => {},
      speak: () => {},
      stopSpeak: () => {},
      stopSpeaking: () => {},
      wake: () => {},
      pauseWake: () => {},
      hearingConfigure: (raw) => {
        const o = JSON.parse(raw || '{}');
        logs.configures.push(o);
        Object.assign(diagPayload, { engineMode: o.engineMode || 'auto', languageMode: o.languageMode || 'auto', preferredLang: o.preferredLang || 'auto', privacyLocalOnly: !!o.privacyLocalOnly });
        return JSON.stringify(diagPayload);
      },
      hearingStart: (uiSource, wake, handsFree) => {
        logs.starts.push({ uiSource, wake: !!wake, handsFree: !!handsFree });
      },
      hearingStop: () => { logs.stops++; },
      hearingDiagnostics: () => JSON.stringify(diagPayload),
      hearingRunDiagnosticTest: () => {
        logs.diagTests++;
        if (winMain && winMain.EvoxaNativeEvent) {
          winMain.EvoxaNativeEvent('hearingDiagDone', JSON.stringify(diagPayload));
        }
      },
      httpStart: () => JSON.stringify({ ok: true }),
      httpAbort: () => {}
    };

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
          settings: { provider: 'auto', speak: false, keys: { groq: 'gsk_test_only' } },
          facts: [], notes: [], tasks: [], threads: []
        }));
      }
    });
    winMain = domMain.window;
    for (let i = 0; i < 40 && (!winMain.EvoxaHearing || !winMain.EvoxaOpenTab); i++) await sleep(100);
    assert.ok(winMain.EvoxaHearing, 'EvoxaHearing module must be loaded');

    // 3. CORPUS WER / CER EVALUATION (INDIAN ENGLISH, HINGLISH, VOCAB, N-BEST)
    const H = winMain.EvoxaHearing;
    const corpus = [
      {
        name: 'Indian English + EVOXA Domain Terms',
        ref: 'Hey EVOXA search Qwen 3.5 models using AI Overview',
        payload: { text: 'hey evoksa search qwen three point five models using air overview', detectedLang: 'en-IN', confidence: 0.91 }
      },
      {
        name: 'Hinglish Weather Query (Preserved non-translated)',
        ref: 'Hey EVOXA aaj ka weather batao',
        payload: { text: 'hey ivoxa aaj ka weather batao', detectedLang: '', confidence: 0.89 }
      },
      {
        name: 'Hinglish News & Details',
        ref: 'Find the latest IPL news aur mujhe full details do',
        payload: { text: 'Find the latest IPL news aur mujhe full details do', detectedLang: '', confidence: 0.92 }
      },
      {
        name: 'Hinglish Reminder Code-Switch',
        ref: 'Kal ke liye ek reminder set kar do',
        payload: { text: 'Kal ke liye ek reminder set kar do', detectedLang: '', confidence: 0.88 }
      },
      {
        name: 'Devanagari -> Romanized Hinglish Preference',
        ref: 'aaj ka weather batao',
        opts: { scriptPref: 'hinglish' },
        payload: { text: 'आज क वदर बतओ', detectedLang: 'hi-IN', confidence: -1 } // raw Devanagari test
      },
      {
        name: 'N-best Alternative Rescoring with Custom Terms',
        ref: 'Compare Gemma 4 and SmolLM2 in Bengaluru',
        opts: { customVocab: ['Bengaluru', 'Gemma 4', 'SmolLM2'] },
        payload: {
          text: 'Compare gemma for and small m 2 in bangalore',
          confidence: 0.72,
          alternatives: [
            { text: 'Compare gemma for and small m 2 in bangalore', confidence: 0.72 },
            { text: 'Compare Gemma 4 and SmolLM2 in Bengaluru', confidence: 0.70 }
          ]
        }
      }
    ];

    let totalRawWer = 0, totalNormWer = 0, totalRawCer = 0, totalNormCer = 0;
    const corpusReport = [];
    for (const c of corpus) {
      const rawRate = H.computeErrorRates(c.ref, c.payload.text);
      const norm = H.normalizeResult(c.payload, c.opts || {});
      const normRate = H.computeErrorRates(c.ref, norm.text);
      totalRawWer += rawRate.wer;
      totalNormWer += normRate.wer;
      totalRawCer += rawRate.cer;
      totalNormCer += normRate.cer;
      corpusReport.push({ name: c.name, rawWer: rawRate.wer, normWer: normRate.wer, normText: norm.text, lang: norm.detectedLang, conf: norm.confidence });

      if (c.name.includes('Devanagari')) {
        assert.strictEqual(norm.confidence, null, 'Missing backend confidence (-1) MUST stay null, never fabricated');
      } else {
        assert(normRate.wer <= rawRate.wer, 'Normalization must improve or preserve WER on ' + c.name);
      }
      if (c.name.includes('Hinglish Weather')) {
        assert(norm.detectedLang.indexOf('Hinglish') >= 0 || norm.detectedLang.indexOf('hi-Latn') >= 0, 'Hinglish must be identified without force-translating Hindi words');
        assert(/aaj ka weather batao/i.test(norm.text), 'Hindi phrase must remain intact');
      }
      if (c.name.includes('N-best')) {
        assert.strictEqual(norm.text, c.ref, 'N-best domain rescoring must select better domain match');
      }
    }
    const avgRawWer = +(totalRawWer / corpus.length).toFixed(3);
    const avgNormWer = +(totalNormWer / corpus.length).toFixed(3);
    const avgRawCer = +(totalRawCer / corpus.length).toFixed(3);
    const avgNormCer = +(totalNormCer / corpus.length).toFixed(3);
    assert(avgNormWer < avgRawWer, 'Average WER must drop cleanly after EvoxaHearing normalization');
    console.log('CORPUS_METRICS:', JSON.stringify({ avgRawWer, avgNormWer, avgRawCer, avgNormCer, cases: corpusReport.length }));

    // 4. CHAT COMPOSER & VOICE PAGE STATE ACCURACY + WAVEFORM + LOW CONFIDENCE + STALE GUARD
    const d = winMain.document;
    // Tap composer mic: MUST NOT show listening until real capture state fires!
    d.getElementById('btnVoice').click();
    assert(!d.getElementById('btnVoice').classList.contains('listening'), 'UI must NOT show listening immediately on button tap before audio capture starts');
    assert.strictEqual(logs.starts.length, 1);
    assert.strictEqual(logs.starts[0].uiSource, 'chat_composer');

    // Now native confirms audio capture initialized & started
    winMain.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'listening', uiSource: 'chat_composer', sessionId: 10 }));
    assert(d.getElementById('btnVoice').classList.contains('listening'), 'UI enters listening state only after real native capture start');

    // Real audio level drives Voice Spectrum transform (not fake CSS loop)
    winMain.EvoxaNativeEvent('level', JSON.stringify({ v: 0.85, dbFs: -18, vad: 'SPEECH' }));
    const firstBarTransform = d.querySelector('#voiceWaveform i').style.transform;
    assert(/scaleY\((0\.[4-9]|1)/.test(firstBarTransform), 'Real audio level must scale #voiceWaveform bars: ' + firstBarTransform);

    // Partial results update live preview without submitting
    winMain.EvoxaNativeEvent('speech', JSON.stringify({ text: 'Hey evoksa aaj ka', final: false, sessionId: 10 }));
    assert(d.getElementById('liveText').textContent.includes('Hey evoksa aaj ka'), 'Partial result must stream into live preview');

    // Stale callback from old sessionId 9 must be ignored completely
    winMain.EvoxaNativeEvent('speech', JSON.stringify({ text: 'stale older command', final: true, sessionId: 9 }));
    assert(!d.getElementById('input').value.includes('stale'), 'Stale session callback must never inject into active turn');

    // Low confidence final transcript drops into editable #input instead of blind AI execution
    winMain.EvoxaNativeEvent('speech', JSON.stringify({ text: 'uhmm call xyz', final: true, confidence: 0.25, sessionId: 10 }));
    assert.strictEqual(d.getElementById('input').value, 'uhmm call xyz', 'Low-confidence transcript must populate editable composer input for user review');

    // Duplicate prevention test
    assert.strictEqual(H.isDuplicateFinal('Hey EVOXA aaj ka weather batao'), false);
    assert.strictEqual(H.isDuplicateFinal('Hey EVOXA aaj ka weather batao'), true, 'Immediate duplicate final submission must be prevented');

    // Voice & Speech settings + Hearing Diagnostics UI
    winMain.EvoxaOpenTab('voice');
    await sleep(60);
    assert(d.getElementById('hearingDiagBox').textContent.includes('16000 Hz'), 'Hearing Diagnostics box must show sample rate telemetry');
    d.getElementById('hearingEngineSel').value = 'on_device';
    d.getElementById('hearingEngineSel').dispatchEvent(new winMain.Event('change', { bubbles: true }));
    d.getElementById('btnHearingSample').click();
    assert.strictEqual(logs.diagTests, 1, 'Diagnostic 1.2s sample test button must invoke native sample test');
    assert(logs.configures.some(c => c.engineMode === 'on_device'), 'Switching engine mode must configure EvoxaHearingEngine');

    // 5. DIGITAL ASSISTANT OVERLAY SHARES SAME HEARING ENGINE
    const assistLogs = { starts: [], stops: 0 };
    const nativeAssist = Object.assign({}, nativeMain, {
      isAssistantOverlay: () => true,
      assistantStatus: () => JSON.stringify({ isDefaultAssistant: true, roleAvailable: true, micGranted: true, autoSpeak: false, allowScreen: true, allowCamera: true }),
      assistantScreenContext: () => JSON.stringify({ allowed: false }),
      hearingStart: (uiSource, wake, handsFree) => { assistLogs.starts.push({ uiSource, wake, handsFree }); },
      hearingStop: () => { assistLogs.stops++; }
    });
    const domAssist = await JSDOM.fromURL(url + '/assistant.html', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(win) {
        applyJsdomEnv(win);
        win.EvoxaNative = nativeAssist;
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          onboarded: true,
          settings: { provider: 'local:qwen35-2b-q4', routingPolicy: 'local_only', hearing: { engineMode: 'on_device', scriptPref: 'mixed' } },
          facts: [], notes: [], tasks: [], threads: []
        }));
      }
    });
    for (let i = 0; i < 30 && !domAssist.window.EvoxaAssistantOverlay; i++) await sleep(80);
    const ad = domAssist.window.document;
    ad.getElementById('asBtnMic').click();
    assert.strictEqual(assistLogs.starts.length, 1);
    assert.strictEqual(assistLogs.starts[0].uiSource, 'digital_assistant');
    assert(!ad.getElementById('asBtnMic').classList.contains('is-listening'), 'Overlay mic must wait for real audio state before showing listening');
    domAssist.window.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'listening', uiSource: 'digital_assistant', sessionId: 21 }));
    assert(ad.getElementById('asBtnMic').classList.contains('is-listening'), 'Overlay mic becomes active on real hearingState=listening');
    domAssist.window.EvoxaNativeEvent('hearingQuality', JSON.stringify({ code: 'too_quiet', message: 'Your voice is very quiet. Please speak closer to the microphone.' }));
    assert(ad.getElementById('asHeardLine').textContent.includes('very quiet'), 'Overlay must display actionable audio quality advisories');

    assert.strictEqual(errors.length, 0, 'Expected zero JSDOM errors: ' + errors.join('; '));
    console.log('ALL EVOXA 9.1 HEARING INTELLIGENCE TESTS PASSED');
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
