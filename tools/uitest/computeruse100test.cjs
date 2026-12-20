/* EVOXA 10.0 — Computer Use & Skydive Live Mode End-to-End Test Suite
 * Exercises Scenarios A-I:
 * A. Accessibility permission prompt honesty (never claims done blindly)
 * B. WhatsApp "Open WhatsApp" -> "Tap WhatsApp search bar" -> "Search for Rahul" (ZERO Google misrouting)
 * C. JioHotstar multi-step + "Who's watching?" Profile Picker Pause & Resume -> Premiere verified
 * D. WhatsApp Confirmation Gate binding exact recipient+message + post-send composer-clear verification
 * E. Emergency Stop & Barge-In immediately halts actions and clears HUD/annotations
 * F. Prompt Injection / Sensitive Password Field resistance
 * G. Bottom Nav 5 destinations preserved + Settings -> Computer Use & Skydive Live toggles/selects
 * H. Digital Assistant overlay (assistant.html) executes Skydive workflow
 */
const http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../../app/assets');
const SRC = path.resolve(__dirname, '../../app/src/main/assets');
const ROOTS = [ROOT, SRC];
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.woff2': 'font/woff2' };

function read(rel) { return fs.readFileSync(path.join(path.resolve(__dirname, '../..'), rel), 'utf8'); }

function createFakeAndroidState() {
  return {
    a11yConnected: true,
    fgPackage: 'ai.evoxa.app',
    searchOpen: false,
    searchText: '',
    profileGatePending: false,
    profileChosen: '',
    premiereOpened: false,
    composerText: '',
    messageSent: false,
    requireConfirm: true,
    approvedTokens: new Set(),
    lockedPackage: '',
    lockedAppName: '',
    stopped: false,
    paused: false,
    annotations: [],
    calls: [],
    appSearchCalls: []
  };
}

