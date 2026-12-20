/* EVOXA 7.3 Chat Composer, Integrated Send-Stop, Attachment Menu, Keyboard & Header/Sidebar Test */
const http = require('http'), fs = require('fs'), path = require('path');
const assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const MANIFEST = path.resolve(__dirname, '../../app/AndroidManifest.xml');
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

    const aborts = [];
    const httpCalls = [];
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
          settings: { provider: 'groq', keys: { groq: 'test-key' }, speak: false }
        }));
        win.EvoxaNative = {
          deviceInfo: () => JSON.stringify({ model: 'Pixel', android: '14', battery: 90 }),
          httpStart: (id) => {
            httpCalls.push(id);
            if (httpCalls.length === 1) {
              setTimeout(() => {
                win.EvoxaNativeEvent('httpLine', JSON.stringify({
                  id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Partial token ' } }] })
                }));
              }, 30);
            } else {
              setTimeout(() => {
                win.EvoxaNativeEvent('httpLine', JSON.stringify({
                  id, line: 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Complete reply.' } }] })
                }));
                win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, status: 200 }));
              }, 40);
            }
          },
          httpAbort: (id) => {
            aborts.push(id);
            setTimeout(() => win.EvoxaNativeEvent('httpDone', JSON.stringify({ id, error: 'aborted' })), 15);
          }
        };
      }
    });

    const w = dom.window;
    const d = w.document;
    const $ = id => d.getElementById(id);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    await wait(3200);

    // 1. No floating #btnStop exists
    assert.strictEqual($('btnStop'), null, 'Floating #btnStop must be completely removed');

    // 2. Composer two-layer arrangement: top input only, bottom left (+ & mode), bottom right (mic & send)
    assert.strictEqual(d.querySelector('.composer-top #btnMode'), null, 'Mode chip must NOT be inside top input row');
    assert(d.querySelector('.composer-top #input'), 'Textarea must live in .composer-top');
    assert(d.querySelector('.composer-left #btnAttach'), '+ attachment button must live in .composer-left');
    assert(d.querySelector('.composer-left #btnMode'), 'Mode chip must sit immediately beside + in .composer-left');
    assert(d.querySelector('.composer-right #btnVoice'), 'Dedicated Voice button must live in .composer-right');
    assert.strictEqual(d.querySelector('#btnMic'), null, 'Old composer mic button must be removed completely');
    assert(d.querySelector('.composer-right').children[0] === d.querySelector('#btnVoice') && d.querySelector('.composer-right').children[1] === d.querySelector('#btnSend'), 'Voice button must sit immediately before Send in composer-right');
    assert(d.querySelector('.composer-right #btnSend'), 'Send/Stop button must live in .composer-right');

    // 3. Mode cycling AUTO -> DEEP -> BRIEF -> AUTO
    assert.strictEqual($('modeLabel').textContent, 'AUTO');
    $('btnMode').click();
    assert.strictEqual($('modeLabel').textContent, 'DEEP');
    $('btnMode').click();
    assert.strictEqual($('modeLabel').textContent, 'BRIEF');
    $('btnMode').click();
    assert.strictEqual($('modeLabel').textContent, 'AUTO');

    // 4. Plus (+) attachment menu: 3 options, dismiss on outside tap & Back, file attach works
    assert($('attachMenu').hidden, 'Attach menu starts hidden');
    $('btnAttach').click();
    assert(!$('attachMenu').hidden, 'Attach menu opens on + click');
    assert.strictEqual($('btnAttach').getAttribute('aria-expanded'), 'true');
    assert($('attOptCamera') && $('attOptPhotos') && $('attOptFiles'), 'Menu must have Camera, Photos, and Files');
    assert.strictEqual(w.EvoxaUI.back(), true, 'Back closes attach menu');
    assert($('attachMenu').hidden, 'Attach menu hidden after Back');

    $('btnAttach').click();
    assert(!$('attachMenu').hidden);
    $('attachBackdrop').click();
    assert($('attachMenu').hidden, 'Backdrop tap closes attach menu');

    // Test attaching a text file via pickFileInput
    const fileObj = new w.File(['hello evoxa doc\nline 2'], 'notes.txt', { type: 'text/plain' });
    Object.defineProperty($('pickFileInput'), 'files', { value: [fileObj], configurable: true });
    $('pickFileInput').dispatchEvent(new w.Event('change', { bubbles: true }));
    await wait(160);
    assert(!$('attachment').hidden, 'Attachment preview banner must show for attached file');
    assert($('attachName').textContent.includes('notes.txt'), 'Attachment name must show filename');
    assert($('btnSend').classList.contains('is-ready'), 'Send button becomes ready when file attached');
    $('attachRemove').click();
    assert($('attachment').hidden, 'Remove clears attachment banner');
    assert($('btnSend').classList.contains('is-empty'), 'Send button returns to empty state');

    // 5. Scrollbar-free multiline input
    const inp = $('input');
    Object.defineProperty(inp, 'scrollHeight', { value: 400, configurable: true });
    inp.value = 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7';
    inp.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.strictEqual(inp.style.overflowY, 'auto', 'Exceeding max height allows touch scrolling without visible scrollbar');
    Object.defineProperty(inp, 'scrollHeight', { value: 32, configurable: true });
    inp.value = 'Short';
    inp.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert.strictEqual(inp.style.overflowY, 'hidden', 'Short message hides overflow');

    // 6. Send -> Stop transformation -> Cancellation -> Recovery
    $('btnSend').click();
    await wait(120);
    assert($('btnSend').classList.contains('is-stop'), 'Send button must transform into Stop during generation');
    assert.strictEqual($('btnSend').dataset.mode, 'stop');
    assert.strictEqual(httpCalls.length, 1);

    // Click integrated Stop button
    $('btnSend').click();
    await wait(150);
    assert.strictEqual(aborts.length, 1, 'Integrated Stop click must cancel active HTTP request');
    assert(!$('btnSend').classList.contains('is-stop'), 'Button must immediately return to Send after Stop');
    assert.strictEqual($('btnSend').dataset.mode, 'send');
    assert(/Partial token/.test(d.body.textContent), 'Already generated streamed content should be preserved on stop');

    // Normal turn returns to Send automatically
    inp.value = 'Next prompt';
    inp.dispatchEvent(new w.Event('input', { bubbles: true }));
    assert($('btnSend').classList.contains('is-ready'), 'Ready state before next send');
    $('btnSend').click();
    await wait(140);
    assert.strictEqual(httpCalls.length, 2);
    assert(!$('btnSend').classList.contains('is-stop'), 'Button returns to Send after normal completion');
    assert.strictEqual($('btnSend').dataset.mode, 'send');

    // 7. Keyboard inset handling leaves bottom-nav stationary & updates --kb-inset
    w.EvoxaNativeEvent('ime', JSON.stringify({ height: 290, visible: true }));
    assert.strictEqual(d.documentElement.style.getPropertyValue('--kb-inset'), '290px');
    assert(d.body.classList.contains('kb-open'), 'kb-open class set when IME opens');
    w.EvoxaNativeEvent('ime', JSON.stringify({ height: 0, visible: false }));
    assert.strictEqual(d.documentElement.style.getPropertyValue('--kb-inset'), '0px');
    assert(!d.body.classList.contains('kb-open'), 'kb-open removed when IME closes');

    // 8. Thread delete shows modal confirmation instead of silent delete
    $('btnMenu').click();
    await wait(50);
    const moreBtn = d.querySelector('#threadList .thread-more-btn');
    assert(moreBtn, 'Thread actions button exists');
    moreBtn.click();
    await wait(30);
    const delBtn = Array.from(d.querySelectorAll('.thread-menu button')).find(b => b.textContent === 'Delete');
    assert(delBtn, 'Delete action exists in thread menu');
    delBtn.click();
    assert(!$('modal').hidden, 'Delete conversation must show confirmation modal');
    $('modalCancel').click();
    assert($('modal').hidden, 'Cancel closes confirmation modal');

    // 9. Verify native Android & CSS guarantees
    const manifestTxt = fs.readFileSync(MANIFEST, 'utf8');
    const mainJavaTxt = fs.readFileSync(MAIN_JAVA, 'utf8');
    const cssTxt = fs.readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
    assert(manifestTxt.includes('android:windowSoftInputMode="adjustNothing"'), 'Manifest must use adjustNothing so top header & bottom nav stay fixed');
    assert(mainJavaTxt.includes('onShowFileChooser') && mainJavaTxt.includes('installKeyboardInsetObserver'), 'MainActivity must implement file chooser + IME observer');
    assert(!cssTxt.includes('.stop-btn'), 'CSS must not retain old floating .stop-btn rules');
    assert(cssTxt.includes('position: fixed;') && cssTxt.includes('var(--kb-inset)'), 'Bottom nav fixed & shell adapts independently to --kb-inset');

    assert.strictEqual(errors.length, 0, 'Unexpected runtime errors: ' + errors.join('; '));
    console.log(JSON.stringify({ ok: true, sendStopIntegrated: true, attachOptions: 3, keyboardFixedNav: true }));
    process.exit(0);
  } catch (err) {
    console.error('composer73test FAILED:', err);
    process.exit(1);
  } finally {
    server.close();
  }
});
