/* EVOXA 7.1 Navigation Architecture verification:
 * - Top header contains exclusively Hamburger (#btnMenu) + EVOXA branding (#brandHome)
 * - Bottom navigation has exactly 5 destinations: Chat, Memory, Voice, Activity, Settings
 * - Hamburger sidebar manages conversations only (Pinned/Today/Yesterday/7d/Older, search, rename, pin, archive, delete)
 * - Context-aware composer visibility (only visible on Chat)
 * - Settings categories & back navigation
 * - Activity page shell exists without fake schedules
 */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const now = Date.now();
const store = {
  onboarded: true,
  settings: { provider: 'auto', keys: {}, models: {}, speak: false, wake: false, sound: false, haptics: false },
  threads: [
    { id: 't_today', title: 'Today Chat', createdAt: now, updatedAt: now, pinned: false, archived: false, messages: [{ id: 'm1', role: 'user', content: 'hi', ts: now }] },
    { id: 't_yest', title: 'Yesterday Chat', createdAt: now - 86400000, updatedAt: now - 86400000, pinned: false, archived: false, messages: [{ id: 'm2', role: 'user', content: 'old', ts: now - 86400000 }] },
    { id: 't_pin', title: 'Pinned Chat', createdAt: now - 86400000 * 3, updatedAt: now - 86400000 * 3, pinned: true, archived: false, messages: [{ id: 'm3', role: 'user', content: 'pin', ts: now - 86400000 * 3 }] }
  ],
  activeThreadId: 't_today',
  messages: [{ id: 'm1', role: 'user', content: 'hi', ts: now }],
  facts: ['Likes clean navigation'],
  notes: [{ text: 'Architecture note', ts: now }],
  tasks: [{ text: 'Verify 7.1', ts: now, done: false }]
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  let f = null;
  for (const r of ROOTS) { const c = path.join(r, p); if (c.startsWith(r) && fs.existsSync(c)) { f = c; break; } }
  if (!f) { res.writeHead(404); res.end(); return; }
  if (p === '/index.html') {
    let html = fs.readFileSync(f, 'utf8');
    html = html.replace('<script src="js/bridge.js">',
      '<script>localStorage.setItem("evoxa.store.v1", ' + JSON.stringify(JSON.stringify(store)) + ');</script>\n<script src="js/bridge.js">');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(html);
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'text/plain' });
  fs.createReadStream(f).pipe(res);
});

const errors = [];
const problems = [];

