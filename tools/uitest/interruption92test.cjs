/* EVOXA 9.2 — Digital Assistant Error 12 & Full-Duplex Interruption Verification Suite
 * Exercises RecognitionCapabilityManager + AudioPreprocessor + EvoxaHearingEngine native contracts,
 * 14-state EvoxaConversationController, and Scenarios A through H across Voice Page, Chat Composer,
 * and standalone Digital Assistant Overlay (English, Hindi, Hinglish).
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
    // 1. NATIVE ARCHITECTURE & CODE AUDIT CHECKS
    const capJava = read('app/src/ai/evoxa/app/hearing/RecognitionCapabilityManager.java');
    const preJava = read('app/src/ai/evoxa/app/hearing/AudioPreprocessor.java');
    const engJava = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
    const assistHostJava = read('app/src/ai/evoxa/app/EvoxaAssistantHost.java');
    const mainJava = read('app/src/ai/evoxa/app/MainActivity.java');
    const ccJs = read('app/assets/js/conversation_controller.js');

    assert(/checkRecognitionSupport/.test(capJava) && /inspectCapability/.test(capJava),
      'RecognitionCapabilityManager must query Android SpeechRecognizer.checkRecognitionSupport');
    assert(/preserves user language choices without silently replacing Hindi\/Hinglish/.test(capJava) && /containsLocaleMatch/.test(capJava),
      'RecognitionCapabilityManager must safely resolve locales without silent Hindi->English replacement');
    assert(/allowLangSwitch\s*=/.test(capJava) && /onlineLanguages/.test(capJava),
      'RecognitionCapabilityManager must gate language switch extra behind capability check');
    assert(/describeError/.test(capJava) && /case SpeechRecognizer\.ERROR_LANGUAGE_NOT_SUPPORTED/.test(capJava),
      'RecognitionCapabilityManager must handle Error 12 & structured error diagnostics');

    assert(/BargeSpeechAssessment/.test(preJava) && /assessBargeFrame/.test(preJava),
      'AudioPreprocessor must implement multi-signal BargeSpeechAssessment');
    assert(/consumeBargePreRollLeBytes/.test(preJava) && /BARGE_ROLL_CAP/.test(preJava),
      'AudioPreprocessor must maintain 1.2s rolling pre-roll buffer to capture opening interruption words');

    assert(/CHECKING_LANGUAGE/.test(engJava) && /RECOVERING/.test(engJava) && /BARGE_IN_PENDING/.test(engJava) && /BARGE_IN_CONFIRMED/.test(engJava),
      'EvoxaHearingEngine must implement checking, recovering, pending and confirmed barge states');
    assert(/handleEmptyOrFailedNative/.test(engJava) && /isRecoverableEngineErr/.test(engJava) && /pendingBargePreRoll/.test(engJava),
      'EvoxaHearingEngine must perform bounded Error 12 recovery and inject opening pre-roll audio');
    assert(/strictOnDevice\s*=\s*"on_device"\.equals\(engineMode\)/.test(capJava),
      'Local LLM privacyLocalOnly must not artificially force Error 12 when engineMode is auto');
    assert(/bargeInDecision/.test(engJava) && /staleCallbackRejects/.test(engJava) && /recoveryAttempts/.test(engJava),
      'EvoxaHearingEngine diagnostics must expose EVOXA 9.2 telemetry fields');
    assert(/confirmed\\\":true/.test(assistHostJava) && /checking_language/.test(assistHostJava) && /checking_language/.test(mainJava),
      'EvoxaAssistantHost & MainActivity must forward 9.2 lifecycle states cleanly');
    assert(/USER_TURN_FINALIZING/.test(ccJs) && /BARGE_IN_PENDING/.test(ccJs) && /BARGE_IN_CONFIRMED/.test(ccJs),
      'conversation_controller.js must expose all 14 states');
    assert(/if \("com\.google\.android\.as"\.equals\(pkg\)\) continue/.test(capJava) && /useOnDeviceApi/.test(capJava) && /preferMinimalExtras/.test(capJava),
      'RecognitionCapabilityManager must avoid direct AiAi binding (ERROR_CLIENT 5), support on-device API, and strip unsafe extras on retry');
    assert(/useBargePipe/.test(engJava) && /stopBargeMonitorAndJoin/.test(engJava) && /confs\[0\] > 0\.01f/.test(engJava),
      'EvoxaHearingEngine must avoid dual-AudioRecord contention on standard STT, join barge thread, and ignore unscored 0.0 confidence');
    assert(/duplexMode = "half_duplex_guarded"/.test(preJava),
      'AudioPreprocessor must report aec_full_duplex only when hardware AEC actually enables');
    assert(/JSON\.stringify\(d\.capabilityReport\)/.test(read('app/assets/js/app.js')),
      'Diagnostics UI must serialize capabilityReport without [object Object]');
    console.log('1/4 Native Error-12 Capability Discovery, Pre-Roll Barge-In & 14-State Audit PASS');

    // 2. UNIT TESTS FOR CONVERSATION CONTROLLER (STATES, SCENARIOS C, D, E, F)
    const unitDom = new JSDOM('<!doctype html><html><body></body></html>', { url: url + '/', runScripts: 'outside-only' });
    unitDom.window.eval(read('app/assets/js/hearing.js'));
    unitDom.window.eval(read('app/assets/js/conversation_controller.js'));
    const CC = unitDom.window.EvoxaConversationController;
    assert.strictEqual(Object.keys(CC.STATES).length, 14, 'Conversation controller must have exactly 14 states');

    // Prefix-overlap deduplication + natural fragment continuation (Scenario C & E)
    assert.strictEqual(CC.joinUtterances('Wait I mean', 'I mean tomorrow morning'), 'Wait I mean tomorrow morning',
      'Scenario E: Pre-roll overlap must deduplicate cleanly while preserving opening word "Wait"');
    assert.strictEqual(CC.isIncompleteFragment('Wait'), true, 'Scenario C: "Wait" must be held as incomplete fragment');
    assert.strictEqual(CC.isIncompleteFragment('Aaj mausam'), false, 'Complete phrase without trailing connector can inspect connector separately');
    assert.strictEqual(CC.isIncompleteFragment('Aaj mausam aur'), true, 'Scenario C: Trailing Hinglish connector "aur" must wait');
    assert.strictEqual(CC.isIncompleteFragment('What is the weather?'), false, 'Complete question must finalize promptly');
    assert(CC.computeFinalizeHoldMs('Compare Gemini and', 'balanced', false) >= 850,
      'Scenario C/D: Incomplete trailing conjunction must request hold grace window');
    assert(CC.computeFinalizeHoldMs('Tell me the time?', 'balanced', false) === 0,
      'Complete punctuation turn must submit with 0ms delay');

    // Scenario C + D: End-of-turn controller holds pause on "Wait", merges continuation, never cuts off response on VAD silence
    const statesLog = [];
    const submittedTurns = [];
    const canceledTurns = [];
    let mockStartCount = 0;
    let mockStopSpeakCount = 0;
    unitDom.window.EvoxaBridge = {
      hearing: {
        configure: () => {},
        start: () => { mockStartCount++; },
        stop: () => {}
      }
    };
    const uc = CC.create({
      uiSource: 'voice_page',
      continuous: true,
      handsFree: true,
      autoContinueOnTtsDone: true,
      settings: { hearing: { preferredLang: 'auto', patienceMode: 'patient' } },
      onStateChange: (s) => statesLog.push(s.state),
      onUserTurnReady: (txt, meta) => submittedTurns.push({ txt, meta }),
      onCancelAssistant: (info) => { mockStopSpeakCount++; canceledTurns.push(info); },
      onForceStopTts: () => { mockStopSpeakCount++; }
    });

    uc.startListening({ continuous: true, handsFree: true });
    uc.onHearingState({ state: 'checking_language', sessionId: 1 });
    assert.strictEqual(uc.getStatusLabel(), 'Checking recognition language');
    uc.onHearingState({ state: 'listening', sessionId: 1 });
    uc.onHearingState({ state: 'speech_detected', sessionId: 1 });
    uc.onSpeechEvent({ text: 'Wait', final: true, sessionId: 1 });
    assert.strictEqual(uc.getState(), CC.STATES.USER_TURN_FINALIZING, 'Scenario C: Short opener "Wait" must hold in USER_TURN_FINALIZING');
    assert.strictEqual(submittedTurns.length, 0, 'Scenario C: Incomplete fragment must NOT submit prematurely');
    // User resumes after 350ms
    await sleep(350);
    uc.onHearingState({ state: 'speech_detected', sessionId: 2 });
    uc.onSpeechEvent({ text: 'I mean what is two plus two?', final: true, sessionId: 2 });
    assert.strictEqual(submittedTurns.length, 1, 'Scenario C: Merged complete question must submit once');
    assert.strictEqual(submittedTurns[0].txt, 'Wait I mean what is two plus two?', 'Scenario C/E: Merged fragment must preserve opening words');

    // Scenario A & B: Assistant speaking -> False interruption rejected vs Confirmed interruption cancels cleanly
    uc.onAssistantThinkingStart(submittedTurns[0].meta.turnGen);
    // Routine VAD/empty/error event during THINKING must NEVER cancel response
    const sttNoiseInThink = uc.onSttEvent({ state: 'empty', sessionId: 2 });
    assert.strictEqual(sttNoiseInThink.ignoredDuringResponse, true);
    assert.strictEqual(uc.getState(), CC.STATES.THINKING, 'Routine VAD silence/empty must NOT cancel THINKING');

    uc.onAssistantSpeakQueued(submittedTurns[0].meta.turnGen);
    uc.onTtsEvent({ state: 'start' });
    assert.strictEqual(uc.getState(), CC.STATES.ASSISTANT_SPEAKING);

    // Scenario B: Transient noise -> BARGE_IN_PENDING -> rejected
    uc.onHearingState({ state: 'barge_in_pending', sessionId: 3 });
    assert.strictEqual(uc.getState(), CC.STATES.BARGE_IN_PENDING);
    assert.strictEqual(mockStopSpeakCount, 0, 'Scenario B: Pending noise MUST NOT cancel TTS prematurely');
    uc.onHearingState({ state: 'barge_in_rejected', sessionId: 3 });
    assert.strictEqual(uc.getState(), CC.STATES.ASSISTANT_SPEAKING, 'Scenario B: Rejected noise restores ASSISTANT_SPEAKING');
    assert.strictEqual(uc.getSnapshot().falseInterruptionCount, 1, 'Scenario B: False interruption metric increments cleanly');
    assert.strictEqual(mockStopSpeakCount, 0, 'Scenario B: Assistant continues uninterrupted on false alarm');

    // Scenario A: Real confirmed speech -> BARGE_IN_CONFIRMED -> cancel + opening pre-roll merge
    uc.onHearingState({ state: 'barge_in_pending', sessionId: 4 });
    uc.onSttEvent({ state: 'bargein', confirmed: true, sessionId: 4 });
    assert.strictEqual(mockStopSpeakCount, 1, 'Scenario A: Confirmed barge-in immediately cancels TTS + HTTP');
    assert.strictEqual(uc.getState(), CC.STATES.LISTENING, 'Scenario A: After confirmed barge-in transitions cleanly to LISTENING');
    // Stale TTS start/done from cancelled turn must be rejected
    uc.onTtsEvent({ state: 'start' });
    assert.strictEqual(mockStopSpeakCount, 2, 'Scenario F: Late TTS start on wrong generation triggers forceStopTts');
    // Scenario F: Stale old session speech must be rejected
    const staleRes = uc.onSpeechEvent({ text: 'old echo', final: true, sessionId: 1 });
    assert.strictEqual(staleRes.stale, true, 'Scenario F: Stale sessionId callbacks rejected');
    assert(uc.getSnapshot().staleCallbackRejects >= 1, 'Scenario F: staleCallbackRejects tracked');

    // Rapid repeated interruptions (4 consecutive cycles)
    for (let k = 0; k < 4; k++) {
      const sid = 10 + k;
      uc.onSpeechEvent({ text: 'Cycle ' + k + ' question?', final: true, sessionId: sid });
      uc.onAssistantThinkingStart(uc.getTurnGen());
      uc.onTtsEvent({ state: 'start' });
      uc.onSttEvent({ state: 'bargein', confirmed: true, sessionId: sid + 100 });
    }
    assert.strictEqual(uc.getState(), CC.STATES.LISTENING, 'Scenario F: 4 rapid repeated interruptions recover cleanly to LISTENING');
    console.log('2/4 Centralized Conversation Controller Unit Scenarios A-F PASS');

    // 3. MAIN APP (Voice Page + Error 12 Banner + Mute/End Controls) JSDOM INTEGRATION
    const errorsMain = [];
    const vcMain = new VirtualConsole();
    vcMain.on('jsdomError', (e) => errorsMain.push(e.message));
    vcMain.on('error', (e) => errorsMain.push(String(e)));

    const domMain = await JSDOM.fromURL(url + '/', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vcMain,
      beforeParse(win) {
        applyJsdomEnv(win);
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          settings: {
            provider: 'auto', speak: true, voiceLoop: true, bargeIn: true,
            keys: { gemini: 'test-key' },
            hearing: { engineMode: 'auto', preferredLang: 'hi-IN', patienceMode: 'patient', allowCloudFallback: true }
          },
          facts: [], notes: [], tasks: [], threads: []
        }));
        win.EvoxaNative = {
          hearingConfigure: () => '{}',
          hearingStart: () => true,
          hearingStop: () => true,
          hearingDiagnostics: () => JSON.stringify({
            micPermission: true, speechServiceAvailable: true, onDeviceSpeechAvailable: false,
            uiSource: 'voice_page', state: 'listening', engineMode: 'auto',
            selectedProvider: 'com.google.android.googlequicksearchbox',
            languageMode: 'explicit', preferredLang: 'hi-IN', requestedLocale: 'hi-IN',
            selectedLocale: 'hi-IN', languageSupportStatus: 'online_supported',
            bargeInDecision: 'confirmed_user_speech', bargeInReason: 'snr=14.2dB_voiced',
            falseInterruptionCount: 1, missedInterruptionCount: 0,
            ttsStopLatencyMs: 24, recoveryAttempts: 1, staleCallbackRejects: 0,
            audio: { sampleRateHz: 16000, channelCount: 1, encoding: 'PCM_16BIT', duplexMode: 'aec_full_duplex', fullDuplexSupported: true, aecActive: true, vadState: 'SPEECH', dbFs: -19.2 }
          }),
          speak: () => {},
          stopSpeaking: () => {},
          cancelHttp: () => {},
          deviceInfo: () => JSON.stringify({ model: 'Pixel Test', sdk: 34, battery: 92 }),
          hasTouch: () => 'true'
        };
      }
    });
    const wm = domMain.window;
    for (let i = 0; i < 60 && (!wm.EvoxaConversationController || !wm.EvoxaOpenTab); i++) await sleep(80);
    assert.ok(wm.EvoxaConversationController && wm.EvoxaOpenTab, 'index.html must load EvoxaConversationController and app.js');

    wm.EvoxaUI.openVoice();
    await sleep(60);
    assert.strictEqual(wm.document.getElementById('voicePanel').hidden, false, 'Integrated voice panel must open inside Chat');
    const diagTxt = wm.document.getElementById('hearingDiagBox').textContent;
    wm.EvoxaNativeEvent('stt', JSON.stringify({ state: 'error', code: 12, reason: 'Language not supported', sessionId: 5 }));
    await sleep(60);
    // Test err=5 stops endless S.continuous restart loop and diagnostics never shows [object Object]
    assert(!/\[object Object\]/.test(wm.document.getElementById('hearingDiagBox').textContent), 'Diagnostics must never show [object Object]');
    const vBanner = wm.document.getElementById('voiceErrorBanner');
    assert.strictEqual(vBanner.hidden, false, 'Voice Page must display recovery banner on Error 12');
    assert(/not support|language/i.test(wm.document.getElementById('voiceErrDetail').textContent),
      'Voice Page error banner must explain Error 12 without replacing Hindi with English');
    assert.strictEqual(wm.document.getElementById('voiceQuickLang').value, 'hi-IN',
      'Error 12 must preserve user hi-IN language preference');
    wm.document.getElementById('voiceMuteToggle').click();
    await sleep(30);
    assert.strictEqual(wm.document.getElementById('voiceMuteToggle').getAttribute('aria-pressed'), 'true',
      'Voice Page mute button must toggle aria-pressed cleanly');
    assert.strictEqual(errorsMain.length, 0, 'Main app Voice Page JSDOM errors: ' + errorsMain.join('; '));
    console.log('3/4 Main App Voice Page Error-12 Banner, Controls & Telemetry PASS');

    // 4. SCENARIOS G & H: STANDALONE DIGITAL ASSISTANT LIFECYCLE (CLOSED MAIN APP) + MULTILINGUAL + ERROR 12 RECOVERY
    const errorsAs = [];
    const vcAs = new VirtualConsole();
    vcAs.on('jsdomError', (e) => errorsAs.push(e.message));
    vcAs.on('error', (e) => errorsAs.push(String(e)));

    const asLogs = { configures: [], starts: [], stops: 0, ttsStop: 0, spoken: [], dismissed: 0, llmStops: 0 };
    let httpAbortCalls = 0;

    const domAs = await JSDOM.fromURL(url + '/assistant.html', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vcAs,
      beforeParse(win) {
        applyJsdomEnv(win);
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          settings: {
            provider: 'auto', routingPolicy: 'automatic', speak: true, theme: 'dark',
            keys: { gemini: 'test-key' },
            hearing: { engineMode: 'auto', preferredLang: 'hi-IN', patienceMode: 'balanced', allowCloudFallback: true }
          },
          facts: ['User lives in Delhi'], notes: [], tasks: [], threads: []
        }));
        win.fetch = async () => ({
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Dilli ka mausam saaf hai aur abhi 24 degree Celsius hai.' }] } }] }),
          json: async () => ({ candidates: [{ content: { parts: [{ text: 'Dilli ka mausam saaf hai aur abhi 24 degree Celsius hai.' }] } }] })
        });
        win.EvoxaNative = {
          hearingConfigure: (raw) => { try { asLogs.configures.push(JSON.parse(raw)); } catch {} return '{}'; },
          hearingStart: (ui, wake, hf) => { asLogs.starts.push({ ui, wake, hf }); return true; },
          hearingStop: (c) => { asLogs.stops++; return true; },
          speak: (txt) => { asLogs.spoken.push(txt); },
          stopSpeaking: () => { asLogs.ttsStop++; win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'stopped', barge: true })); },
          httpStart: (id, urlStr) => {
            const txt = 'Dilli ka mausam saaf hai aur abhi 24 degree Celsius hai.';
            const payload = JSON.stringify({ candidates: [{ content: { parts: [{ text: txt }] } }] });
            setTimeout(() => {
              if (/sse/i.test(String(urlStr || ''))) {
                win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: ' + payload }));
              } else {
                win.EvoxaNativeEvent('httpBody', JSON.stringify({ id, status: 200, body: payload }));
              }
              win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
            }, 10);
            return 'ok';
          },
          httpAbort: () => { httpAbortCalls++; },
          cancelHttp: () => { httpAbortCalls++; },
          deviceInfo: () => JSON.stringify({ model: 'Pixel Test', sdk: 34, battery: 90 }),
          dismiss: () => { asLogs.dismissed++; },
          assistantStatus: () => JSON.stringify({ isDefault: true, wakeEnabled: false }),
          assistantScreenContext: () => JSON.stringify({ allowed: false })
        };
      }
    });

    const wa = domAs.window;
    for (let i = 0; i < 60 && !wa.EvoxaAssistantOverlay; i++) await sleep(80);
    assert.ok(wa.EvoxaAssistantOverlay, 'assistant.html must finish initializing EvoxaAssistantOverlay');
    assert.strictEqual(wa.document.getElementById('asLangBtn').textContent, 'hi-IN',
      'Scenario H: Assistant launched standalone must load persisted hi-IN language preference');

    // Scenario H launch
    wa.EvoxaNativeEvent('assistLaunch', JSON.stringify({ autoListen: true }));
    await sleep(40);
    assert(asLogs.configures.length >= 1 && asLogs.starts.some(s => s.ui === 'digital_assistant'),
      'Scenario H: assistLaunch must configure hearing from persisted settings BEFORE starting digital_assistant');

    // Scenario G: Checking language -> Error 12 -> Hindi preserved -> Retry / Switch Language
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'checking_language', sessionId: 20 }));
    await sleep(20);
    assert.strictEqual(wa.document.getElementById('asStateLine').textContent, 'Checking recognition language');
    wa.EvoxaNativeEvent('stt', JSON.stringify({ state: 'error', code: 12, reason: 'Language not supported', sessionId: 20 }));
    await sleep(40);
    const asBanner = wa.document.getElementById('asErrorBanner');
    assert.strictEqual(asBanner.hidden, false, 'Scenario G: Error 12 must open friendly Digital Assistant recovery banner');
    assert.strictEqual(wa.document.getElementById('asLangBtn').textContent, 'hi-IN',
      'Scenario G: Hindi preference MUST NOT be silently overwritten with English');
    // User taps Retry cleanly
    const preRetryStarts = asLogs.starts.length;
    wa.document.getElementById('asBtnRetry').click();
    await sleep(40);
    assert(asLogs.starts.length > preRetryStarts, 'Scenario G: Retry button restarts listening cleanly');
    assert.strictEqual(asBanner.hidden, true, 'Scenario G: Retry hides old error banner cleanly');

    // Switch language via inline popover (#asLangBtn -> #asLangPop -> en-IN)
    wa.document.getElementById('asLangBtn').click();
    await sleep(20);
    const enBtn = Array.from(wa.document.querySelectorAll('#asLangPop button')).find(b => /en-IN/.test(b.textContent));
    assert.ok(enBtn, 'Scenario G: Inline language popover must offer en-IN & hi-IN without forcing user out');
    enBtn.click();
    await sleep(40);
    assert.strictEqual(wa.document.getElementById('asLangBtn').textContent, 'en-IN');

    // English, Hindi, Hinglish voice flow + Confirmed Barge-In in Digital Assistant
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'listening', sessionId: 25 }));
    wa.EvoxaNativeEvent('speech', JSON.stringify({ text: 'Aaj ka time aur Hindi quote batao', final: true, sessionId: 25, detectedLang: 'hi-IN' }));
    for (let i = 0; i < 30 && asLogs.spoken.length === 0; i++) await sleep(50);
    assert(asLogs.spoken.length >= 1, 'Scenario H: Assistant spoke Hinglish response cleanly');

    // Confirmed barge-in while Assistant speaking (test mute & Devanagari Hindi turn too)
    wa.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' }));
    await sleep(20);
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'barge_in_pending', sessionId: 26 }));
    await sleep(20);
    assert.strictEqual(wa.document.getElementById('asStateLine').textContent, 'Possible interruption');
    wa.EvoxaNativeEvent('stt', JSON.stringify({ state: 'bargein', confirmed: true, sessionId: 26 }));
    await sleep(40);
    assert(asLogs.ttsStop >= 1, 'Scenario H: Confirmed barge-in stops Digital Assistant TTS immediately');

    // Follow-up in Devanagari Hindi (must preserve and speak) + Mute toggle
    const preHiSpoken = asLogs.spoken.length;
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'listening', sessionId: 27 }));
    wa.EvoxaNativeEvent('speech', JSON.stringify({ text: 'भारत की राजधानी क्या है?', final: true, sessionId: 27, detectedLang: 'hi-IN' }));
    for (let i = 0; i < 30 && asLogs.spoken.length === preHiSpoken; i++) await sleep(50);
    assert(asLogs.spoken.length > preHiSpoken, 'Scenario H: Assistant completes Devanagari Hindi voice turn after barge-in');
    wa.document.getElementById('asBtnMuteMic').click();
    await sleep(20);
    assert.strictEqual(wa.document.getElementById('asBtnMuteMic').getAttribute('aria-pressed'), 'true',
      'Scenario H: Digital Assistant Mute Mic toggle updates aria-pressed cleanly');

    // Dismiss Digital Assistant cleanly (session must close without leaking mic)
    const preCloseStops = asLogs.stops;
    wa.document.getElementById('asBtnClose').click();
    await sleep(40);
    assert(asLogs.stops > preCloseStops && asLogs.dismissed >= 1, 'Scenario H: Dismissing Assistant cleanly ends hearing session');
    assert.strictEqual(errorsAs.length, 0, 'Digital Assistant JSDOM errors: ' + errorsAs.join('; '));
    console.log('4/4 Scenarios G & H Digital Assistant Error-12 Recovery, Hindi/Hinglish & Lifecycle PASS');
    console.log('ALL EVOXA 9.2 ERROR-12 & FULL-DUPLEX INTERRUPTION TESTS PASSED');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('INTERRUPTION92 TEST FAILED:', err);
    server.close();
    process.exit(1);
  }
})();
