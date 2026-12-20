/* EVOXA 7.4 Status Bar Edge-to-Edge, Keyboard Inset, Light Mode Memory/Activity, Brand Colors Wrap & Collapsible Custom Endpoints Test */
const http = require('http'), fs = require('fs'), path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const MAIN_JAVA = path.resolve(__dirname, '../../app/src/ai/evoxa/app/MainActivity.java');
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

    const sysBarCalls = [];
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
          settings: { provider: 'auto', keys: {}, models: {}, customProviders: [{ label: 'Local Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3' }] }
        }));
        win.EvoxaNative = {
          deviceInfo: () => JSON.stringify({ model: 'Pixel', android: '14', battery: 90 }),
          setSystemBarsLight: (light) => sysBarCalls.push(!!light)
        };
      }
    });

    const w = dom.window;
    const d = w.document;
    const $ = id => d.getElementById(id);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    await wait(3200);

    // 1. Native insets bridge sets --native-safe-top and --native-safe-bottom
    w.EvoxaNativeEvent('insets', JSON.stringify({ top: 32, bottom: 24 }));
    assert.strictEqual(d.documentElement.style.getPropertyValue('--native-safe-top'), '32px');
    assert.strictEqual(d.documentElement.style.getPropertyValue('--native-safe-bottom'), '24px');

    // 2. Keyboard IME inset opens/closes cleanly
    w.EvoxaNativeEvent('ime', JSON.stringify({ height: 310, visible: true }));
    assert.strictEqual(d.documentElement.style.getPropertyValue('--kb-inset'), '310px');
    assert(d.body.classList.contains('kb-open'));
    w.EvoxaNativeEvent('ime', JSON.stringify({ height: 0, visible: false }));
    assert.strictEqual(d.documentElement.style.getPropertyValue('--kb-inset'), '0px');
    assert(!d.body.classList.contains('kb-open'));

    // 3. Light Mode on Memory, Activity & System Bar icon tinting
    $('btnNavSettings').click();
    await wait(40);
    d.querySelector('#tabs .tab-btn[data-tab="appearance"]').click();
    await wait(40);
    d.querySelector('#themeCards .theme-card[data-theme="light"]').click();
    await wait(40);
    assert(d.body.classList.contains('theme-light'), 'Light theme active');
    assert.strictEqual(sysBarCalls[sysBarCalls.length - 1], true, 'Light theme sets light system bars');
    $('btnSetMemory').click();
    await wait(40);
    assert.strictEqual(d.body.dataset.dest, 'settings');
    assert($('panelMemory').classList.contains('active'), 'Memory panel inside Settings active');
    $('btnNavActivity').click();
    await wait(40);
    assert.strictEqual(d.body.dataset.dest, 'activity');
    $('btnNavSettings').click();
    await wait(40);
    d.querySelector('#tabs .tab-btn[data-tab="appearance"]').click();
    await wait(40);
    d.querySelector('#themeCards .theme-card[data-theme="dark"]').click();
    assert.strictEqual(sysBarCalls[sysBarCalls.length - 1], false, 'Dark theme restores light icons');

    // 4. About EVOXA Brand Colors cards rendered cleanly
    d.querySelector('#tabs .tab-btn[data-tab="about"]').click();
    await wait(40);
    const chips = d.querySelectorAll('#brandPaletteRow .bp-chip');
    assert.strictEqual(chips.length, 5);
    assert.strictEqual(d.querySelectorAll('#brandPaletteRow .bp-dot').length, 5);
    assert.strictEqual(d.querySelectorAll('#brandPaletteRow .bp-meta').length, 5);

    // 5. Custom Endpoints collapsible section & per-card collapse
    d.querySelector('#tabs .tab-btn[data-tab="brain"]').click();
    await wait(40);
    const sec = $('customEpSection');
    const toggleBtn = $('btnToggleCustomSection');
    assert(sec && toggleBtn, 'Custom endpoints section & toggle button must exist');
    assert(!sec.classList.contains('open'), 'Custom endpoints section starts collapsed');
    assert.strictEqual(toggleBtn.getAttribute('aria-expanded'), 'false');
    assert.strictEqual($('customEpCount').textContent, '1');

    toggleBtn.click();
    assert(sec.classList.contains('open'), 'Custom endpoints expands on click');
    assert.strictEqual(toggleBtn.getAttribute('aria-expanded'), 'true');

    // Preserved while navigating within Settings
    d.querySelector('#tabs .tab-btn[data-tab="about"]').click();
    d.querySelector('#tabs .tab-btn[data-tab="brain"]').click();
    assert(sec.classList.contains('open'), 'Expanded state preserved across Settings panels');

    // Card header inside #customList toggles open/closed like Available Providers
    const card = d.querySelector('#customList .provider');
    const cardHead = card && card.querySelector('.provider-head');
    assert(card && cardHead && cardHead.tagName === 'BUTTON', 'Custom endpoint header is a clickable button');
    assert(cardHead.querySelector('.chev'), 'Custom endpoint header has chevron indicator');
    assert(!card.classList.contains('open'), 'Existing custom card starts collapsed like Available Providers');
    cardHead.click();
    assert(card.classList.contains('open'), 'Custom endpoint card expands on click');
    cardHead.click();
    assert(!card.classList.contains('open'), 'Custom endpoint card collapses on click');

    // Adding endpoint opens both section and newly created card
    $('btnAddCustom').click();
    assert.strictEqual($('customEpCount').textContent, '2');
    assert(sec.classList.contains('open'));
    const cardsAfterAdd = d.querySelectorAll('#customList .provider');
    assert(cardsAfterAdd[1].classList.contains('open'), 'Newly added endpoint card opens automatically');

    toggleBtn.click();
    assert(!sec.classList.contains('open'), 'Custom endpoints collapses again cleanly');

    // 6. Verify Java + CSS static contracts for Status Bar, Light Mode, Brand Palette & Overflow
    const javaTxt = fs.readFileSync(MAIN_JAVA, 'utf8');
    const cssTxt = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
    assert(javaTxt.includes('setDecorFitsSystemWindows(false)'), 'MainActivity enables edge-to-edge on API 30+');
    assert(javaTxt.includes('WindowInsets.Type.ime()'), 'MainActivity reads WindowInsets.Type.ime() for adjustNothing');
    assert(javaTxt.includes('WindowInsetsAnimation.Callback'), 'MainActivity tracks smooth IME animation frames');
    assert(cssTxt.includes('min-height: calc(54px + var(--safe-top))'), '.top extends behind status bar');
    assert(!cssTxt.includes('.shell {\n  position: relative; z-index: 1;\n  height: 100%; height: 100dvh; display: flex; flex-direction: column;\n  padding-top: var(--safe-top);'), '.shell must not push .top down with padding-top');
    assert(cssTxt.includes('body.theme-light .memory-hero-card') && cssTxt.includes('body.theme-light .activity-empty-card'), 'Light mode styles for Memory & Activity present');
    assert(cssTxt.includes('repeat(auto-fit, minmax(136px, 1fr))'), 'Brand Colors wraps responsively instead of fixed 5 columns');
    assert(!cssTxt.includes('repeat(5, 1fr); gap: 6px;'), 'Old overflowing 5-col Brand Colors rule removed');

    assert.strictEqual(errors.length, 0, 'Unexpected runtime errors: ' + errors.join('; '));
    console.log(JSON.stringify({ ok: true, edgeToEdge: true, lightMemoryActivity: true, customEpCollapsible: true }));
    process.exit(0);
  } catch (err) {
    console.error('refine74test FAILED:', err);
    process.exit(1);
  } finally {
    server.close();
  }
});