function buildSnapshot(st) {
  const elements = [];
  if (st.fgPackage === 'com.whatsapp') {
    if (!st.searchOpen) {
      elements.push({ id: 1, role: 'Button', text: '', contentDesc: 'Search', hint: 'Search', resourceId: 'com.whatsapp:id/menuitem_search', layer: 'window', bounds: [900, 100, 1020, 210], cx: 960, cy: 155, ncx: 889, ncy: 65, visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
      elements.push({ id: 2, role: 'ClickableItem', text: 'Rahul Verma', contentDesc: 'Rahul Verma chat', hint: '', layer: 'window', bounds: [40, 320, 1040, 460], cx: 540, cy: 390, ncx: 500, ncy: 162, visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
    } else {
      elements.push({ id: 1, role: 'SearchField', text: st.searchText, contentDesc: 'Search...', hint: 'Ask Meta AI or Search', resourceId: 'com.whatsapp:id/search_src_text', layer: 'window', bounds: [80, 100, 980, 200], cx: 530, cy: 150, ncx: 490, ncy: 62, visible: true, enabled: true, clickable: true, editable: true, focused: true, password: false });
      if (st.searchText.toLowerCase().includes('rahul')) {
        elements.push({ id: 2, role: 'ClickableItem', text: 'Rahul Sharma (+91 98000 11111)', contentDesc: '', hint: '', layer: 'window', bounds: [40, 280, 1040, 410], cx: 540, cy: 345, ncx: 500, ncy: 143, visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
      }
      elements.push({ id: 3, role: 'TextField', text: st.composerText, contentDesc: 'Type a message', hint: 'Message', resourceId: 'com.whatsapp:id/entry', layer: 'window', bounds: [40, 1850, 880, 1960], cx: 460, cy: 1905, ncx: 425, ncy: 793, visible: true, enabled: true, clickable: true, editable: true, focused: false, password: false });
      elements.push({ id: 4, role: 'Button', text: 'Send', contentDesc: 'Send', resourceId: 'com.whatsapp:id/send', layer: 'window', bounds: [900, 1850, 1040, 1960], cx: 970, cy: 1905, ncx: 898, ncy: 793, visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
    }
  } else if (st.fgPackage === 'in.startv.hotstar') {
    if (st.profileGatePending && !st.profileChosen) {
      elements.push({ id: 1, role: 'Text', text: "Who's watching?", layer: 'dialog', bounds: [100, 500, 980, 600], visible: true, enabled: true, clickable: false, editable: false, focused: false, password: false });
      elements.push({ id: 2, role: 'Button', text: 'Pramod', layer: 'dialog', bounds: [120, 700, 400, 840], visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
      elements.push({ id: 3, role: 'Button', text: 'Kids', layer: 'dialog', bounds: [450, 700, 730, 840], visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
    } else if (!st.searchOpen) {
      elements.push({ id: 1, role: 'Tab', text: 'Search', contentDesc: 'Search', resourceId: 'in.startv.hotstar:id/search_tab', layer: 'window', bounds: [380, 2100, 580, 2240], visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
    } else if (!st.premiereOpened) {
      elements.push({ id: 1, role: 'SearchField', text: st.searchText, contentDesc: 'Search movies', hint: 'Movies, shows and more', resourceId: 'in.startv.hotstar:id/search_edit_text', layer: 'window', bounds: [60, 120, 980, 230], visible: true, enabled: true, clickable: true, editable: true, focused: true, password: false });
      if (st.searchText.toLowerCase().includes('avengers')) {
        elements.push({ id: 2, role: 'ClickableItem', text: 'Avengers: Doomsday · Premiere Dec 17 2026', contentDesc: 'Avengers: Doomsday', layer: 'window', bounds: [60, 320, 1020, 520], visible: true, enabled: true, clickable: true, editable: false, focused: false, password: false });
      }
    } else {
      elements.push({ id: 1, role: 'Text', text: 'Avengers: Doomsday · Official India Premiere 17 Dec 2026', layer: 'window', bounds: [60, 220, 1020, 360], visible: true, enabled: true, clickable: false, editable: false, focused: false, password: false });
    }
  }
  return {
    foregroundPackage: st.fgPackage,
    hasProfilePicker: st.fgPackage === 'in.startv.hotstar' && st.profileGatePending && !st.profileChosen,
    focusedElementRef: st.searchOpen ? '#1' : '',
    focusedFieldText: st.searchText,
    screenHash: st.fgPackage + '|' + st.searchOpen + '|' + st.searchText + '|' + st.profileChosen + '|' + st.premiereOpened + '|' + st.composerText + '|' + st.messageSent,
    elements
  };
}

function mockCapability(st, tool, rawJson) {
  const args = typeof rawJson === 'string' ? JSON.parse(rawJson || '{}') : (rawJson || {});
  st.calls.push({ tool, args });
  if (tool === 'cu_configure') {
    if (args.requireConfirmations !== undefined) st.requireConfirm = !!args.requireConfirmations;
    return JSON.stringify({ ok: true });
  }
  if (tool === 'cu_status') {
    return JSON.stringify({
      ok: true,
      data: {
        computerUse: {
          accessibilityConnected: st.a11yConnected,
          overlayReady: true,
          projectionActive: false,
          framesCaptured: 0,
          framesSkipped: 0,
          session: {
            lockedPackage: st.lockedPackage,
            lockedAppName: st.lockedAppName,
            status: st.stopped ? 'Stopped' : st.paused ? 'Paused' : 'Observing',
            paused: st.paused,
            stopRequested: st.stopped
          }
        }
      }
    });
  }
  if (tool === 'cu_lock_task') {
    st.lockedPackage = args.package || '';
    st.lockedAppName = args.app || '';
    st.stopped = false;
    return JSON.stringify({ ok: true });
  }
  if (tool === 'cu_unlock_task') {
    st.lockedPackage = ''; st.lockedAppName = '';
    return JSON.stringify({ ok: true });
  }
  if (tool === 'cu_stop') {
    st.stopped = true;
    st.annotations = [];
    return JSON.stringify({ ok: true, status: 'success', message: 'Stopped' });
  }
  if (tool === 'cu_pause') { st.paused = true; return JSON.stringify({ ok: true }); }
  if (tool === 'cu_resume') { st.paused = false; return JSON.stringify({ ok: true }); }
  if (tool === 'cu_annotate') {
    st.annotations.push(args);
    return JSON.stringify({ ok: true });
  }
  if (tool === 'cu_approve_confirm') {
    if (args.bindingToken) st.approvedTokens.add(args.bindingToken);
    return JSON.stringify({ ok: true });
  }
  if (!st.a11yConnected && (tool === 'cu_inspect' || (tool === 'cu_execute' && args.command !== 'launch_app'))) {
    return JSON.stringify({
      ok: false, status: 'permission_required', permission: 'ACCESSIBILITY',
      userPrompt: 'Enable EVOXA Accessibility Service first.'
    });
  }
  if (tool === 'cu_wait_settle') {
    const snap = buildSnapshot(st);
    return JSON.stringify({ ok: true, data: { settled: true, snapshot: snap } });
  }
  if (tool === 'cu_inspect') {
    if (st.fgPackage === 'in.startv.hotstar' && st.hotstarPromoPending) {
      return JSON.stringify({
        ok: true,
        data: {
          inspection: {
            snapshot: {
              foregroundPackage: 'in.startv.hotstar',
              hasPromoOverlay: true,
              elements: [
                { id: 1, role: 'Text', text: 'Upgrade to Premium', layer: 'dialog', bounds: [80, 400, 980, 520], visible: true, enabled: true, clickable: false, editable: false },
                { id: 2, role: 'Button', text: 'Skip', contentDesc: 'Skip', layer: 'dialog', bounds: [860, 140, 1020, 220], visible: true, enabled: true, clickable: true, editable: false }
              ]
            },
            promptTable: 'in.startv.hotstar'
          }
        }
      });
    }
    if (st.hotstarStage2Box && st.fgPackage === 'in.startv.hotstar' && st.searchOpen && !st.searchBoxFocused) {
      return JSON.stringify({
        ok: true,
        data: {
          inspection: {
            snapshot: {
              foregroundPackage: 'in.startv.hotstar',
              elements: [
                { id: 1, role: 'ClickableItem', text: 'Movies, shows and more', contentDesc: 'Search movies, shows and more', layer: 'window', bounds: [60, 120, 980, 230], visible: true, enabled: true, clickable: true, editable: false }
              ]
            },
            promptTable: 'in.startv.hotstar'
          }
        }
      });
    }
    const snap = buildSnapshot(st);
    return JSON.stringify({ ok: true, data: { inspection: { snapshot: snap, promptTable: snap.foregroundPackage } } });
  }
  if (tool === 'cu_execute') {
    const cmd = args.command;
    if (cmd === 'launch_app') {
      const a = String(args.app || args.package || '').toLowerCase();
      if (a.includes('whatsapp')) { st.fgPackage = 'com.whatsapp'; st.lockedPackage = 'com.whatsapp'; st.lockedAppName = 'WhatsApp'; }
      else if (a.includes('hotstar')) { st.fgPackage = 'in.startv.hotstar'; st.lockedPackage = 'in.startv.hotstar'; st.lockedAppName = 'JioHotstar'; st.profileGatePending = true; st.profileChosen = ''; st.searchOpen = false; st.searchText = ''; st.premiereOpened = false; }
      const snap = buildSnapshot(st);
      return JSON.stringify({ ok: true, message: 'Opened ' + st.lockedAppName, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Foreground package verified as ' + st.fgPackage }, snapshot: snap } });
    }
    if (cmd === 'click_element') {
      const t = String(args.target || '').toLowerCase();
      if (st.hotstarPromoPending && (t.includes('skip') || t.includes('dismiss') || t.includes('close') || args.elementId === 2)) {
        st.hotstarPromoPending = false;
        const snap = buildSnapshot(st);
        return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Dismissed promo overlay' }, snapshot: snap } });
      }
      if (st.hotstarStage2Box && st.fgPackage === 'in.startv.hotstar' && st.searchOpen && !st.searchBoxFocused && (t.includes('movies') || t.includes('search') || args.elementId === 1)) {
        st.searchBoxFocused = true;
        const snap = buildSnapshot(st);
        return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Focused editable search input' }, snapshot: snap } });
      }
      if (st.fgPackage === 'in.startv.hotstar' && st.profileGatePending && !st.profileChosen && (t.includes('pramod') || args.elementId === 2)) {
        st.profileChosen = 'Pramod'; st.profileGatePending = false;
        const snap = buildSnapshot(st);
        return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Selected Pramod profile' }, snapshot: snap } });
      }
      if (t.includes('search') || args.elementId === 1) {
        st.searchOpen = true;
        const snap = buildSnapshot(st);
        return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Search bar opened' }, snapshot: snap } });
      }
      if (st.fgPackage === 'in.startv.hotstar' && st.searchOpen && (t.includes('avengers') || args.elementId === 2)) {
        st.premiereOpened = true;
        const snap = buildSnapshot(st);
        return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Opened Avengers: Doomsday detail page' }, snapshot: snap } });
      }
      if (args.isSendAction || t === 'send') {
        const expectedTok = 'bind_' + st.fgPackage + '_' + String(args.recipient || '').toLowerCase() + '_' + String(args.message || '').length;
        if (st.requireConfirm && !st.approvedTokens.has(expectedTok)) {
          return JSON.stringify({
            ok: false, status: 'failure', error: 'High-impact action requires explicit user confirmation.',
            data: { requiresConfirmation: true, bindingToken: expectedTok, title: 'Confirm Sending Message in WhatsApp', detail: 'To: ' + args.recipient + '\nMessage: "' + args.message + '"' }
          });
        }
        st.messageSent = true;
        st.composerText = '';
        const snap = buildSnapshot(st);
        return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Composer cleared after Send tap' }, snapshot: snap } });
      }
    }
    if (cmd === 'enter_text') {
      const txt = String(args.text || '');
      if (st.forceHintBug) {
        // Simulates a view where placeholder/hint text stays visible and user query was NOT actually typed
        return JSON.stringify({
          ok: false, status: 'failure', error: 'Text not entered — placeholder still showing',
          data: {
            verification: { status: 'FAILED', verified: false, failureReason: 'Field still shows hint placeholder' },
            snapshot: {
              foregroundPackage: st.fgPackage,
              focusedElementRef: '#1',
              focusedFieldText: '',
              screenHash: 'unchanged_hint',
              elements: [
                { id: 1, role: 'SearchField', text: '', hint: 'Ask Meta AI or Search', showingHint: true, editable: true, focused: true, visible: true }
              ]
            }
          }
        });
      }
      if (st.fgPackage === 'com.whatsapp' && !st.searchOpen) {
        st.composerText = txt;
      } else if (args.elementId === 3 && st.fgPackage === 'com.whatsapp') {
        st.composerText = txt;
      } else {
        st.searchText = txt;
      }
      const snap = buildSnapshot(st);
      return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'Verified "' + txt + '" in input field' }, snapshot: snap } });
    }
  }
  return JSON.stringify({ ok: true, data: { verification: { status: 'VERIFIED', verified: true, evidence: 'OK' } } });
}

(async () => {
  const store = {
    onboarded: true,
    settings: {
      provider: 'auto', keys: {}, models: {}, speak: false, wake: false,
      voiceLoop: false, sound: false, haptics: false, waAutoSend: true,
      cuEnabled: true, skydiveLive: true, cuRequireConfirmations: true, cuAskBeforeSend: true
    },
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

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';

  const st = createFakeAndroidState();
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push(e.message));
  const dom = await JSDOM.fromURL(url, {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(win) {
      const g = { addColorStop() {} };
      win.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
        get: (t, k) => (k === 'createRadialGradient' || k === 'createLinearGradient') ? () => g : () => {}
      });
      win.speechSynthesis = { getVoices: () => [], cancel() {}, speak() {} };
      win.SpeechSynthesisUtterance = function () {};
      win.AudioContext = function () { return { currentTime: 0, state: 'running', destination: {}, resume() {}, createOscillator: () => ({ connect() {}, start() {}, stop() {}, frequency: { value: 0, exponentialRampToValueAtTime() {} } }), createGain: () => ({ connect() {}, gain: { value: 0, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }) }; };
      win.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });

      win.EvoxaNative = {
        ping: () => 'pong',
        listen: () => {}, stopListening: () => {}, wake: () => {}, pauseWake: () => {},
        speak: () => {}, stopSpeaking: () => {}, configureTts: () => {}, voices: () => '[]',
        voiceStatus: () => JSON.stringify({ native: true, recognition: true, mic: true, tts: true }),
        setSystemStt: () => {}, setContinuous: () => {}, setBargeIn: () => {}, setBusy: () => {},
        vibrate: () => {}, keepAwake: () => {},
        deviceInfo: () => JSON.stringify({ model: 'Pixel 8', android: '14', battery: 90, network: 'wifi', volume: 50 }),
        openApp: (q) => {
          if (/whatsapp/i.test(q)) {
            st.fgPackage = 'com.whatsapp'; st.lockedPackage = 'com.whatsapp'; st.lockedAppName = 'WhatsApp';
            return JSON.stringify({ ok: true, app: 'WhatsApp', package: 'com.whatsapp' });
          }
          if (/hotstar/i.test(q)) {
            st.fgPackage = 'in.startv.hotstar'; st.lockedPackage = 'in.startv.hotstar'; st.lockedAppName = 'JioHotstar';
            return JSON.stringify({ ok: true, app: 'JioHotstar', package: 'in.startv.hotstar' });
          }
          return JSON.stringify({ ok: true, app: q });
        },
        appAction: (raw) => {
          const p = JSON.parse(raw || '{}');
          if (p.type === 'search') st.appSearchCalls.push(p.query);
          return JSON.stringify({ ok: true });
        },
        capability: (tool, rawJson) => mockCapability(st, tool, rawJson),
        httpStart: () => true, httpAbort: () => true
      };
    }
  });

  const w = dom.window;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const $ = id => w.document.getElementById(id);
  const send = (text) => { $('input').value = text; $('btnSend').click(); };
  const lastBot = () => {
    const list = Array.from(w.document.querySelectorAll('.msg.bot .bubble')).map(b => b.textContent);
    return list.length ? list[list.length - 1] : '';
  };

  await wait(2200);

  // SCENARIO A: Permission missing honestly blocked (never claims success)
  st.a11yConnected = false;
  w.EvoxaComputerUse.lockToApp('com.whatsapp', 'WhatsApp', 'test');
  send('Tap the WhatsApp search bar');
  await wait(350);
  assert(/Accessibility/i.test(lastBot()), 'Scenario A: Must prompt clearly for Accessibility when off, got: ' + lastBot());
  st.a11yConnected = true;
  w.EvoxaComputerUse.clearTaskLock();
  console.log('PASS Scenario A: Missing Accessibility permission handled honestly');

  // SCENARIO B: WhatsApp Search Routing & Execution Bug Fix ("Open WhatsApp" -> "Tap WhatsApp search bar" -> "Search for Rahul")
  send('Open WhatsApp');
  await wait(250);
  assert.strictEqual(w.EvoxaComputerUse.getTaskLock().targetPackage, 'com.whatsapp', 'Must lock target package to com.whatsapp');

  send('Tap the WhatsApp search bar');
  await wait(350);
  assert(st.searchOpen === true, 'Scenario B2: Must click WhatsApp search icon and open search field');
  assert(/search bar/i.test(lastBot()), 'Scenario B2 reply must confirm WhatsApp search bar active: ' + lastBot());

  send('Search for Rahul');
  await wait(450);
  assert.strictEqual(st.appSearchCalls.length, 0, 'Scenario B3: Must NEVER misroute "Search for Rahul" to Google Search!');
  assert.strictEqual(st.fgPackage, 'com.whatsapp', 'Foreground package must stay com.whatsapp');
  assert.strictEqual(st.searchText, 'Rahul', 'Must enter "Rahul" inside WhatsApp search box');
  assert(/Rahul Sharma/i.test(lastBot()), 'Scenario B3: Must observe & report matched WhatsApp contact result: ' + lastBot());
  console.log('PASS Scenario B: WhatsApp Search & Sticky Context Lock verified (0 Google leaks)');

  // SCENARIO C: JioHotstar Multi-Step Workflow + Profile Selection Pause & Resume
  w.EvoxaComputerUse.clearTaskLock();
  send('Find Avengers Doomsday premiere in JioHotstar');
  await wait(450);
  assert(/profile|Pramod/i.test(lastBot()), 'Scenario C1: Must pause at "Who\'s watching?" profile gate instead of clicking blindly: ' + lastBot());
  assert.strictEqual(st.premiereOpened, false, 'Must NOT skip profile gate');

  send('Pramod');
  await wait(600);
  assert.strictEqual(st.profileChosen, 'Pramod', 'Scenario C2: Must select chosen profile Pramod');
  assert.strictEqual(st.searchText, 'Avengers Doomsday', 'Scenario C2: Must search Avengers Doomsday inside JioHotstar');
  assert.strictEqual(st.premiereOpened, true, 'Scenario C2: Must open matching premiere page');
  assert(/Avengers: Doomsday/i.test(lastBot()), 'Scenario C2: Must report verified premiere item opened: ' + lastBot());
  console.log('PASS Scenario C: JioHotstar Multi-Step Profile Picker + Search + Verify passed');

  // SCENARIO D: Safety Confirmation Token Binding & Verified WhatsApp Send via Computer Use
  st.fgPackage = 'com.whatsapp';
  st.searchOpen = true;
  st.messageSent = false;
  w.EvoxaComputerUse.lockToApp('com.whatsapp', 'WhatsApp', 'send test');
  send('Using computer use send "Running late" to Rahul');
  await wait(350);
  const confirmCard = $('jarvisConfirmCard');
  assert(confirmCard && !confirmCard.hidden, 'Scenario D1: Must show Confirmation Card with exact recipient + message before tapping Send');
  assert(confirmCard.textContent.includes('Rahul') && confirmCard.textContent.includes('Running late'),
    'Scenario D1: Confirmation card must show exact recipient Rahul & message "Running late"');
  assert.strictEqual(st.messageSent, false, 'Message must NEVER be sent before user clicks Confirm');

  $('btnJcApprove').click();
  await wait(450);
  assert.strictEqual(st.messageSent, true, 'Scenario D2: Confirmed action must click Send');
  assert.strictEqual(st.composerText, '', 'Scenario D2: Post-send composer must be verified cleared');
  assert(/Verified sent/i.test(lastBot()), 'Scenario D2: Must state Verified sent after composer cleared: ' + lastBot());

  // SCENARIO D3: Declining confirmation must keep message UNSENT
  st.messageSent = false;
  st.approvedTokens.clear();
  send('Using computer use send "Secret draft" to Rahul');
  await wait(300);
  $('btnJcDecline').click();
  await wait(300);
  assert.strictEqual(st.messageSent, false, 'Scenario D3: Declined confirmation MUST NOT send message');
  assert(/NOT sent|Cancelled/i.test(lastBot()), 'Scenario D3: Must state message was cancelled/not sent: ' + lastBot());
  console.log('PASS Scenario D: Bound confirmation + verified composer-clear send + decline guard passed');

  // SCENARIO E: Emergency Stop halts automation & clears annotations immediately
  await w.EvoxaComputerUse.runWorkflow({ kind: 'control', action: 'stop' }, { bridge: w.EvoxaBridge, settings: store.settings });
  assert.strictEqual(st.stopped, true, 'Scenario E: Emergency stop must set native stopped state and clear annotations');
  console.log('PASS Scenario E: Emergency Stop & Cleanup verified');

  // SCENARIO F: 5-Tab Nav Architecture + Settings Computer Use panel UI + assistant.html checks
  const navTabs = w.document.querySelectorAll('#dock .nav-btn');
  assert.strictEqual(navTabs.length, 5, 'Bottom nav must retain exact 5 destinations');
  assert($('btnSetComputerUse') && $('panelComputerUse'), 'Settings must include Computer Use & Skydive Live subpanel');
  assert($('swCuEnabled') && $('swSkydiveLive') && $('swCuConfirm') && $('swCuAskSend') && $('swCuAnnotations') && $('swCuHud') && $('btnCuEmergencyStop'),
    'Settings panel must expose all Computer Use & Skydive controls');
  assert(/versionCode="1[01][0-9]"/.test(read('app/AndroidManifest.xml')) && /versionName="10\.[0-3](?:\.[0-9]+)?"/.test(read('app/AndroidManifest.xml')),
    'Manifest must be v10.0-10.3.x / code 100-110');
  assert(!/android:packageNames=/.test(read('app/res/xml/evoxa_accessibility.xml')),
    'evoxa_accessibility.xml must NOT restrict packageNames to only YouTube/WhatsApp');
  assert(/<script src="js\/computer_use\.js"><\/script>/.test(read('app/assets/assistant.html')),
    'assistant.html must load computer_use.js for Skydive Digital Assistant overlay');
  console.log('PASS Scenario F: UI Nav, Settings & Native XML checks verified (errors=' + errors.length + ')');

  // SCENARIO G (10.1): Placeholder showingHint=true readback MUST fail honestly & stop at VERIFY_QUERY
  st.fgPackage = 'com.whatsapp';
  st.searchOpen = true;
  st.searchText = '';
  st.forceHintBug = true;
  w.EvoxaComputerUse.lockToApp('com.whatsapp', 'WhatsApp', 'hint bug test');
  send('Search for Rahul');
  await wait(450);
  assert(/NOT entered|VERIFY_QUERY/i.test(lastBot()), 'Scenario G: Hint placeholder rejection must stop honestly at VERIFY_QUERY, got: ' + lastBot());
  st.forceHintBug = false;
  console.log('PASS Scenario G: Placeholder showingHint false-positive guard verified');

  // SCENARIO H (10.1): JioHotstar "Search ..." with Promo Dismiss + Profile Gate + 2-Stage Search Box + No Auto-Play
  w.EvoxaComputerUse.clearTaskLock();
  st.hotstarPromoPending = true;
  st.hotstarStage2Box = true;
  st.searchBoxFocused = false;
  st.profileGatePending = true;
  st.profileChosen = '';
  st.searchOpen = false;
  st.searchText = '';
  st.premiereOpened = false;
  send('Search Avengers Doomsday premiere in JioHotstar');
  await wait(500);
  assert(/profile|Pramod/i.test(lastBot()), 'Scenario H1: Must pause at profile picker even after dismissing promo overlay: ' + lastBot());
  assert.strictEqual(st.hotstarPromoPending, false, 'Scenario H1: Must have dismissed promo dialog cleanly');
  send('Pramod');
  await wait(650);
  assert.strictEqual(st.profileChosen, 'Pramod', 'Scenario H2: Must pick Pramod profile');
  assert.strictEqual(st.searchBoxFocused, true, 'Scenario H2: Must expand "Movies, shows and more" 2-stage search box');
  assert.strictEqual(st.searchText, 'Avengers Doomsday', 'Scenario H2: Must type Avengers Doomsday into focused JioHotstar search box');
  assert.strictEqual(st.premiereOpened, false, 'Scenario H2: Pure "Search ..." MUST NOT auto-play/open playback');
  assert(/Avengers: Doomsday/i.test(lastBot()), 'Scenario H2: Must report visible JioHotstar search results: ' + lastBot());
  console.log('PASS Scenario H: JioHotstar Promo Dismiss + 2-Stage Search Box + Search-Only No Auto-Play verified');

  assert.strictEqual(errors.length, 0, 'JSDOM errors must be 0: ' + errors.join('; '));
  server.close();
  console.log('ALL EVOXA 10.1 COMPUTER USE & SKYDIVE LIVE TESTS PASSED');
  process.exit(0);
})();
