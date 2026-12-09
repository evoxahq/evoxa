/* WhatsApp regression: natural-language sends, the two prompt styles from the
   bug report, ambiguity, missing contacts, scheduling, cancel and open-only.
   Runs the real UI in jsdom with a mocked native bridge. */
const http = require('http'), fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');
const ROOT = path.resolve(__dirname, '../../app/assets');
// Mirrors the APK: app/src/main/assets is merged over app/assets at build time.
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

const store = {
  onboarded: true,
  settings: {
    provider: 'auto', keys: {}, models: {}, speak: false, wake: false,
    voiceLoop: false, sound: false, haptics: false, waAutoSend: true, waAliases: {}
  },
  messages: [], facts: [], notes: [], tasks: []
};

const contacts = {
  maa: [
    { name: 'Maa', number: '+91 98765 43210', digits: '919876543210', label: 'Mobile', contactId: 1 }
  ],
  aarav: [
    { name: 'Aarav Sharma', number: '+91 90000 11111', digits: '919000011111', label: 'Mobile', contactId: 2 },
    { name: 'Aarav Verma', number: '+91 90000 22222', digits: '919000022222', label: 'Mobile', contactId: 3 }
  ]
};

const calls = { send: [], schedule: [], cancel: [], openApp: [], aborts: [], httpStart: [] };
let schedules = [];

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

function j(v) { return JSON.stringify(v); }

