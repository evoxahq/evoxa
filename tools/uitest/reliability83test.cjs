/* EVOXA 8.3 Critical Reliability Patch — 15-Scenario Regression Suite */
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

    let groqMode = 'normal'; // 'normal' | 'infinite_tool' | 'empty' | 'interrupt_midway' | 'slow_stream' | 'leaked_tool'
    const groqBodies = [];

    const createDom = async (initialStore) => {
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
          win.localStorage.setItem('evoxa.store.v1', JSON.stringify(initialStore));
          win.EvoxaNative = {
            deviceInfo: () => JSON.stringify({ model: 'Pixel', android: '14', battery: 90 }),
            speak: () => {}, stopSpeak: () => {}, startListen: () => {}, stopListen: () => {},
            cancelHttp: () => {}, httpAbort: () => {},
            httpStart: (id, url, method, headersJson, body) => {
              const replyJson = (status, bodyObj) => {
                const bStr = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
                win.EvoxaNativeEvent('httpBody', JSON.stringify({ id, status, body: bStr }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status }));
              };
              setTimeout(() => {
                if (url.includes('bing.com/search')) {
                  replyJson(200,
                    '<rss><channel><item><title>Avengers: Doomsday release date in India: 17 Dec 2026</title>' +
                    '<link>https://www.sacnilk.com/avengers-doomsday-india</link><description>Avengers: Doomsday releases in India on 17 December 2026 ahead of its US release on December 18, 2026.</description></item></channel></rss>'
                  );
                } else if (url.includes('itunes.apple.com')) {
                  replyJson(200, {
                    resultCount: 1,
                    results: [{ trackName: 'Vailiyaan de Sardaar', artistName: 'Shashwat Sachdev', collectionName: 'Avengers: Doomsday Hindi Single', releaseDate: '2026-12-01T08:00:00Z', primaryGenreName: 'Soundtrack', trackViewUrl: 'https://music.apple.com/track/1' }]
                  });
                } else if (url.includes('lite.duckduckgo.com')) {
                  replyJson(200,
                    '<html><body>' +
                    '<a class="result-link" href="https://www.marvel.com/movies/avengers-doomsday">Marvel Official — Avengers: Doomsday Releases December 17, 2026 in India</a>' +
                    '<td class="result-snippet">Official update: Marvel Studios Avengers: Doomsday is confirmed for December 17, 2026 in India (one day ahead of its US release on December 18, 2026), replacing the previously slated May 1, 2026 date.</td>' +
                    '<a class="result-link" href="https://variety.com/2026/film/avengers-doomsday-india-date">Variety — Avengers Doomsday India Release Confirmed Dec 17 2026</a>' +
                    '<td class="result-snippet">Disney India confirmed Avengers: Doomsday releases December 17, 2026 across Indian cinemas, while US theaters open December 18, 2026.</td>' +
                    '</body></html>'
                  );
                } else if (url.includes('news.google.com')) {
                  replyJson(200,
                    '<rss><channel><item><title>Avengers: Doomsday Release Date Confirmed for Dec 17 in India - Times of India</title>' +
                    '<link>https://timesofindia.indiatimes.com/doomsday-release</link><pubDate>Tue, 10 Nov 2026 08:00:00 GMT</pubDate>' +
                    '<source>Times of India</source><description>Officially scheduled for December 17, 2026 in India; postponed from May 2026.</description></item></channel></rss>'
                  );
                } else if (url.includes('en.wikipedia.org')) {
                  replyJson(200, { query: { pages: { '1': { pageid: 1, title: 'Avengers: Doomsday', extract: 'Avengers: Doomsday is an official Marvel Studios film scheduled for December 18, 2026 in the United States.' } } } });
                } else if (url.includes('noozra.com') || url.includes('spaceflightnewsapi.net') || url.includes('hn.algolia.com')) {
                  replyJson(200, { articles: [{ title: 'Marvel Sets Dec 17 India Debut for Avengers Doomsday', link: 'https://variety.com/2026/film/avengers-doomsday-india-date', source: 'Variety', publishedAt: '2026-11-10' }] });
                } else if (url.includes('api.groq.com')) {
                  groqBodies.push(body || '');
                  const bodyStr = String(body || '');
                  if (groqMode === 'empty') {
                    win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                    return;
                  }
                  if (groqMode === 'interrupt_midway') {
                    win.EvoxaNativeEvent('httpLine', JSON.stringify({
                      id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Partial verified finding about the schedule' } }] })
                    }));
                    setTimeout(() => {
                      win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 0, error: 'Connection reset by peer' }));
                    }, 35);
                    return;
                  }
                  if (groqMode === 'slow_stream') {
                    win.EvoxaNativeEvent('httpLine', JSON.stringify({
                      id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Streaming start ' } }] })
                    }));
                    setTimeout(() => {
                      win.EvoxaNativeEvent('httpLine', JSON.stringify({
                        id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'finished.' } }] })
                      }));
                      win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                    }, 500);
                    return;
                  }
                  if (groqMode === 'leaked_tool') {
                    const msg = 'All set buddy!<tool name="remind">{"seconds":120,"text":"Water"}<\\/tool>';
                    win.EvoxaNativeEvent('httpLine', JSON.stringify({
                      id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: msg } }] })
                    }));
                    win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                    return;
                  }
                  if (groqMode === 'infinite_tool') {
                    if (bodyStr.includes('reserved strictly for the final answer')) {
                      const synth = 'Final preserved answer from gathered research results without hitting raw tool-limit text.';
                      win.EvoxaNativeEvent('httpLine', JSON.stringify({
                        id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: synth } }] })
                      }));
                      win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                    } else {
                      const loopTool = 'Searching more... <tool name="web_search">{"query":"Ramayana budget loop ' + groqBodies.length + '"}</tool>';
                      win.EvoxaNativeEvent('httpLine', JSON.stringify({
                        id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: loopTool } }] })
                      }));
                      win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                    }
                    return;
                  }
                  let text = '**Summary**\n\n- **Bold** and *italic*\n- `inlineCode()`\n\n### Heading\n\n1. First item\n\n| Region | Date |\n| --- | --- |\n| India | December 17, 2026 |\n| US | December 18, 2026 |\n\n[Marvel Official](https://www.marvel.com/movies/avengers-doomsday)';
                  if (bodyStr.includes('December 17, 2026')) {
                    text = 'Avengers: Doomsday is officially scheduled for **December 17, 2026** in **India** (replacing the earlier May 1, 2026 date) and **December 18, 2026** in the US. Checked today with [Marvel Official](https://www.marvel.com/movies/avengers-doomsday).';
                  }
                  win.EvoxaNativeEvent('httpLine', JSON.stringify({
                    id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] })
                  }));
                  win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                } else if (url.includes('generativelanguage.googleapis.com')) {
                  win.EvoxaNativeEvent('httpLine', JSON.stringify({
                    id, line: 'data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Fallback gemini answer.' }] } }] })
                  }));
                  win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
                } else {
                  replyJson(404, { error: 'unmocked ' + url });
                }
              }, 15);
              return 'ok';
            }
          };
        }
      });
      return dom;
    };

    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const baseStore = {
      onboarded: true,
      facts: [],
      settings: {
        provider: 'groq',
        routingPolicy: 'manual',
        autonomousPlanning: true,
        confirmExternalActions: true,
        keys: { groq: 'gsk_test_83', gemini: 'gem_test_83' },
        speak: false
      }
    };

    const dom1 = await createDom(baseStore);
    const w = dom1.window;
    const d = w.document;
    await sleep(3100);

    const J = w.EvoxaJarvis;
    assert(J && J.reconcileFactEvidence && J.createBudget, 'Verifier and BudgetManager must be exposed on EvoxaJarvis');

    // TESTS 1, 2, 3, 4: Unit + end-to-end Factual Verification Reconciliation
    // 1. Conflicting dates; 2. Outdated vs newer announcement; 3. India vs US separation; 4. Duplicate rumor blogs
    const rec = J.reconcileFactEvidence([
      { title: 'Marvel Official Announcement', url: 'https://www.marvel.com/movies/doomsday', snippet: 'Confirmed: Avengers Doomsday releases December 17, 2026 in India and December 18, 2026 in US.', publishedAt: '2026-11-10' },
      { title: 'Old Archive Schedule', url: 'https://example.com/old', snippet: 'Originally slated for May 1, 2026 before postponement.', publishedAt: '2025-01-10' },
      { title: 'US Release Tracker', url: 'https://variety.com/doomsday', snippet: 'US theatrical release December 18, 2026.', publishedAt: '2026-11-11' },
      { title: 'Rumor Blog 1', url: 'https://reddit.com/r/marvel/1', snippet: 'Rumor: May 10, 2027 fan leak release.', publishedAt: '2026-02-01' },
      { title: 'Rumor Blog 2', url: 'https://fandom.com/marvel/2', snippet: 'Rumor: May 10, 2027 fan leak release.', publishedAt: '2026-02-02' },
      { title: 'Rumor Blog 3', url: 'https://quora.com/doomsday', snippet: 'Rumor: May 10, 2027 fan leak release.', publishedAt: '2026-02-03' }
    ], { region: 'India' });

    assert(rec.bestClaim.includes('December 17, 2026') && rec.bestClaim.includes('India'), 'Tests 1-3: Official India Dec 17 2026 must win over old May 2026 & rumor May 2027');
    assert(rec.regionBreakdown.US && rec.regionBreakdown.US.includes('December 18, 2026'), 'Test 3: India vs US dates distinguished accurately');
    assert(rec.rumorDedupeCount >= 2, 'Test 4: Repeated low-tier rumor echoes deduplicated (' + rec.rumorDedupeCount + ')');

    // Regression: Article published on Dec 16, 2026 (pubDate prefix) reporting Dec 17, 2026 India release must NEVER pick Dec 16!
    const recPubDateTrap = J.reconcileFactEvidence([
      { title: 'Avengers Doomsday advance booking open in India — Times of India', url: 'https://timesofindia.indiatimes.com/doomsday', snippet: '[Wed, 16 Dec 2026 09:00:00 GMT] Marvel confirms Avengers: Doomsday releases on 17 December 2026 in India cinemas, one day before its 18 December 2026 US debut. Filming wrapped in September 2025.', publishedAt: 'Wed, 16 Dec 2026 09:00:00 GMT' },
      { title: 'Hindustan Times — Dec 17 India release guide', url: 'https://www.hindustantimes.com/doomsday-india', snippet: '[Wed, 16 Dec 2026 11:00:00 GMT] Scheduled for 17 December 2026 across India.', publishedAt: 'Wed, 16 Dec 2026 11:00:00 GMT' }
    ], { region: 'India' });
    assert(!recPubDateTrap.bestClaim.includes('16 Dec'), 'PubDate trap: article publication date 16 Dec 2026 must NEVER become release date: ' + recPubDateTrap.bestClaim);
    assert(recPubDateTrap.bestClaim.includes('17 December 2026') && recPubDateTrap.bestClaim.includes('India'), 'PubDate trap: real 17 December 2026 India release date must win: ' + recPubDateTrap.bestClaim);

    // Regression: Wikipedia Tier-1 listing ONLY unlabeled December 18, 2026 must NEVER be mislabeled India when Indian news specifies December 17, 2026
    const recWikiVsIndia = J.reconcileFactEvidence([
      { title: 'Avengers: Doomsday — Wikipedia', url: 'https://en.wikipedia.org/wiki/Avengers:_Doomsday', snippet: 'Avengers: Doomsday is an upcoming superhero film scheduled to be released on December 18, 2026.' },
      { title: 'Times of India — Avengers Doomsday India Release', url: 'https://timesofindia.indiatimes.com/doomsday-india', snippet: 'Marvel Studios Avengers: Doomsday releases on December 17, 2026 in India.' }
    ], { region: 'India' });
    assert(recWikiVsIndia.bestClaim.includes('December 17, 2026') && recWikiVsIndia.bestClaim.includes('India'), 'India release must beat unlabeled Wikipedia Global Dec 18: ' + recWikiVsIndia.bestClaim);
    console.log('TESTS 1-4 PASS: Conflict resolution, outdated supersession, India/US separation, rumor deduplication & pubDate exclusion');

    // Helper for UI turns
    const sendChat = (text) => {
      const prev = d.querySelectorAll('.msg.bot .bubble').length;
      const inp = d.getElementById('input');
      inp.value = text;
      inp.dispatchEvent(new w.Event('input', { bubbles: true }));
      d.getElementById('btnSend').click();
      return prev;
    };
    const waitIdle = async (prevCount, maxMs = 5500) => {
      const t0 = Date.now();
      while (Date.now() - t0 < maxMs) {
        const st = d.getElementById('statePill').dataset.state;
        const busy = !d.getElementById('typing').hidden || st === 'thinking' || st === 'responding';
        const msgs = Array.from(d.querySelectorAll('.msg.bot .bubble')).map(x => x.textContent.trim());
        if (!busy && (st === 'idle' || st === 'offline') && msgs.length > prevCount && msgs[msgs.length - 1].length > 0) {
          return msgs[msgs.length - 1];
        }
        await sleep(30);
      }
      const msgs = Array.from(d.querySelectorAll('.msg.bot .bubble')).map(x => x.textContent.trim());
      return msgs[msgs.length - 1] || '';
    };

    // Live Doomsday India release query end-to-end
    let p0 = sendChat('When is Avengers Doomsday going to be released in India?');
    const doomAns = await waitIdle(p0);
    assert(doomAns.includes('December 17, 2026') && doomAns.includes('India'), 'End-to-end Doomsday India verification must answer Dec 17, 2026: ' + doomAns);

    // TEST 5 & 6: BudgetManager approaches limit & reserves final response, never exposes "_I reached the tool limit for one turn._"
    const bm = J.createBudget({ maxToolCalls: 2, maxModelCalls: 3, reservedFinalResponseCalls: 1 });
    bm.recordToolCall('t1', { a: 1 }, { ok: true }, false);
    assert.strictEqual(bm.isApproachingLimit(), true, 'Test 5: Budget approaching limit detected');
    bm.recordToolCall('t2', { a: 2 }, { ok: true }, false);
    assert.strictEqual(bm.canRunTool(), false, 'Test 6: Exhausted tool budget blocks further tool calls cleanly');

    groqMode = 'infinite_tool';
    p0 = sendChat('Tell me something about general philosophy'); // chat mode enters multi-round tool loop
    const budgetAns = await waitIdle(p0, 6000);
    groqMode = 'normal';
    assert(!budgetAns.includes('I reached the tool limit for one turn'), 'Test 6: Must NEVER expose raw tool-limit string: ' + budgetAns);
    assert(budgetAns.includes('Final preserved answer'), 'Test 6: Reserved final response synthesis executed: ' + budgetAns);
    console.log('TESTS 5-6 PASS: Budget reservation & exhaustion handled cleanly without raw internal text');

    // TEST 7: Provider returns empty response -> honest error message, never blank bubble
    groqMode = 'empty';
    p0 = sendChat('Summarize ancient astronomy');
    const emptyAns = await waitIdle(p0, 5000);
    groqMode = 'normal';
    assert(emptyAns.includes('empty response') && emptyAns.length > 15, 'Test 7: Empty response surfaced cleanly: ' + emptyAns);
    console.log('TEST 7 PASS: Empty response handled cleanly without blank bubble');

    // TEST 8: Streaming interrupts midway -> partial text preserved & marked Interrupted (not Completed or spliced)
    groqMode = 'interrupt_midway';
    p0 = sendChat('Describe exoplanets');
    const partAns = await waitIdle(p0, 5000);
    groqMode = 'normal';
    assert(partAns.includes('Partial verified finding'), 'Test 8: Partial streamed output preserved: ' + partAns);
    assert(!partAns.includes('Fallback gemini answer'), 'Test 8: Must NOT splice another provider onto partial stream');
    const storedAfterInterrupt = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).messages;
    assert.strictEqual(storedAfterInterrupt[storedAfterInterrupt.length - 1].state, 'Interrupted', 'Test 8: Interrupted stream stored with Interrupted state');
    console.log('TEST 8 PASS: Mid-stream interruption preserved & marked Interrupted');

    // TEST 9: User cancels streaming generation -> Cancelled state
    groqMode = 'slow_stream';
    p0 = sendChat('Tell me a story');
    await sleep(90);
    d.getElementById('btnSend').click(); // integrated Send-to-Stop button
    await sleep(200);
    groqMode = 'normal';
    const storedAfterCancel = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).messages;
    assert.strictEqual(storedAfterCancel[storedAfterCancel.length - 1].state, 'Cancelled', 'Test 9: User cancel stored as Cancelled');
    console.log('TEST 9 PASS: User cancellation persisted cleanly as Cancelled');

    // TEST 13 (live): Escaped <\/tool> leak stripped completely
    groqMode = 'leaked_tool';
    p0 = sendChat('Hello friend');
    const cleanBuddy = await waitIdle(p0, 5000);
    groqMode = 'normal';
    assert(!cleanBuddy.includes('<tool') && !cleanBuddy.includes('\\/tool'), 'Test 13: Escaped <\\/tool> tag never leaks into assistant bubble: ' + cleanBuddy);
    console.log('TEST 13 PASS: Escaped & malformed <tool> tags sanitized from assistant output');

    // TEST 14 & 15: Partial research result & Completed task never mislabeled
    const partialSynth = J.fallbackDirectReport({
      budget: J.createBudget({ maxToolCalls: 1 }),
      steps: [
        { title: 'Step A', tool: 'web_research', status: 'Completed', output: { directAnswer: 'Verified Step A info' } },
        { title: 'Step B', tool: 'news_latest', status: 'Failed', error: 'Service unreachable' }
      ]
    });
    assert(partialSynth.includes('Verified Step A info') && /partial|couldn't verify|execution limit/i.test(partialSynth), 'Test 14: Partial research reported honestly');
    const completedMsgs = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).messages;
    assert.strictEqual(completedMsgs[completedMsgs.length - 1].state, 'Completed', 'Test 15: Completed turn stays Completed');
    console.log('TESTS 14-15 PASS: Partial result honesty & Completed state fidelity');

    // TESTS 10, 11, 12, 13 (persistence): Close during streaming, reopen after interrupted + markdown + legacy leaked tags
    const corruptedAndRestartStore = {
      onboarded: true,
      settings: baseStore.settings,
      threads: [{
        id: 'th_restart',
        title: 'Restart Check',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [
          { id: 'u1', role: 'user', content: 'Show markdown' },
          { id: 'a1', role: 'assistant', state: 'Completed', content: '### Title\n\n**Bold** and *italic* with `code`.\n\n- Bullet\n1. Numbered\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n[Link](https://example.com)<tool name="remind">{"seconds":120}<\\/tool>\n\n_I reached the tool limit for one turn._' },
          { id: 'u2', role: 'user', content: 'Interrupted query' },
          { id: 'a2', role: 'assistant', state: 'Streaming', content: 'Halfway streamed sentence' }
        ]
      }],
      activeThreadId: 'th_restart'
    };
    const dom2 = await createDom(corruptedAndRestartStore);
    await sleep(3100);
    const d2 = dom2.window.document;
    const bubbles2 = Array.from(d2.querySelectorAll('.msg.bot .bubble'));
    assert(bubbles2[0].innerHTML.includes('<strong>Bold</strong>') && bubbles2[0].innerHTML.includes('<table>') && bubbles2[0].innerHTML.includes('<a '), 'Test 12: Markdown rendered cleanly after reopen');
    assert(!bubbles2[0].textContent.includes('<tool') && !bubbles2[0].textContent.includes('I reached the tool limit'), 'Tests 11 & 13: Legacy tool tag & internal error stripped upon restore');
    const restoredBadges = Array.from(d2.querySelectorAll('.msg.bot .msg-state-badge')).map(x => x.textContent.trim());
    assert(restoredBadges.includes('interrupted'), 'Tests 10-11: Restored mid-stream message marked interrupted, not completed');
    console.log('TESTS 10-12 PASS: Streaming reopen state restoration & full Markdown rendering verified');

    // Memory Persistence: explicit "Remember I am from India" + "Add this in your memory..." + intelligent auto-extraction
    p0 = sendChat('Add this in your memory that I am from India');
    await waitIdle(p0, 3000);
    p0 = sendChat('My name is Himanshu and I prefer concise answers.');
    await waitIdle(p0, 3000);
    p0 = sendChat('What time is it?'); // question/chatter must NOT be saved as memory
    await waitIdle(p0, 3000);
    const savedMem = JSON.parse(w.localStorage.getItem('evoxa.store.v1')).facts || [];
    assert(savedMem.some(f => /India/i.test(f)), 'Explicit memory request must persist India in facts: ' + JSON.stringify(savedMem));
    assert(savedMem.some(f => /Himanshu/i.test(f)), 'Auto-memory must extract durable user name: ' + JSON.stringify(savedMem));
    assert(!savedMem.some(f => /what time/i.test(f)), 'Auto-memory must ignore transient questions');
    console.log('MEMORY AUTO & EXPLICIT PERSISTENCE PASS');

    // Version 8.3 consistency across AndroidManifest, build.sh, Splash screen, About UI & Light Mode CSS
    const manifestTxt = fs.readFileSync(path.resolve(__dirname, '../../app/AndroidManifest.xml'), 'utf8');
    const buildTxt = fs.readFileSync(path.resolve(__dirname, '../../tools/build.sh'), 'utf8');
    const cssTxt = fs.readFileSync(path.resolve(__dirname, '../../app/assets/css/app.css'), 'utf8');
    // Pronoun verification + Bing/iTunes song credits + userFacts India region inheritance
    const songRes = await J.classifyFactVerification('Who wrote it and when it came, check and tell me', {
      recentMessages: [{ role: 'user', content: '"Vailiyaan de Sardaar" song' }],
      userFacts: ['User is from India']
    });
    assert(songRes && /Vailiyaan de Sardaar/i.test(songRes.topic) && songRes.kind === 'music_credit', 'Pronoun follow-up on song must trigger music verification: ' + JSON.stringify(songRes));
    const doomsdayNoRegion = await J.classifyFactVerification('Doomsday release date', { userFacts: ['User is from India'] });
    assert(doomsdayNoRegion && doomsdayNoRegion.region === 'India', 'User location in Memory must guide region verification: ' + JSON.stringify(doomsdayNoRegion));

    // Sidebar ordering by lastChattedAt (viewing older chat must NOT reorder threads) + overflow lock
    const thStore = {
      onboarded: true,
      settings: baseStore.settings,
      threads: [
        { id: 't_old', title: 'Avengers: Doomsday movie release date in India — very long conversation title', createdAt: Date.now() - 120000, updatedAt: Date.now() - 120000, lastChattedAt: Date.now() - 120000, messages: [{ id: 'm1', role: 'user', content: 'Old', ts: Date.now() - 120000 }] },
        { id: 't_new', title: 'Recent Chat', createdAt: Date.now() - 10000, updatedAt: Date.now() - 10000, lastChattedAt: Date.now() - 10000, messages: [{ id: 'm2', role: 'user', content: 'New', ts: Date.now() - 10000 }] }
      ],
      activeThreadId: 't_new'
    };
    const domSb = await createDom(thStore);
    await sleep(3100);
    const dSb = domSb.window.document;
    dSb.getElementById('btnMenu').click();
    await sleep(60);
    // Click old thread just to VIEW it
    const rowsBefore = Array.from(dSb.querySelectorAll('#threadList .thread-row'));
    assert.strictEqual(rowsBefore[0].dataset.tid, 't_new', 'Initially most recently chatted thread sits on top');
    rowsBefore[1].querySelector('.lr-text').click();
    await sleep(60);
    dSb.getElementById('btnMenu').click();
    await sleep(60);
    const rowsAfterView = Array.from(dSb.querySelectorAll('#threadList .thread-row'));
    assert.strictEqual(rowsAfterView[0].dataset.tid, 't_new', 'Viewing an older thread MUST NOT move it ahead of a more recently chatted thread');
    assert(/minmax\(0,\s*1fr\)/.test(cssTxt) && /\.chat-sidebar\s*\{[^}]*overflow:\s*hidden/.test(cssTxt), 'Sidebar CSS must constrain long thread titles inside sidebar width');
    console.log('SIDEBAR SORTING, OVERFLOW & MEMORY-REGION VERIFICATION PASS');

    assert(/android:versionCode="(?:8[345]|9[0-3]|1[01][0-9])"/.test(manifestTxt) && /android:versionName="(?:8\.[345]|9\.[0-3]|10\.[0-3](?:\.[0-9]+)?)"/.test(manifestTxt), 'AndroidManifest must be version >= 8.3 (code 101)');
    assert(/--version-code (?:8[345]|9[0-3]|1[01][0-9])/.test(buildTxt) && /--version-name (?:8\.[345]|9\.[0-3]|10\.[0-3](?:\.[0-9]+)?)/.test(buildTxt), 'build.sh must pass version >= 8.3 (code 101)');
    assert(/(?:8\.[345]|9\.[0-3]|10\.[0-3])/.test(d2.querySelector('.boot-foot').textContent), 'Splash screen boot-foot must show current version');
    assert(/(?:8\.[345]|9\.[0-3]|10\.[0-3])/.test(d2.querySelector('.about-ver').textContent), 'About EVOXA UI must display current version');
    assert(/body\.theme-light\s+\.switch\[aria-checked="true"\]/.test(cssTxt), 'Light Mode enabled switch must out-specify grey off switch');
    assert(/body\.theme-light\s+\.modal-card/.test(cssTxt) && /body\.theme-light\s+\.onboard-card/.test(cssTxt), 'Modals and onboarding must have explicit Light Mode surfaces');
    console.log('VERSION 8.3 & LIGHT MODE CSS VERIFICATION PASS');

    assert.strictEqual(errors.length, 0, 'Zero console/JSDOM errors expected: ' + errors.join(' ; '));
    console.log('ALL EVOXA 8.3 CRITICAL RELIABILITY TESTS PASSED');
    server.close();
    process.exit(0);
  } catch (err) {
    console.error('CONSOLE_ERRORS:', errors);
    console.error('TEST FAILURE:', err);
    server.close();
    process.exit(1);
  }
});
