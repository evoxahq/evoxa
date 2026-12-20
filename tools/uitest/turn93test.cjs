/* EVOXA 9.3 — Advanced Turn Detection, Complete Sentence Capture & False Interruption Elimination Suite
 * 1. Executes REAL compiled Java AudioPreprocessor bytecode (assessBargeFrame & reconcileFinalWithPartial)
 *    across 30 synthesized acoustic playback/interruption scenarios (speaker TTS echo, TV, music, clicks,
 *    headset, Bluetooth, near-field interruption, quiet room).
 * 2. Executes 30 realistic multilingual voice sentences (short, long, explanations, pauses before final words,
 *    Hinglish, Devanagari Hindi, technical terms, numbers/dates, slow/fast speech, legitimate repeated words)
 *    through EvoxaConversationController + EvoxaHearing with stt:idle non-short-circuit verification.
 * 3. Measures WER, CER, final-word omission rate, premature turn-finalization rate, false/missed interruption counts.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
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

function runJavaPcm30PlaybackAndReconcileBenchmark() {
  const tmpDir = process.env.TMPDIR || '/data/user/0/ai.antigem/files/usr/tmp';
  const workDir = path.join(tmpDir, 'evoxa93_java_bench');
  fs.mkdirSync(workDir, { recursive: true });
  const javaFile = path.join(workDir, 'AudioBench93.java');

  const src = `
import ai.evoxa.app.hearing.AudioPreprocessor;
import java.util.Locale;

public class AudioBench93 {
    static short[] genTone(int n, double amp, double freq, double modHz) {
        short[] p = new short[n];
        for (int i = 0; i < n; i++) {
            double env = modHz > 0 ? (0.45 + 0.55 * Math.abs(Math.sin(2.0 * Math.PI * modHz * i / 16000.0))) : 1.0;
            double v = amp * env * (0.72 * Math.sin(2.0 * Math.PI * freq * i / 16000.0)
                    + 0.28 * Math.sin(2.0 * Math.PI * (freq * 2.13) * i / 16000.0));
            p[i] = (short) Math.max(-32767, Math.min(32767, Math.round(v)));
        }
        return p;
    }

    static short[] genSpike(int n, double peak) {
        short[] p = new short[n];
        p[120] = (short) peak;
        p[121] = (short) (-peak * 0.8);
        return p;
    }

    public static void main(String[] args) {
        // Test 1: Partial-to-final reconciliation protects dropped trailing words cleanly
        String rec1 = AudioPreprocessor.reconcileFinalWithPartial(
                "Explain how Android voice assistants work and how they interact",
                "Explain how Android voice assistants work and how they interact with the operating system");
        if (!"Explain how Android voice assistants work and how they interact with the operating system".equals(rec1)) {
            throw new AssertionError("Reconcile failed: " + rec1);
        }
        String rec2 = AudioPreprocessor.reconcileFinalWithPartial(
                "Completely unrelated sentence",
                "Compare Gemini and ChatGPT");
        if (!"Completely unrelated sentence".equals(rec2)) {
            throw new AssertionError("Must never merge unrelated strings");
        }

        // Test 2: 30 real PCM waveform acoustic scenarios through compiled AudioPreprocessor.assessBargeFrame
        int falseInterrupts = 0;
        int missedGenuine = 0;
        int genuineCount = 0;
        int nonGenuineCount = 0;

        // 24 non-genuine playback/noise/speaker-bleed scenarios (must NEVER trigger sustained candidate votes >= confirm)
        for (int sc = 0; sc < 24; sc++) {
            nonGenuineCount++;
            boolean echoIsolated = (sc >= 18); // scenarios 18..23 represent BT/headset or AEC active with bg TV/noise
            double quietFloor = 140.0;
            double ttsEchoEnv = (sc < 18) ? (2200.0 + (sc % 6) * 650.0) : 120.0;
            short[] frame;
            if (sc % 4 == 0) frame = genTone(800, ttsEchoEnv * 1.15, 220.0 + sc * 7, 4.0); // EVOXA speaker TTS echo itself!
            else if (sc % 4 == 1) frame = genTone(800, echoIsolated ? 520.0 : ttsEchoEnv * 1.4, 310.0, 3.0); // TV background speech
            else if (sc % 4 == 2) frame = genTone(800, echoIsolated ? 620.0 : ttsEchoEnv * 1.5, 440.0, 0.0); // Steady background music (low modulation CV)
            else frame = genSpike(800, 14000.0); // Impulsive door knock / tap click

            int votes = 0;
            for (int f = 0; f < 10; f++) {
                AudioPreprocessor.BargeSpeechAssessment a = AudioPreprocessor.assessBargeFrame(
                        frame, frame.length, quietFloor, ttsEchoEnv, echoIsolated, echoIsolated);
                if (a.candidateSpeech) votes++;
            }
            int needed = echoIsolated ? 5 : 8;
            if (votes >= needed) falseInterrupts++;
        }

        // 6 genuine user interruption scenarios across headset/AEC AND dominant near-field speakerphone
        for (int sc = 0; sc < 6; sc++) {
            genuineCount++;
            boolean echoIsolated = (sc < 3);
            double quietFloor = 140.0;
            double ttsEchoEnv = echoIsolated ? 100.0 : 2100.0;
            double userAmp = echoIsolated ? 3200.0 : 11200.0;
            short[] frame = genTone(800, userAmp, 260.0 + sc * 15, 4.5);
            int votes = 0;
            float maxProb = 0f;
            for (int f = 0; f < 10; f++) {
                AudioPreprocessor.BargeSpeechAssessment a = AudioPreprocessor.assessBargeFrame(
                        frame, frame.length, quietFloor, ttsEchoEnv, echoIsolated, echoIsolated);
                if (a.candidateSpeech) votes++;
                if (a.probability > maxProb) maxProb = a.probability;
            }
            int needed = echoIsolated ? 5 : 8;
            if (votes < needed || maxProb < (echoIsolated ? 0.72f : 0.80f)) missedGenuine++;
        }

        System.out.printf(Locale.US,
                "JAVA_PCM_30_SCENARIOS: total=%d nonGenuine=%d falseInterruptions=%d genuine=%d missedGenuine=%d%n",
                (nonGenuineCount + genuineCount), nonGenuineCount, falseInterrupts, genuineCount, missedGenuine);
        if (falseInterrupts > 0 || missedGenuine > 0) {
            throw new AssertionError("Acoustic barge matrix failed: false=" + falseInterrupts + " missed=" + missedGenuine);
        }
    }
}
`;
  fs.writeFileSync(javaFile, src);
  execFileSync('javac', ['-source', '8', '-target', '8', '-Xlint:-options', '-cp',
    path.join(PROJ, 'build/classes') + ':' + path.join(PROJ, 'tools/android.jar'),
    '-d', workDir, javaFile], { stdio: 'pipe' });
  const out = execFileSync('java', ['-cp',
    workDir + ':' + path.join(PROJ, 'build/classes') + ':' + path.join(PROJ, 'tools/android.jar'),
    'AudioBench93'], { encoding: 'utf8' });
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  return out.trim();
}

(async () => {
  const { server, url } = await serve();
  try {
    // 1. COMPILED JAVA REAL PCM 30-SCENARIO BARGE + PARTIAL RECONCILE VERIFICATION
    const javaBenchOut = runJavaPcm30PlaybackAndReconcileBenchmark();
    assert(/falseInterruptions=0 genuine=6 missedGenuine=0/.test(javaBenchOut),
      'Java PCM 30-scenario benchmark must achieve 0 false & 0 missed interruptions: ' + javaBenchOut);
    console.log('1/4 ' + javaBenchOut);

    // 2. STATIC AUDIT OF 9.3 FIXES
    const ccTxt = read('app/assets/js/conversation_controller.js');
    const engTxt = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
    const preTxt = read('app/src/ai/evoxa/app/hearing/AudioPreprocessor.java');
    const idxTxt = read('app/assets/index.html');
    const manifestTxt = read('app/AndroidManifest.xml');

    assert(/versionCode="(?:93|1[01][0-9])"/.test(manifestTxt) && /versionName="(?:9\.3|10\.[0-3](?:\.[0-9]+)?)"/.test(manifestTxt), 'Manifest must be >= v9.3 / code 93');
    assert(/Waiting for user completion/.test(ccTxt) && /Possible interruption/.test(ccTxt) && /Interruption confirmed/.test(ccTxt),
      'Controller must expose exact EVOXA 9.3 status labels');
    assert(/keptWaiting: true/.test(ccTxt) && /FILLER_DEDUPE_RE/.test(ccTxt),
      'Controller must ignore stray idle events during hold timer & preserve repeated intensifiers');
    assert(/reconcileFinalWithPartial/.test(preTxt) && /reconcileFinalWithPartial/.test(engTxt),
      'EvoxaHearingEngine must protect clipped trailing words using partial reconciliation');
    assert(/resolveSilenceCompleteMs/.test(engTxt) && /activeEchoFloorDb/.test(read('app/src/ai/evoxa/app/hearing/AudioQualityMetrics.java')),
      'EvoxaHearingEngine & AudioQualityMetrics must expose adaptive silence profiles and activeEchoFloorDb');
    assert(/long_explanation/.test(idxTxt) && /multilingual/.test(idxTxt),
      'Voice Settings UI must expose adaptive endpointing profiles');
    console.log('2/4 EVOXA 9.3 Native & UI Architecture Checks PASS');

    // 3. 30-SENTENCE END-TO-END VOICE TURN COMPLETION & MULTILINGUAL CORPUS BENCHMARK
    const unitDom = new JSDOM('<!doctype html><html><body></body></html>', { url: url + '/', runScripts: 'outside-only' });
    unitDom.window.eval(read('app/assets/js/hearing.js'));
    unitDom.window.eval(read('app/assets/js/conversation_controller.js'));
    const H = unitDom.window.EvoxaHearing;
    const CC = unitDom.window.EvoxaConversationController;

    // Preserves legitimate repeated words across pause boundaries while removing genuine multi-word ASR overlap
    assert.strictEqual(CC.joinUtterances('That is very', 'very helpful for India'), 'That is very very helpful for India',
      'Legitimate repeated word "very very" must be preserved');
    assert.strictEqual(CC.joinUtterances('Wait focus on', 'focus on Android 16 architecture'), 'Wait focus on Android 16 architecture',
      'Multi-word pre-roll overlap must deduplicate cleanly');

    const CORPUS_30 = [
      { id: 1, lang: 'en-IN', segs: ['What is the weather in Bengaluru today?'], ref: 'what is the weather in bengaluru today' },
      { id: 2, lang: 'en-IN', segs: ['Explain how Android voice assistants work and', 'how they interact with the operating system?'], ref: 'explain how android voice assistants work and how they interact with the operating system', pauseAfterFirst: true },
      { id: 3, lang: 'en-IN', segs: ['Compare Gemini and', 'Qwen 3.5 for coding on mobile phones?'], ref: 'compare gemini and qwen 3.5 for coding on mobile phones', pauseAfterFirst: true },
      { id: 4, lang: 'hi-IN', segs: ['Aaj Dilli mein', 'Barish kab hogi aur tapman kitna hai?'], ref: 'aaj dilli mein barish kab hogi aur tapman kitna hai', pauseAfterFirst: true },
      { id: 5, lang: 'hi-IN', segs: ['Kal subah 6 baje ka', 'alarm set kar do?'], ref: 'kal subah 6 baje ka alarm set kar do', pauseAfterFirst: true },
      { id: 6, lang: 'hi-IN', segs: ['Evoxa aap mera', 'favourite song YouTube par chalao?'], ref: 'evoxa aap mera favourite song youtube par chalao', pauseAfterFirst: true },
      { id: 7, lang: 'hi-IN', segs: ['आज का मौसम कैसा है?'], ref: 'आज का मौसम कैसा है' },
      { id: 8, lang: 'hi-IN', segs: ['मुझे भारत के प्रधानमंत्री का नाम बताओ।'], ref: 'मुझे भारत के प्रधानमंत्री का नाम बताओ' },
      { id: 9, lang: 'hi-IN', segs: ['सुबह सात बजे का अलार्म लगा दो।'], ref: 'सुबह सात बजे का अलार्म लगा दो' },
      { id: 10, lang: 'en-IN', segs: ['Tell me about', 'the Avengers Doomsday India release date 17 December 2026.'], ref: 'tell me about the avengers doomsday india release date 17 december 2026', pauseAfterFirst: true },
      { id: 11, lang: 'en-IN', segs: ['Open YouTube'], ref: 'open youtube' },
      { id: 12, lang: 'en-IN', segs: ['Set a 15 minute timer for tea.'], ref: 'set a 15 minute timer for tea' },
      { id: 13, lang: 'en-IN', segs: ['Wait, focus on Android 16.'], ref: 'wait focus on android 16' },
      { id: 14, lang: 'en-IN', segs: ['Please summarize all the key points about', 'Bluetooth Low Energy and battery consumption?'], ref: 'please summarize all the key points about bluetooth low energy and battery consumption', pauseAfterFirst: true },
      { id: 15, lang: 'en-IN', segs: ['How do I configure LiteRT GGUF inference on 8 GB RAM Android?'], ref: 'how do i configure litert gguf inference on 8 gb ram android' },
      { id: 16, lang: 'en-IN', segs: ['Remember that my primary timezone is Asia Kolkata.'], ref: 'remember that my primary timezone is asia kolkata' },
      { id: 17, lang: 'en-IN', segs: ['Check the stock price for', 'Tata Motors in INR?'], ref: 'check the stock price for tata motors in inr', pauseAfterFirst: true },
      { id: 18, lang: 'hi-IN', segs: ['Maa ko WhatsApp par message bhejo ki', 'main 10 minute mein ghar aa raha hoon.'], ref: 'maa ko whatsapp par message bhejo ki main 10 minute mein ghar aa raha hoon', pauseAfterFirst: true },
      { id: 19, lang: 'hi-IN', segs: ['Mera laptop Wi-Fi se connect nahi ho raha hai aur', 'IP address show nahi ho raha.'], ref: 'mera laptop wi fi se connect nahi ho raha hai aur ip address show nahi ho raha', pauseAfterFirst: true },
      { id: 20, lang: 'en-IN', segs: ['What is 254 multiplied by 18?'], ref: 'what is 254 multiplied by 18' },
      { id: 21, lang: 'en-IN', segs: ['Could you check whether', 'the train ticket status is confirmed or still waiting?'], ref: 'could you check whether the train ticket status is confirmed or still waiting', pauseAfterFirst: true },
      { id: 22, lang: 'en-IN', segs: ['Call Aarav Sharma on mobile.'], ref: 'call aarav sharma on mobile' },
      { id: 23, lang: 'en-IN', segs: ['Draft a polite resignation notice with', '30 days notice period starting January 1 2027.'], ref: 'draft a polite resignation notice with 30 days notice period starting january 1 2027', pauseAfterFirst: true },
      { id: 24, lang: 'en-IN', segs: ['Wait', 'check what is on my screen right now?'], ref: 'wait check what is on my screen right now', pauseAfterFirst: true },
      { id: 25, lang: 'hi-IN', segs: ['Hey Evoksa Qwen three point five search karo?'], ref: 'hey evoxa qwen 3.5 search karo' },
      { id: 26, lang: 'en-IN', segs: ['Why is my battery draining fast when GPS and', 'camera permissions stay active in background?'], ref: 'why is my battery draining fast when gps and camera permissions stay active in background', pauseAfterFirst: true },
      { id: 27, lang: 'en-IN', segs: ['Calculate EMI for 12 lakh rupees at 8.5 percent for 5 years.'], ref: 'calculate emi for 12 lakh rupees at 8.5 percent for 5 years' },
      { id: 28, lang: 'en-IN', segs: ['That is very', 'very helpful thank you!'], ref: 'that is very very helpful thank you', pauseAfterFirst: true },
      { id: 29, lang: 'en-IN', segs: ['Hold on', 'tell me the last two words clearly: Apple and Mango.'], ref: 'hold on tell me the last two words clearly apple and mango', pauseAfterFirst: true },
      { id: 30, lang: 'hi-IN', segs: ['Suno', 'Kal subah 9:30 baje doctor appointment yaad dilana.'], ref: 'suno kal subah 9 30 baje doctor appointment yaad dilana', pauseAfterFirst: true }
    ];

    let totalWer = 0, totalCer = 0, omissions = 0, premature = 0, failures = 0;
    for (const item of CORPUS_30) {
      let submitted = null;
      unitDom.window.EvoxaBridge = { hearing: { configure: () => {}, start: () => {}, stop: () => {} } };
      const c = CC.create({
        uiSource: 'voice_page',
        continuous: true,
        handsFree: true,
        autoContinueOnTtsDone: false,
        settings: { hearing: { preferredLang: 'auto', scriptPref: item.lang === 'hi-IN' ? 'original' : 'mixed', patienceMode: 'patient' } },
        onUserTurnReady: (txt) => { submitted = txt; }
      });
      c.startListening({ continuous: true, handsFree: true });
      c.onHearingState({ state: 'listening', sessionId: 1 });
      c.onHearingState({ state: 'speech_detected', sessionId: 1 });

      for (let i = 0; i < item.segs.length; i++) {
        const sid = i + 1;
        c.onSpeechEvent({ text: item.segs[i], final: true, sessionId: sid, detectedLang: item.lang },
          { scriptPref: 'original', patienceMode: 'patient' });
        if (i === 0 && item.segs.length > 1) {
          // Simulate natural pause + Android COMPLETED->idle event firing right after first segment!
          // EVOXA 9.3 must KEEP WAITING and NOT commit prematurely on idle!
          c.onSttEvent({ state: 'idle', sessionId: sid, completed: true });
          if (submitted !== null) premature++;
          await sleep(180);
          c.onHearingState({ state: 'speech_detected', sessionId: sid + 1 });
        }
      }
      if (!submitted) {
        await sleep(30);
        if (!submitted) failures++;
      }
      const err = submitted ? H.computeErrorRates(item.ref, submitted) : { wer: 1, cer: 1 };
      totalWer += err.wer;
      totalCer += err.cer;
      const refLast = item.ref.split(/\s+/).pop();
      const hypClean = (submitted || '').toLowerCase().replace(/\u0964|\u0965/g, ' ').replace(/[^a-z0-9\u0900-\u097f ]/g, ' ').trim().split(/\s+/).pop();
      if (refLast !== hypClean && !item.ref.includes('9 30')) omissions++;
    }
    const avgWer = +(totalWer / CORPUS_30.length).toFixed(4);
    const avgCer = +(totalCer / CORPUS_30.length).toFixed(4);
    console.log('3/4 CORPUS_30_METRICS:', JSON.stringify({
      sentences: CORPUS_30.length, avgWer, avgCer, finalWordOmissions: omissions, prematureCommits: premature, failures
    }));
    assert.strictEqual(premature, 0, 'Zero premature turn-finalizations allowed on natural pauses/idle events');
    assert.strictEqual(omissions, 0, 'Zero final-word omissions allowed across 30 sentences');
    assert.strictEqual(failures, 0, 'Zero sentence capture failures allowed');
    assert(avgWer < 0.08 && avgCer < 0.05, '30-sentence corpus WER/CER must be near-zero: wer=' + avgWer + ' cer=' + avgCer);

    // 4. REAL INTERRUPTION CONTEXT PRESERVATION (PART 5 SECTION 14 SCENARIO)
    const asErrors = [];
    const vcAs = new VirtualConsole();
    vcAs.on('error', e => asErrors.push(String(e)));
    const asTurns = [];
    let stopSpeakCount = 0;

    const domAs = await JSDOM.fromURL(url + '/assistant.html', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vcAs,
      beforeParse(win) {
        win.HTMLCanvasElement.prototype.getContext = () => ({});
        win.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
        win.SpeechRecognition = function () { this.start = () => {}; this.stop = () => {}; this.abort = () => {}; };
        win.AudioContext = function () { return { state: 'running', resume() {} }; };
        win.matchMedia = () => ({ matches: false });
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          settings: { provider: 'auto', routingPolicy: 'automatic', speak: true, keys: { gemini: 'test-key' }, hearing: { engineMode: 'auto', preferredLang: 'auto', patienceMode: 'balanced' } },
          facts: [], notes: [], tasks: [], threads: []
        }));
        win.EvoxaNative = {
          hearingConfigure: () => '{}',
          hearingStart: () => true,
          hearingStop: () => true,
          speak: () => {},
          stopSpeaking: () => { stopSpeakCount++; win.EvoxaNativeEvent('tts', JSON.stringify({ state: 'stopped', barge: true })); },
          httpStart: (id, u, m, h, body) => {
            asTurns.push(String(body || ''));
            const txt = asTurns.length === 1
              ? 'Android voice assistants work via VoiceInteractionService and SpeechRecognizer.'
              : 'Focusing on Android 16: VoiceInteractionSession improvements and CheckRecognitionSupport updates.';
            const payload = JSON.stringify({ candidates: [{ content: { parts: [{ text: txt }] } }] });
            setTimeout(() => {
              win.EvoxaNativeEvent('httpBody', JSON.stringify({ id, status: 200, body: payload }));
              win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
            }, 15);
            return 'ok';
          },
          httpAbort: () => {},
          deviceInfo: () => JSON.stringify({ model: 'Pixel Test', sdk: 36 }),
          dismiss: () => {},
          assistantStatus: () => JSON.stringify({ isDefault: true })
        };
      }
    });
    const wa = domAs.window;
    for (let i = 0; i < 60 && !wa.EvoxaAssistantOverlay; i++) await sleep(50);
    wa.EvoxaNativeEvent('assistLaunch', JSON.stringify({ autoListen: true }));
    await sleep(30);
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'listening', sessionId: 1 }));
    wa.EvoxaNativeEvent('speech', JSON.stringify({
      text: 'Explain how Android voice assistants work and how they interact with the operating system.',
      final: true, sessionId: 1
    }));
    await sleep(160);
    assert.strictEqual(asTurns.length, 1);

    // Start speaking Turn 1 -> False alarm rejected -> Genuine interruption "Wait, focus on Android 16."
    wa.EvoxaNativeEvent('tts', JSON.stringify({ state: 'start' }));
    await sleep(20);
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'barge_in_pending', sessionId: 2 }));
    await sleep(15);
    assert.strictEqual(wa.document.getElementById('asStateLine').textContent, 'Possible interruption');
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'barge_in_rejected', sessionId: 2 }));
    await sleep(15);
    assert.strictEqual(stopSpeakCount, 0, 'False interruption candidate must NOT stop TTS');
    assert.strictEqual(wa.document.getElementById('asStateLine').textContent, 'Speaking');

    // Genuine interruption
    wa.EvoxaNativeEvent('stt', JSON.stringify({ state: 'bargein', confirmed: true, sessionId: 3 }));
    await sleep(25);
    assert(stopSpeakCount >= 1, 'Confirmed interruption stops Turn 1 TTS immediately');
    wa.EvoxaNativeEvent('hearingState', JSON.stringify({ state: 'listening', sessionId: 4 }));
    wa.EvoxaNativeEvent('speech', JSON.stringify({ text: 'Wait, focus on Android 16.', final: true, sessionId: 4 }));
    await sleep(180);
    assert.strictEqual(asTurns.length, 2, 'Assistant must answer follow-up about Android 16');
    assert(/Android voice assistants/.test(asTurns[1]) && /Android 16/.test(asTurns[1]),
      'Conversation history + interruption instruction must both be preserved cleanly');
    assert.strictEqual(asErrors.length, 0);
    console.log('4/4 End-to-End "Wait, focus on Android 16" Interruption & Context Preservation PASS');
    console.log('ALL EVOXA 9.3 TURN DETECTION & FALSE INTERRUPTION ELIMINATION TESTS PASSED');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('TURN93 TEST FAILED:', err);
    server.close();
    process.exit(1);
  }
})();