server.listen(0, '127.0.0.1', async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdom: ' + e.message));
  vc.on('error', (...a) => errors.push('error: ' + a.join(' ')));

  const dom = await JSDOM.fromURL('http://127.0.0.1:' + server.address().port + '/index.html', {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      const g = { addColorStop() {} };
      win.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
        get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {}
      });
      win.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
      win.SpeechSynthesisUtterance = function (t) { this.text = t; };
      win.AudioContext = function () { return { currentTime: 0, state: 'running', destination: {}, resume() {},
        createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }),
        createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }) }; };
      win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });

      win.EvoxaNative = {
        ping: () => 'pong',
        listen: () => {}, stopListening: () => {}, wake: () => {}, pauseWake: () => {},
        speak: () => {}, stopSpeaking: () => {}, configureTts: () => {}, voices: () => '[]',
        voiceStatus: () => j({ native: true, recognition: true, mic: true, tts: true, speaking: false, systemStt: false }),
        setSystemStt: () => {}, setContinuous: () => {}, setBargeIn: () => {}, setBusy: () => {},
        voiceLog: () => '', copyText: () => '{}', requestMic: () => 'granted',
        vibrate: () => {}, keepAwake: () => {},
        deviceInfo: () => j({ model: 'Test Phone', android: '14', battery: 80, network: 'wifi', volume: 50 }),

        // ---- WhatsApp native API
        whatsappContacts: (query) => {
          const q = String(query || '').toLowerCase();
          let list = [];
          if (q === 'maa' || q === 'mom' || q === 'mummy' || q === 'mother' || q === 'mum') list = contacts.maa;
          if (q.indexOf('aarav') >= 0) list = contacts.aarav;
          return j({ ok: true, contacts: list });
        },
        requestContacts: () => { setTimeout(() => win.EvoxaNativeEvent('contacts', j({ granted: true })), 5); },
        whatsappSend: (raw) => {
          const p = JSON.parse(raw || '{}');
          calls.send.push(p);
          return j({ ok: true, mode: 'auto', autoSend: true, number: p.number, name: p.name });
        },
        whatsappSchedule: (raw) => {
          const p = JSON.parse(raw || '{}');
          const item = { id: 's' + (schedules.length + 1), number: p.number, name: p.name, message: p.message, at: p.at, autoSend: true };
          calls.schedule.push(item);
          schedules.push(item);
          return j({ ok: true, id: item.id, at: item.at, exact: true,
            notifications: false, fullScreen: false });
        },
        whatsappSchedules: () => j({ ok: true, schedules: schedules.slice(), now: Date.now() }),
        whatsappCancel: (id) => {
          calls.cancel.push(id);
          const had = schedules.some(s => s.id === id);
          schedules = schedules.filter(s => s.id !== id);
          return j({ ok: had, error: had ? undefined : 'not-found' });
        },
        whatsappCancelAll: () => {
          const n = schedules.length;
          schedules = [];
          return j({ ok: true, cancelled: n });
        },
        whatsappStatus: () => j({ ok: true, contacts: true, whatsapp: true, business: false, a11y: true, exactAlarms: true, countryCode: '91' }),
        whatsappSetCountry: () => {}, whatsappOpenAlarmSettings: () => {}, whatsappOpenA11y: () => {},

        openApp: (q) => { calls.openApp.push(q); return j({ ok: true, app: q }); },
        playYouTube: () => j({ ok: true }), playYouTubeAt: () => j({ ok: true }),
        playSpotify: () => j({ ok: true }), openMaps: () => j({ ok: true }),
        openUrl: () => j({ ok: true }), dial: () => j({ ok: true }),
        sms: () => j({ ok: true }), setAlarm: () => j({ ok: true }), setTimer: () => j({ ok: true }),
        remind: () => j({ ok: true }), torch: () => j({ ok: true }), volume: () => j({ ok: true }),
        media: () => j({ ok: true }), notifyUser: () => j({ ok: true }),
        readClipboard: () => j({ ok: false }), shareText: () => j({ ok: true }),
        openSettings: () => j({ ok: true }), apps: () => '[]',

        httpStart: (id) => { calls.httpStart.push(id); return true; },
        httpAbort: (id) => { calls.aborts.push(id); return true; }
      };
    }
  });

  const w = dom.window;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const $ = id => w.document.getElementById(id);
  const send = (text) => { $('input').value = text; $('btnSend').click(); };
  const bubbles = () => Array.from(w.document.querySelectorAll('.msg.bot .bubble')).map(b => b.textContent);
  const lastBot = () => { const b = bubbles(); return b.length ? b[b.length - 1] : ''; };
  async function until(fn, ms = 2500) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (fn()) return true; await wait(35); }
    return false;
  }

  await wait(2200);

  // 1) Exact bug-report prompt: "Send Hii message to Maa on WhatsApp"
  send('Send Hii message to Maa on WhatsApp');
  await until(() => calls.send.length === 1);
  const direct = { sends: calls.send.slice(), openApps: calls.openApp.length, lastBot: lastBot() };

  // 2) "Open WhatsApp and send Hii message to Maa"
  send('Open WhatsApp and send Hii message to Maa');
  await until(() => calls.send.length === 2);
  const openAndSend = { sends: calls.send.slice(), openApps: calls.openApp.slice(), lastBot: lastBot() };

  // 3) Ambiguous contact: inline chooser, nothing sent until a choice is made.
  const beforeAmbiguous = calls.send.length;
  send('Send Hi to Aarav on WhatsApp');
  await until(() => w.document.querySelectorAll('.wa-choice').length >= 3);
  const ambiguous = {
    sends: calls.send.length - beforeAmbiguous,
    choices: Array.from(w.document.querySelectorAll('.wa-choice b')).map(b => b.textContent),
    bot: lastBot()
  };
  const first = w.document.querySelector('.wa-choice');
  if (first) first.click();
  await until(() => calls.send.length === beforeAmbiguous + 1);
  ambiguous.afterChoice = calls.send.slice(-1)[0];

  // 4) Missing contact → asks for a number, then sends to it.
  const beforeMissing = calls.send.length;
  send('Send Hi to Papa on WhatsApp');
  await until(() => /Papa/.test(lastBot()) && /number/i.test(lastBot()));
  const missing = { sends: calls.send.length - beforeMissing, bot: lastBot() };
  send('+91 98123 45678');
  await until(() => calls.send.length === beforeMissing + 1);
  missing.afterNumber = calls.send.slice(-1)[0];

  // 5) Missing message → asks, then delivers the next message.
  const beforeMsg = calls.send.length;
  send('WhatsApp Maa');
  await until(() => /What should I say/i.test(lastBot()));
  const missingMessage = { sends: calls.send.length - beforeMsg, bot: lastBot() };
  send('Running late, call me');
  await until(() => calls.send.length === beforeMsg + 1);
  missingMessage.afterText = calls.send.slice(-1)[0];

  // 6) Hinglish phrasing.
  const beforeHinglish = calls.send.length;
  send('Maa ko Hii message bhej do WhatsApp par');
  await until(() => calls.send.length === beforeHinglish + 1);
  const hinglish = { sends: calls.send.slice(-1)[0] };

  // 7) Schedule in 10 minutes.
  const beforeSched = calls.schedule.length;
  const schedStart = Date.now();
  send('Send Hello to Maa on WhatsApp in 10 minutes');
  await until(() => calls.schedule.length === beforeSched + 1);
  const scheduled = calls.schedule.slice(-1)[0] || {};
  const scheduledCheck = {
    count: calls.schedule.length,
    deltaMin: Math.round(((scheduled.at || 0) - schedStart) / 60000),
    message: scheduled.message,
    name: scheduled.name,
    bot: lastBot()
  };

  // 8) List schedules.
  send('Show scheduled WhatsApp messages');
  await until(() => /Scheduled WhatsApp messages/i.test(lastBot()));
  const listed = lastBot();

  // 9) Cancel that schedule.
  const beforeCancel = calls.cancel.length;
  send('Cancel WhatsApp message to Maa');
  await until(() => calls.cancel.length > beforeCancel);
  const cancelled = { cancels: calls.cancel.slice(), schedulesLeft: schedules.length, bot: lastBot() };

  // 10) Plain "Open WhatsApp" still opens the app and does not send.
  const beforeOpen = calls.openApp.length;
  const beforeOpenSend = calls.send.length;
  send('Open WhatsApp');
  await until(() => calls.openApp.length > beforeOpen);
  const plainOpen = {
    opened: calls.openApp.slice(-1)[0],
    sent: calls.send.length - beforeOpenSend,
    bot: lastBot()
  };

  // 11) Cloud-tool path uses the same resolver and reports ambiguity clearly.
  const toolOk = w.EvoxaWA.toolSend({ to: 'Maa', message: 'From the tool' });
  const toolMissing = w.EvoxaWA.toolSend({ to: 'Nobody Known', message: 'x' });
  try { w.EvoxaWA.deleteAlias('aarav'); } catch (e) { }
  const toolAmbiguous = w.EvoxaWA.toolSend({ to: 'Aarav', message: 'x' });
  const tools = {
    ok: toolOk && toolOk.ok,
    missing: toolMissing && toolMissing.error,
    ambiguous: toolAmbiguous && toolAmbiguous.error,
    matches: (toolAmbiguous && toolAmbiguous.matches || []).length
  };

  // 12) Parser coverage for clock time, date & time, and a raw number.
  const pClock = w.EvoxaWA.parse("WhatsApp Maa at 8 pm saying I'll be late");
  const pDate = w.EvoxaWA.parse('Send Hello to Maa on WhatsApp on 25 Dec at 9:30 am');
  const pNumber = w.EvoxaWA.parse('Send Hi to +91 99999 88888 on WhatsApp');
  const parser = {
    clock: pClock && { recipient: pClock.recipient, message: pClock.message, hasWhen: !!pClock.when },
    date: pDate && { recipient: pDate.recipient, message: pDate.message, hasWhen: !!pDate.when },
    number: pNumber && { recipient: pNumber.recipient, message: pNumber.message }
  };

  const out = {
    errors, direct, openAndSend, ambiguous, missing, missingMessage, hinglish,
    scheduled: scheduledCheck, listed, cancelled, plainOpen, tools, parser,
    counts: { send: calls.send.length, schedule: calls.schedule.length, cancel: calls.cancel.length, openApp: calls.openApp.length }
  };

  out.ok = !errors.length &&
    direct.sends.length === 1 &&
    direct.sends[0].message === 'Hii' &&
    direct.sends[0].number === '+91 98765 43210' &&
    direct.openApps === 0 &&
    /WhatsApp/.test(direct.lastBot) &&
    openAndSend.sends.length === 2 &&
    openAndSend.sends[1].message === 'Hii' &&
    openAndSend.openApps.length === 0 &&
    openAndSend.sends[1].number === '+91 98765 43210' &&
    ambiguous.sends === 0 &&
    ambiguous.choices.length === 4 &&
    ambiguous.afterChoice &&
    ambiguous.afterChoice.number === '+91 90000 11111' &&
    missing.sends === 0 &&
    /number/i.test(missing.bot) &&
    missing.afterNumber &&
    missing.afterNumber.message === 'Hi' &&
    /9812345678/.test(missing.afterNumber.number) &&
    missingMessage.sends === 0 &&
    missingMessage.afterText.message === 'Running late, call me' &&
    hinglish.sends.message === 'Hii' &&
    hinglish.sends.name === 'Maa' &&
    scheduledCheck.count === 1 &&
    scheduledCheck.deltaMin >= 9 && scheduledCheck.deltaMin <= 11 &&
    scheduledCheck.message === 'Hello' &&
    /Scheduled a/.test(scheduledCheck.bot) &&
    /even if Evoxa is closed/.test(scheduledCheck.bot) &&
    /Allow notifications/.test(scheduledCheck.bot) &&
    /full-screen alerts/i.test(scheduledCheck.bot) &&
    /Scheduled WhatsApp messages/.test(listed) &&
    cancelled.cancels.length === 1 &&
    cancelled.schedulesLeft === 0 &&
    plainOpen.opened === 'WhatsApp' &&
    plainOpen.sent === 0 &&
    tools.ok === true &&
    tools.missing === 'not-found' &&
    tools.ambiguous === 'ambiguous' &&
    tools.matches === 2 &&
    parser.clock && parser.clock.recipient === 'Maa' &&
    /late/i.test(parser.clock.message) && parser.clock.hasWhen === true &&
    parser.date && parser.date.recipient === 'Maa' &&
    parser.date.message === 'Hello' && parser.date.hasWhen === true &&
    parser.number && parser.number.message === 'Hi' &&
    /9999988888/.test(parser.number.recipient);

  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
});
