/* Native-capabilities wiring test (3.3).
 *
 * The Java router is compile-checked by build.sh; this test proves the JS
 * half that talks to it:
 *  - deterministic commands (brightness, auto-brightness, screenshot,
 *    clipboard read, battery+storage) reach B.capability with the right
 *    tool/args and their native messages become the spoken reply, with no
 *    cloud round trip;
 *  - a permission_required result is spoken verbatim (guidance, not a
 *    generic failure);
 *  - the LLM tool path: a brain-emitted screenshot tool call attaches its
 *    base64 preview to the NEXT round as a real image (vision), while the
 *    transcript/tool-result text never contains the base64 payload.
 */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript',
  '.woff2': 'font/woff2', '.vrm': 'application/octet-stream', '.glb': 'model/gltf-binary'
};

const store = {
  onboarded: true,
  settings: { provider: 'groq', keys: { groq: 'test-key', gemini: 'test-gemini-key' }, speak: false, wake: false },
  messages: [], facts: [], notes: [], tasks: []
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

  // ---- canned native capability bridge (mirrors CapabilityResult JSON) ----
  const calls = [];
  const FAKE_B64 = Buffer.from('screenshot-preview-bytes-'.repeat(8)).toString('base64');
  w.EvoxaBridge.capability = function (tool, args) {
    args = args || {};
    calls.push({ tool, args });
    switch (tool) {
      case 'brightness_set':
        if (args.percent === 31) {
          return { ok: false, status: 'permission_required', permission: 'WRITE_SETTINGS',
            userPrompt: 'To set the brightness, I need the Modify system settings permission.',
            message: 'To set the brightness, I need the Modify system settings permission.' };
        }
        return { ok: true, status: 'success', message: 'Brightness set to ' + args.percent + '%.',
          data: { percent: args.percent } };
      case 'brightness_auto':
        return { ok: true, status: 'success', message: args.on ? 'Auto-brightness on.' : 'Auto-brightness off.' };
      case 'brightness_get':
        return { ok: true, status: 'success', message: 'Brightness is 42%.', data: { percent: 42, auto: false } };
      case 'screenshot_capture':
        return { ok: true, status: 'success',
          message: 'Screenshot saved to Pictures/Evoxa as evoxa_screenshot_x.png.',
          data: { uri: 'content://media/external/images/media/42', imageBase64: FAKE_B64, imageMime: 'image/jpeg' } };
      case 'clipboard_read':
        return { ok: true, status: 'success', message: 'Your clipboard says: hello clips',
          data: { text: 'hello clips' } };
      case 'power_status':
        return { ok: true, status: 'success', message: 'Battery is 80% and charging.' };
      case 'storage_summary':
        return { ok: true, status: 'success', message: 'Storage: 100 GB total, 40 GB available.' };
      case 'volume_set':
        return { ok: true, status: 'success', message: 'Media volume set to ' + args.percent + '%.' };
      case 'volume_adjust':
        return { ok: true, status: 'success',
          message: args.direction === 'mute' ? 'Muted ' + args.stream + ' volume.'
            : 'Unmuted: ' + args.stream + ' is now 50%.',
          data: { stream: args.stream, direction: args.direction } };
      case 'power_dialog':
        return { ok: true, status: 'success', message: 'Power menu opened.' };
      case 'browser_open_url':
        return { ok: true, status: 'success', message: 'Opened ' + args.url + '.', data: { url: args.url } };
      case 'app_info':
        return { ok: true, status: 'success', message: 'Opened app info for ' + args.q + '.', data: { app: args.q } };
      case 'files_search': {
        const hit = { name: 'Images_20261201_122032_protected.pdf', uri: 'content://media/external/file/99', modified: '1 Dec 2026' };
        if ((args.query || '').includes('.pdf') || args.category === 'pdf') {
          return { ok: true, status: 'success', message: 'Files matching: found 1.', data: { count: 1, files: [hit] } };
        }
        return { ok: true, status: 'success', message: 'No files matched.', data: { count: 0, files: [] } };
      }
      case 'file_open':
        return { ok: true, status: 'success', message: 'Opening that file.', data: { uri: args.uri } };
      default:
        return { ok: true, status: 'success', message: 'Done (' + tool + ').' };
    }
  };

  // Early HTTP stub so the fast screenshot-summary vision round has a brain:
  // Gemini-shaped for vision URLs, OpenAI-shaped otherwise.
  const earlyHttp = [];
  w.EvoxaBridge.http = function (opts) {
    earlyHttp.push(opts);
    const piece = 'You are looking at the Evoxa home screen with the chat open.';
    const isGemini = /generativelanguage/.test(opts.url || '');
    const payload = isGemini
      ? JSON.stringify({ candidates: [{ content: { parts: [{ text: piece }] } }] })
      : JSON.stringify({ choices: [{ delta: { content: piece } }] });
    if (opts.onLine) opts.onLine('data: ' + payload);
    return Promise.resolve({ status: 200, body: '', error: null });
  };

  const send = async (text) => {
    w.document.getElementById('input').value = text;
    w.document.getElementById('btnSend').click();
    await wait(800);
    const bubbles = w.document.querySelectorAll('.msg.bot .bubble');
    return (bubbles[bubbles.length - 1] || {}).textContent || '';
  };
  const called = (tool) => calls.filter(c => c.tool === tool);

  // ---- deterministic (offline) capability commands ----
  let settingsOpenedFor = '';
  w.EvoxaBridge.openCapabilitySettings = function (name) { settingsOpenedFor = name; return { ok: true }; };
  const openSettingsReply = await send('open modify system settings');
  if (!/turn on Allow for Evoxa/.test(openSettingsReply)) problems.push('open-settings reply: ' + openSettingsReply);
  if (settingsOpenedFor !== 'brightness') problems.push('openCapabilitySettings target wrong: ' + settingsOpenedFor);

  const bright = await send('set brightness to 30%');
  if (!/Brightness set to 30%/.test(bright)) problems.push('brightness reply: ' + bright);
  const bcall = called('brightness_set')[0];
  if (!bcall || bcall.args.percent !== 30) problems.push('brightness_set args wrong: ' + JSON.stringify(bcall));

  const denied = await send('set brightness to 31%');
  if (!/Modify system settings permission/.test(denied)) problems.push('permission guidance not spoken verbatim: ' + denied);

  const auto = await send('turn off auto brightness');
  if (!/Auto-brightness off/.test(auto)) problems.push('auto-brightness reply: ' + auto);

  const shot = await send('take a screenshot and summarize what is on my screen');
  if (!/Screenshot saved\. You are looking at the Evoxa home screen/.test(shot)) problems.push('screenshot summary reply (must include the vision summary, not just "saved"): ' + shot);
  if (!earlyHttp.length) problems.push('vision round never called the brain');
  else if (!String(earlyHttp[earlyHttp.length - 1].body || '').includes('inline_data')) problems.push('preview not sent as inline image to vision brain');
  const scall = called('screenshot_capture')[0];
  if (!scall || scall.args.analyze !== true) problems.push('screenshot analyze flag wrong: ' + JSON.stringify(scall));
  if (shot.includes(FAKE_B64)) problems.push('base64 leaked into fast screenshot reply');

  const clip = await send("what's on my clipboard");
  if (!/hello clips/.test(clip)) problems.push('clipboard reply: ' + clip);

  const both = await send('how much battery and storage do I have left');
  if (!/Battery is 80%/.test(both) || !/40 GB available/.test(both)) problems.push('battery+storage reply: ' + both);

  const vol = await send('set volume to 70');
  if (!/Media volume set to 70%/.test(vol)) problems.push('volume reply: ' + vol);

  // ---- reported-bug regressions (generic "open …" intercepts + unmute memory) ----
  const pw = await send('open power menu');
  if (!/Power menu opened/.test(pw)) problems.push('power menu reply (must not be app search): ' + pw);
  if (!called('power_dialog').length) problems.push('power_dialog capability not called');

  const urlR = await send('Open openai.com');
  if (!/Opened .*openai\.com/.test(urlR)) problems.push('url reply (must not open an app): ' + urlR);
  const urlCall = called('browser_open_url')[0];
  if (!urlCall || urlCall.args.url !== 'openai.com') problems.push('browser_open_url args wrong: ' + JSON.stringify(urlCall));

  const info = await send('open chrome app info');
  if (!/app info for chrome/.test(info)) problems.push('app info reply (must not launch Chrome): ' + info);
  const infoCall = called('app_info')[0];
  if (!infoCall || infoCall.args.q !== 'chrome') problems.push('app_info args wrong: ' + JSON.stringify(infoCall));

  const muteR = await send('mute ringtone');
  if (!/Muted ring volume/.test(muteR)) problems.push('mute ringtone reply: ' + muteR);
  const unmuteR = await send('unmute');
  const unmuteCall = called('volume_adjust').filter(c => c.args.direction === 'unmute').pop();
  if (!unmuteCall || unmuteCall.args.stream !== 'ring') {
    problems.push('bare unmute stream wrong (must remember ring): ' + JSON.stringify(unmuteCall));
  }
  if (!/Unmuted: ring/.test(unmuteR)) problems.push('unmute reply: ' + unmuteR);

  const findR = await send('find my latest PDF invoice');
  if (!/Latest match: Images_20261201_122032_protected\.pdf/.test(findR)) problems.push('find pdf reply: ' + findR);
  const openThis = await send('open this pdf file');
  if (!/Opening Images_20261201_122032_protected\.pdf/.test(openThis)) problems.push('open this pdf reply: ' + openThis);
  const openNamed = await send('Open Images_20261201_122032_protected.pdf');
  if (!/Opening Images_20261201_122032_protected\.pdf/.test(openNamed)) problems.push('open named pdf reply: ' + openNamed);
  if (!called('file_open').length) problems.push('file_open capability never called');

  // ---- brain tool path: screenshot preview must reach round 2 as image ----
  const httpOpts = [];
  w.EvoxaBridge.http = function (opts) {
    httpOpts.push(opts);
    const piece = httpOpts.length === 1
      ? '<tool name="screenshot">{"analyze":true}</tool>'
      : 'The screen shows a settings page.';
    const isGemini = /generativelanguage/.test(opts.url || '');
    const payload = isGemini
      ? JSON.stringify({ candidates: [{ content: { parts: [{ text: piece }] } }] })
      : JSON.stringify({ choices: [{ delta: { content: piece } }] });
    if (opts.onLine) opts.onLine('data: ' + payload);
    return Promise.resolve({ status: 200, body: '', error: null });
  };
  const vision = await send('please capture the current display and explain it');
  await wait(600);
  if (!/settings page/.test(vision)) problems.push('vision reply: ' + vision);
  if (vision.includes(FAKE_B64)) problems.push('base64 leaked into the transcript');
  if (httpOpts.length < 2) problems.push('expected 2 brain rounds, got ' + httpOpts.length);
  else {
    // Round 2 goes to a vision provider (Gemini): the preview must be inside
    // the request body as inline image data, not just in the tool result.
    const body2 = String(httpOpts[1].body || '');
    if (!body2.includes('inline_data') || !body2.includes(FAKE_B64.slice(0, 24))) {
      problems.push('round-2 image not attached in request body: ' + body2.slice(0, 120));
    }
  }
  if (errors.length) problems.push('page errors: ' + errors.join(' | '));

  const ok = !problems.length;
  console.log(JSON.stringify({
    ok, problems,
    capabilityCalls: calls.map(c => c.tool),
    bright, denied, shot, clip, both, vision
  }, null, 2));
  process.exit(ok ? 0 : 1);
});
