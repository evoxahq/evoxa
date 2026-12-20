/* EVOXA — Live Date Resolution, Search Query Integrity & Factual Verification Test Suite (Tests A–J) */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2'
};

const now = Date.now();
const initialStore = {
  onboarded: true,
  settings: {
    provider: 'auto',
    keys: { groq: 'test-groq-key' },
    customProviders: [],
    models: {},
    speak: false,
    wake: false,
    sound: false,
    haptics: false,
    autonomousPlanning: true
  },
  threads: [
    {
      id: 't_doomsday',
      title: 'Avengers: Doomsday Release Date',
      createdAt: now - 3600000,
      updatedAt: now - 1800000,
      messages: [
        { id: 'm1', role: 'user', content: 'Avengers: Doomsday release date in India', ts: now - 1800000 },
        { id: 'm2', role: 'assistant', content: 'Confirmed 17 December 2026 in India.', ts: now - 1790000, state: 'Completed' }
      ]
    },
    {
      id: 't_active',
      title: 'New Chat',
      createdAt: now,
      updatedAt: now,
      messages: []
    }
  ],
  activeThreadId: 't_active',
  messages: [],
  facts: ['User is from India'],
  notes: [],
  tasks: []
};

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let p = decodeURIComponent(urlPath);
  if (p === '/') p = '/index.html';
  let f = null;
  for (const r of ROOTS) {
    const c = path.join(r, p);
    if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; }
  }
  if (!f) { res.writeHead(404); res.end(); return; }
  if (p === '/index.html') {
    let html = fs.readFileSync(f, 'utf8');
    html = html.replace(
      '<script src="js/bridge.js">',
      '<script>localStorage.setItem("evoxa.store.v1", ' + JSON.stringify(JSON.stringify(initialStore)) + ');</script>\n<script src="js/bridge.js">'
    );
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

const wait = ms => new Promise(r => setTimeout(r, ms));

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  const errors = [];
  const sentSearchUrls = [];
  const llmRequests = [];
  let llmMode = 'normal'; // 'normal' | 'bad_2024_tool' | 'truncate_with_markers'

  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
  vc.on('error', e => errors.push(String(e)));

  try {
    const dom = await JSDOM.fromURL('http://127.0.0.1:' + port + '/', {
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
      virtualConsole: vc,
      beforeParse(win) {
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
        win.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 16);
        win.cancelAnimationFrame = id => clearTimeout(id);

        win.EvoxaNative = {
          info: () => JSON.stringify({ model: 'Pixel', sdk: 34, battery: 90, online: true }),
          hasMic: () => true,
          hasCamera: () => true,
          llmStatus: () => JSON.stringify({ ready: false }),
          copy: () => {},
          paste: () => '',
          setSystemBarsLight: () => {},
          commandBar: () => {},
          configureTts: () => {},
          keepAwake: () => {},
          wake: () => {},
          httpAbort: () => {},
          httpStart: (id, url, method, headersJson, body) => {
            const u = String(url || '');
            if (u.includes('api.groq.com')) {
              const reqObj = JSON.parse(body || '{}');
              llmRequests.push(reqObj);
              setTimeout(() => {
                if (llmMode === 'bad_2024_tool') {
                  llmMode = 'normal';
                  const payload = '<tool name="web_search">{"query":"Which players RCB bought in today\'s ipl auction 2024"}</tool>';
                  win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: payload }, finish_reason: 'stop' }] }) }));
                  win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: [DONE]' }));
                  win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                  return;
                }
                if (llmMode === 'truncate_with_markers') {
                  llmMode = 'normal';
                  const msg = '<thought>secret internal plan</thought>Partial answer <!-- tool_call:notice_1 --> still writing';
                  win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: msg }, finish_reason: 'length' }] }) }));
                  win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: [DONE]' }));
                  win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                  return;
                }
                win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Verified summary from retrieved sources.' }, finish_reason: 'stop' }] }) }));
                win.EvoxaNativeEvent('httpLine', JSON.stringify({ id, line: 'data: [DONE]' }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
              }, 15);
              return 'started';
            }

            if (u.includes('bing.com/search') || u.includes('lite.duckduckgo.com') || u.includes('news.google.com') || u.includes('en.wikipedia.org')) {
              sentSearchUrls.push(u);
            }

            if (u.includes('bing.com/search') && u.includes('format=rss')) {
              const ql = decodeURIComponent(u).toLowerCase();
              let xml = '<rss><channel></channel></rss>';
              if (ql.includes('eetha')) {
                xml = '<rss><channel>'
                  + '<item><title>Eetha theatrical release date in India: December 4, 2026</title>'
                  + '<link>https://www.bookmyshow.com/movies/eetha</link>'
                  + '<description>Eetha released in Indian theaters on 4 December 2026.</description>'
                  + '<pubDate>Wed, 02 Dec 2026 09:00:00 GMT</pubDate></item>'
                  + '</channel></rss>';
              } else if (ql.includes('2024')) {
                xml = '<rss><channel>'
                  + '<item><title>IPL 2024 Auction: RCB bought Alzarri Joseph and Yash Dayal</title>'
                  + '<link>https://www.iplt20.com/news/2024-rcb-auction</link>'
                  + '<description>At the 2024 IPL auction, Royal Challengers Bangalore bought Alzarri Joseph (INR 11.5 Cr).</description></item>'
                  + '</channel></rss>';
              } else if (ql.includes('ipl') || ql.includes('rcb')) {
                xml = '<rss><channel>'
                  + '<item><title>IPL 2027 Auction LIVE (16 Dec 2026): Official RCB Sold Players List</title>'
                  + '<link>https://www.iplt20.com/auction/2027-rcb-results</link>'
                  + '<description>Official IPL 2027 Auction on 16 December 2026: Royal Challengers Bengaluru verified picks only.</description></item>'
                  + '<item><title>IPL 2024 Auction Archive</title>'
                  + '<link>https://www.espncricinfo.com/story/ipl-2024-auction-rcb</link>'
                  + '<description>Historical IPL 2024 auction saw Alzarri Joseph join RCB.</description></item>'
                  + '</channel></rss>';
              }
              setTimeout(() => {
                win.EvoxaNativeEvent('httpBody', JSON.stringify({ id, status: 200, body: xml }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
              }, 10);
              return 'started';
            }

            if (u.includes('bookmyshow.com') || u.includes('iplt20.com')) {
              setTimeout(() => {
                const body = u.includes('eetha')
                  ? '<html><head><title>Eetha Movie (2026)</title></head><body><main><p>Eetha released in Indian cinemas on 4 December 2026 nationwide.</p></main></body></html>'
                  : '<html><head><title>IPL 2027 Official Auction</title></head><body><main><p>IPL 2027 auction held on 16 December 2026. Only verified sold picks appear on iplt20.com.</p></main></body></html>';
                win.EvoxaNativeEvent('httpBody', JSON.stringify({ id, status: 200, body }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
              }, 10);
              return 'started';
            }

            setTimeout(() => {
              win.EvoxaNativeEvent('httpBody', JSON.stringify({ id, status: 200, body: '<rss><channel></channel></rss>' }));
              win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
            }, 10);
            return 'started';
          },
          browserSetViewport: () => {}, browserCreateTab: () => {}, browserNavigate: () => {},
          browserCloseTab: () => {}, browserBack: () => {}, browserForward: () => {},
          browserReload: () => {}, browserStop: () => {}, browserSetDesktop: () => {}, browserClearData: () => {},
          browserAiAbort: () => {},
          browserInspect: (reqId, url) => {
            sentSearchUrls.push(url);
            setTimeout(() => {
              win.EvoxaNativeEvent('browserAi', JSON.stringify({
                id: reqId, ok: true, url, aiOverview: { present: false, status: 'NOT_PRESENT' }
              }));
            }, 15);
            return 'started';
          }
        };
      }
    });

    const w = dom.window;
    const d = w.document;
    for (let i = 0; i < 40 && (!w.EvoxaTemporal || !w.EvoxaJarvis || !w.EvoxaTools); i++) await wait(50);

    const Temp = w.EvoxaTemporal;
    const J = w.EvoxaJarvis;
    const T = w.EvoxaTools;

    // Pin deterministic test clock: Wednesday, 16 December 2026, Asia/Kolkata (+05:30)
    Temp.setClockOverride('2026-12-16T18:00:00+05:30', 'Asia/Kolkata');

    // TEST A — Current IPL auction resolution
    const tCtxA = Temp.resolveTemporalContext("Which players RCB bought in today's IPL auction, Full details", { userFacts: ['User is from India'] });
    assert.strictEqual(tCtxA.currentDateISO, '2026-12-16');
    assert.strictEqual(tCtxA.timezone, 'Asia/Kolkata');
    assert.strictEqual(tCtxA.competition, 'IPL');
    assert.strictEqual(tCtxA.franchise, 'Royal Challengers Bengaluru');
    assert.strictEqual(tCtxA.seasonYear, 2027, 'Dec 2026 IPL auction must map to IPL 2027 season');
    const qsA = Temp.buildValidatedSearchQueries("Which players RCB bought in today's IPL auction, Full details", tCtxA);
    assert(qsA[0].includes('16 December 2026') && !qsA[0].includes('2024'), 'Test A: Query must resolve today and NEVER include 2024: ' + qsA[0]);

    // TEST B — Explicit historical year (2024) must be preserved
    const tCtxB = Temp.resolveTemporalContext('Which players did RCB buy in the 2024 IPL auction?', { userFacts: ['User is from India'] });
    assert.strictEqual(tCtxB.isHistoricalRequested, true);
    assert.strictEqual(tCtxB.seasonYear, 2024);
    const valB = Temp.validateAndNormalizeQuery('Which players did RCB buy in the 2024 IPL auction?', 'RCB 2024 IPL auction players bought', tCtxB);
    assert(valB.normalized_query.includes('2024') && !valB.rejected, 'Test B: Explicit 2024 must be preserved');

    // TEST C — Explicit IPL 2027 preserved
    const tCtxC = Temp.resolveTemporalContext('RCB players bought in IPL 2027 auction', { userFacts: ['User is from India'] });
    assert.strictEqual(tCtxC.seasonYear, 2027);
    const valC = Temp.validateAndNormalizeQuery('RCB players bought in IPL 2027 auction', 'RCB players bought in IPL 2027 auction', tCtxC);
    assert(valC.normalized_query.includes('2027') && !valC.rejected, 'Test C: Explicit 2027 must be preserved');

    // TEST D — Unrelated Avengers: Doomsday thread must NOT bleed into RCB query
    const fmD = J.classifyFactVerification("Which players RCB bought in today's IPL auction?", {
      userFacts: ['User is from India'],
      recentMessages: [{ role: 'user', content: 'Avengers: Doomsday release date in India' }]
    });
    assert(fmD && fmD.kind === 'sports_auction', 'Test D: Must classify as sports_auction');
    const planD = await J.analyzeAndPlan("Which players RCB bought in today's IPL auction?", { userFacts: ['User is from India'], threadId: 't_active' });
    assert.strictEqual(planD.kind, 'plan');
    const stepQueryD = planD.plan.steps[0].args.query.toLowerCase();
    assert(!stepQueryD.includes('doomsday') && !stepQueryD.includes('avengers') && !stepQueryD.includes('2024'), 'Test D: Zero movie or 2024 bleed: ' + stepQueryD);

    // TEST E — Movie release date ("Eetha movie" without the word "release"): must research AND get PAST tense (4 Dec 2026 vs 16 Dec 2026)
    const fmE = J.classifyFactVerification('Eetha movie', { userFacts: ['User is from India'] });
    assert(fmE && fmE.kind === 'release_date', 'Test E: Even short "Eetha movie" must trigger release_date verification');
    const recE = J.reconcileFactEvidence([
      {
        title: 'Eetha theatrical release date in India: December 4, 2026',
        url: 'https://www.bookmyshow.com/movies/eetha',
        snippet: 'Eetha will hit theaters in India on 4 December 2026.',
        opened: true,
        fullPassage: 'Eetha released in Indian cinemas on 4 December 2026.'
      }
    ], fmE);
    assert.strictEqual(recE.bestTemporalRelation, 'past', 'Test E: 4 Dec 2026 relative to 16 Dec 2026 MUST be past');
    assert.strictEqual(recE.bestDiffDays, -12, 'Test E: Diff days should be -12');
    const synthE = J.buildSynthesisContext({
      goal: 'Eetha movie',
      factMeta: fmE,
      steps: [{ tool: 'web_research', status: 'Completed', title: 'Search', output: { ok: true, results: [{ title: 'BookMyShow', url: 'https://www.bookmyshow.com/movies/eetha', fullPassage: 'Eetha released in Indian cinemas on 4 December 2026.', opened: true }] } }]
    });
    assert(synthE.prompt.includes('PAST-VS-FUTURE TENSE CHECK') && synthE.prompt.includes('IN THE PAST'), 'Test E: Must forbid "is set to release"');

    // TEST G & J — Conflicting & historical auction contamination filtered cleanly
    const recGJ = J.reconcileFactEvidence([
      {
        title: 'IPL 2024 Auction Archive',
        url: 'https://www.espncricinfo.com/story/ipl-2024-auction-rcb',
        snippet: 'At IPL 2024 auction RCB bought Alzarri Joseph for 11.5 crore.'
      },
      {
        title: 'IPL 2027 Auction LIVE (16 Dec 2026): Official RCB Sold Players List',
        url: 'https://www.iplt20.com/auction/2027-rcb-results',
        snippet: 'IPL 2027 auction held 16 December 2026 official Royal Challengers Bengaluru results.'
      }
    ], fmD);
    assert.strictEqual(recGJ.historicalContaminantsFiltered, 1, 'Test G/J: Historical 2024 auction source must be filtered from 2026/2027 results');
    assert.strictEqual(recGJ.rankedSources.length, 1, 'Only non-contaminated 2027 source remains');

    // TEST H — Cache contamination: 2024 auction cache MUST NOT be returned for 2026-12-16 auction query
    sentSearchUrls.length = 0;
    const res2024 = await T.execute('web_research', { query: 'RCB players bought in 2024 IPL auction' }, { originalUserQuery: 'Which players did RCB buy in the 2024 IPL auction?', skipBrowserInspect: true });
    assert(res2024.ok && res2024.results.some(r => r.url.includes('2024')), '2024 explicit search fetches 2024 results');
    const urlsBeforeToday = sentSearchUrls.length;
    const resToday = await T.execute('web_research', { query: "Which players RCB bought in today's IPL auction" }, { originalUserQuery: "Which players RCB bought in today's IPL auction", skipBrowserInspect: true });
    assert(sentSearchUrls.length > urlsBeforeToday, 'Test H: Today query MUST bypass 2024 cache and fetch fresh');
    assert(!resToday.executedQueries.some(q => q.includes('2024')), 'Test H: Today query sent to providers must NOT include 2024');

    // TEST J2 — Query validation gate blocks LLM-injected "2024" inside web_search!
    sentSearchUrls.length = 0;
    const gateRes = Temp.validateAndNormalizeQuery(
      "Which players RCB bought in today's IPL auction?",
      "Which players RCB bought in today's ipl auction 2024",
      tCtxA
    );
    assert.strictEqual(gateRes.rejected, true, 'Validation gate MUST reject LLM-generated 2024 query');
    assert(gateRes.reasons.includes('unsupported_year:2024'));
    assert(!gateRes.normalized_query.includes('2024') && gateRes.normalized_query.includes('16 December 2026'), 'Regenerated query uses resolved date: ' + gateRes.normalized_query);

    // Execute full chat flow where LLM emits bad 2024 tool query -> gate rewrites BEFORE HTTP fires!
    llmMode = 'bad_2024_tool';
    await T.execute('web_research', { query: "Which players RCB bought in today's ipl auction 2024", originalQuery: "Which players RCB bought in today's IPL auction" }, { originalUserQuery: "Which players RCB bought in today's IPL auction", skipBrowserInspect: true });
    const latestSent = sentSearchUrls[sentSearchUrls.length - 1] || '';
    assert(!decodeURIComponent(latestSent).includes('2024'), 'HTTP layer MUST never send rejected 2024 query to provider: ' + decodeURIComponent(latestSent));

    // TEST F — Follow-up challenge provenance check via UI chat turn
    J.saveThreadTaskContext('t_active', {
      id: 'trace_rcb',
      goal: "Which players RCB bought in today's IPL auction?",
      steps: [{ id: 's1', title: 'Search official IPL results', tool: 'web_research', status: 'Completed', output: resToday }]
    }, 'Confirmed.');
    d.getElementById('input').value = 'Where did you get these details?';
    d.getElementById('btnSend').click();
    await wait(60);
    for (let i = 0; i < 40 && d.getElementById('btnSend').classList.contains('is-stop'); i++) await wait(25);
    await wait(40);
    const challengeReq = llmRequests[llmRequests.length - 1];
    const reqStr = JSON.stringify(challengeReq);
    assert(reqStr.includes('PROVENANCE') && reqStr.includes('iplt20.com/auction/2027-rcb-results'), 'Test F: Provenance audit must supply exact source URL actually used');

    // TEST I — Incomplete stream (finish_reason: "length") + internal markers stripped + Interrupted state
    llmMode = 'truncate_with_markers';
    d.getElementById('input').value = 'Tell me more details';
    d.getElementById('btnSend').click();
    await wait(60);
    for (let i = 0; i < 40 && d.getElementById('btnSend').classList.contains('is-stop'); i++) await wait(25);
    await wait(40);
    const storedMsgs = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).messages;
    const lastMsg = storedMsgs[storedMsgs.length - 1];
    assert.strictEqual(lastMsg.state, 'Interrupted', 'Test I: Truncated response MUST be marked Interrupted, not Completed');
    assert(!lastMsg.content.includes('<thought>') && !lastMsg.content.includes('tool_call:'), 'Test I: Internal markers MUST be stripped cleanly');

    // WEB TAB TRANSPARENCY CHECK: verify #webAiQueryTrace displays exact validated query sent (not 2024)
    d.querySelector('#dock .nav-btn[data-dest="web"]').click();
    await wait(40);
    d.getElementById('btnWebModeAi').click();
    await wait(40);
    d.getElementById('webAiInput').value = "Which players RCB bought in today's IPL auction";
    d.getElementById('btnWebAiStart').click();
    await wait(220);
    const traceBox = d.getElementById('webAiQueryTrace');
    assert.strictEqual(traceBox.hidden, false, 'Web tab must display executed query trace');
    assert(traceBox.textContent.includes('Executed query:') && !traceBox.textContent.includes('2024'), 'Web trace shows real validated query without 2024: ' + traceBox.textContent);

    assert.strictEqual(errors.length, 0, 'Zero runtime/JSDOM errors expected: ' + errors.join('; '));
    console.log('TEMPORAL85_ALL_TESTS_PASSED (Tests A-J, Cache Isolation, Incomplete Stream Recovery & Web Query Trace)');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('TEMPORAL85_TEST_FAILED:', err && err.stack ? err.stack : err);
    server.close();
    process.exit(1);
  }
});
