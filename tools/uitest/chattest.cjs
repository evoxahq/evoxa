/* Message management + threads test (5.0).
 *
 *  - every stored message has a stable id
 *  - deleting a bot message removes exactly it; deleting a user message
 *    removes its reply too
 *  - editing a user message opens an inline editor and saving regenerates
 *    the reply from the edited text (old answer dropped)
 *  - multi-select copies/deletes the selected messages
 *  - new chat starts a fresh thread; switching back restores messages;
 *    a brain request in one thread carries a digest of the others
 */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const store = {
  onboarded: true,
  settings: { provider: 'auto', keys: {}, models: {}, speak: false, wake: false, sound: false, haptics: false },
  messages: [], facts: [], notes: [], tasks: []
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
  const w = dom.window, wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(3000);

  const bodies = [];
  w.EvoxaBridge.http = function (opts) {
    bodies.push(String(opts.body || ''));
    const payload = JSON.stringify({ choices: [{ delta: { content: 'Answer number ' + bodies.length + '.' } }] });
    if (opts.onLine) opts.onLine('data: ' + payload);
    return Promise.resolve({ status: 200, body: '', error: null });
  };
  const copied = [];
  w.EvoxaBridge.copy = (t) => copied.push(String(t));

  const $ = id => w.document.getElementById(id);
  const send = async (text) => {
    $('input').value = text;
    $('btnSend').click();
    await wait(1300);
  };
  const saved = () => JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  const rows = () => w.document.querySelectorAll('#messages .msg');

  // 1) ids on stored messages
  await send('first question');
  let st = saved();
  if (!st.messages || st.messages.length < 2 || !st.messages[0].id || !st.messages[1].id) {
    problems.push('stored messages missing ids: ' + JSON.stringify((st.messages || []).map(m => m.id)));
  }

  // 2) delete a bot message only
  let before = rows().length;
  const botRow = Array.from(rows()).filter(r => r.classList.contains('bot')).pop();
  const delBtn = Array.from(botRow.querySelectorAll('.msg-actions button')).find(b => b.textContent === 'delete');
  delBtn.click();
  await wait(300);
  if (rows().length !== before - 1) problems.push('bot delete removed ' + (before - rows().length) + ' rows (want 1)');
  if (saved().messages.length !== 1) problems.push('bot delete store length: ' + saved().messages.length);

  // 3) delete a user message deletes its reply too
  await send('second question');
  st = saved();
  const userCount = st.messages.filter(m => m.role === 'user').length;
  before = rows().length;
  const userRow = Array.from(rows()).filter(r => r.classList.contains('user')).pop();
  const udel = Array.from(userRow.querySelectorAll('.msg-actions button')).find(b => b.textContent === 'delete');
  udel.click();
  await wait(300);
  if (rows().length !== before - 2) problems.push('user delete removed ' + (before - rows().length) + ' rows (want 2)');
  if (saved().messages.filter(m => m.role === 'user').length !== userCount - 1) problems.push('user delete store wrong');

  // 4) edit -> regenerate
  await send('original question');
  const uRow = Array.from(rows()).filter(r => r.classList.contains('user')).pop();
  const editBtn = Array.from(uRow.querySelectorAll('.msg-actions button')).find(b => b.textContent === 'edit');
  editBtn.click();
  await wait(200);
  const ta = w.document.querySelector('textarea.edit-ta');
  if (!ta) problems.push('inline editor did not open');
  else {
    ta.value = 'edited question';
    const saveBtn = Array.from(w.document.querySelectorAll('.edit-row button')).find(b => b.textContent === 'save & regenerate');
    const reqBefore = bodies.length;
    saveBtn.click();
    await wait(1400);
    if (bodies.length <= reqBefore) problems.push('edit did not trigger a regeneration request');
    else if (!bodies[bodies.length - 1].includes('edited question')) problems.push('regeneration did not use edited text');
    const users = saved().messages.filter(m => m.role === 'user').map(m => m.content);
    if (users.indexOf('original question') >= 0) problems.push('old user text still stored after edit');
    if (users.indexOf('edited question') < 0) problems.push('edited text not stored');
    const lastTwo = saved().messages.slice(-2).map(m => m.role);
    if (lastTwo.join(',') !== 'user,assistant') problems.push('edit left a broken pair: ' + lastTwo.join(','));
  }

  // 5) multi-select copy + delete
  await send('selectable one');
  await send('selectable two');
  const selBtns = Array.from(w.document.querySelectorAll('.msg-actions button')).filter(b => b.textContent === 'select');
  selBtns[0].click();
  await wait(150);
  // "select" already selects that message; add two more.
  const allRows = Array.from(rows()).filter(r => r.classList.contains('bot') || r.classList.contains('user'));
  allRows[1].click();
  allRows[2].click();
  await wait(150);
  if ($('selBar').hidden) problems.push('selection bar did not appear');
  if (!/3 selected/.test($('selCount').textContent)) problems.push('selection count wrong: ' + $('selCount').textContent);
  $('selCopy').click();
  await wait(150);
  if (copied.length !== 1 || !/YOU: |EVOXA: /.test(copied[0])) problems.push('multi-copy wrong: ' + JSON.stringify(copied));
  const rowsBeforeDelete = rows().length;
  // reselect for delete
  Array.from(w.document.querySelectorAll('.msg-actions button')).filter(b => b.textContent === 'select')[0].click();
  await wait(100);
  Array.from(rows())[1].click();
  Array.from(rows())[2].click();
  await wait(100);
  $('selDelete').click();
  await wait(300);
  if (rows().length !== rowsBeforeDelete - 3) problems.push('multi-delete rows: ' + rowsBeforeDelete + ' -> ' + rows().length);

  // 6) threads: new chat via hamburger sidebar, switch back, cross-thread digest
  $('btnMenu').click();
  await wait(300);
  $('btnNewThread').click();
  await wait(400);
  if (rows().length) problems.push('new thread did not start empty: ' + rows().length);
  await send('thread two topic: my project deadline');
  const firstThreadTitle = saved().threads && saved().threads[0] && saved().threads[0].title;
  if (!saved().threads || saved().threads.length < 2) problems.push('threads not persisted: ' + (saved().threads || []).length);
  $('btnMenu').click();
  await wait(300);
  const switchRow = w.document.querySelector('#threadList .thread-row:not(.active) .lr-text');
  if (!switchRow) problems.push('no inactive thread row in sidebar thread list');
  else {
    switchRow.click();
    await wait(500);
    if (!rows().length) problems.push('switching back lost the thread messages');
    await send('thread one follow-up');
    const lastBody = bodies[bodies.length - 1] || '';
    if (!/other conversations/i.test(lastBody)) problems.push('cross-thread digest missing from brain request');
    if (!/thread two topic/.test(lastBody)) problems.push('other thread topic missing from digest');
  }
  if (firstThreadTitle == null) problems.push('thread title missing');

  // 7) Layout is tied to the 3D companion everywhere.
  $('swAvatar').click();
  await wait(400);
  const bodyNow = w.document.body.className;
  if (!/companion-off/.test(bodyNow)) problems.push('companion-off class missing: ' + bodyNow);
  if (!/float-mode|chat-full/.test(bodyNow)) {
    if ($('btnStage').hidden !== true) problems.push('layout button still shown with companion off');
    if ($('layoutSel').disabled !== true) problems.push('layout select still enabled with companion off');
  }
  const offReply = await (async () => {
    $('input').value = 'go full screen';
    $('btnSend').click();
    await wait(1200);
    const bubbles = w.document.querySelectorAll('.msg.bot .bubble');
    return (bubbles[bubbles.length - 1] || {}).textContent || '';
  })();
  if (!/3D companion is off/.test(offReply)) problems.push('layout voice command not gated: ' + offReply);
  if (/float-mode|chat-full/.test(w.document.body.className)) problems.push('layout changed despite companion off');
  $('swAvatar').click();
  await wait(300);
  if ($('btnStage').hidden) problems.push('layout button not restored after enabling companion');

  if (errors.length) problems.push('page errors: ' + errors.join(' | '));
  const ok = !problems.length;
  console.log(JSON.stringify({ ok, problems }, null, 2));
  process.exit(ok ? 0 : 1);
});