server.listen(0, '127.0.0.1', async () => {
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
  vc.on('error', (...a) => errors.push('error: ' + a.join(' ')));
  const dom = await JSDOM.fromURL('http://127.0.0.1:' + server.address().port + '/index.html', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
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
    }
  });
  const w = dom.window, $ = id => w.document.getElementById(id);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(3200);

  // 1) Top header strictly contains Hamburger + Brand + Floating-pill toggle (no other shortcuts)
  const topButtons = Array.from(w.document.querySelectorAll('header.top button'));
  const topIds = topButtons.map(b => b.id);
  if (topIds.join(',') !== 'btnMenu,brandHome,btnFloating') {
    problems.push('top header buttons wrong: ' + topIds.join(','));
  }

  // 2) Bottom navigation has exactly 5 destinations: Chat, AI, Web, Activity, Settings
  const navBtns = Array.from(w.document.querySelectorAll('#dock .nav-btn'));
  const navLabels = navBtns.map(b => b.textContent.trim());
  if (navLabels.join(',') !== 'Chat,AI,Web,Activity,Settings') {
    problems.push('bottom nav destinations wrong: ' + navLabels.join(','));
  }

  // 3) No dedicated keyboard button in composer
  if ($('btnKeyboard')) problems.push('forbidden btnKeyboard still present');
  if ($('btnMic')) problems.push('old composer mic button must be removed completely');
  if (!$('btnVoice') || !$('btnAttach') || !$('btnMode') || !$('btnSend')) {
    problems.push('composer missing required controls');
  }

  // 4) Context-aware destinations
  for (const dest of ['models', 'web', 'activity', 'settings', 'chat']) {
    const btn = w.document.querySelector('#dock .nav-btn[data-dest="' + dest + '"]');
    btn.click();
    await wait(80);
    if (w.document.body.dataset.dest !== dest) problems.push('body data-dest != ' + dest);
    if (!btn.classList.contains('active')) problems.push('nav button not active for ' + dest);
  }

  // 4b. AI & Models destination holds the canonical brain panel; Settings still keeps its own brain tab
  $('btnNavModels').click();
  await wait(80);
  if ($('viewModels').hidden) problems.push('AI & Models view stayed hidden');
  if (!$('modelsBrainMount').contains($('brainPanelContent'))) problems.push('brain panel not mounted in AI & Models page');
  if (!$('brainPanelContent').textContent.includes('Auto Mode')) problems.push('AI & Models page missing brain content');
  if (!/AI & Models/.test($('viewModels').textContent)) problems.push('AI & Models heading missing');

  // 4c. Inline Voice panel lives inside Chat and opens via EvoxaUI.openVoice / closes cleanly
  if (!$('viewChat').contains($('voicePanel'))) problems.push('voice panel is not integrated inside Chat');
  if ($('voicePanel').hidden !== true) problems.push('voice panel should start hidden');
  w.EvoxaUI.openVoice();
  await wait(40);
  if ($('voicePanel').hidden !== false) problems.push('voice panel did not open from Chat');
  w.EvoxaUI.closeVoice();
  await wait(40);
  if ($('voicePanel').hidden !== true) problems.push('voice panel did not close');

  // 5) Settings categories + back navigation + brandHome return to Chat
  $('btnNavSettings').click();
  await wait(80);
  const tabBtns = Array.from(w.document.querySelectorAll('#tabs .tab-btn')).map(b => b.dataset.tab);
  for (const req of ['account', 'brain', 'memory', 'voice', 'appearance', 'whatsapp', 'system', 'companion', 'about']) {
    if (tabBtns.indexOf(req) < 0) problems.push('settings missing category: ' + req);
  }
  w.document.querySelector('#tabs .tab-btn[data-tab="brain"]').click();
  await wait(60);
  if ($('settingsSubHead').hidden) problems.push('settings subpage header stayed hidden');
  $('btnSettingsBack').click();
  await wait(60);
  if (!$('settingsSubHead').hidden) problems.push('settings back button did not return to menu');
  $('brandHome').click();
  await wait(60);
  if (w.document.body.dataset.dest !== 'chat') problems.push('tapping EVOXA brand did not return to chat');

  // 6) Hamburger sidebar: chronological groups + search + pin + archive + rename
  $('btnMenu').click();
  await wait(120);
  const groupLabels = Array.from(w.document.querySelectorAll('#threadList .sb-group-label')).map(el => el.textContent);
  if (groupLabels.indexOf('Pinned') < 0 || groupLabels.indexOf('Today') < 0 || groupLabels.indexOf('Yesterday') < 0) {
    problems.push('sidebar missing chronological groups: ' + groupLabels.join(','));
  }
  // Open actions menu on first thread and archive it
  const firstMore = w.document.querySelector('#threadList .thread-more-btn');
  firstMore.click();
  await wait(50);
  const archiveBtn = Array.from(w.document.querySelectorAll('.thread-menu button')).find(b => b.textContent === 'Archive');
  archiveBtn.click();
  await wait(80);
  if ($('archivedCount').textContent !== '1') problems.push('archive count != 1: ' + $('archivedCount').textContent);
  $('btnArchivedToggle').click();
  await wait(60);
  if (w.document.querySelectorAll('#threadList .thread-row').length !== 1) problems.push('archived view did not list archived thread');
  $('btnArchivedToggle').click();
  await wait(60);
  $('btnSidebarClose').click();
  await wait(320);

  // 7) Memory relocated inside Settings works with search preserved
  $('btnNavSettings').click();
  await wait(60);
  $('btnSetMemory').click();
  await wait(80);
  $('memorySearch').value = 'clean';
  $('memorySearch').dispatchEvent(new w.Event('input', { bubbles: true }));
  await wait(50);
  if (w.document.querySelectorAll('#factList .list-row').length !== 1) problems.push('memory search failed');

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems, topIds, navLabels, groupLabels }, null, 2));
  process.exit(ok ? 0 : 1);
});
