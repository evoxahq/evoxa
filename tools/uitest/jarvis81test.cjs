/* EVOXA 8.1 Jarvis Autonomous Intelligence System — 10-Scenario Comprehensive Suite */
const http = require('http'), fs = require('fs'), path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.woff2': 'font/woff2', '.vrm': 'application/octet-stream', '.glb': 'model/gltf-binary'
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  let f = null;
  for (const r of ROOTS) {
    const c = path.join(r, p);
    if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; }
  }
  if (!f) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain' });
  fs.createReadStream(f).pipe(res);
});

const errors = [];
server.listen(0, '127.0.0.1', async () => {
  try {
    const vc = new VirtualConsole();
    vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
    vc.on('error', (...a) => errors.push('error: ' + a.join(' ')));

    const httpRequests = [];
    const spokenTexts = [];
    const reminders = [];
    let failNews = false;
    let failGroq = false;
    let slowResearch = false;
    const timers = new Set();

    const dom = await JSDOM.fromURL('http://127.0.0.1:' + server.address().port + '/index.html', {
      runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
      beforeParse(win) {
        const g = { addColorStop() {} };
        win.HTMLCanvasElement.prototype.getContext = () =>
          new Proxy({}, { get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {} });
        win.speechSynthesis = { getVoices: () => [{ name: 'Test', lang: 'en-GB' }], cancel() {}, speak() {} };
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
        win.localStorage.setItem('evoxa.store.v1', JSON.stringify({
          onboarded: true,
          facts: ['User prefers concise technical analysis', 'User lives in Mumbai'],
          settings: {
            provider: 'auto',
            routingPolicy: 'automatic',
            autonomousPlanning: true,
            confirmExternalActions: true,
            keys: { groq: 'gsk_test_123', gemini: 'gem_test_456' },
            speak: false
          }
        }));
        win.EvoxaNative = {
          deviceInfo: () => JSON.stringify({ model: 'Pixel', android: '14', battery: 91 }),
          speak: (t) => { spokenTexts.push(String(t || '')); },
          stopSpeak: () => {},
          startListen: () => {},
          stopListen: () => {},
          cancelHttp: () => {},
          httpAbort: () => {},
          remind: (sec, txt) => {
            reminders.push({ sec, txt });
            return JSON.stringify({ ok: true, in: sec });
          },
          httpStart: (id, url, method, headersJson, body) => {
            httpRequests.push({ id, url, method, body });
            const replyJson = (status, bodyObj, extra) => {
              const bStr = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
              win.EvoxaNativeEvent('httpBody', JSON.stringify(Object.assign({ id, status, body: bStr }, extra || {})));
              win.EvoxaNativeEvent('httpDone', JSON.stringify(Object.assign({ id, status }, extra || {})));
            };
            const delay = (slowResearch && (url.includes('en.wikipedia.org') || url.includes('duckduckgo.com'))) ? 280 : 12;
            const tm = setTimeout(() => {
              timers.delete(tm);
              if (url.includes('geocoding-api.open-meteo.com')) {
                replyJson(200, { results: [{ name: 'Mumbai', admin1: 'Maharashtra', country: 'India', latitude: 19.07, longitude: 72.88 }] });
              } else if (url.includes('api.open-meteo.com')) {
                replyJson(200, {
                  current: { temperature_2m: 28.5, apparent_temperature: 30.2, relative_humidity_2m: 62, weather_code: 1, wind_speed_10m: 11.4, precipitation: 0 },
                  daily: { time: ['2026-12-16'], weather_code: [1], temperature_2m_min: [23], temperature_2m_max: [31], precipitation_probability_max: [5] }
                });
              } else if (url.includes('noozra.com') || url.includes('spaceflightnewsapi.net') || url.includes('news.google.com') || url.includes('hn.algolia.com')) {
                if (failNews) {
                  replyJson(500, { error: 'News service internal outage' });
                } else if (url.includes('hn.algolia.com')) {
                  replyJson(200, { hits: [{ title: 'AI Agents Advance', url: 'https://example.com/news1', created_at: '2026-12-16', objectID: '1' }] });
                } else {
                  replyJson(200, { articles: [{ title: 'AI Agents Advance', source: 'TechWire', link: 'https://example.com/news1', publishedAt: '2026-12-16' }] });
                }
              } else if (url.includes('en.wikipedia.org')) {
                replyJson(200, {
                  query: {
                    pages: {
                      '1': { pageid: 1, title: 'AI Benchmarks Overview', extract: 'Verified benchmark data comparing frontier LLM models, context limits, and tool calling accuracy.' }
                    }
                  }
                });
              } else if (url.includes('duckduckgo.com')) {
                replyJson(200, '<html><body><a class="result-link" href="https://en.wikipedia.org/wiki/AI_Benchmarks_Overview">AI Benchmarks Overview</a><td class="result-snippet">Verified comparison data for current AI models and features.</td></body></html>');
              } else if (url.includes('api.groq.com')) {
                if (failGroq) {
                  replyJson(500, { error: { message: 'Simulated Groq 500 error' } });
                  return;
                }
                const parsed = JSON.parse(body || '{}');
                const sysAndUser = JSON.stringify(parsed.messages || []);
                let text = 'AI encompasses intelligent systems while Machine Learning is a subset that learns patterns from data.';
                if (sysAndUser.includes('FOLLOW-UP TASK CONTEXT')) {
                  text = 'Key summary: the three models differ mainly in context length, latency, and reasoning accuracy.';
                } else if (sysAndUser.includes('28.5')) {
                  text = 'Current Mumbai weather is 28.5°C with 11.4 km/h wind and low rain chance, so outdoor exercise is suitable.';
                } else if (sysAndUser.includes('AUTONOMOUS TASK RESULTS')) {
                  text = 'Structured comparison based on verified research (Source: https://en.wikipedia.org/wiki/AI_Benchmarks_Overview): all three models show strong reasoning and tool-use capabilities.';
                } else if (sysAndUser.includes('PLANNER')) {
                  text = JSON.stringify({
                    complexity: 'complex',
                    summary: 'Multi-source AI research and comparison',
                    steps: [
                      { id: 's1', title: 'Research frontier models', tool: 'web_research', args: { query: 'frontier AI models' }, dependsOn: [] },
                      { id: 's2', title: 'Compare model capabilities', tool: 'web_research', args: { query: 'AI model benchmarks comparison' }, dependsOn: [] }
                    ]
                  });
                }
                win.EvoxaNativeEvent('httpLine', JSON.stringify({
                  id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] })
                }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
              } else if (url.includes('generativelanguage.googleapis.com')) {
                const parsed = JSON.parse(body || '{}');
                const sysAndUser = JSON.stringify(parsed.contents || []);
                let text = 'Gemini fallback answer for research synthesis.';
                if (sysAndUser.includes('FOLLOW-UP TASK CONTEXT')) {
                  text = 'Key summary: the main findings highlight model speed, reasoning, and tool integration.';
                } else if (sysAndUser.includes('28.5')) {
                  text = 'Mumbai is currently 28.5°C and clear, making outdoor exercise suitable with light hydration. Source: https://open-meteo.com/';
                } else if (sysAndUser.includes('AUTONOMOUS TASK RESULTS')) {
                  text = 'Structured model comparison prepared from live verified research sources: https://en.wikipedia.org/wiki/AI_Benchmarks_Overview';
                }
                win.EvoxaNativeEvent('httpLine', JSON.stringify({
                  id, line: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })
                }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
              } else {
                replyJson(404, { error: 'unmocked url ' + url });
              }
            }, delay);
            timers.add(tm);
            return 'ok';
          }
        };
      }
    });

    const w = dom.window;
    const d = w.document;
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    await sleep(3200);
    if (errors.length) {
      console.error('Console/JSDOM errors on boot:', errors);
    }

    const sendChat = async (text) => {
      const prev = d.querySelectorAll('.msg.bot .bubble').length;
      const inp = d.getElementById('input');
      inp.value = text;
      inp.dispatchEvent(new w.Event('input', { bubbles: true }));
      d.getElementById('btnSend').click();
      return prev;
    };
    const waitIdle = async (prevCount = 0, maxMs = 5000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < maxMs) {
        const busy = !d.getElementById('typing').hidden || d.body.dataset.state === 'thinking' || d.body.dataset.state === 'responding';
        const msgs = Array.from(d.querySelectorAll('.msg.bot .bubble')).map(x => x.textContent.trim());
        if (!busy && msgs.length > prevCount && msgs[msgs.length - 1].length > 0) {
          return msgs[msgs.length - 1];
        }
        await sleep(30);
      }
      const msgs = Array.from(d.querySelectorAll('.msg.bot .bubble')).map(x => x.textContent.trim());
      return msgs[msgs.length - 1] || '';
    };

    // TEST 1: Simple informational question -> direct chat, no task plan card
    let reqBefore = httpRequests.length;
    let prev = await sendChat('What is the difference between AI and machine learning?');
    const ans1 = await waitIdle(prev);
    assert(ans1.toLowerCase().includes('machine learning'), 'Test 1 answer returned: ' + ans1);
    assert.strictEqual(d.getElementById('jarvisExecCard').hidden, true, 'Test 1 simple chat must NOT open Jarvis plan card');
    console.log('TEST 1 PASS: Simple question routed cleanly without task plan card');

    // TEST 2: Complex multi-step research request -> multi-step DAG plan & synthesis
    reqBefore = httpRequests.length;
    prev = await sendChat('Research three current AI models, compare their features, and create a structured comparison.');
    await sleep(40);
    assert.strictEqual(d.getElementById('jarvisExecCard').hidden, false, 'Test 2 should show Jarvis plan execution card');
    const ans2 = await waitIdle(prev, 6000);
    assert(ans2.toLowerCase().includes('comparison') || ans2.toLowerCase().includes('model'), 'Test 2 produced synthesis: ' + ans2);
    assert.strictEqual(d.getElementById('jarvisExecCard').dataset.status, 'Completed', 'Test 2 plan should reach Completed state');
    console.log('TEST 2 PASS: Multi-step research plan executed & synthesized');

    // TEST 3: Dependent tool execution -> weather_get then recommendation synthesis
    reqBefore = httpRequests.length;
    prev = await sendChat('Check the current weather in Mumbai and explain whether outdoor exercise would be suitable.');
    const ans3 = await waitIdle(prev, 6000);
    const recentUrls3 = httpRequests.slice(reqBefore).map(r => r.url);
    assert(recentUrls3.some(u => u.includes('open-meteo.com')), 'Test 3 called open-meteo');
    assert(ans3.includes('28.5') && ans3.toLowerCase().includes('exercise'), 'Test 3 combined weather & recommendation: ' + ans3);
    console.log('TEST 3 PASS: Dependent weather + analysis completed');

    // TEST 4: Tool failure recovery (news_latest HTTP 500 -> dynamic web_research fallback)
    failNews = true;
    reqBefore = httpRequests.length;
    prev = await sendChat('Find the latest news on AI technology and compare the top verified developments.');
    const ans4 = await waitIdle(prev, 6000);
    failNews = false;
    const recentUrls4 = httpRequests.slice(reqBefore).map(r => r.url);
    assert(recentUrls4.some(u => u.includes('noozra.com') || u.includes('hn.algolia.com')), 'Test 4 attempted news_latest');
    assert(recentUrls4.some(u => u.includes('en.wikipedia.org') || u.includes('duckduckgo.com')), 'Test 4 recovered with web fallback');
    assert(ans4.length > 20, 'Test 4 returned synthesized answer after recovery');
    console.log('TEST 4 PASS: Dynamic fallback recovery after tool outage');

    // TEST 5: Context-aware follow-up reuses saved task findings without re-running searches
    reqBefore = httpRequests.length;
    prev = await sendChat('Now summarize only the most important findings.');
    const ans5 = await waitIdle(prev, 4000);
    const recentUrls5 = httpRequests.slice(reqBefore).map(r => r.url);
    assert(!recentUrls5.some(u => u.includes('en.wikipedia.org') || u.includes('duckduckgo.com')), 'Test 5 follow-up should NOT re-run web searches');
    assert(ans5.toLowerCase().includes('summary') || ans5.toLowerCase().includes('findings'), 'Test 5 answered follow-up: ' + ans5);
    console.log('TEST 5 PASS: Follow-up reused prior task findings');

    // TEST 6: Strict Manual provider selection -> does NOT silently switch away from Groq
    d.getElementById('btnNavSettings').click();
    await sleep(60);
    const rp = d.getElementById('routingPolicy');
    rp.value = 'manual';
    rp.dispatchEvent(new w.Event('change', { bubbles: true }));
    const rt = d.getElementById('routing');
    rt.value = 'groq';
    rt.dispatchEvent(new w.Event('change', { bubbles: true }));
    d.getElementById('btnNavChat').click();
    await sleep(60);

    failGroq = true;
    reqBefore = httpRequests.length;
    prev = await sendChat('Explain quantum entanglement briefly.');
    await waitIdle(prev, 4000);
    failGroq = false;
    const recentUrls6 = httpRequests.slice(reqBefore).map(r => r.url);
    assert(recentUrls6.some(u => u.includes('api.groq.com')), 'Test 6 attempted manual Groq');
    assert(!recentUrls6.some(u => u.includes('generativelanguage.googleapis.com')), 'Test 6 manual policy MUST NOT silently switch to Gemini');
    // Restore automatic routing
    rp.value = 'automatic';
    rp.dispatchEvent(new w.Event('change', { bubbles: true }));
    rt.value = 'auto';
    rt.dispatchEvent(new w.Event('change', { bubbles: true }));
    console.log('TEST 6 PASS: Manual routing policy strictly respected without silent provider switching');

    // TEST 7: Active task cancellation
    slowResearch = true;
    await sendChat('Research neural scaling laws and analyze three recent papers in depth.');
    await sleep(70);
    assert.strictEqual(d.getElementById('jarvisExecCard').hidden, false, 'Test 7 card visible before cancel');
    d.getElementById('btnJeCancel').click();
    await sleep(320);
    slowResearch = false;
    assert.strictEqual(d.getElementById('jarvisExecCard').dataset.status, 'Cancelled', 'Test 7 plan status must become Cancelled');
    console.log('TEST 7 PASS: Active plan cancelled cleanly without reporting completion');

    // TEST 8: Authorization & Confirmation gate for destructive action
    prev = await sendChat('Delete all my saved memory data.');
    await sleep(120);
    assert.strictEqual(d.getElementById('jarvisConfirmCard').hidden, false, 'Test 8 must open confirmation card before destructive wipe');
    d.getElementById('btnJcDecline').click();
    await waitIdle(prev, 2000);
    const memAfterDecline = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).facts;
    assert(memAfterDecline.length === 2, 'Test 8 decline must preserve saved facts (' + memAfterDecline.length + ')');
    console.log('TEST 8 PASS: Destructive action gated on user confirmation and preserved on decline');

    // TEST 9: Activity Hub, Real Reminder Scheduling & Memory Opt-Out
    prev = await sendChat('Do not remember that my temporary code is 9988.');
    await waitIdle(prev, 3000);
    const memAfterOptOut = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).facts;
    assert(!memAfterOptOut.some(f => f.includes('9988')), 'Test 9b opt-out must not persist 9988');
    // Test real reminder scheduling state persistence
    prev = await sendChat('Remind me in 30 seconds to stretch');
    await waitIdle(prev, 3000);
    assert(reminders.length >= 1, 'Test 9c remind invoked native Android AlarmManager bridge');
    // Navigate to Activity and verify real history items + view switch resilience
    d.getElementById('btnNavActivity').click();
    await sleep(80);
    const actText = d.getElementById('activityTaskList').textContent;
    const schedText = d.getElementById('activitySchedList').textContent;
    assert(actText.includes('Completed') || actText.includes('Cancelled'), 'Test 9 Activity lists real recorded task states');
    assert(schedText.includes('Scheduled'), 'Test 9 Activity displays real Scheduled reminder state');
    d.getElementById('btnNavChat').click();
    await sleep(60);
    console.log('TEST 9 PASS: Lifecycle navigation, Activity history, real scheduling & memory opt-out verified');

    // TEST 10: Voice multi-tool execution triggers plan + speaks final answer
    if (d.getElementById('swSpeak').getAttribute('aria-checked') !== 'true') d.getElementById('swSpeak').click();
    w.EvoxaUI.openVoice();
    await sleep(60);
    spokenTexts.length = 0;
    const prevVoiceCount = d.querySelectorAll('.msg.bot .bubble').length;
    w.EvoxaNativeEvent('speech', JSON.stringify({ text: 'Check the current weather in Mumbai and explain whether outdoor exercise is good', final: true }));
    await waitIdle(prevVoiceCount, 6000);
    await sleep(220);
    assert(spokenTexts.some(t => t.includes('28.5') || t.toLowerCase().includes('exercise')), 'Test 10 voice turn executed plan and spoke answer: ' + spokenTexts.join(' | '));
    console.log('TEST 10 PASS: Voice multi-tool execution & spoken output verified');

    assert.strictEqual(errors.length, 0, 'Zero runtime JS errors expected, got: ' + errors.join(' ; '));
    console.log('ALL 10 EVOXA 8.1 JARVIS TESTS PASSED');
    timers.forEach(t => clearTimeout(t));
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('TEST FAILURE:', err);
    server.close();
    process.exit(1);
  }
});
