/* Deep app-action regression: incognito browsing, Google app search, alarms and
   timers in the user's Clock app, plus the background command bar wiring.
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
    voiceLoop: false, sound: false, haptics: false, waAutoSend: true,
    waAliases: {}, commandBar: true
  },
  messages: [], facts: [], notes: [], tasks: []
};

const calls = { actions: [], commandBar: [], a11y: null };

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
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'text/plain' });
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
        voiceStatus: () => j({ native: true, recognition: true, mic: true, tts: true, speaking: false }),
        setSystemStt: () => {}, setContinuous: () => {}, setBargeIn: () => {}, setBusy: () => {},
        voiceLog: () => '', copyText: () => '{}', requestMic: () => 'granted',
        vibrate: () => {}, keepAwake: () => {},
        deviceInfo: () => j({ model: 'Test Phone', android: '14', battery: 80, network: 'wifi', volume: 50 }),

        whatsappStatus: () => j({ ok: true, contacts: true, whatsapp: true, business: false, a11y: true, exactAlarms: true, notifications: true, fullScreen: true, battery: true, overlay: false }),
        whatsappDiagnostics: () => j({ ok: true, a11y: true, service: true, overlay: false, notifications: true, fullScreen: true, pending: null, events: [] }),
        whatsappClearDiagnostics: () => {},
        whatsappSchedules: () => j({ ok: true, schedules: [] }),
        whatsappSetCountry: () => {},

        commandBar: (on) => { calls.commandBar.push(!!on); },
        commandBarStatus: () => j({ ok: true, on: true }),

        appAction: (raw) => {
          const p = JSON.parse(raw || '{}');
          calls.actions.push(p);
          if (p.type === 'incognito') {
            return j({ ok: true, type: 'incognito', app: p.app || 'Chrome', package: 'com.android.chrome', url: p.url || 'https://www.google.com/', mode: 'intent' });
          }
          if (p.type === 'search') return j({ ok: true, type: 'search', app: 'Google', mode: 'google-app', query: p.query });
          if (p.type === 'alarm') return j({ ok: true, type: 'alarm', app: 'Clock', hour: p.hour, minute: p.minute, label: p.label, days: p.days || [] });
          if (p.type === 'timer') return j({ ok: true, type: 'timer', app: 'Clock', seconds: p.seconds, label: p.label });
          return j({ ok: true, type: p.type || 'ui' });
        },

        openApp: () => j({ ok: true, app: 'app' }),
        playYouTube: () => j({ ok: true }), playYouTubeAt: () => j({ ok: true }),
        playSpotify: () => j({ ok: true }), openMaps: () => j({ ok: true }),
        openUrl: () => j({ ok: true }), dial: () => j({ ok: true }),
        sms: () => j({ ok: true }), setAlarm: () => j({ ok: true }), setTimer: () => j({ ok: true }),
        remind: () => j({ ok: true }), torch: () => j({ ok: true }), volume: () => j({ ok: true }),
        media: () => j({ ok: true }), notifyUser: () => j({ ok: true }),
        readClipboard: () => j({ ok: false }), shareText: () => j({ ok: true }),
        openSettings: () => j({ ok: true }), apps: () => '[]',
        httpStart: () => true, httpAbort: () => true
      };
    }
  });

  const w = dom.window;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const $ = id => w.document.getElementById(id);
  const send = (text) => { $('input').value = text; $('btnSend').click(); };
  const bubbles = () => Array.from(w.document.querySelectorAll('.msg.bot .bubble')).map(b => b.textContent);
  const lastBot = () => { const b = bubbles(); return b.length ? b[b.length - 1] : ''; };
  async function until(fn, ms = 3000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (fn()) return true; await wait(35); }
    return false;
  }
  async function action(text) {
    const n = calls.actions.length;
    send(text);
    await until(() => calls.actions.length > n);
    await wait(120);
    return calls.actions[calls.actions.length - 1];
  }

  await wait(2200);

  const incognito = await action('Open Chrome in incognito');
  const incognitoBot = lastBot();

  const incognitoUrl = await action('Open google.com in incognito in Chrome');
  const incognitoUrlBot = lastBot();

  const incognitoSearch = await action('Search cheap flights in incognito');
  const incognitoSearchBot = lastBot();

  const google = await action('Search best phones on Google');
  const googleBot = lastBot();

  const alarm = await action('Set an alarm for 7:30 am');
  const alarmBot = lastBot();

  const alarmDays = await action('Wake me up at 6:45 pm on weekdays labelled Gym');
  const alarmDaysBot = lastBot();

  const timer = await action('Set a timer for 10 minutes');
  const timerBot = lastBot();

  const timerShort = await action('Start a 90 second timer');
  const timerShortBot = lastBot();

  const commandBar = { called: calls.commandBar.slice(), toggleExists: !!$('swCmdBar'), checked: $('swCmdBar').getAttribute('aria-checked') };
  const diag = { card: !!$('waDiag'), text: ($('waDiag') || {}).textContent || '' };

  const out = {
    errors, incognito, incognitoBot, incognitoUrl, incognitoUrlBot,
    incognitoSearch, incognitoSearchBot, google, googleBot,
    alarm, alarmBot, alarmDays, alarmDaysBot, timer, timerBot,
    timerShort, timerShortBot, commandBar, diag,
    actions: calls.actions.length
  };

  out.ok = !errors.length &&
    incognito && incognito.type === 'incognito' && incognito.app === 'Chrome' &&
    /incognito/i.test(incognitoBot) &&
    incognitoUrl && /google\.com/.test(incognitoUrl.url || '') && incognitoUrl.app === 'Chrome' &&
    incognitoSearch && /search\?q=cheap%20flights/.test(incognitoSearch.url || '') &&
    google && google.type === 'search' && google.query === 'best phones' &&
    /Google/i.test(googleBot) &&
    alarm && alarm.type === 'alarm' && alarm.hour === 7 && alarm.minute === 30 &&
    /7:30 AM/.test(alarmBot) &&
    alarmDays && alarmDays.hour === 18 && alarmDays.minute === 45 &&
    JSON.stringify(alarmDays.days) === JSON.stringify([2, 3, 4, 5, 6]) &&
    /Gym/.test(alarmDays.label || '') &&
    timer && timer.type === 'timer' && timer.seconds === 600 &&
    /10 min/.test(timerBot) &&
    timerShort && timerShort.seconds === 90 &&
    /1 min 30 sec/.test(timerShortBot) &&
    commandBar.called.indexOf(true) >= 0 && commandBar.toggleExists &&
    commandBar.checked === 'true' && diag.card;

  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
});
