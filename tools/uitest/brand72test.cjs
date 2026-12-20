/* EVOXA 7.2 Brand Identity, Kinetic Prism Logo & Splash Non-Replay Test */
const http = require('http'), fs = require('fs'), path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const RES = path.resolve(__dirname, '../../app/res');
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
      }
    });

    const w = dom.window;
    const d = w.document;
    const wait = ms => new Promise(r => setTimeout(r, ms));

    // 1. Wait briefly to verify splash starts (not gone yet) and stages activate
    const boot = d.getElementById('boot');
    assert(boot, '#boot element must exist');
    for (let k = 0; k < 20 && !boot.classList.contains('stage-intro'); k++) await wait(100);
    if (!boot.classList.contains('stage-intro')) {
      console.error('Debug state:', { bootClass: boot.className, hasEvoxaBrand: !!w.EvoxaBrand, errors });
    }
    assert(!boot.classList.contains('gone'), '#boot should be active initially');
    assert(boot.classList.contains('stage-intro'), '#boot should enter stage-intro');

    // 2. Wait for ~2.65s splash + fade buffer to complete once
    await wait(3250);
    assert(boot.classList.contains('gone'), '#boot should become .gone after splash finishes');
    const onbStart = d.getElementById('onbStart');
    if (onbStart) onbStart.click();
    await wait(200);

    // 3. Verify no old interlocking-ellipse SVGs remain
    assert.strictEqual(d.querySelectorAll('ellipse').length, 0, 'No old <ellipse> brand motifs should exist in DOM');

    // 4. Verify all brand containers rendered the new Kinetic Prism logo
    assert(w.EvoxaBrand, 'window.EvoxaBrand must be exposed');
    const ids = ['topBrandLogo', 'sbBrandLogo', 'onbBrandLogo', 'aboutBrandLogo', 'aboutBrandLockup'];
    for (const id of ids) {
      const el = d.getElementById(id);
      assert(el, '#' + id + ' must exist');
      assert(el.innerHTML.trim().length > 0, '#' + id + ' must not be empty');
    }
    assert(d.querySelector('#topBrandLogo .ev-mark-dark'), '#topBrandLogo must default to dark variant');
    assert(d.querySelector('#sbBrandLogo .ev-mark-dark'), '#sbBrandLogo must default to dark variant');
    assert(d.querySelector('#aboutBrandLogo .ev-mark-dark'), '#aboutBrandLogo must render logo mark');
    assert(d.querySelector('#aboutBrandLockup .ev-wordmark'), '#aboutBrandLockup must render wordmark');

    // 5. Verify variants grid (3: dark, light, mono) & palette row (5 swatches)
    const variants = Array.from(d.querySelectorAll('#brandVariantsGrid .bv-card')).map(c => c.dataset.variant);
    assert.deepStrictEqual(variants, ['dark', 'light', 'mono'], 'About must render dark, light, and mono variants');
    assert.strictEqual(d.querySelectorAll('#brandPaletteRow .bp-chip').length, 5, 'About must render 5 brand palette swatches');

    // 6. Verify Theme switching updates logo variants (dark <-> light)
    const lightCard = d.querySelector('#themeCards .theme-card[data-theme="light"]');
    const darkCard = d.querySelector('#themeCards .theme-card[data-theme="dark"]');
    assert(lightCard && darkCard, 'Theme cards must exist');
    lightCard.click();
    await wait(50);
    assert(d.body.classList.contains('theme-light'), 'Light theme class should be active');
    assert(d.querySelector('#topBrandLogo .ev-mark-light'), '#topBrandLogo must switch to light variant');
    assert(d.querySelector('#sbBrandLogo .ev-mark-light'), '#sbBrandLogo must switch to light variant');
    darkCard.click();
    await wait(50);
    assert(!d.body.classList.contains('theme-light'), 'Dark theme should be restored');
    assert(d.querySelector('#topBrandLogo .ev-mark-dark'), '#topBrandLogo must switch back to dark variant');

    // 7. Verify splash does NOT replay during sidebar or tab navigation or About panel
    d.getElementById('btnMenu').click();
    await wait(50);
    assert(boot.classList.contains('gone'), 'Opening sidebar must NOT replay splash');
    d.getElementById('btnSidebarClose').click();
    await wait(50);

    for (const navId of ['btnNavModels', 'btnNavWeb', 'btnNavActivity', 'btnNavSettings', 'btnNavChat']) {
      d.getElementById(navId).click();
      await wait(50);
      assert(boot.classList.contains('gone'), 'Navigating to ' + navId + ' must NOT replay splash');
    }
    d.getElementById('btnNavSettings').click();
    await wait(50);
    const aboutRow = d.querySelector('[data-tab="about"]');
    assert(aboutRow, 'About EVOXA settings row [data-tab="about"] must exist');
    aboutRow.click();
    await wait(50);
    assert(boot.classList.contains('gone'), 'Opening About EVOXA must NOT replay splash');

    // 8. Verify Android launcher & notification drawables use Kinetic Prism & monochrome layer
    const fgXml = fs.readFileSync(path.join(RES, 'drawable/ic_evoxa_fg.xml'), 'utf8');
    const bgXml = fs.readFileSync(path.join(RES, 'drawable/ic_evoxa_bg.xml'), 'utf8');
    const notifXml = fs.readFileSync(path.join(RES, 'drawable/ic_notification.xml'), 'utf8');
    const launcherXml = fs.readFileSync(path.join(RES, 'mipmap-anydpi-v26/ic_launcher.xml'), 'utf8');
    assert(fgXml.includes('M32.9,54.0 L50.3,48.4 L75.1,54.0 L50.3,59.6 Z'), 'ic_evoxa_fg.xml must contain scaled Kinetic Prism lance path');
    assert(bgXml.includes('#050610'), 'ic_evoxa_bg.xml must use brand midnight backdrop #050610');
    assert(notifXml.includes('#FFFFFFFF') && notifXml.includes('M4.5,12.0 L10.7,10.0 L19.5,12.0 L10.7,14.0 Z'), 'ic_notification.xml must use white monochrome Kinetic Prism silhouette');
    assert(launcherXml.includes('<monochrome android:drawable="@drawable/ic_notification"'), 'ic_launcher.xml must declare monochrome adaptive layer');

    assert.strictEqual(errors.length, 0, 'Unexpected runtime/jsdom errors: ' + errors.join('; '));
    console.log(JSON.stringify({ ok: true, variants, paletteCount: 5, splashSinglePlay: true }));
    process.exit(0);
  } catch (err) {
    console.error('brand72test FAILED:', err);
    process.exit(1);
  } finally {
    server.close();
  }
});
