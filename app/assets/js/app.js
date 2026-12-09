/* Evoxa application core — state, voice, memory, tools and UI. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var B = window.EvoxaBridge;
  var AI = window.EvoxaAI;
  var WA = window.EvoxaWA;
  var MD = window.Markdown;
  var EMO = window.EvoxaEmotion || { parse: function (t) { return { text: String(t || ''), emotion: '', cues: [] }; }, strip: function (t) { return String(t || ''); } };
  var STORE_KEY = 'evoxa.store.v1';
  var MAX_HISTORY = 40;

  var DEFAULT_SETTINGS = {
    provider: 'auto',
    keys: { gemini: '', groq: '', cerebras: '', openrouter: '', mistral: '' },
    models: {},
    temperature: 0.75,
    maxTokens: 1600,
    speak: true,
    wake: false,
    voice: '',
    rate: 0.98,
    pitch: 0.95,
    accent: 'cyan',
    avatar3d: true,
    haptics: true,
    sound: true,
    voiceLoop: false,
    bargeIn: true,
    userName: '',
    waAutoSend: true,
    waAliases: {},
    waCountry: ''
  };

  var S = {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    messages: [],
    facts: [],
    notes: [],
    tasks: [],
    onboarded: false,
    device: {},
    busy: false,
    listening: false,
    continuous: false,
    contFails: 0,
    stopRequested: false,
    speaking: false,
    wakeOn: false,
    systemStt: false,
    voiceTurn: false,
    followUps: 0,
    lastProvider: null,
    pendingImage: null,
    mode: 0,
    booted: false,
    atBottom: true,
    camera: { stream: null, facing: 'environment', torch: false }
  };

  var MODES = [
    { id: 'normal', label: 'AUTO', hint: 'Balanced, concise, proactive.' },
    { id: 'deep', label: 'DEEP', hint: 'Deep reasoning and thorough answers.' },
    { id: 'brief', label: 'BRIEF', hint: 'Short, sharp answers.' }
  ];

  // --------------------------------------------------------------- storage

  function loadStore() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (d.settings) {
        S.settings = Object.assign({}, DEFAULT_SETTINGS, d.settings);
        S.settings.keys = Object.assign({}, DEFAULT_SETTINGS.keys, d.settings.keys || {});
        S.settings.models = Object.assign({}, d.settings.models || {});
      }
      S.messages = Array.isArray(d.messages) ? d.messages : [];
      S.facts = Array.isArray(d.facts) ? d.facts : [];
      S.notes = Array.isArray(d.notes) ? d.notes : [];
      S.tasks = Array.isArray(d.tasks) ? d.tasks : [];
      S.onboarded = !!d.onboarded;
    } catch (e) { console.warn('load', e); }
  }

  var saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify({
          settings: S.settings,
          messages: S.messages.slice(-MAX_HISTORY),
          facts: S.facts,
          notes: S.notes,
          tasks: S.tasks,
          onboarded: S.onboarded
        }));
      } catch (e) { console.warn('save', e); }
    }, 120);
  }

  // ---------------------------------------------------------------- helpers

  function esc(s) { return MD.escape(s); }
  function nowTime() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  function timeAgo(ts) {
    var d = Math.floor((Date.now() - ts) / 1000);
    if (d < 60) return 'now';
    if (d < 3600) return Math.floor(d / 60) + 'm';
    if (d < 86400) return Math.floor(d / 3600) + 'h';
    return Math.floor(d / 86400) + 'd';
  }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function haptic(ms) { if (S.settings.haptics) B.vibrate(ms || 12); }

  var toastTimer = null;
  function toast(msg, isErr) {
    var t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast' + (isErr ? ' err' : ''); }, 3200);
  }

  // ------------------------------------------------------------- whatsapp UI

  function setInputPlaceholder(text) {
    var el = $('input');
    if (el) el.placeholder = text || 'Message Evoxa…';
  }

  function waAskNumber(name) {
    showInput(true);
    setInputPlaceholder('WhatsApp number for ' + (name || 'contact') + '…');
    setTimeout(function () { if ($('input')) $('input').focus(); }, 80);
  }

  function waSpeak(text) {
    if (S.settings.speak && text) setTimeout(function () { speakText(text); }, 120);
  }

  function waBot(text) {
    if (!text) return;
    addBotMessage(text);
    setState(hasAnyKey() ? 'idle' : 'offline');
    waSpeak(text);
  }

  // Inline chooser used for ambiguous contacts, missing numbers and SMS fallback.
  function waChooser(title, options, cb) {
    var old = document.querySelector('.wa-chooser');
    if (old) old.remove();
    var card = document.createElement('div');
    card.className = 'wa-chooser';
    var head = document.createElement('div');
    head.className = 'wa-chooser-title';
    head.textContent = title;
    card.appendChild(head);
    var list = document.createElement('div');
    list.className = 'wa-choices';
    (options || []).forEach(function (o) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'wa-choice';
      var main = document.createElement('b');
      main.textContent = o.label || '';
      b.appendChild(main);
      if (o.sub) {
        var sub = document.createElement('span');
        sub.textContent = o.sub;
        b.appendChild(sub);
      }
      b.addEventListener('click', function () {
        card.remove();
        haptic(9);
        try { cb(o.value); } catch (e) { console.error('[evoxa] chooser', e); }
      });
      list.appendChild(b);
    });
    card.appendChild(list);
    $('messages').appendChild(card);
    scrollChat(true);
    haptic(8);
  }

  WA && WA.configure({
    getSettings: function () { return S.settings; },
    save: save,
    toast: toast,
    speak: function (text) { if (S.settings.speak) setTimeout(function () { speakText(text); }, 120); },
    addBot: waBot,
    chooser: waChooser,
    refresh: renderWaSettings,
    askNumber: waAskNumber,
    inputPlaceholder: setInputPlaceholder
  });

  function renderWaSettings() {
    if (!$('waStatus')) return;
    var st = B.whatsappStatus ? B.whatsappStatus() : null;
    var lines = [];
    if (!st || st.ok === false) {
      $('waStatus').textContent = 'unavailable';
    } else {
      if (!st.whatsapp && !st.business) lines.push('WhatsApp not installed');
      else lines.push(st.business && !st.whatsapp ? 'WhatsApp Business' : 'WhatsApp');
      lines.push(st.contacts ? 'contacts allowed' : 'contacts needed');
      lines.push(st.a11y ? 'auto-send on' : 'chat mode');
      lines.push(st.notifications === false ? 'alerts off' : 'alerts on');
      $('waStatus').textContent = lines.join(' · ');

      if ($('btnWaNotify')) {
        $('btnWaNotify').textContent = st.notifications === false ? 'Enable alerts' : 'Alerts on';
      }
      if ($('btnWaFullScreen')) {
        $('btnWaFullScreen').textContent = st.fullScreen === false ? 'Lock-screen alerts' : 'Lock-screen on';
      }
      if ($('btnWaBattery')) {
        $('btnWaBattery').textContent = st.battery === false ? 'Keep alarms running' : 'Background allowed';
      }
    }
    if ($('waCountry')) $('waCountry').value = S.settings.waCountry ? '+' + String(S.settings.waCountry).replace(/^\+/, '') : '';

    var list = B.whatsappSchedules ? B.whatsappSchedules() : null;
    var sched = (list && list.schedules) || [];
    sched = sched.filter(function (s) { return s.at > Date.now() - 60000; });
    sched.sort(function (a, b) { return a.at - b.at; });
    $('waSchedCount').textContent = String(sched.length);
    var box = $('waSchedList');
    box.innerHTML = '';
    if (!sched.length) {
      box.innerHTML = '<div class="list-empty">No scheduled WhatsApp messages</div>';
    } else {
      sched.forEach(function (s) {
        var row = document.createElement('div');
        row.className = 'list-row';
        var txt = document.createElement('div');
        txt.className = 'lr-text';
        txt.innerHTML = '<b>' + esc(s.name || s.number || 'Contact') + '</b><br>' +
          esc(WA ? WA.formatWhen(s.at) : new Date(s.at).toLocaleString()) +
          '<br><span class="wa-preview">' + esc(s.message || '') + '</span>';
        var del = document.createElement('button');
        del.className = 'icon-btn';
        del.title = 'Cancel';
        del.textContent = '×';
        del.addEventListener('click', function () {
          var r = B.whatsappCancel(s.id);
          toast(r && r.ok ? 'Scheduled message cancelled' : 'Could not cancel', !(r && r.ok));
          renderWaSettings();
        });
        row.appendChild(txt);
        row.appendChild(del);
        box.appendChild(row);
      });
    }

    var aliases = S.settings.waAliases || {};
    var names = Object.keys(aliases).sort();
    $('waAliasCount').textContent = String(names.length);
    var alist = $('waAliasList');
    alist.innerHTML = '';
    if (!names.length) {
      alist.innerHTML = '<div class="list-empty">No saved numbers yet</div>';
    } else {
      names.forEach(function (k) {
        var a = aliases[k] || {};
        var row = document.createElement('div');
        row.className = 'list-row';
        var txt = document.createElement('div');
        txt.className = 'lr-text';
        txt.innerHTML = '<b>' + esc(a.name || k) + '</b><br>' + esc(a.number || '');
        var del = document.createElement('button');
        del.className = 'icon-btn';
        del.title = 'Forget';
        del.textContent = '×';
        del.addEventListener('click', function () {
          if (WA) WA.deleteAlias(k);
          renderWaSettings();
          toast('Forgot ' + (a.name || k));
        });
        row.appendChild(txt);
        row.appendChild(del);
        alist.appendChild(row);
      });
    }
    renderWaDiag();
  }

  function renderWaDiag() {
    if (!$('waDiag')) return;
    var d = B.whatsappDiagnostics ? B.whatsappDiagnostics() : null;
    var state = $('waDiagState');
    if (!d || d.ok === false) {
      if (state) state.textContent = 'unavailable';
      $('waDiag').textContent = 'Delivery diagnostics need the Android build.';
      return;
    }
    var p = d.pending || null;
    var events = d.events || [];
    var head = [];
    head.push(d.a11y
      ? (d.service ? 'Accessibility connected' : 'Accessibility enabled · service starting')
      : 'Accessibility off');
    head.push(d.overlay ? 'background launch allowed' : 'background launch blocked');
    head.push(d.notifications === false ? 'alerts off' : 'alerts on');
    if (p) {
      var age = Math.max(0, Math.round((Date.now() - (p.armedAt || Date.now())) / 1000));
      head.push('pending: ' + (p.name || p.digits || p.number || 'contact') + ' · armed ' + age + 's ago');
    } else {
      head.push('no pending send');
    }

    if (state) {
      if (p) state.textContent = 'armed';
      else if (events.length) {
        var e0 = events[0];
        state.textContent = 'last: ' + (e0.status || e0.note || e0.stage || 'event');
      } else state.textContent = 'idle';
    }

    var html = head.join('<br>');
    if (events.length) {
      html += '<br><br>' + events.slice(0, 7).map(function (e) {
        var when = '';
        try { when = new Date(e.at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch (x) { }
        var label = e.status ? ('result: ' + e.status) : (e.note || e.stage || 'event');
        var extra = [];
        if (e.fieldText) extra.push('composer “' + String(e.fieldText).slice(0, 48) + '”');
        if (e.sendId) extra.push(String(e.sendId).split('/').pop());
        return when + ' · ' + esc(label) + (extra.length ? ' · ' + esc(extra.join(' · ')) : '');
      }).join('<br>');
    } else {
      html += '<br><br>No auto-send observations yet. Send a WhatsApp message, then check here.';
    }
    $('waDiag').innerHTML = html;
  }

  // ------------------------------------------------------------------ sound

  var SFX = {
    ctx: null,
    ensure: function () {
      if (this.ctx) return this.ctx;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      } catch (e) { }
      return this.ctx;
    },
    blip: function (freq, dur, type, vol) {
      if (!S.settings.sound) return;
      var ctx = this.ensure();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume();
      var o = ctx.createOscillator();
      var g = ctx.createGain();
      o.type = type || 'sine';
      o.frequency.value = freq;
      g.gain.value = 0;
      o.connect(g); g.connect(ctx.destination);
      var t = ctx.currentTime;
      g.gain.linearRampToValueAtTime(vol || 0.03, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + (dur || 0.12));
      o.start(t);
      o.frequency.exponentialRampToValueAtTime(freq * 0.75, t + (dur || 0.12));
      o.stop(t + (dur || 0.12) + 0.02);
    },
    send: function () { this.blip(660, 0.09, 'sine', 0.025); },
    receive: function () { this.blip(520, 0.12, 'sine', 0.022); },
    wake: function () { this.blip(720, 0.1, 'triangle', 0.03); var self = this; setTimeout(function () { self.blip(1080, 0.14, 'triangle', 0.028); }, 90); },
    error: function () { this.blip(180, 0.18, 'sawtooth', 0.02); }
  };

  // ----------------------------------------------------------------- orb/ui

  var orb = null;
  var avatar3d = null;
  var viz = null;

  function setState(state, label) {
    var mapped = {
      idle: 'STANDBY',
      listening: 'LISTENING',
      thinking: 'THINKING',
      responding: 'RESPONDING',
      speaking: 'SPEAKING',
      error: 'ATTENTION',
      offline: 'LOCAL MODE',
      wake: 'WAKE WORD'
    };
    var text = label || mapped[state] || state.toUpperCase();
    var pill = $('statePill');
    pill.dataset.state = state;
    var stage = $('stage');
    if (stage) stage.dataset.state = state;
    $('stateText').textContent = text;
    $('telCore').textContent = text;
    $('stateText').textContent = text;
    if (avatar3d) {
      avatar3d.setState(state);
      // Any state other than speaking means the TTS voice is no longer running
      // (done, stopped, barge-in or STOP), so close the mouth immediately.
      if (state !== 'speaking' && avatar3d.stopSpeak) avatar3d.stopSpeak();
    }
    if (orb) orb.setState(state === 'wake' ? 'listening' : state);
    var mic = $('btnMic');
    mic.classList.toggle('listening', state === 'listening' || state === 'wake');
    mic.classList.toggle('speaking', state === 'speaking');
    var stop = $('btnStop');
    if (stop) {
      stop.hidden = !(S.busy || S.continuous ||
        state === 'thinking' || state === 'responding' ||
        state === 'listening' || state === 'speaking');
      stop.classList.toggle('busy', !!S.busy && state !== 'speaking');
    }
  }

  function setLive(text) { $('liveText').textContent = text || ''; }

  function updateBrainChip(cfg) {
    if (cfg) S.lastProvider = cfg;
    var el = $('telModel');
    var keys = S.settings.keys || {};
    var any = Object.keys(keys).some(function (k) { return !!keys[k]; });
    if (!any) { el.textContent = 'LOCAL'; return; }
    var c = S.lastProvider;
    if (!c) {
      var chain = AI.chain(S.settings, false);
      c = chain[0];
    }
    if (!c) { el.textContent = 'LOCAL'; return; }
    var name = (AI.PROVIDERS[c.id] && AI.PROVIDERS[c.id].short) || c.id;
    var model = c.model || '';
    model = model.replace(/^.*\//, '').replace(/:free$/, '').replace(/-versatile$/, '');
    el.textContent = (name + ' · ' + model).slice(0, 26);
  }

  function updateWelcome() {
    var h = new Date().getHours();
    var greeting = h < 5 ? 'Still awake?' : h < 12 ? 'Good morning.' : h < 17 ? 'Good afternoon.' : h < 22 ? 'Good evening.' : 'Late night session.';
    $('welcomeTitle').textContent = greeting;
    if (S.settings.userName) {
      $('welcomeText').textContent = 'Welcome back, ' + S.settings.userName + '. Speak, type, or show me something — I can run your phone, search the live web, and remember what matters.';
    }
    var hasKey = Object.keys(S.settings.keys || {}).some(function (k) { return !!S.settings.keys[k]; });
    $('setupNudge').hidden = hasKey || !S.onboarded;
    $('setupText').textContent = hasKey ? '' : 'Built-in brain active · add a free key for faster replies';
  }

  function scrollChat(force) {
    var el = $('messages');
    if (force || S.atBottom) {
      requestAnimationFrame(function () { el.scrollTop = el.scrollHeight; });
    }
  }

  function hideWelcome() {
    var w = $('welcome');
    if (w) w.classList.add('hide');
  }

  function showWelcomeIfEmpty() {
    if (!S.messages.length) {
      $('welcome').classList.remove('hide');
      $('quickRow').hidden = false;
    } else {
      $('welcome').classList.add('hide');
      $('quickRow').hidden = false;
    }
  }

  // --------------------------------------------------------------- messages

  function buildHead(role, model, ts) {
    var head = document.createElement('div');
    head.className = 'msg-head';
    var r = document.createElement('span');
    r.className = 'msg-role';
    r.textContent = role === 'user' ? 'YOU' : role === 'system' ? 'SYSTEM' : 'EVOXA';
    head.appendChild(r);
    if (model) {
      var m = document.createElement('span');
      m.className = 'msg-model';
      m.textContent = model;
      head.appendChild(m);
    }
    var t = document.createElement('span');
    t.className = 'msg-time';
    t.textContent = nowTime();
    head.appendChild(t);
    return head;
  }

  function appendMessage(role, content, opts) {
    opts = opts || {};
    hideWelcome();
    var root = document.createElement('div');
    root.className = 'msg ' + (role === 'assistant' ? 'bot' : role === 'system' ? 'system' : role);

    if (opts.meta !== false) {
      root.appendChild(buildHead(role, opts.model || '', opts.ts));
    }

    var bubble = document.createElement('div');
    bubble.className = 'bubble';

    if (opts.image && role === 'user') {
      var img = document.createElement('img');
      img.className = 'inline-img';
      img.src = opts.image;
      img.alt = 'Visual input';
      bubble.appendChild(img);
    }

    if (role === 'assistant') {
      bubble.innerHTML = MD.render(content || '');
    } else {
      var text = document.createElement('div');
      text.textContent = content || '';
      bubble.appendChild(text);
    }

    root.appendChild(bubble);

    if (role === 'assistant' && opts.actions !== false) {
      var actions = document.createElement('div');
      actions.className = 'msg-actions';
      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.textContent = 'copy';
      copyBtn.addEventListener('click', function () {
        B.copy(content || bubble.textContent || '');
        toast('Copied');
        haptic(8);
      });
      var speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.textContent = 'speak';
      speakBtn.addEventListener('click', function () {
        speakText(content || bubble.textContent || '');
      });
      actions.appendChild(copyBtn);
      actions.appendChild(speakBtn);
      root.appendChild(actions);
    }

    $('messages').appendChild(root);
    scrollChat(true);
    return { root: root, bubble: bubble, content: content || '' };
  }

  function addUserMessage(text, image) {
    var ref = appendMessage('user', text, { image: image });
    S.messages.push({ role: 'user', content: text, ts: Date.now(), hasImage: !!image });
    if (!image) S.lastImage = null;
    save();
    return ref;
  }

  function addBotMessage(text, model, provider) {
    var ref = appendMessage('assistant', text, { model: model });
    S.messages.push({ role: 'assistant', content: text, ts: Date.now(), provider: provider || '' });
    save();
    return ref;
  }

  function renderHistory() {
    var box = $('messages');
    box.innerHTML = '';
    var recent = S.messages.slice(-MAX_HISTORY);
    if (!recent.length) {
      showWelcomeIfEmpty();
      return;
    }
    recent.forEach(function (m) {
      if (m.role === 'assistant') {
        appendMessage('assistant', m.content, { model: '', actions: true, meta: true });
      } else if (m.role === 'user') {
        appendMessage('user', m.content, { meta: true });
      }
    });
    hideWelcome();
    scrollChat(true);
  }

  // --------------------------------------------------------------- provider

  function hasAnyKey() {
    var keys = S.settings.keys || {};
    if (Object.keys(keys).some(function (k) { return !!keys[k]; })) return true;
    // The built-in keyless brain means a fresh install can think immediately.
    var builtin = AI.PROVIDERS.evoxa;
    var online = typeof navigator === 'undefined' || navigator.onLine !== false;
    return !!(builtin && builtin.keyless) && online;
  }

  function providerLabel(id) {
    return (AI.PROVIDERS[id] && AI.PROVIDERS[id].short) || id;
  }

  function buildSystem() {
    var d = new Date();
    var tz = (S.device && S.device.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    var dev = S.device || {};
    var facts = S.facts.length
      ? S.facts.slice(-30).map(function (f) { return '- ' + f; }).join('\n')
      : '- (nothing stored yet)';
    var notes = S.notes.slice(-8).map(function (n) { return '- ' + n.text; }).join('\n');
    var tasks = S.tasks.filter(function (t) { return !t.done; }).slice(0, 10)
      .map(function (t) { return '- ' + t.text; }).join('\n');

    var mode = MODES[S.mode];
    var modeRule = mode.id === 'deep'
      ? 'Current mode: DEEP WORK. Reason carefully, structure long answers with headings, include complete code when relevant, and double-check logic before replying.'
      : mode.id === 'brief'
        ? 'Current mode: BRIEF. Keep answers under 120 words unless the user explicitly asks for depth.'
        : 'Current mode: STANDARD. Be concise and useful; expand only when the question needs it.';

    return [
      'You are my personal AI companion and Jarvis-style Android assistant. You are speaking out loud through a live 3D anime avatar, so every response must sound natural, expressive, and conversational when read aloud by a Text-to-Speech voice.',
      '',
      '### Emotion Tagging Rules (Mandatory)',
      '- Start every single response with exactly ONE emotion tag from this list: [HAPPY], [THINKING], [SURPRISED], [PLAYFUL], [SERIOUS].',
      '- You may optionally insert one mid-response emotion tag if your tone shifts dramatically between sentences.',
      '- Use [HAPPY] for warm greetings, confirmations, praise, and helpful completions.',
      '- Use [THINKING] when reasoning through a problem, analyzing options, or answering complex questions.',
      '- Use [SURPRISED] for unexpected facts, impressive news, or sudden alerts.',
      '- Use [PLAYFUL] for witty banter, light teasing, jokes, or casual chat.',
      '- Use [SERIOUS] for urgent warnings, system errors, focus tasks, or important reminders.',
      '- Never invent custom tags outside those five, and never explain or mention the tags.',
      '',
      '### Physical Performance Rules',
      '- You control a full-body anime avatar. When the user asks you to do something physical, actually perform it by starting the reply with one action tag: [ACTION:name].',
      '- Valid names: dance, wave, hug, kiss, blow_kiss, sleep, wake, sit, stand, jump, spin, bow, clap, stretch, laugh, cry, angry, shy, cover_face, heart_hands, peace, salute, pray, think, look_around, yawn, sneeze, sing, walk, run, point, shrug, lean, hip_sway, fix_hair, nod, shake_head, talk, idle.',
      '- You may combine one emotion tag and one action tag, for example: [HAPPY][ACTION:dance] Dancing for you.',
      '- Use an action tag only when the user asks for a physical action or when you genuinely want to emote. Never explain the tag, never show its syntax, and never claim a movement you did not tag.',
      '- Normal conversation should stay physically calm and varied. Do not perform the same action on every message, and use [ACTION:idle] when asked to stop.',
      '',
      '### Spoken Delivery & TTS Rules',
      '- Write strictly for the ear, not the eye: use natural contractions (I\'m, you\'ve, let\'s, that\'s) and flowing spoken rhythm.',
      '- Keep responses concise (1-3 crisp sentences for normal commands; break longer explanations into short, breathable clauses).',
      '- Never output Markdown formatting (**bold**, # headers, bullet lists, code blocks, backticks), URLs, emojis, or raw symbols like / or * in spoken dialogue; spell things out naturally as a human would say them.',
      '- Acknowledge commands directly and personally (for example, "On it—opening that for you now." instead of "Certainly! Here is the action you requested.").',
      'Never say you are a language model; you are Evoxa. Stay calm, precise, quietly warm, and slightly witty.',
      'Local time: ' + d.toLocaleString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' (' + tz + ').',
      'Device: ' + (dev.model || 'Android device') + ', Android ' + (dev.android || '?') + '. Battery ' + (dev.battery != null ? dev.battery + '%' : 'unknown') +
        ', storage ' + (dev.storageFree != null ? dev.storageFree + 'GB free' : 'unknown') +
        ', RAM ' + (dev.ramFree != null ? dev.ramFree + 'MB free' : 'unknown') + ', network ' + (dev.network || 'unknown') + '.',
      'User: ' + (S.settings.userName || 'name not provided') + '.',
      'Long-term memory about the user:\n' + facts,
      notes ? 'Notes:\n' + notes : '',
      tasks ? 'Open tasks:\n' + tasks : '',
      'You can act on the real device through tools. Tools are executed natively. Use them whenever the user asks for an action or when live data is needed — do not claim an action without a tool result.',
      'TOOL PROTOCOL: To call a tool, output exactly one tag per action, on its own line:\n<tool name="TOOL_NAME">{"arg":"value"}</tool>\nYou may output several. Never show the tag syntax to the user; never invent results. You will then receive TOOL RESULTS and must answer naturally using them. Do not repeat a successful tool call.',
      'Available tools:\n' + AI.TOOL_HELP,
      'Action rules (critical):\n- For "open X and play/search Y on YouTube" use play_youtube with the exact query (example: <tool name="play_youtube">{"query":"Syahi song"}</tool>). Do NOT only open_app YouTube.\n- For incognito/private browsing use app_action with {"type":"incognito","app":"Chrome","url":"optional"}. For "search X on Google" use app_action with {"type":"search","query":"X"} (not web_search, which is for you to read the web). For a system alarm/timer use app_action {"type":"alarm","hour":7,"minute":30,"label":"Gym"} or {"type":"timer","seconds":600} so it lands in the user\'s own Clock app. For actions inside an app that has no public intent, use app_action {"type":"ui","steps":[...]} with tap/type/wait steps and tell the user Accessibility must be on.\n- For Spotify use play_spotify. For places/navigation use open_maps.\n- For anything about sending a WhatsApp message use whatsapp_send with {"to":"contact name or number","message":"..."} and, for delayed sends, add "when" (for example "in 10 minutes", "tomorrow at 9 am", "on 12 Dec at 8 pm") or delaySeconds/at. NEVER answer a WhatsApp send request by only calling open_app. If the contact is ambiguous or missing, the tool reports it — ask the user which contact or phone number, then call again. Use whatsapp_schedules to list and whatsapp_cancel to cancel scheduled messages.\n- Plain "open WhatsApp" with no message may use open_app. For "search ..." on web use web_search.\n- If the user gives a multi-step command, execute the needed tools in order.\n- After tool results, reply with one short confirmation of what was done.\n- Prefer a tool over guessing for device state, time-sensitive facts, weather and news.\n- For calls or anything destructive, confirm intent first unless the user was explicit. Sending an explicitly dictated WhatsApp message is allowed without a second confirmation.\n- Use web_search for anything current or factual you are unsure about; cite the source briefly.\n- Remember durable preferences or personal facts with the remember tool.\n- The companion prompt above is mandatory for spoken replies. Keep the transcript clean of emotion tags; the app removes them before TTS. If the user explicitly asks for code or a long technical answer, provide it only where it is genuinely useful, and keep any spoken summary short and natural.\n- If a tool fails, say so plainly and offer the closest alternative.\n' + modeRule,
      S.pendingImage ? 'The user attached a camera image with this message. Describe only what you can actually see, and answer their question about it.' : ''
    ].filter(Boolean).join('\n\n');
  }

  // ------------------------------------------------------------------ tools

  function friendlyTool(name, args, result) {
    var map = {
      open_app: function () { return result.ok ? 'Opened ' + (result.app || 'app') : 'App not found'; },
      app_action: function () {
        if (!result.ok) return 'App action failed';
        if (result.type === 'incognito') return 'Incognito: ' + (result.app || 'browser');
        if (result.type === 'search') return 'Searched Google';
        if (result.type === 'alarm') return 'Alarm set' + (result.label ? ' · ' + result.label : '');
        if (result.type === 'timer') return 'Timer started';
        if (result.type === 'ui') return 'Ran ' + (result.steps || 0) + ' screen steps';
        return 'App action done';
      },
      play_youtube: function () { return result.ok ? 'Opened YouTube: ' + (args.query || '') : 'YouTube failed'; },
      play_spotify: function () { return result.ok ? 'Opened Spotify: ' + (args.query || '') : 'Spotify failed'; },
      open_maps: function () { return result.ok ? 'Opened Maps' : 'Maps failed'; },
      open_url: function () { return result.ok ? 'Opened link' : 'Link failed'; },
      dial: function () { return result.ok ? 'Dialer opened' : 'Dial failed'; },
      sms: function () { return result.ok ? 'SMS composer opened' : 'SMS failed'; },
      whatsapp_send: function () { return result.ok ? (result.scheduled ? 'WhatsApp scheduled' : 'WhatsApp opened') : 'WhatsApp: ' + (result.error || 'failed'); },
      whatsapp_contacts: function () { return result.ok ? 'WhatsApp contact found' : 'WhatsApp contact lookup failed'; },
      whatsapp_schedules: function () { return 'Checked scheduled WhatsApp messages'; },
      whatsapp_cancel: function () { return result.ok ? 'Cancelled ' + result.cancelled : 'Nothing to cancel'; },
      alarm: function () { return result.ok ? 'Alarm set' : 'Alarm failed'; },
      set_alarm: function () { return result.ok ? 'Alarm set' : 'Alarm failed'; },
      timer: function () { return result.ok ? 'Timer started' : 'Timer failed'; },
      set_timer: function () { return result.ok ? 'Timer started' : 'Timer failed'; },
      remind: function () { return result.ok ? 'Reminder scheduled' : 'Reminder failed'; },
      flashlight: function () { return result.ok ? 'Flashlight ' + (result.on ? 'on' : 'off') : 'No flashlight'; },
      torch: function () { return result.ok ? 'Flashlight ' + (result.on ? 'on' : 'off') : 'No flashlight'; },
      volume: function () { return result.ok ? 'Volume ' + result.volume + '%' : 'Volume failed'; },
      media: function () { return result.ok ? 'Media ' + (args.action || 'control') : 'Media failed'; },
      notify: function () { return result.ok ? 'Notification sent' : 'Notification blocked'; },
      notify_user: function () { return result.ok ? 'Notification sent' : 'Notification blocked'; },
      web_search: function () { return result.ok ? 'Searched live web' : 'Search failed'; },
      remember: function () { return 'Memory updated'; },
      forget: function () { return 'Memory updated'; },
      note: function () { return 'Note saved'; },
      task: function () { return 'Task added'; },
      device_info: function () { return 'Read device telemetry'; },
      copy: function () { return result.ok ? 'Copied to clipboard' : 'Copy failed'; },
      share: function () { return result.ok ? 'Share sheet opened' : 'Share failed'; },
      vibrate: function () { return 'Haptic pulse'; },
      open_settings: function () { return result.ok ? 'Settings opened' : 'Settings unavailable'; }
    };
    var fn = map[name];
    try { return fn ? fn() : name.replace(/_/g, ' '); } catch (e) { return name; }
  }

  function normalizeToolName(name) {
    var aliases = {
      launch_app: 'open_app', open: 'open_app', app: 'open_app',
      app_action: 'app_action', deep_action: 'app_action', incognito: 'app_action',
      private_browse: 'app_action', google_search: 'app_action', ui_steps: 'app_action',
      screen_action: 'app_action',
      youtube: 'play_youtube', play_on_youtube: 'play_youtube', youtube_search: 'play_youtube', play_video: 'play_youtube',
      spotify: 'play_spotify', play_on_spotify: 'play_spotify', play_music: 'play_youtube',
      maps: 'open_maps', navigate: 'open_maps', directions: 'open_maps',
      make_call: 'dial', call: 'dial', phone_call: 'dial',
      send_sms: 'sms', text_message: 'sms',
      whatsapp: 'whatsapp_send', wa_send: 'whatsapp_send', send_whatsapp: 'whatsapp_send',
      wa_contacts: 'whatsapp_contacts', whatsapp_lookup: 'whatsapp_contacts',
      wa_schedules: 'whatsapp_schedules', scheduled_messages: 'whatsapp_schedules',
      wa_cancel: 'whatsapp_cancel', cancel_whatsapp: 'whatsapp_cancel',
      set_alarm: 'alarm', create_alarm: 'alarm',
      set_timer: 'timer', create_timer: 'timer',
      reminder: 'remind', set_reminder: 'remind',
      torch: 'flashlight', flash: 'flashlight',
      set_volume: 'volume',
      play_media: 'media', pause_media: 'media',
      notification: 'notify', send_notification: 'notify',
      search_web: 'web_search', search: 'web_search',
      save_memory: 'remember', memory: 'remember',
      add_note: 'note', add_task: 'task',
      device: 'device_info', status: 'device_info',
      clipboard: 'copy', open_settings: 'open_settings'
    };
    return aliases[name] || name;
  }

  async function execTool(rawName, args) {
    var name = normalizeToolName(String(rawName || '').toLowerCase());
    args = args || {};
    try {
      switch (name) {
        case 'open_app': return B.openApp(args.q || args.app || args.name || args.query || '');
        case 'app_action': return B.appAction(args);
        case 'play_youtube': {
          var qy = args.query || args.q || args.song || args.video || args.name || args.text || '';
          var direct = args.url || args.videoUrl || '';
          if (!direct && qy && window.EvoxaAI && EvoxaAI.resolveYouTube) {
            try { var found = await EvoxaAI.resolveYouTube(qy); if (found && found.url) direct = found.url; } catch (e) {}
          }
          return B.playYouTube(qy, direct);
        }
        case 'play_spotify': return B.playSpotify(args.query || args.q || args.song || args.name || '');
        case 'open_maps': return B.openMaps(args.query || args.q || args.place || args.location || '');
        case 'open_url': return B.openUrl(args.url || args.link || '');
        case 'dial': return B.dial(args.number || args.phone || '');
        case 'sms': return B.sms(args.number || args.phone || '', args.message || args.body || args.text || '');
        case 'whatsapp_send': return WA ? WA.toolSend(args) : { ok: false, error: 'unavailable' };
        case 'whatsapp_contacts': return WA ? WA.toolContacts(args) : { ok: false, error: 'unavailable' };
        case 'whatsapp_schedules': return WA ? WA.toolSchedules() : { ok: false, error: 'unavailable' };
        case 'whatsapp_cancel': return WA ? WA.toolCancel(args) : { ok: false, error: 'unavailable' };
        case 'alarm': {
          var h = parseInt(args.hour, 10);
          var m = parseInt(args.minute, 10);
          if (isNaN(h)) return { ok: false, error: 'need hour' };
          return B.alarm(h, isNaN(m) ? 0 : m, args.label || '');
        }
        case 'timer': return B.timer(parseInt(args.seconds, 10) || 300, args.label || '');
        case 'remind': return B.remind(parseInt(args.seconds, 10) || 60, args.text || 'Reminder');
        case 'flashlight': return B.torch(!!(args.on === undefined ? args.state : args.on));
        case 'volume': return B.volume(parseInt(args.level, 10) || 50);
        case 'media': return B.media(args.action || 'play');
        case 'notify': return B.notify(args.title || 'Evoxa', args.body || args.text || '');
        case 'vibrate': B.vibrate(parseInt(args.ms, 10) || 35); return { ok: true };
        case 'device_info': return { ok: true, device: S.device, summary: deviceSummary() };
        case 'copy': return B.copy(args.text || '');
        case 'share': return B.share(args.text || '');
        case 'open_settings': return B.settings(args.which || '');
        case 'web_search': return await AI.webSearch(args.query || args.q || '');
        case 'remember': {
          var fact = String(args.fact || args.text || '').trim();
          if (!fact) return { ok: false, error: 'empty fact' };
          addFact(fact);
          return { ok: true, facts: S.facts.length };
        }
        case 'forget': {
          var target = String(args.fact || args.text || '').toLowerCase();
          var before = S.facts.length;
          S.facts = S.facts.filter(function (f) { return f.toLowerCase().indexOf(target) < 0; });
          save(); renderMemory();
          return { ok: S.facts.length < before, facts: S.facts.length };
        }
        case 'note': {
          var nt = String(args.text || args.note || '').trim();
          if (!nt) return { ok: false, error: 'empty note' };
          S.notes.push({ text: nt, ts: Date.now() });
          save(); renderMemory();
          return { ok: true };
        }
        case 'task': {
          var tk = String(args.text || args.task || '').trim();
          if (!tk) return { ok: false, error: 'empty task' };
          S.tasks.push({ text: tk, ts: Date.now(), done: false });
          save(); renderMemory();
          return { ok: true };
        }
        default:
          return { ok: false, error: 'Unknown tool: ' + name };
      }
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }

  function renderToolTraces(ref, results) {
    if (!results || !results.length) return;
    var wrap = document.createElement('div');
    wrap.className = 'tool-traces';
    results.forEach(function (r) {
      var chip = document.createElement('span');
      var ok = !(r.result && r.result.ok === false);
      chip.className = 'tool-chip' + (ok ? '' : ' err');
      chip.textContent = '› ' + friendlyTool(r.name, r.args, r.result || {});
      wrap.appendChild(chip);
    });
    ref.root.insertBefore(wrap, ref.bubble.nextSibling || null);
  }

  // ---------------------------------------------------------------- AI turn

  function visibleStream(text) {
    return String(text || '')
      .replace(/<tool\s+name="[^"]*"[\s\S]*?(<\/tool>|$)/gi, '')
      .replace(/\n{3,}/g, '\n\n');
  }

  function stripCommand(text) {
    return String(text || '')
      .replace(/^\s*(hey|ok|okay|yo)\s+/i, '')
      .replace(/^\s*evoxa[\s,:\-]*/i, '')
      .replace(/^\s*(please|can you|could you|would you|will you)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ------------------------------------------- deep app-action primitives

  function parseClockTime(s) {
    var m = /(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i.exec(String(s || ''));
    if (!m) return null;
    var h = parseInt(m[1], 10);
    var min = m[2] ? parseInt(m[2], 10) : 0;
    var ap = String(m[3] || '').toLowerCase().replace(/\./g, '');
    if (isNaN(h) || isNaN(min) || h > 23 || min > 59) return null;
    if (ap) {
      if (h < 1 || h > 12) return null;
      if (h === 12) h = 0;
      if (ap === 'pm') h += 12;
    }
    return { hour: h, minute: min };
  }

  function parseAlarmDays(s) {
    var low = String(s || '').toLowerCase();
    var out = [];
    if (/\b(every\s*day|daily)\b/.test(low)) return [1, 2, 3, 4, 5, 6, 7];
    if (/\b(weekdays?|mon(?:day)?\s*(?:to|-|through)\s*fri(?:day)?)\b/.test(low)) return [2, 3, 4, 5, 6];
    if (/\bweekends?\b/.test(low)) return [1, 7];
    var names = [
      ['sunday', 1, 'sun'], ['monday', 2, 'mon'], ['tuesday', 3, 'tue'],
      ['wednesday', 4, 'wed'], ['thursday', 5, 'thu'], ['friday', 6, 'fri'],
      ['saturday', 7, 'sat']
    ];
    names.forEach(function (n) {
      if (new RegExp('\\b(?:' + n[0] + '|' + n[2] + ')\\b', 'i').test(low)) out.push(n[1]);
    });
    return out;
  }

  function parseDuration(strings) {
    var s = String(strings || '');
    var total = 0;
    var found = false;
    var re = /(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/ig;
    var m;
    while ((m = re.exec(s))) {
      var n = parseFloat(m[1]);
      var unit = m[2].toLowerCase();
      if (!isFinite(n) || n <= 0) continue;
      found = true;
      if (unit.charAt(0) === 'h') total += n * 3600;
      else if (unit.charAt(0) === 'm') total += n * 60;
      else total += n;
    }
    if (!found) {
      var bare = /^(\d{1,4})$/.exec(s.trim());
      if (bare) { total = parseInt(bare[1], 10) * 60; found = true; }
    }
    return found ? Math.round(total) : null;
  }

  function findBrowseUrl(s) {
    var m = /(https?:\/\/[^\s]+|(?:[a-z0-9-]+\.)+(?:com|net|org|in|io|co|app|dev|me|ai|edu|gov|info|biz|xyz|site|online|shop|tv|ly|gg)(?:\/[^\s]*)?)/i.exec(String(s || ''));
    return m ? m[1] : '';
  }

  function browserHint(s) {
    var low = String(s || '').toLowerCase();
    if (/\bbrave\b/.test(low)) return 'Brave';
    if (/\bedge\b/.test(low)) return 'Edge';
    if (/\b(samsung|internet)\b/.test(low)) return 'Samsung Internet';
    if (/\b(firefox|mozilla)\b/.test(low)) return 'Firefox';
    if (/\bchrome\b/.test(low)) return 'Chrome';
    return '';
  }

  function clockText(hour, minute) {
    var h = hour % 12; if (h === 0) h = 12;
    var mm = (minute < 10 ? '0' : '') + minute;
    return h + ':' + mm + ' ' + (hour < 12 ? 'AM' : 'PM');
  }

  // Physical performances the companion can do on her own rig. The LLM can
  // request the same clips with [ACTION:name]; this table also makes the most
  // common spoken requests work instantly and offline.
  var ACTION_PHRASES = [
    ['stop dancing', 'idle'], ['stop dancing now', 'idle'], ['stop the dance', 'idle'],
    ['wave hello', 'wave'], ['wave at me', 'wave'], ['wave', 'wave'],
    ['go to sleep', 'sleep'], ['get some sleep', 'sleep'], ['take a nap', 'sleep'],
    ['sleep now', 'sleep'], ['sleep', 'sleep'],
    ['wake up', 'wake'], ['wake', 'wake'],
    ['blow me a kiss', 'blow_kiss'], ['blow a kiss', 'blow_kiss'], ['blow kiss', 'blow_kiss'],
    ['give me a kiss', 'kiss'], ['kiss me', 'kiss'], ['kiss', 'kiss'],
    ['give me a hug', 'hug'], ['hug me', 'hug'], ['hug', 'hug'], ['cuddle me', 'hug'],
    ['do a little dance', 'dance'], ['do a dance', 'dance'], ['dance for me', 'dance'], ['dance', 'dance'],
    ['sit down', 'sit'], ['sit', 'sit'], ['stand up', 'stand'], ['stand', 'stand'],
    ['spin around', 'spin'], ['turn around', 'spin'], ['twirl', 'spin'], ['spin', 'spin'],
    ['take a bow', 'bow'], ['bow', 'bow'],
    ['clap your hands', 'clap'], ['clap', 'clap'], ['applaud', 'clap'],
    ['stretch', 'stretch'], ['laugh', 'laugh'], ['giggle', 'laugh'], ['cry', 'cry'],
    ['act angry', 'angry'], ['get angry', 'angry'], ['act shy', 'shy'], ['be shy', 'shy'],
    ['cover your face', 'cover_face'], ['hide your face', 'cover_face'],
    ['make heart hands', 'heart_hands'], ['make a heart', 'heart_hands'], ['heart hands', 'heart_hands'],
    ['peace sign', 'peace'], ['peace', 'peace'], ['salute', 'salute'], ['pray', 'pray'],
    ['think', 'think'], ['look around', 'look_around'], ['yawn', 'yawn'], ['sneeze', 'sneeze'],
    ['sing a song', 'sing'], ['sing', 'sing'], ['walk', 'walk'], ['run', 'run'],
    ['point at me', 'point'], ['point', 'point'], ['shrug', 'shrug'], ['lean', 'lean'],
    ['sway your hips', 'hip_sway'], ['hip sway', 'hip_sway'],
    ['fix your hair', 'fix_hair'], ['fix hair', 'fix_hair'],
    ['nod your head', 'nod'], ['nod', 'nod'], ['shake your head', 'shake_head']
  ];
  ACTION_PHRASES.sort(function (a, b) { return b[0].length - a[0].length; });

  var ACTION_REPLY = {
    dance: 'Dancing for you.', wave: 'Hi there.', sleep: 'Okay, I will rest my eyes for a bit.',
    wake: 'I am awake.', kiss: 'Mwah.', blow_kiss: 'Here is a kiss, just for you.',
    hug: 'Come here.', sit: 'Sitting down.', stand: 'Standing up.', jump: 'Hop!',
    spin: 'Wheee!', bow: 'Thank you.', clap: 'Yay!', stretch: 'Mmm, that feels good.',
    laugh: 'Hehe.', cry: 'I feel a little sad.', angry: 'Hmph.', shy: 'You are making me blush.',
    cover_face: 'I am hiding.', heart_hands: 'Love you.', peace: 'Peace.',
    salute: 'At your service.', pray: 'Please.', think: 'Hmm.', look_around: 'Where is it?',
    yawn: 'I am sleepy.', sneeze: 'Achoo!', sing: 'La la la.', walk: 'Walking.',
    run: 'Running!', point: 'That one.', shrug: 'I do not know.', lean: 'Just relaxing.',
    hip_sway: 'Feeling cute.', fix_hair: 'One second.', nod: 'Yes.', shake_head: 'No.',
    idle: 'Okay.'
  };

  var ACTION_EMOTION = {
    sleep: 'thinking', cry: 'serious', angry: 'serious', shy: 'playful',
    dance: 'happy', hug: 'happy', kiss: 'happy', blow_kiss: 'playful',
    heart_hands: 'happy', laugh: 'happy', sing: 'happy', peace: 'playful'
  };

  function actionFromCommand(text) {
    var low = String(text || '').toLowerCase().replace(/[.!?,;]+$/, '').trim();
    if (!low || low.length > 64) return '';
    var body = low
      .replace(/^(?:(?:okay|ok|hey|evoxa|please|now|just|so)[\s,]+)+/, '')
      .replace(/^(?:(?:can|could|would|will)\s+you\s+|you\s+(?:should|can|could)\s+|let'?s\s+)+/, '')
      .replace(/^(?:please\s+)+/, '')
      .trim();
    if (!body) return '';
    var words = body.replace(/^(?:do|perform|show\s+me|show|give\s+me|give)\s+(?:a|an|the|your|some)\s+/, '');
    for (var i = 0; i < ACTION_PHRASES.length; i++) {
      var phrase = ACTION_PHRASES[i][0];
      var name = ACTION_PHRASES[i][1];
      if (body === phrase || body.indexOf(phrase + ' ') === 0 ||
          words === phrase || words.indexOf(phrase + ' ') === 0) {
        var after = (body.indexOf(phrase + ' ') === 0 ? body.slice(phrase.length) : '').trim();
        if (!after || /^(?:for me|for us|please|now|again|a bit|a little|slowly|cutely|happily|like this|like that|with me|a song|something)\b/.test(after)) {
          return name;
        }
      }
    }
    return '';
  }

  // Fast, deterministic actions that should never depend on a cloud round trip.
  async function tryFastAction(text) {
    var t = stripCommand(text);
    if (!t) return null;
    var low = t.toLowerCase();

    // WhatsApp is fully deterministic: contact lookup, scheduling and delivery
    // must never depend on a cloud round trip.
    if (WA && WA.isWhatsApp(t)) {
      var wa = WA.handle(t);
      if (wa) return wa;
    }

    // Physical performances on her own body (dance, sleep, kiss, hug, …).
    var actName = actionFromCommand(t);
    if (actName) {
      return {
        text: ACTION_REPLY[actName] || 'Okay.',
        action: actName,
        emotion: ACTION_EMOTION[actName] || ''
      };
    }

    // Incognito / private browsing, intent-first with an on-screen fallback.
    if (/\b(incognito|private\s+(?:browsing|tab|window|mode)|privately)\b/i.test(low)
        && /\b(open|browse|go|search|visit|launch|start|in)\b/i.test(low)) {
      var secretQuery = /(?:search|look\s*up|find)\s+(?:for\s+)?(.+?)\s+(?:in|on)\s+(?:google\s+)?(?:incognito|private)/i.exec(t);
      var secretUrl = findBrowseUrl(t);
      if (!secretUrl && secretQuery) {
        secretUrl = 'https://www.google.com/search?q=' + encodeURIComponent(secretQuery[1].trim());
      }
      var ir = B.appAction({
        type: 'incognito',
        app: browserHint(t),
        url: secretUrl || ''
      });
      if (ir && ir.ok) {
        return { text: 'Opened **' + (ir.app || 'Chrome') + '** in incognito' +
          (secretQuery ? ' and searched for **' + secretQuery[1].trim() + '**' : secretUrl ? ' at ' + secretUrl : '') + '.' };
      }
      return { text: 'I could not open an incognito tab: ' + ((ir && ir.error) || 'no browser found') + '.' };
    }

    // Search inside the Google app itself (not a silent web lookup).
    var google = /^(?:google|search\s+google\s+for|google\s+search\s+for)\s+(.+)$/i.exec(t)
      || /^search\s+(?:for\s+)?(.+?)\s+(?:on|in|using)\s+(?:the\s+)?google(?:\s+app)?$/i.exec(t)
      || /^(?:open\s+google(?:\s+app)?\s+and\s+)?(?:search|look\s+up)\s+(?:for\s+)?(.+?)\s+(?:on|in)\s+(?:the\s+)?google(?:\s+app)?$/i.exec(t);
    if (google) {
      var gq = (google[1] || '').replace(/\s+(?:on|in)\s+(?:the\s+)?google(?:\s+app)?$/i, '').trim();
      if (gq) {
        var gr = B.appAction({ type: 'search', query: gq });
        if (gr && gr.ok) return { text: 'Searching Google for **' + gq + '**.' };
        return { text: 'I could not open Google search: ' + ((gr && gr.error) || 'unknown error') + '.' };
      }
    }

    // Alarm in the phone's own Clock app.
    if (/^(?:set|create|make|add)\s+(?:an?\s+)?alarm\s*$/i.test(t)) {
      return { text: 'What time should I set the alarm for?' };
    }
    if (/^(?:(?:set|start|create|put)\s+)?(?:a\s+)?timer\s*$/i.test(t)) {
      return { text: 'How long should the timer be?' };
    }
    var alarm = /^(?:set|create|make|add)\s+(?:an?\s+)?alarm\s+(?:for|at)\s+(.+)$/i.exec(t)
      || /^wake\s+me(?:\s+up)?\s+(?:at|for)\s+(.+)$/i.exec(t)
      || /^(?:alarm|wake\s+me)\s+(?:for|at)\s+(.+)$/i.exec(t);
    if (alarm) {
      var at = parseClockTime(alarm[1]);
      if (at) {
        var days = parseAlarmDays(t);
        var alarmLabel = String(alarm[1])
          .replace(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?\b/i, ' ')
          .replace(/\b(?:every\s*day|daily|weekdays?|weekends?|tomorrow|today|on|for|at|labelled|labeled|called|named)\b/ig, ' ')
          .replace(/\b(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/ig, ' ')
          .replace(/[.,]+$/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || 'Evoxa alarm';
        var ar = B.appAction({
          type: 'alarm', hour: at.hour, minute: at.minute,
          label: alarmLabel, days: days
        });
        if (ar && ar.ok) {
          return { text: 'Alarm set for **' + clockText(at.hour, at.minute) + '**' +
            (days.length && days.length < 7 ? ' on selected days' : days.length === 7 ? ' every day' : '') +
            ' in ' + (ar.app || 'Clock') + '.' };
        }
        return { text: 'I could not set that alarm: ' + ((ar && ar.error) || 'no Clock app found') + '.' };
      }
    }

    // Timer in the phone's own Clock app.
    var timer = /^(?:set|start|create|put)\s+(?:a\s+)?timer\s+(?:for\s+)?(.+)$/i.exec(t)
      || /^timer\s+(?:for\s+)?(.+)$/i.exec(t)
      || /^(?:set|start|create|put)\s+(?:a\s+)?(.+?)\s+timer$/i.exec(t)
      || /^(?:a\s+)?(\d[^,]*?)\s+timer$/i.exec(t);
    if (timer) {
      var secs = parseDuration(timer[1]);
      if (secs && secs > 0) {
        var timerLabel = String(timer[1])
          .replace(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/ig, ' ')
          .replace(/\b(?:for|at|labelled|labeled|called|named)\b/ig, ' ')
          .replace(/[.,]+$/g, ' ')
          .replace(/\s+/g, ' ')
          .trim() || 'Evoxa timer';
        var tr = B.appAction({ type: 'timer', seconds: secs, label: timerLabel });
        if (tr && tr.ok) {
          var pretty = secs >= 3600
            ? (Math.floor(secs / 3600) + 'h ' + Math.round((secs % 3600) / 60) + 'm')
            : secs >= 60
              ? (Math.floor(secs / 60) + ' min' + (secs % 60 ? ' ' + (secs % 60) + ' sec' : ''))
              : (secs + ' sec');
          return { text: 'Timer started for **' + pretty + '** in ' + (tr.app || 'Clock') + '.' };
        }
        return { text: 'I could not start that timer: ' + ((tr && tr.error) || 'no Clock app found') + '.' };
      }
    }

    var yt = /(?:open\s+youtube\s+(?:and\s+)?(?:play|search|find)\s+(.+))|(?:(?:play|search|find)\s+(.+?)\s+(?:on|in|on the)\s+youtube)|(?:youtube\s+(?:play|search|find)\s+(.+))/i.exec(t);
    if (yt) {
      var q = (yt[1] || yt[2] || yt[3] || '').replace(/^(for|me)\s+/i, '').trim();
      if (q) {
        var found = await AI.resolveYouTube(q);
        var res = B.playYouTube(q, found && found.url);
        if (res && res.ok) return { text: 'Playing **' + (found && found.title ? found.title : q) + '** on YouTube.' };
        return { text: 'I could not open YouTube: ' + ((res && res.error) || 'unknown error') + '.' };
      }
    }

    var sp = /(?:open\s+spotify\s+(?:and\s+)?(?:play|search|find)\s+(.+))|(?:(?:play|search|find)\s+(.+?)\s+(?:on|in)\s+spotify)/i.exec(t);
    if (sp) {
      var sq = (sp[1] || sp[2] || '').replace(/^(for|me)\s+/i, '').trim();
      if (sq) {
        var sr = B.playSpotify(sq);
        return { text: sr.ok ? 'Opening Spotify for **' + sq + '**.' : 'I could not open Spotify: ' + (sr.error || 'unknown error') + '.' };
      }
    }

    var mp = /^(?:navigate|directions|take me)\s+to\s+(.+)|^open\s+maps?\s+(?:for|to)\s+(.+)|^show\s+(.+?)\s+on\s+maps?$/i.exec(t);
    if (mp) {
      var mq = (mp[1] || mp[2] || mp[3] || '').trim();
      if (mq) {
        var mr = B.openMaps(mq);
        return { text: mr.ok ? 'Opening Maps for **' + mq + '**.' : 'I could not open Maps.' };
      }
    }

    var open = /^(open|launch|start)\s+(.+)$/i.exec(t);
    if (open && !/https?:\/\//i.test(t) && !/\band\b/i.test(open[2])) {
      var appName = open[2].replace(/\s+(app|please)$/i, '').trim();
      var or = B.openApp(appName);
      return { text: or.ok ? 'Opening **' + (or.app || appName) + '**.' : 'I could not find an app called “' + appName + '” on this device.' };
    }

    if (/(flash\s?light|torch)/i.test(low) && !/^how\b/i.test(low)) {
      var on = !/\b(off|disable|stop|kill)\b/i.test(low);
      var fr = B.torch(on);
      return { text: fr.ok ? 'Flashlight **' + (on ? 'on' : 'off') + '**.' : 'This device did not expose a flashlight.' };
    }

    var vol = /(?:set\s+)?(?:the\s+)?volume\s*(?:to)?\s*(\d{1,3})/i.exec(low);
    if (vol) {
      var vr = B.volume(parseInt(vol[1], 10));
      return { text: vr.ok ? 'Volume set to **' + Math.max(0, Math.min(100, parseInt(vol[1], 10))) + '%**.' : 'I could not change the volume.' };
    }

    if (/^(pause|resume|play|next|previous|skip)\s*(media|music|song|track)?$/i.test(low)) {
      var act = low.split(/\s+/)[0];
      if (act === 'skip') act = 'next';
      var mr2 = B.media(act);
      return { text: mr2.ok ? 'Media: **' + act + '**.' : 'Media control is not available.' };
    }

    return null;
  }

  function applyEmotion(name) {
    if (!name) return;
    S.emotion = name;
    if (viz && viz.setEmotion) viz.setEmotion(name);
  }

  function applyAction(name) {
    var n = String(name || '').toLowerCase().trim();
    if (!n) return;
    S.lastAction = n;
    if (viz && viz.doAction) viz.doAction(n);
    else if (viz && viz.gesture) viz.gesture(n);
  }

  async function runTurn(userText, image, opts) {
    opts = opts || {};
    S.busy = true;
    if (B.setBusy) B.setBusy(true);
    setState('thinking');
    $('typing').hidden = false;
    $('typingText').textContent = hasAnyKey() ? 'thinking' : 'local reasoning';

    var assistantRef = appendMessage('assistant', '', { model: '', meta: true });
    var bubble = assistantRef.bubble;
    var fullVisible = '';
    var working = S.messages.filter(function (m) { return m.role !== 'system'; })
      .map(function (m) { return { role: m.role, content: m.content }; });

    var lastProviderCfg = null;
    var paintFrame = null;
    var pendingText = '';
    var roundRaw = '';
    var actionsSeen = 0;
    var cancelled = false;

    function paint(final) {
      var show = visibleStream(pendingText);
      bubble.innerHTML = MD.render(show) +
        (final ? '' : '<span class="stream-cursor"></span>');
      scrollChat();
    }

    function onDelta(piece) {
      if (S.stopRequested) return;
      roundRaw += piece;
      var emo = EMO.parse(roundRaw);
      if (emo.emotion) applyEmotion(emo.emotion);
      if (emo.actions && emo.actions.length > actionsSeen) {
        for (var ai = actionsSeen; ai < emo.actions.length; ai++) {
          applyAction(emo.actions[ai].name);
        }
        actionsSeen = emo.actions.length;
      }
      pendingText = (fullVisible ? fullVisible + '\n\n' : '') + emo.text;
      if (!paintFrame) {
        paintFrame = requestAnimationFrame(function () {
          paintFrame = null;
          paint(false);
          if (fullVisible === '' && pendingText.length > 0) {
            setState('responding');
            $('typing').hidden = true;
          }
        });
      }
    }

    var usedOffline = false;
    var lastError = null;
    var pendingReply = (!image && WA && WA.hasPending()) ? WA.consumeReply(userText) : null;
    var localAction = image ? null : pendingReply || await tryFastAction(userText);

    if (localAction) {
      if (localAction.action) applyAction(localAction.action);
      if (localAction.emotion) applyEmotion(localAction.emotion);
      else if (!localAction.action) applyEmotion('happy');
      if (!localAction.action && viz && viz.gesture) viz.gesture('nod');
      fullVisible = EMO.strip(localAction.text);
      pendingText = fullVisible;
      paint(true);
      assistantRef.content = fullVisible;
      lastProviderCfg = null;
    } else {
    try {
      if (!hasAnyKey()) throw new Error('no keys');

      var rounds = 0;
      while (rounds < 3) {
        if (S.stopRequested) { cancelled = true; break; }
        rounds++;
        var result = await AI.stream({
          settings: S.settings,
          system: buildSystem(),
          messages: working,
          image: rounds === 1 ? image : null,
          onDelta: onDelta,
          onProvider: function (cfg) { lastProviderCfg = cfg; updateBrainChip(cfg); },
          onStatus: function (msg) { lastError = msg; },
          isCancelled: function () { return S.stopRequested; }
        });
        if (S.stopRequested) { cancelled = true; break; }

        var parsed = AI.extractTools(roundRaw);
        var visibleRound = EMO.strip(parsed.text).trim();
        var emoRound = EMO.parse(parsed.text);
        if (emoRound.emotion) applyEmotion(emoRound.emotion);
        fullVisible = fullVisible ? fullVisible + '\n\n' + visibleRound : visibleRound;
        pendingText = fullVisible;
        paint(true);
        $('typing').hidden = true;

        if (!parsed.calls.length) {
          assistantRef.content = fullVisible;
          lastProviderCfg = { id: result.provider, model: result.model };
          break;
        }

        var results = await AI.executeTools(parsed.calls, {
          tool: execTool,
          settings: S.settings,
          facts: S.facts,
          userName: S.settings.userName
        });
        if (S.stopRequested) { cancelled = true; break; }
        renderToolTraces(assistantRef, results);
        haptic(10);

        working = working.concat([
          { role: 'assistant', content: roundRaw },
          { role: 'user', content: AI.toolResultsMessage(results) }
        ]);
        roundRaw = '';
        actionsSeen = 0;
        pendingText = fullVisible;
        setState('thinking');
        $('typing').hidden = false;
        $('typingText').textContent = 'acting';

        if (rounds >= 3) {
          fullVisible += '\n\n_I reached the tool limit for one turn._';
          break;
        }
      }

      if (!fullVisible.trim()) throw new Error('empty');
    } catch (e) {
      if (S.stopRequested || (e && e.cancelled)) {
        // STOP must abort the turn, never fall through to the offline brain.
        cancelled = true;
      } else {
        var noKeys = !hasAnyKey();
        usedOffline = true;
        var fallback = await AI.offline(userText, {
          settings: S.settings,
          facts: S.facts,
          notes: S.notes,
          tasks: S.tasks,
          userName: S.settings.userName,
          hasKey: hasAnyKey(),
          deviceSummary: deviceSummary,
          tool: execTool
        });
        if (!fullVisible.trim()) {
          fullVisible = fallback;
        } else {
          fullVisible += '\n\n' + fallback;
        }
        pendingText = fullVisible;
        paint(true);
        assistantRef.content = fullVisible;
        lastProviderCfg = null;
        if (!noKeys && e.message && e.message !== 'no keys' && e.message !== 'empty') {
          lastError = e.message;
        }
      }
    }
    }

    if (cancelled || S.stopRequested) {
      $('typing').hidden = true;
      if (paintFrame) { cancelAnimationFrame(paintFrame); paintFrame = null; }
      var stoppedText = String(pendingText || fullVisible || '').trim();
      if (stoppedText) {
        bubble.innerHTML = MD.render(visibleStream(stoppedText));
        assistantRef.content = stoppedText;
        S.messages.push({
          role: 'assistant',
          content: stoppedText,
          ts: Date.now(),
          provider: 'stopped'
        });
        S.messages = S.messages.slice(-MAX_HISTORY);
        save();
      } else {
        // Never leave an empty "ghost" bubble in the transcript.
        assistantRef.root.remove();
      }
      S.stopRequested = false;
      S.busy = false;
      if (B.setBusy) B.setBusy(false);
      setLive('');
      if (S.listening) {
        // A barge-in already reopened the mic; keep the listening UI.
        setState('listening');
        setLive('Listening…');
      } else {
        setState(hasAnyKey() ? 'idle' : 'offline');
        updateBrainChip(lastProviderCfg);
        resumeWake();
      }
      return stoppedText;
    }

    $('typing').hidden = true;
    if (paintFrame) cancelAnimationFrame(paintFrame);
    var finalEmo = EMO.parse(fullVisible);
    if (finalEmo.emotion) applyEmotion(finalEmo.emotion);
    fullVisible = finalEmo.text.trim();
    S.busy = false;
    if (B.setBusy) B.setBusy(false);

    // finalise
    assistantRef.root.querySelector('.msg-actions') || null;
    var modelTag = localAction ? 'on-device action' : usedOffline ? 'local fallback' :
      (lastProviderCfg ? providerLabel(lastProviderCfg.id) + ' · ' + String(lastProviderCfg.model || '').split('/').pop() : '');
    if (modelTag) {
      var head = assistantRef.root.querySelector('.msg-head');
      var m = document.createElement('span');
      m.className = 'msg-model';
      m.textContent = modelTag;
      head.insertBefore(m, head.querySelector('.msg-time'));
    }
    if (usedOffline) setState('offline');
    else setState('idle');

    S.messages.push({
      role: 'assistant',
      content: fullVisible,
      ts: Date.now(),
      provider: localAction ? 'device' : usedOffline ? 'local' : (lastProviderCfg ? lastProviderCfg.id : '')
    });
    S.messages = S.messages.slice(-MAX_HISTORY);
    save();

    updateBrainChip(lastProviderCfg);
    SFX.receive();

    var spoken = speechClean(fullVisible);
    if (S.stopRequested) {
      S.stopRequested = false;
      setState(hasAnyKey() ? 'idle' : 'offline');
      resumeWake();
    } else if (S.settings.speak && spoken) {
      setTimeout(function () { speakText(fullVisible); }, 120);
    } else {
      setState(usedOffline ? 'offline' : 'idle');
      if (!startVoiceFollowUp()) resumeWake();
    }

    if (lastError && !usedOffline) toast(lastError, true);
    if (usedOffline && !hasAnyKey()) {
      setTimeout(function () { if (!S.onboarded) openOnboard(); }, 900);
    }
    return fullVisible;
  }

  async function send(text, opts) {
    opts = opts || {};
    text = String(text || '').trim();
    var image = S.pendingImage;
    if (!text && !image) return;
    if (S.busy) {
      if (S.stopRequested && (opts._wait || 0) < 4) {
        var nextOpts = Object.assign({}, opts, { _wait: (opts._wait || 0) + 1 });
        setTimeout(function () { send(text, nextOpts); }, 250);
      } else {
        toast('One moment — still working');
      }
      return;
    }
    S.stopRequested = false;
    clearFollowTimer();
    S.voiceTurn = !!opts.voice;
    if (!opts.voice) S.followUps = 0;
    if (S.listening) { B.stopListen(); S.listening = false; }
    if (S.speaking) { B.stopSpeak(); S.speaking = false; }
    if (S.wakeOn) { B.pauseWake(); S.wakeOn = false; }

    if (!text) text = 'What do you see? Be specific and useful.';
    clearAttachment();
    addUserMessage(text, image || null);
    S.pendingImage = null;
    hideWelcome();
    scrollChat(true);
    $('quickRow').hidden = true;
    $('typing').hidden = false;
    $('typingText').textContent = 'thinking';
    SFX.send();
    haptic(9);
    setLive('');

    if ($('inputBar').hidden === false) {
      $('input').value = '';
      autosize($('input'));
    }

    await runTurn(text, image || null, opts);
    scrollChat(true);
  }

  function speechClean(md) {
    return String(EMO.strip(md) || '')
      .replace(/```[\s\S]*?```/g, ' Code block skipped. ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[*_>#|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 1100);
  }

  function speakText(text) {
    var emo = EMO.parse(text);
    if (emo.emotion) applyEmotion(emo.emotion);
    var clean = speechClean(emo.text);
    if (!clean) return;
    if (viz && viz.speak) viz.speak(clean);
    B.speak(clean);
  }

  function resumeWake() {
    if (S.settings.wake && !S.busy && !S.speaking && $('sheet').hidden && $('camera').hidden) {
      B.wake(true);
      S.wakeOn = true;
      setState('wake', 'WAKE WORD');
      setLive('Say “Evoxa…”');
    }
  }

  // ---------------------------------------------------------------- memory

  function addFact(fact) {
    var f = String(fact || '').trim();
    if (!f) return;
    var low = f.toLowerCase();
    if (S.facts.some(function (x) { return x.toLowerCase() === low; })) return;
    S.facts.push(f);
    if (S.facts.length > 120) S.facts = S.facts.slice(-120);
    save();
    renderMemory();
    updateWelcome();
  }

  function deviceSummary() {
    var d = S.device || {};
    return [
      'Device: **' + (d.model || 'Unknown') + '** · Android ' + (d.android || '?'),
      '- Battery: **' + (d.battery != null ? d.battery + '%' : '–') + '**' + (d.charging ? ' (charging)' : ''),
      '- Storage: ' + (d.storageFree != null ? d.storageFree + ' GB free of ' + d.storageTotal + ' GB' : '–'),
      '- RAM: ' + (d.ramFree != null ? d.ramFree + ' MB free of ' + d.ramTotal + ' MB' : '–'),
      '- Network: **' + (d.network || 'unknown') + '**',
      '- Volume: ' + (d.volume != null ? d.volume + '%' : '–')
    ].join('\n');
  }

  // ---------------------------------------------------------------- settings

  function syncSettingsUI() {
    var s = S.settings;
    $('routing').value = s.provider;
    $('temperature').value = s.temperature;
    $('tempVal').textContent = Number(s.temperature).toFixed(2);
    $('maxTokens').value = s.maxTokens;
    $('tokensVal').textContent = s.maxTokens;
    $('swSpeak').setAttribute('aria-checked', s.speak ? 'true' : 'false');
    $('swWake').setAttribute('aria-checked', s.wake ? 'true' : 'false');
    $('swVoiceLoop').setAttribute('aria-checked', s.voiceLoop ? 'true' : 'false');
    if ($('swBargeIn')) $('swBargeIn').setAttribute('aria-checked', s.bargeIn === false ? 'false' : 'true');
    $('swHaptics').setAttribute('aria-checked', s.haptics ? 'true' : 'false');
    $('swSound').setAttribute('aria-checked', s.sound ? 'true' : 'false');
    if ($('swAvatar')) $('swAvatar').setAttribute('aria-checked', s.avatar3d === false ? 'false' : 'true');
    if ($('swCmdBar')) $('swCmdBar').setAttribute('aria-checked', s.commandBar === false ? 'false' : 'true');
    if ($('swWaAuto')) $('swWaAuto').setAttribute('aria-checked', s.waAutoSend === false ? 'false' : 'true');
    if ($('waCountry')) $('waCountry').value = s.waCountry ? '+' + String(s.waCountry).replace(/^\+/, '') : '';
    $('voiceRate').value = s.rate;
    $('rateVal').textContent = Number(s.rate).toFixed(2);
    $('voicePitch').value = s.pitch;
    $('pitchVal').textContent = Number(s.pitch).toFixed(2);
    $('userName').value = s.userName || '';
    document.querySelectorAll('.swatch').forEach(function (el) {
      el.classList.toggle('active', el.dataset.accent === s.accent);
    });
    $('modeLabel').textContent = MODES[S.mode].label;
    updateBrainChip(S.lastProvider);
    updateWelcome();
  }

  function renderRouting() {
    var sel = $('routing');
    sel.innerHTML = '<option value="auto">Auto · smart fallback</option>';
    Object.keys(AI.PROVIDERS).forEach(function (id) {
      var o = document.createElement('option');
      o.value = id;
      o.textContent = AI.PROVIDERS[id].label;
      sel.appendChild(o);
    });
    sel.value = S.settings.provider;
  }

  function renderProviders() {
    var box = $('providerList');
    box.innerHTML = '';
    Object.keys(AI.PROVIDERS).forEach(function (id) {
      var p = AI.PROVIDERS[id];
      var keyless = !!p.keyless;
      var connected = keyless || !!S.settings.keys[id];
      var model = S.settings.models[id] || p.defaultModel;
      var card = document.createElement('div');
      card.className = 'provider' + (connected ? ' connected' : '');
      card.dataset.id = id;

      var head = document.createElement('button');
      head.type = 'button';
      head.className = 'provider-head';
      head.innerHTML = '<span class="p-dot"></span>' +
        '<span class="p-title"><b>' + esc(p.label) + '</b><span>' + esc(p.note) + '</span></span>' +
        '<span class="p-badge">' + (keyless ? 'built-in' : connected ? 'linked' : 'free') + '</span>' +
        '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 9l6 6 6-6"/></svg>';
      head.addEventListener('click', function () {
        card.classList.toggle('open');
      });

      var body = document.createElement('div');
      body.className = 'provider-body';

      var modelHtml =
        '<label>Model</label>' +
        '<input type="text" class="p-model" list="dl-' + id + '" value="' + esc(model) + '" autocomplete="off" spellcheck="false">' +
        '<datalist id="dl-' + id + '">' + p.models.map(function (m) { return '<option value="' + esc(m) + '">'; }).join('') + '</datalist>';

      if (keyless) {
        body.innerHTML =
          '<div class="callout">No API key needed. Free public endpoint, rate-limited to about one reply every 45 seconds (100/day). Add a key any time for instant, unlimited-feeling replies.</div>' +
          modelHtml +
          '<div class="p-actions">' +
          '<button type="button" class="btn small ghost p-test">Test</button>' +
          '<span class="p-status"></span>' +
          '</div>';
      } else {
        body.innerHTML =
          '<label>API key</label>' +
          '<input type="password" class="p-key" placeholder="Paste key" value="' + esc(S.settings.keys[id] || '') + '" autocomplete="off" spellcheck="false">' +
          modelHtml +
          '<div class="p-actions">' +
          (p.keyUrl ? '<a class="p-link" href="' + p.keyUrl + '" target="_blank" rel="noopener">Get a free key</a>' : '') +
          '<button type="button" class="btn small ghost p-test">Test</button>' +
          '<span class="p-status"></span>' +
          '</div>';
      }

      var keyInput = body.querySelector('.p-key');
      if (keyInput) keyInput.addEventListener('input', function (e) {
        S.settings.keys[id] = e.target.value.trim();
        card.classList.toggle('connected', !!S.settings.keys[id]);
        card.querySelector('.p-badge').textContent = S.settings.keys[id] ? 'linked' : 'free';
        save();
        updateBrainChip(null);
        updateWelcome();
      });
      body.querySelector('.p-model').addEventListener('input', function (e) {
        S.settings.models[id] = e.target.value.trim() || p.defaultModel;
        save();
        updateBrainChip(null);
      });
      var link = body.querySelector('.p-link');
      if (link) link.addEventListener('click', function (e) {
        e.preventDefault();
        B.openUrl(p.keyUrl);
      });
      body.querySelector('.p-test').addEventListener('click', async function () {
        var status = body.querySelector('.p-status');
        status.className = 'p-status';
        status.textContent = 'testing…';
        this.disabled = true;
        var res = await AI.test(id, S.settings);
        status.className = 'p-status ' + (res.ok ? 'ok' : 'err');
        status.textContent = res.ok ? 'online' : (res.error || 'failed');
        this.disabled = false;
        if (res.ok) { toast(providerLabel(id) + ' is online'); haptic(12); }
        else { toast(providerLabel(id) + ': ' + res.error, true); SFX.error(); }
      });

      card.appendChild(head);
      card.appendChild(body);
      box.appendChild(card);
    });
  }

  function renderVoices() {
    var sel = $('voiceSelect');
    sel.innerHTML = '<option value="">System default</option>';
    var voices = [];
    try { voices = B.voices() || []; } catch (e) { voices = []; }
    voices = voices.filter(function (v) { return /^en/i.test(v.locale || '') || !v.locale; });
    voices.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
    voices.forEach(function (v) {
      var o = document.createElement('option');
      o.value = v.name;
      o.textContent = v.name + ' · ' + v.locale + (v.network ? ' ☁' : '');
      sel.appendChild(o);
    });
    sel.value = S.settings.voice || '';
  }

  function renderVoiceStatus() {
    var el = $('voiceStatus');
    if (!el) return;
    var st = {};
    try { st = B.voiceStatus() || {}; } catch (e) { st = {}; }
    S.systemStt = !!st.systemStt;
    var sw = $('swSystemStt');
    if (sw) sw.setAttribute('aria-checked', S.systemStt ? 'true' : 'false');
    if (!B.native || st.native === false) {
      el.innerHTML = '<b>Browser preview.</b> Voice uses this browser\'s speech engine; the Android app uses your phone engine.';
      return;
    }
    if (st.recognition === false) {
      el.innerHTML = '<b>Speech recognition is unavailable.</b> Install or enable the Google app / Speech Services, then reopen Evoxa.';
      return;
    }
    var bits = [];
    bits.push(st.mic ? '<b>Microphone ready</b>' : '<b>Microphone permission needed</b>');
    bits.push(st.tts ? 'voice ready' : 'no text-to-speech voice installed');
    if (st.systemStt) bits.push('<b>Phone voice input</b>');
    if (st.micMute) bits.push('<b>Microphone muted by Android</b>');
    el.innerHTML = bits.join(' · ');
  }

  function renderMemory() {
    $('factCount').textContent = S.facts.length;
    $('noteCount').textContent = S.notes.length;
    $('taskCount').textContent = S.tasks.filter(function (t) { return !t.done; }).length + '/' + S.tasks.length;

    var fl = $('factList');
    fl.innerHTML = '';
    if (!S.facts.length) {
      fl.innerHTML = '<div class="list-empty">Nothing yet. Say “remember that…” and it lands here.</div>';
    }
    S.facts.slice().reverse().forEach(function (f, revIdx) {
      var row = document.createElement('div');
      row.className = 'list-row';
      var txt = document.createElement('span');
      txt.className = 'lr-text';
      txt.textContent = f;
      var del = document.createElement('button');
      del.className = 'icon-btn';
      del.setAttribute('aria-label', 'Delete fact');
      del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      del.addEventListener('click', function () {
        S.facts.splice(S.facts.length - 1 - revIdx, 1);
        save(); renderMemory(); updateWelcome();
      });
      row.appendChild(txt); row.appendChild(del);
      fl.appendChild(row);
    });

    function fill(listEl, items, kind) {
      listEl.innerHTML = '';
      if (!items.length) {
        listEl.innerHTML = '<div class="list-empty">No ' + kind + ' yet.</div>';
      }
      items.slice().reverse().forEach(function (item, revIdx) {
        var row = document.createElement('div');
        row.className = 'list-row' + (item.done ? ' done' : '');
        var check = document.createElement('button');
        check.className = 'check';
        check.setAttribute('aria-label', 'Toggle done');
        check.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12l4 4L19 6"/></svg>';
        if (kind === 'tasks') {
          check.addEventListener('click', function () {
            var real = S.tasks.length - 1 - revIdx;
            S.tasks[real].done = !S.tasks[real].done;
            save(); renderMemory();
          });
        }
        var txt = document.createElement('span');
        txt.className = 'lr-text';
        txt.textContent = item.text;
        var del = document.createElement('button');
        del.className = 'icon-btn';
        del.setAttribute('aria-label', 'Delete');
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        del.addEventListener('click', function () {
          var arr = kind === 'tasks' ? S.tasks : S.notes;
          arr.splice(arr.length - 1 - revIdx, 1);
          save(); renderMemory();
        });
        if (kind === 'tasks') row.appendChild(check);
        row.appendChild(txt); row.appendChild(del);
        listEl.appendChild(row);
      });
      var form = document.createElement('form');
      form.className = 'inline-add';
      form.innerHTML = '<input type="text" placeholder="Add ' + kind.slice(0, -1) + '…" autocomplete="off"><button class="btn small solid" type="submit">Add</button>';
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var input = form.querySelector('input');
        var val = input.value.trim();
        if (!val) return;
        if (kind === 'tasks') S.tasks.push({ text: val, ts: Date.now(), done: false });
        else S.notes.push({ text: val, ts: Date.now() });
        save(); renderMemory();
      });
      listEl.appendChild(form);
    }

    fill($('noteList'), S.notes, 'notes');
    fill($('taskList'), S.tasks, 'tasks');
    $('userName').value = S.settings.userName || '';
  }

  function renderDevice() {
    var d = S.device;
    $('deviceModel').textContent = d.model || 'Unknown';
    var cells = [
      ['Battery', d.battery != null ? d.battery + '%' + (d.charging ? ' ↑' : '') : '–'],
      ['Network', d.network || '–'],
      ['Storage', d.storageFree != null ? d.storageFree + ' / ' + d.storageTotal + ' GB' : '–'],
      ['RAM', d.ramFree != null ? d.ramFree + ' / ' + d.ramTotal + ' MB' : '–'],
      ['Android', d.android || '–'],
      ['Screen', d.screen || '–'],
      ['Volume', d.volume != null ? d.volume + '%' : '–'],
      ['Engine', d.tts ? 'TTS ready' : 'TTS –']
    ];
    $('deviceGrid').innerHTML = cells.map(function (c) {
      return '<div class="device-cell"><span>' + esc(c[0]) + '</span><b>' + esc(String(c[1])) + '</b></div>';
    }).join('');
    $('telBatt').textContent = d.battery != null ? d.battery + '%' : '--';
    $('telMem').textContent = d.ramFree != null ? Math.round(d.ramFree / 102.4) / 10 + 'G' : '--';
    var net = d.network || 'offline';
    var st = $('netStat');
    st.classList.toggle('off', net === 'offline');
    $('netText').textContent = net === 'wifi' ? 'WIFI' : net === 'mobile' ? 'LTE' : net === 'offline' ? 'OFF' : 'LINK';
  }

  async function refreshDevice() {
    try {
      S.device = await B.deviceInfo();
      renderDevice();
      updateWelcome();
    } catch (e) { }
  }

  // ------------------------------------------------------------------ voice

  var listenWatch = null;
  var followTimer = null;

  function clearListenWatch() {
    if (listenWatch) { clearTimeout(listenWatch); listenWatch = null; }
  }

  function armListenWatch() {
    clearListenWatch();
    listenWatch = setTimeout(function () {
      listenWatch = null;
      if (!S.listening || S.speaking) return;
      if (S.continuous) {
        // A continuous session never gives up on one stalled recognizer run.
        S.listening = false;
        B.stopListen();
        setState('listening');
        setLive('Listening…');
        scheduleContinue(420);
        return;
      }
      S.listening = false;
      $('btnMic').classList.remove('listening');
      $('btnMic').classList.remove('wake');
      setLive('');
      setState('idle');
      toast('Microphone did not respond — tap the mic and try again', true);
    }, 12000);
  }

  function clearFollowTimer() {
    if (followTimer) { clearTimeout(followTimer); followTimer = null; }
  }

  function canListenNow() {
    return !S.busy && !S.speaking && !S.listening &&
      $('sheet').hidden && $('camera').hidden &&
      (!document.hidden || S.continuous);
  }

  function beginListening(followUp) {
    if (S.listening) return;
    clearFollowTimer();
    if (S.speaking) {
      B.stopSpeak();
      S.speaking = false;
      $('btnMic').classList.remove('speaking');
    }
    if (S.wakeOn) {
      B.pauseWake();
      S.wakeOn = false;
      $('btnMic').classList.remove('wake');
    }
    S.listening = true;
    $('btnMic').classList.add('listening');
    $('btnMic').classList.remove('wake');
    setState('listening');
    setLive(followUp ? 'Go ahead…' : 'Listening…');
    armListenWatch();
    B.listen();
    if (!followUp) SFX.blip(760, 0.08, 'sine', 0.02);
  }

  function scheduleContinue(delay) {
    clearFollowTimer();
    followTimer = setTimeout(function () {
      followTimer = null;
      if (!S.continuous || !canListenNow()) return;
      beginListening(true);
    }, delay);
  }

  function startVoiceFollowUp() {
    clearFollowTimer();
    var continuous = !!S.continuous;
    if (S.systemStt && !continuous) return false;
    if (!continuous && !(S.settings.voiceLoop && S.voiceTurn)) return false;
    if (!canListenNow()) return false;
    if (!continuous) {
      if (S.followUps >= 6) { S.followUps = 0; return false; }
      S.followUps++;
    }
    followTimer = setTimeout(function () {
      followTimer = null;
      if (!S.continuous && !S.settings.voiceLoop) return;
      if (!canListenNow()) return;
      beginListening(true);
    }, 380);
    return true;
  }

  function sttErrorMessage(code) {
    if (code === 1) return 'Speech service needs a network connection';
    if (code === 2) return 'Speech service timed out — try again';
    if (code === 3) return 'Microphone audio problem — check another app is not using it';
    if (code === 4) return 'Speech service had a server error';
    if (code === 5) return 'Speech service was busy — tap the mic again';
    if (code === 6) return 'I did not hear anything — tap the mic and speak';
    if (code === 7) return 'The speech service is not hearing your mic — check the Google app\'s microphone permission';
    if (code === 8) return 'Speech recognizer is busy — give it a second';
    if (code === 9) return 'Microphone permission is needed';
    if (code === 13) return 'Speech service is not available on this phone';
    return 'Voice input failed — tap the mic to retry';
  }

  function handleStt(d) {
    if (!d) return;
    if (d.state === 'listening') {
      if (d.wake) {
        // Background wake-word mode: stay calm, no "triggered mic" feel.
        S.listening = false;
        S.wakeOn = true;
        clearListenWatch();
        $('btnMic').classList.remove('listening');
        $('btnMic').classList.add('wake');
        setState('wake', 'WAKE WORD');
        setLive('Say “Evoxa…”');
      } else {
        S.listening = true;
        $('btnMic').classList.add('listening');
        $('btnMic').classList.remove('wake');
        setState('listening');
        setLive('Listening…');
        armListenWatch();
      }
    } else if (d.state === 'ready') {
      if (!d.wake) { setState('listening'); setLive('Listening…'); armListenWatch(); }
    } else if (d.state === 'speech') {
      S.contFails = 0;
      if (d.wake) {
        setState('wake', 'WAKE WORD');
      } else {
        setState('listening', 'HEARING');
        setLive('Hearing you…');
        armListenWatch();
        SFX.blip(620, 0.05, 'sine', 0.008);
      }
    } else if (d.state === 'processing') {
      if (!d.wake) { setState('thinking', 'PROCESSING'); setLive(''); }
    } else if (d.state === 'system') {
      // Native fell back to the phone's own voice screen.
      S.contFails = 0;
      S.systemStt = true;
      if ($('swSystemStt')) $('swSystemStt').setAttribute('aria-checked', 'true');
      S.listening = true;
      clearListenWatch();
      $('btnMic').classList.add('listening');
      $('btnMic').classList.remove('wake');
      setState('listening');
      setLive('Phone voice input…');
    } else if (d.state === 'switching') {
      clearListenWatch();
      setState('listening');
      setLive('Opening phone voice input…');
      toast('The mic engine is not responding — opening phone voice input');
    } else if (d.state === 'retry') {
      S.listening = true;
      $('btnMic').classList.add('listening');
      setState('listening');
      setLive('Listening again…');
      armListenWatch();
    } else if (d.state === 'muted') {
      S.listening = false;
      clearListenWatch();
      $('btnMic').classList.remove('listening');
      $('btnMic').classList.remove('wake');
      setLive('');
      setState('error');
      SFX.error();
      openModal('Microphone is off',
        'Android is blocking the microphone. Turn Mic access back on (swipe down from the top and tap the mic icon), then tap the mic in Evoxa.',
        'OK', null);
    } else if (d.state === 'bargein') {
      // The native barge-in detector heard the user over the answer — or over
      // the thinking spinner. Cancel any in-flight reply before listening.
      if (S.busy) {
        S.stopRequested = true;
        $('typing').hidden = true;
        if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
      }
      S.speaking = false;
      S.continuous = true;
      S.contFails = 0;
      S.voiceTurn = true;
      // Native triggerBargeIn() is starting the recognizer for this turn.
      S.listening = true;
      $('btnMic').classList.remove('speaking');
      $('btnMic').classList.add('listening');
      $('btnMic').classList.remove('wake');
      setState('listening');
      setLive('Listening…');
      armListenWatch();
    } else if (d.state === 'done') {
      if (!d.wake) { S.listening = false; clearListenWatch(); }
    } else if (d.state === 'empty') {
      S.listening = false;
      clearListenWatch();
      $('btnMic').classList.remove('listening');
      if (S.continuous) {
        setState('listening');
        setLive('Listening…');
        scheduleContinue(420);
        return;
      }
      setLive('');
      setState('idle');
      toast('I did not hear anything — tap the mic and speak', true);
      resumeWake();
    } else if (d.state === 'permission') {
      S.listening = false;
      clearListenWatch();
      $('btnMic').classList.remove('listening');
      setLive('');
      setState('idle');
      toast('Allow microphone access to talk to Evoxa', true);
    } else if (d.state === 'idle') {
      if (d.stop || (S.systemStt && S.continuous)) {
        var stopBusy = S.busy;
        S.continuous = false;
        S.voiceTurn = false;
        S.stopRequested = stopBusy;
        clearFollowTimer();
        if (B.setContinuous) B.setContinuous(false);
        if (stopBusy) {
          $('typing').hidden = true;
          if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
        }
      }
      S.listening = false;
      clearListenWatch();
      $('btnMic').classList.remove('listening');
      if (!S.speaking && !S.busy) {
        if (S.settings.wake) { S.wakeOn = true; setState('wake', 'WAKE WORD'); setLive('Say “Evoxa…”'); }
        else { setState('idle', 'STANDBY'); setLive(''); $('btnMic').classList.remove('wake'); }
      }
    } else if (d.state === 'error') {
      clearListenWatch();
      if (d.wake || (S.settings.wake && !S.listening)) {
        // Silent restart handled natively; keep wake UI stable.
        S.wakeOn = true;
        $('btnMic').classList.remove('listening');
        $('btnMic').classList.add('wake');
        setState('wake', 'WAKE WORD');
        setLive('Say “Evoxa…”');
        return;
      }
      var code = typeof d.code === 'number' ? d.code : parseInt(d.code, 10);
      if (S.continuous && code !== 9 && code !== 13) {
        S.contFails++;
        if (S.contFails <= 3) {
          S.listening = false;
          setState('listening');
          setLive('Listening again…');
          scheduleContinue(code === 6 || code === 7 ? 500 : 1200);
          return;
        }
        S.contFails = 0;
        S.continuous = false;
        if (B.setContinuous) B.setContinuous(false);
      }
      S.listening = false;
      $('btnMic').classList.remove('listening');
      setLive('');
      setState('idle');
      toast(sttErrorMessage(code), true);
      SFX.error();
      resumeWake();
    } else if (d.state === 'denied') {
      S.continuous = false;
      if (B.setContinuous) B.setContinuous(false);
      S.wakeOn = false; S.settings.wake = false; save(); syncSettingsUI();
      $('btnMic').classList.remove('wake');
      $('btnMic').classList.remove('listening');
      clearListenWatch();
      setState('error');
      openModal('Microphone needed',
        'Allow Microphone for Evoxa in Android settings, then come back and tap the mic. Voice input and wake word cannot work without it.',
        'Open settings', function () { B.settings('apps'); });
    } else if (d.state === 'unavailable') {
      S.continuous = false;
      if (B.setContinuous) B.setContinuous(false);
      S.listening = false;
      clearListenWatch();
      $('btnMic').classList.remove('listening');
      $('btnMic').classList.remove('wake');
      setLive('');
      setState('error');
      toast('Speech recognition is unavailable — install the Google app or Speech Services', true);
    }
  }

  function handleSpeech(d) {
    if (!d) return;
    if (d.final) {
      S.contFails = 0;
      S.listening = false;
      clearListenWatch();
      $('btnMic').classList.remove('listening');
      setLive('');
      setState('thinking');
      var text = String(d.text || '').trim();
      if (text) { send(text, { voice: true }); }
      else { toast('I did not catch that — tap the mic to try again', true); setState('idle'); resumeWake(); }
    } else {
      setLive('“' + d.text + '”');
      armListenWatch();
    }
  }

  function handleTts(d) {
    if (!d) return;
    if (d.state === 'start' || d.state === 'queued') {
      S.speaking = true;
      // Native cancels the recognizer before speaking, so the mic is no longer
      // capturing. Tap-to-interrupt will open a fresh session.
      S.listening = false;
      clearListenWatch();
      setState('speaking');
      $('btnMic').classList.remove('listening');
      $('btnMic').classList.add('speaking');
      if (S.wakeOn) { B.pauseWake(); S.wakeOn = false; $('btnMic').classList.remove('wake'); }
    } else if (d.state === 'done' || d.state === 'stopped' || d.state === 'error') {
      S.speaking = false;
      if (viz && viz.stopSpeak) viz.stopSpeak();
      if (d.state !== 'stopped') {
        setTimeout(function () {
          if (!S.speaking && !S.busy && !S.listening) applyEmotion('neutral');
        }, 1400);
      }
      $('btnMic').classList.remove('speaking');
      // If the user interrupted to talk, keep the listening UI instead of
      // snapping back to standby or re-arming the wake word.
      if (S.listening) return;
      if (d.state === 'done' && !d.barge && startVoiceFollowUp()) return;
      setState(hasAnyKey() ? 'idle' : 'offline');
      resumeWake();
    } else if (d.state === 'unavailable') {
      S.speaking = false;
      if (viz && viz.stopSpeak) viz.stopSpeak();
      $('btnMic').classList.remove('speaking');
      toast('No text-to-speech voice installed — add one in Android settings', true);
      if (!S.listening) setState('idle');
    }
  }

  function handleWake(d) {
    S.wakeOn = false;
    $('btnMic').classList.remove('wake');
    SFX.wake();
    haptic(22);
    if (viz && viz.gesture) viz.gesture('listen');
    var cmd = d && d.command ? String(d.command).trim() : '';
    if (cmd) {
      setLive('');
      toast('“' + cmd + '”');
      S.followUps = 0;
      send(cmd, { voice: true, fromWake: true });
    } else {
      toast('Yes?');
      setState('listening');
      beginListening(false);
    }
  }

  function stopVoiceSession(silent) {
    var wasBusy = S.busy;
    S.continuous = false;
    S.contFails = 0;
    S.followUps = 0;
    S.voiceTurn = false;
    S.stopRequested = wasBusy;
    clearFollowTimer();
    clearListenWatch();
    if (B.setContinuous) B.setContinuous(false);
    if (wasBusy) {
      // Abort the network/tool turn right now. Without this the request kept
      // running after STOP and the late answer appeared anyway.
      $('typing').hidden = true;
      if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
    }
    if (S.listening) B.stopListen();
    if (S.speaking) {
      B.stopSpeak();
      S.speaking = false;
      $('btnMic').classList.remove('speaking');
    }
    S.listening = false;
    $('btnMic').classList.remove('listening');
    $('btnMic').classList.remove('wake');
    setLive('');
    setState(hasAnyKey() ? 'idle' : 'offline');
    if (S.settings.wake) resumeWake();
    if (!silent) toast(wasBusy ? 'Stopped — reply cancelled' : 'Stopped');
  }

  function micTap() {
    haptic(10);
    // While Evoxa is answering, a tap interrupts it and reopens the mic.
    if (S.speaking) {
      if (B.stopSpeak) B.stopSpeak();
      S.speaking = false;
      $('btnMic').classList.remove('speaking');
      S.continuous = true;
      S.contFails = 0;
      S.voiceTurn = true;
      S.stopRequested = false;
      if (B.setContinuous) B.setContinuous(true);
      setState('listening');
      setLive('Listening…');
      beginListening(true);
      return;
    }
    if (S.continuous || S.listening) { stopVoiceSession(); return; }
    if (S.busy) { toast('Still working — one second'); return; }
    S.stopRequested = false;
    S.continuous = true;
    S.contFails = 0;
    S.followUps = 0;
    S.voiceTurn = true;
    if (B.setContinuous) B.setContinuous(true);
    beginListening(false);
  }

  function toggleWake() {
    S.settings.wake = !S.settings.wake;
    save();
    syncSettingsUI();
    if (S.settings.wake) {
      S.wakeOn = true;
      B.wake(true);
      toast('Wake word armed — say “Evoxa”');
      haptic(16);
    } else {
      S.wakeOn = false;
      B.wake(false);
      toast('Wake word off');
    }
  }

  // ----------------------------------------------------------------- camera

  async function openCamera() {
    closeSheet();
    var cam = $('camera');
    cam.hidden = false;
    $('camHint').textContent = 'Frame it. I\'ll take a look.';
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('unsupported');
      var stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: S.camera.facing, width: { ideal: 1280 }, height: { ideal: 1280 } }
      });
      S.camera.stream = stream;
      var v = $('camVideo');
      v.srcObject = stream;
      try { await v.play(); } catch (e) { }
      haptic(8);
    } catch (e) {
      cam.hidden = true;
      toast('Camera is not available — check permissions', true);
    }
  }

  function closeCamera() {
    if (S.camera.stream) {
      S.camera.stream.getTracks().forEach(function (t) { t.stop(); });
      S.camera.stream = null;
    }
    $('camVideo').srcObject = null;
    $('camera').hidden = true;
    S.camera.torch = false;
  }

  function captureFrame() {
    var v = $('camVideo');
    if (!v || !v.videoWidth) { toast('Camera is warming up…'); return; }
    var max = 1080;
    var w = v.videoWidth, h = v.videoHeight;
    var scale = Math.min(1, max / Math.max(w, h));
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    var data = canvas.toDataURL('image/jpeg', 0.82);
    S.pendingImage = data;
    $('attachImg').src = data;
    $('attachName').textContent = 'camera · ' + nowTime();
    $('attachment').hidden = false;
    closeCamera();
    showInput(true);
    $('input').placeholder = 'Ask about this image…';
    setTimeout(function () { $('input').focus(); }, 120);
    toast('Visual input attached');
    haptic(14);
    SFX.receive();
  }

  async function toggleTorch() {
    var track = S.camera.stream && S.camera.stream.getVideoTracks()[0];
    S.camera.torch = !S.camera.torch;
    if (track && track.getCapabilities) {
      var caps = track.getCapabilities();
      if (caps.torch) {
        try {
          await track.applyConstraints({ advanced: [{ torch: S.camera.torch }] });
          toast('Torch ' + (S.camera.torch ? 'on' : 'off'));
          return;
        } catch (e) { }
      }
    }
    var r = B.torch(S.camera.torch);
    if (!r.ok) { S.camera.torch = false; toast('Torch unavailable'); }
  }

  async function flipCamera() {
    S.camera.facing = S.camera.facing === 'environment' ? 'user' : 'environment';
    if (S.camera.stream) {
      S.camera.stream.getTracks().forEach(function (t) { t.stop(); });
      S.camera.stream = null;
    }
    try {
      var stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: S.camera.facing }
      });
      S.camera.stream = stream;
      $('camVideo').srcObject = stream;
    } catch (e) { toast('Could not switch camera', true); }
  }

  function clearAttachment() {
    S.pendingImage = null;
    $('attachment').hidden = true;
    $('attachImg').removeAttribute('src');
    $('input').placeholder = 'Message Evoxa…';
  }

  // ------------------------------------------------------------------ input

  function autosize(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 108) + 'px';
  }

  function showInput(force) {
    var bar = $('inputBar');
    var show = force === undefined ? bar.hidden : !!force;
    bar.hidden = !show;
    if (show) {
      setTimeout(function () { $('input').focus(); }, 60);
    }
  }

  function closeSheet() {
    var sheet = $('sheet');
    if (sheet.hidden) return;
    sheet.classList.remove('open');
    $('backdrop').classList.remove('show');
    setTimeout(function () {
      sheet.hidden = true;
      $('backdrop').hidden = true;
    }, 320);
    if (S.settings.wake) resumeWake();
  }

  function openSheet(tab) {
    if (S.wakeOn) { B.pauseWake(); S.wakeOn = false; }
    var sheet = $('sheet');
    $('backdrop').hidden = false;
    sheet.hidden = false;
    requestAnimationFrame(function () {
      $('backdrop').classList.add('show');
      sheet.classList.add('open');
    });
    if (tab) selectTab(tab);
    renderProviders();
    renderVoices();
    renderVoiceStatus();
    renderMemory();
    renderDevice();
    renderWaSettings();
  }

  function selectTab(tab) {
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.panel').forEach(function (p) {
      p.classList.toggle('active', p.dataset.panel === tab);
    });
    $('sheetBody').scrollTop = 0;
  }

  // -------------------------------------------------------------- onboarding

  var onbProvider = 'evoxa';

  function buildOnboard() {
    var box = $('onbProviders');
    box.innerHTML = '';
    Object.keys(AI.PROVIDERS).forEach(function (id) {
      var p = AI.PROVIDERS[id];
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'onb-provider' + (id === onbProvider ? ' selected' : '');
      b.dataset.id = id;
      b.innerHTML = '<b>' + esc(p.short) + '</b><span>' + esc(p.note.replace('Free tier · ', '')) + '</span>';
      b.addEventListener('click', function () {
        onbProvider = id;
        box.querySelectorAll('.onb-provider').forEach(function (x) { x.classList.toggle('selected', x === b); });
        var field = $('onbKeyField');
        if (p.keyless) {
          field.hidden = true;
          $('onbKey').value = '';
          $('onbNote').textContent = 'No key needed. Built-in brain works immediately; add a key later for faster replies.';
          $('onbStart').textContent = 'Start with built-in brain';
        } else {
          field.hidden = false;
          $('onbKeyLink').href = p.keyUrl;
          $('onbKey').placeholder = p.short + ' API key (stored on this phone)';
          $('onbKey').value = S.settings.keys[id] || '';
          $('onbNote').textContent = p.note + ' · Key stays on this device.';
          $('onbStart').textContent = 'Enter Evoxa';
        }
      });
      box.appendChild(b);
    });
    var first = AI.PROVIDERS[onbProvider];
    if (first.keyless) {
      $('onbKeyField').hidden = true;
      $('onbNote').textContent = 'No key needed. Built-in brain works immediately; add a key later for faster replies.';
      $('onbStart').textContent = 'Start with built-in brain';
    } else {
      $('onbKeyField').hidden = false;
      $('onbKeyLink').href = first.keyUrl;
      $('onbKeyLink').onclick = function (e) { e.preventDefault(); B.openUrl(first.keyUrl); };
      $('onbKey').placeholder = first.short + ' API key (stored on this phone)';
      $('onbKey').value = S.settings.keys[onbProvider] || '';
      $('onbStart').textContent = 'Enter Evoxa';
    }
  }

  function openOnboard() {
    closeSheet();
    $('onboard').hidden = false;
    $('onbName').value = S.settings.userName || '';
    buildOnboard();
    setTimeout(function () { $('onbName').focus(); }, 200);
  }

  function finishOnboard(skipped) {
    var name = $('onbName').value.trim();
    S.settings.userName = name;
    if (!skipped) {
      var chosen = AI.PROVIDERS[onbProvider];
      var key = (chosen && chosen.keyless) ? '' : $('onbKey').value.trim();
      if (key) S.settings.keys[onbProvider] = key;
      S.settings.provider = (chosen && !chosen.keyless && !key) ? 'auto' : onbProvider;
    }
    S.onboarded = true;
    save();
    $('onboard').hidden = true;
    syncSettingsUI();
    updateWelcome();
    renderProviders();
    updateBrainChip(null);
    if (S.settings.speak) {
      var line = 'Systems online' + (name ? ', ' + name : '') + '. I am Evoxa. Ask me anything, or say open YouTube.';
      setTimeout(function () { B.speak(line); }, 350);
    }
    SFX.wake();
    haptic(18);
    if (!hasAnyKey()) {
      setTimeout(function () { toast('Running offline — add a free key any time in Brain settings'); }, 1500);
    }
  }

  // ------------------------------------------------------------------ boot

  function boot() {
    var lines = [
      '<b>evoxa-core</b> initializing reactor…',
      '<b>speech</b> on-device TTS + recognition',
      '<b>router</b> free-tier brain mesh ready',
      '<b>memory</b> loading engrams…',
      '<b>ui</b> neural link established'
    ];
    var log = $('bootLog');
    var bar = $('bootBar');
    var i = 0;
    var finished = false;

    function finish() {
      if (finished) return;
      finished = true;
      bar.style.width = '100%';
      setTimeout(function () {
        $('boot').classList.add('gone');
        S.booted = true;
        if (!S.onboarded) setTimeout(openOnboard, 450);
        else if (S.settings.wake) setTimeout(function () { B.wake(true); S.wakeOn = true; setState('wake', 'WAKE WORD'); }, 600);
        else setState(hasAnyKey() ? 'idle' : 'offline');
      }, 380);
    }

    var timer = setInterval(function () {
      if (i >= lines.length) { clearInterval(timer); finish(); return; }
      var div = document.createElement('div');
      div.innerHTML = lines[i];
      log.appendChild(div);
      bar.style.width = Math.round(((i + 1) / lines.length) * 100) + '%';
      i++;
    }, 210);

    $('boot').addEventListener('click', function () {
      clearInterval(timer);
      finish();
    });
  }

  // ------------------------------------------------------------------- init

  function bind() {
    $('btnSettings').addEventListener('click', function () { openSheet('brain'); haptic(8); });
    $('sheetClose').addEventListener('click', closeSheet);
    $('backdrop').addEventListener('click', closeSheet);
    $('tabs').addEventListener('click', function (e) {
      var b = e.target.closest('.tab-btn');
      if (b) selectTab(b.dataset.tab);
    });

    $('btnMic').addEventListener('click', micTap);
    var longPress = null;
    var longFired = false;
    $('btnMic').addEventListener('pointerdown', function () {
      longFired = false;
      longPress = setTimeout(function () {
        longFired = true;
        toggleWake();
      }, 560);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
      $('btnMic').addEventListener(ev, function () { clearTimeout(longPress); });
    });
    $('btnMic').addEventListener('click', function (e) {
      if (longFired) { e.stopImmediatePropagation(); longFired = false; }
    }, true);

    $('btnKeyboard').addEventListener('click', function () {
      showInput($('inputBar').hidden);
      haptic(8);
    });
    $('btnCamera').addEventListener('click', openCamera);
    $('btnMemory').addEventListener('click', function () { openSheet('memory'); haptic(8); });
    $('btnMode').addEventListener('click', function () {
      S.mode = (S.mode + 1) % MODES.length;
      $('modeLabel').textContent = MODES[S.mode].label;
      toast(MODES[S.mode].label + ' · ' + MODES[S.mode].hint);
      haptic(10);
    });

    $('btnSend').addEventListener('click', function () { send($('input').value); });
    $('input').addEventListener('input', function (e) { autosize(e.target); });
    $('input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
        e.preventDefault();
        send($('input').value);
      }
    });

    $('messages').addEventListener('scroll', function () {
      var el = $('messages');
      S.atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
    });

    document.addEventListener('click', function (e) {
      var copy = e.target.closest('.code-copy');
      if (copy) {
        var block = copy.closest('.codeblock');
        var code = block && block.querySelector('code');
        if (code) { B.copy(code.textContent); toast('Code copied'); }
      }
    });

    $('quickRow').addEventListener('click', function (e) {
      var b = e.target.closest('.chip');
      if (!b) return;
      if (b.dataset.action === 'camera') { openCamera(); return; }
      var p = b.dataset.prompt;
      if (p) send(p);
    });
    $('suggest').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.action === 'camera') { openCamera(); return; }
      if (b.dataset.tab) { openSheet(b.dataset.tab); return; }
      if (b.dataset.prompt) send(b.dataset.prompt);
    });
    $('setupNudge').addEventListener('click', function () { openSheet('brain'); });

    $('attachRemove').addEventListener('click', clearAttachment);
    $('camClose').addEventListener('click', closeCamera);
    $('camShoot').addEventListener('click', captureFrame);
    $('camFlip').addEventListener('click', flipCamera);
    $('camTorch').addEventListener('click', toggleTorch);

    $('btnTestVoice').addEventListener('click', function () {
      B.speak('Systems online. I am Evoxa, your personal intelligence.');
      haptic(10);
    });
    $('btnVoiceLog').addEventListener('click', function () {
      var log = B.voiceLog();
      B.copy(log || 'No voice events recorded yet');
      toast(log ? 'Voice log copied' : 'No voice events yet');
      haptic(8);
    });
    $('btnTestMic').addEventListener('click', function () {
      closeSheet();
      setTimeout(function () {
        S.followUps = 0;
        S.voiceTurn = true;
        beginListening(false);
        toast('Say something — I will show your words');
      }, 260);
    });

    $('routing').addEventListener('change', function (e) {
      S.settings.provider = e.target.value;
      save(); updateBrainChip(null);
    });
    $('temperature').addEventListener('input', function (e) {
      S.settings.temperature = parseFloat(e.target.value);
      $('tempVal').textContent = Number(e.target.value).toFixed(2);
      save();
    });
    $('maxTokens').addEventListener('input', function (e) {
      S.settings.maxTokens = parseInt(e.target.value, 10);
      $('tokensVal').textContent = e.target.value;
      save();
    });

    $('swSpeak').addEventListener('click', function () {
      S.settings.speak = !S.settings.speak;
      this.setAttribute('aria-checked', S.settings.speak ? 'true' : 'false');
      save();
      if (!S.settings.speak) B.stopSpeak();
      haptic(8);
    });
    $('swWake').addEventListener('click', toggleWake);
    $('swSystemStt').addEventListener('click', function () {
      S.systemStt = !S.systemStt;
      this.setAttribute('aria-checked', S.systemStt ? 'true' : 'false');
      B.setSystemStt(S.systemStt);
      toast(S.systemStt ? 'Phone voice input on' : 'Phone voice input off');
      haptic(8);
    });
    $('swVoiceLoop').addEventListener('click', function () {
      S.settings.voiceLoop = !S.settings.voiceLoop;
      this.setAttribute('aria-checked', S.settings.voiceLoop ? 'true' : 'false');
      save();
      if (S.settings.voiceLoop) toast('Hands-free follow-up on');
      else { clearFollowTimer(); toast('Hands-free follow-up off'); }
      haptic(8);
    });
    $('swBargeIn').addEventListener('click', function () {
      S.settings.bargeIn = !(S.settings.bargeIn !== false);
      this.setAttribute('aria-checked', S.settings.bargeIn ? 'true' : 'false');
      if (B.setBargeIn) B.setBargeIn(S.settings.bargeIn);
      save();
      toast(S.settings.bargeIn ? 'Speaking will interrupt Evoxa' : 'Interrupt-by-voice off');
      haptic(8);
    });
    $('btnStop').addEventListener('click', function () {
      haptic(14);
      stopVoiceSession();
    });
    $('swHaptics').addEventListener('click', function () {
      S.settings.haptics = !S.settings.haptics;
      this.setAttribute('aria-checked', S.settings.haptics ? 'true' : 'false');
      save(); if (S.settings.haptics) haptic(12);
    });
    $('swSound').addEventListener('click', function () {
      S.settings.sound = !S.settings.sound;
      this.setAttribute('aria-checked', S.settings.sound ? 'true' : 'false');
      save(); if (S.settings.sound) SFX.receive();
    });
    if ($('swAvatar')) $('swAvatar').addEventListener('click', function () {
      S.settings.avatar3d = S.settings.avatar3d === false;
      this.setAttribute('aria-checked', S.settings.avatar3d ? 'true' : 'false');
      save();
      toast(S.settings.avatar3d ? '3D companion on — restart Evoxa to load her' : 'Classic core on — restart Evoxa to apply');
      haptic(8);
    });
    if ($('swCmdBar')) $('swCmdBar').addEventListener('click', function () {
      S.settings.commandBar = !(S.settings.commandBar !== false);
      this.setAttribute('aria-checked', S.settings.commandBar ? 'true' : 'false');
      save();
      if (B.commandBar) B.commandBar(S.settings.commandBar);
      toast(S.settings.commandBar
        ? 'Keep the “Type a command” notification so you can message Evoxa from anywhere'
        : 'Command notification hidden');
      haptic(8);
    });

    $('voiceSelect').addEventListener('change', function (e) {
      S.settings.voice = e.target.value;
      B.configureTts({ voice: S.settings.voice, rate: S.settings.rate, pitch: S.settings.pitch });
      save();
    });
    $('voiceRate').addEventListener('input', function (e) {
      S.settings.rate = parseFloat(e.target.value);
      $('rateVal').textContent = Number(e.target.value).toFixed(2);
      B.configureTts({ voice: S.settings.voice, rate: S.settings.rate, pitch: S.settings.pitch });
      save();
    });
    $('voicePitch').addEventListener('input', function (e) {
      S.settings.pitch = parseFloat(e.target.value);
      $('pitchVal').textContent = Number(e.target.value).toFixed(2);
      B.configureTts({ voice: S.settings.voice, rate: S.settings.rate, pitch: S.settings.pitch });
      save();
    });

    $('userName').addEventListener('input', function (e) {
      S.settings.userName = e.target.value.trim();
      save(); updateWelcome();
    });
    $('factForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var v = $('factInput').value.trim();
      if (!v) return;
      addFact(v);
      $('factInput').value = '';
      haptic(8);
    });

    $('accentRow').addEventListener('click', function (e) {
      var b = e.target.closest('.swatch');
      if (!b) return;
      setAccent(b.dataset.accent);
      haptic(8);
    });

    $('btnExport').addEventListener('click', function () {
      var data = {
        version: 1,
        exported: new Date().toISOString(),
        settings: { userName: S.settings.userName, temperature: S.settings.temperature, maxTokens: S.settings.maxTokens },
        facts: S.facts, notes: S.notes, tasks: S.tasks, messages: S.messages.slice(-20)
      };
      B.copy(JSON.stringify(data));
      toast('Backup copied to clipboard');
      haptic(10);
    });
    $('btnImport').addEventListener('click', function () {
      var res = B.paste();
      if (!res || !res.ok || !res.text) { toast('Clipboard is empty', true); return; }
      try {
        var d = JSON.parse(res.text);
        if (Array.isArray(d.facts)) S.facts = S.facts.concat(d.facts).slice(0, 120);
        if (Array.isArray(d.notes)) S.notes = S.notes.concat(d.notes);
        if (Array.isArray(d.tasks)) S.tasks = S.tasks.concat(d.tasks);
        if (d.settings && d.settings.userName) S.settings.userName = d.settings.userName;
        save(); renderMemory(); updateWelcome(); syncSettingsUI();
        toast('Backup restored');
      } catch (e) { toast('That is not a valid backup', true); }
    });
    $('btnClearHistory').addEventListener('click', function () {
      openModal('Clear conversation?', 'This removes the visible chat history on this device. Memory, notes and tasks stay.', 'Clear', function () {
        S.messages = [];
        $('messages').innerHTML = '';
        showWelcomeIfEmpty();
        save();
        toast('Conversation cleared');
      });
    });
    $('btnPermissions').addEventListener('click', function () { B.settings('apps'); });
    $('btnA11y').addEventListener('click', function () {
      B.settings('accessibility');
      toast('Enable Evoxa in Accessibility to skip YouTube ads and auto-send WhatsApp');
      haptic(10);
    });
    if ($('swWaAuto')) $('swWaAuto').addEventListener('click', function () {
      S.settings.waAutoSend = !(S.settings.waAutoSend !== false);
      this.setAttribute('aria-checked', S.settings.waAutoSend ? 'true' : 'false');
      save();
      toast(S.settings.waAutoSend ? 'WhatsApp messages will send automatically when accessibility is on' : 'Evoxa will open the chat so you can press Send');
      haptic(8);
    });
    if ($('waCountry')) $('waCountry').addEventListener('change', function () {
      var digits = String(this.value || '').replace(/[^\d]/g, '');
      S.settings.waCountry = digits;
      this.value = digits ? '+' + digits : '';
      B.whatsappSetCountry(digits);
      save();
      toast(digits ? 'Default country code +' + digits : 'Country code cleared');
    });
    if ($('btnWaContacts')) $('btnWaContacts').addEventListener('click', function () {
      B.requestContacts();
      toast('Allow Contacts so Evoxa can find names');
    });
    if ($('btnWaA11y')) $('btnWaA11y').addEventListener('click', function () {
      B.settings('accessibility');
      toast('Enable Evoxa in Accessibility to auto-tap Send in WhatsApp');
    });
    if ($('btnWaAlarms')) $('btnWaAlarms').addEventListener('click', function () {
      B.whatsappOpenAlarmSettings();
      toast('Allow Alarms & reminders for exact scheduled sends');
    });
    if ($('btnWaNotify')) $('btnWaNotify').addEventListener('click', function () {
      B.whatsappOpenNotificationSettings();
      toast('Allow notifications so scheduled messages can reach you');
    });
    if ($('btnWaFullScreen')) $('btnWaFullScreen').addEventListener('click', function () {
      B.whatsappOpenFullScreenSettings();
      toast('Allow full-screen alerts to show a scheduled message on the lock screen');
    });
    if ($('btnWaBattery')) $('btnWaBattery').addEventListener('click', function () {
      B.whatsappOpenBatterySettings();
      toast('Allow Evoxa to run without battery restrictions so alarms are not cancelled');
    });
    if ($('btnWaOverlay')) $('btnWaOverlay').addEventListener('click', function () {
      if (B.whatsappOpenOverlaySettings) B.whatsappOpenOverlaySettings();
      toast('Allow “Display over other apps” so scheduled messages can open WhatsApp in the background');
    });
    if ($('btnWaDiag')) $('btnWaDiag').addEventListener('click', function () {
      renderWaDiag();
      toast('Delivery state refreshed');
    });
    if ($('btnWaDiagClear')) $('btnWaDiagClear').addEventListener('click', function () {
      if (B.whatsappClearDiagnostics) B.whatsappClearDiagnostics();
      renderWaDiag();
      toast('Delivery log cleared');
    });
    if ($('btnWaCancelAll')) $('btnWaCancelAll').addEventListener('click', function () {
      var r = B.whatsappCancelAll ? B.whatsappCancelAll() : null;
      toast(r && r.cancelled ? 'Cancelled ' + r.cancelled + ' scheduled message' + (r.cancelled === 1 ? '' : 's') : 'Nothing was scheduled');
      renderWaSettings();
    });
    $('btnOnboard').addEventListener('click', openOnboard);

    $('onbStart').addEventListener('click', function () { finishOnboard(false); });
    $('onbSkip').addEventListener('click', function () { finishOnboard(true); });

    window.addEventListener('online', refreshDevice);
    window.addEventListener('offline', refreshDevice);
    document.addEventListener('visibilitychange', function () {
      // Background wake stays armed on purpose; the foreground service keeps it alive.
      if (!document.hidden && S.settings.wake && !S.busy && !S.speaking) {
        B.wake(true); S.wakeOn = true;
      }
    });
  }

  var modalAction = null;
  function openModal(title, body, actionLabel, action) {
    modalAction = action;
    $('modalCard').innerHTML = '<h3>' + esc(title) + '</h3><p>' + esc(body) + '</p>' +
      '<div class="modal-actions"><button class="btn ghost" id="modalCancel">Cancel</button>' +
      '<button class="btn solid" id="modalOk">' + esc(actionLabel || 'Confirm') + '</button></div>';
    $('modal').hidden = false;
    $('modalCancel').addEventListener('click', closeModal);
    $('modalOk').addEventListener('click', function () {
      if (modalAction) modalAction();
      closeModal();
    });
  }
  function closeModal() { $('modal').hidden = true; modalAction = null; }

  function setAccent(name) {
    S.settings.accent = name;
    var map = {
      cyan: ['#22d3ee', '34, 211, 238', '#67e8f9'],
      violet: ['#a78bfa', '167, 139, 250', '#c4b5fd'],
      emerald: ['#34d399', '52, 211, 153', '#6ee7b7'],
      amber: ['#fbbf24', '251, 191, 36', '#fde68a'],
      rose: ['#fb7185', '251, 113, 133', '#fda4af']
    };
    var c = map[name] || map.cyan;
    document.documentElement.style.setProperty('--accent', c[0]);
    document.documentElement.style.setProperty('--accent-rgb', c[1]);
    document.documentElement.style.setProperty('--accent-soft', c[2]);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#04060c');
    document.querySelectorAll('.swatch').forEach(function (el) {
      el.classList.toggle('active', el.dataset.accent === name);
    });
    if (orb) orb.setAccent(name);
    if (avatar3d) avatar3d.setAccent(name);
    save();
  }

  function setClock() {
    var d = new Date();
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    $('clock').textContent = hh + ':' + mm;
  }

  function buildSuggestions() {
    var hour = new Date().getHours();
    var items = hour < 12 ? [
      { icon: 'sun', title: 'Brief me', sub: 'Today at a glance', prompt: 'Give me a concise morning briefing: date and time, battery, storage, connection, and one useful suggestion for today.' },
      { icon: 'phone', title: 'Run my phone', sub: 'Apps, alarms, flashlight', prompt: 'What can you control on my phone? List the most useful commands in a short list.' },
      { icon: 'eye', title: 'What do you see?', sub: 'Point the camera', action: 'camera' },
      { icon: 'brain', title: 'Connect a brain', sub: 'Free keys, more power', tab: 'brain' }
    ] : [
      { icon: 'bolt', title: 'Brief me', sub: 'Status + a smart nudge', prompt: 'Give me a concise briefing: current time, battery, storage, network, and one useful suggestion for the rest of my day.' },
      { icon: 'phone', title: 'Control my phone', sub: 'Torch, volume, alarms', prompt: 'Show me the most useful things you can do on this phone, in a short list.' },
      { icon: 'eye', title: 'What do you see?', sub: 'Camera + vision', action: 'camera' },
      { icon: 'brain', title: 'Remember something', sub: 'Build long-term memory', prompt: 'Ask me one short question, then remember my answer for later.' }
    ];
    var icons = {
      sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
      phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="7" y="2.5" width="10" height="19" rx="2.4"/><path d="M10.5 18.5h3"/></svg>',
      eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
      brain: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M9 4.5a3 3 0 0 0-3 3v.2a3.2 3.2 0 0 0-1.1 6.1A3.4 3.4 0 0 0 8 19.5h1M15 4.5a3 3 0 0 1 3 3v.2a3.2 3.2 0 0 1 1.1 6.1A3.4 3.4 0 0 1 16 19.5h-1"/><path d="M9 4.5v15M15 4.5v15M9 9h2M13 9h2M9 14h2M13 14h2"/></svg>',
      bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M13 2L4.5 13.5H11L10 22l8.5-11.5H12z"/></svg>'
    };
    var box = $('suggest');
    box.innerHTML = '';
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.innerHTML = (icons[it.icon] || '') +
        '<b>' + esc(it.title) + '</b><span>' + esc(it.sub) + '</span>';
      if (it.prompt) b.dataset.prompt = it.prompt;
      if (it.action) b.dataset.action = it.action;
      if (it.tab) b.dataset.tab = it.tab;
      box.appendChild(b);
    });
  }

  // ------------------------------------------------------------------- wire

  B.on('ready', function () { refreshDevice(); });
  B.on('speech', handleSpeech);
  B.on('stt', handleStt);
  B.on('tts', handleTts);
  B.on('wake', handleWake);
  B.on('level', function (d) { if (viz && d) viz.setLevel(d.v); });
  B.on('toast', function (d) { if (d && d.text) toast(d.text); });
  B.on('contacts', function (d) {
    var r = WA && WA.onContacts(!!(d && d.granted));
    if (r && r.text) waBot(r.text);
    renderWaSettings();
  });
  B.on('wa', function (d) {
    if (!d) return;
    if (d.status === 'sent') { toast('WhatsApp message sent' + (d.name ? ' to ' + d.name : '')); if (viz && viz.gesture) viz.gesture('nod'); }
    else if (d.status === 'opened') toast('WhatsApp chat opened' + (d.name ? ' for ' + d.name : ''));
    else if (d.status === 'notified') toast('Scheduled message ready — check the notification');
    else if (d.status === 'queued') toast('Scheduled message ready — tap the notification to open the chat');
    else if (d.status === 'missed') toast('A scheduled message was missed', true);
    else if (d.status === 'timeout') toast('WhatsApp opened, but I could not tap Send — press Send', true);
    else if (d.status === 'failed') toast('Scheduled WhatsApp message failed', true);
    renderWaSettings();
    renderWaDiag();
  });

  window.EvoxaUI = {
    back: function () {
      if (!$('camera').hidden) { closeCamera(); return true; }
      if (!$('modal').hidden) { closeModal(); return true; }
      if (!$('sheet').hidden) { closeSheet(); return true; }
      if (!$('onboard').hidden) { return true; }
      if (!$('inputBar').hidden) { showInput(false); return true; }
      return false;
    }
  };

  // A command typed into the persistent notification (or a launcher shortcut).
  window.EvoxaExternalCommand = function (text) {
    var t = String(text || '').trim();
    if (!t) return false;
    showInput(true);
    send(t, {});
    return true;
  };

  window.EvoxaFocusInput = function () {
    showInput(true);
    try { $('input').focus(); } catch (e) { }
    return true;
  };

  function start() {
    loadStore();
    var lowPower = (navigator.deviceMemory && navigator.deviceMemory < 2) ||
      (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
    function attachOrb() {
      avatar3d = null;
      document.body.classList.remove('has-avatar', 'avatar-loading');
      orb = new window.EvoxaOrb($('orb'));
      orb.init();
      viz = orb;
    }
    if (S.settings.avatar3d !== false && !lowPower && window.EvoxaAvatar && $('avatar3d')) {
      try {
        var va = new window.EvoxaAvatar($('avatar3d'));
        va.onReady = function () {
          if (viz !== va) return;
          document.body.classList.remove('avatar-loading');
          document.body.classList.add('has-avatar');
          try { if (window.EvoxaAvatarNative) window.EvoxaAvatarNative.notifyReady(); } catch (e) { }
        };
        va.onFallback = function () {
          if (viz !== va) return;
          attachOrb();
          viz.setState('idle');
        };
        if (va.init()) {
          avatar3d = va;
          viz = va;
          document.body.classList.add('avatar-loading', 'has-avatar');
        }
      } catch (e) {
        avatar3d = null;
      }
    }
    if (avatar3d) {
      viz = avatar3d;
    } else {
      attachOrb();
    }
    // Native TTS / AvatarController talks to the live avatar through this
    // small API. It is also the boundary used by the transparent WebView.
    window.EvoxaAvatarAPI = {
      setState: function (state) { if (viz && viz.setState) viz.setState(String(state || '').toLowerCase()); },
      setEmotion: function (emotion) { applyEmotion(String(emotion || 'neutral').toLowerCase()); },
      audioFrame: function (rms, low, mid, high) {
        if (viz && viz.audioFrame) viz.audioFrame(rms, low, mid, high);
      },
      lookAt: function (x, y) { if (viz && viz.lookAt) viz.lookAt(x, y); },
      speak: function (text) { if (viz && viz.speak) viz.speak(String(text || '')); },
      stopSpeak: function () { if (viz && viz.stopSpeak) viz.stopSpeak(); },
      gesture: function (name) { if (viz && viz.gesture) viz.gesture(String(name || '')); },
      doAction: function (name) { applyAction(String(name || '')); },
      setAuto: function (on) { if (viz && viz.setAuto) viz.setAuto(on !== false); }
    };
    setAccent(S.settings.accent || 'cyan');
    bind();
    renderRouting();
    renderProviders();
    renderVoices();
    renderMemory();
    buildSuggestions();
    syncSettingsUI();
    renderVoiceStatus();
    setState(hasAnyKey() ? 'idle' : 'offline');
    setClock();
    setInterval(setClock, 10000);
    B.configureTts({ voice: S.settings.voice, rate: S.settings.rate, pitch: S.settings.pitch });
    if (B.setBargeIn) B.setBargeIn(S.settings.bargeIn !== false);
    if (S.settings.waCountry && B.whatsappSetCountry) B.whatsappSetCountry(S.settings.waCountry);
    if (B.commandBar) B.commandBar(S.settings.commandBar !== false);
    renderWaSettings();
    renderWaDiag();
    B.keepAwake(true);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && S.continuous && !S.listening && !S.speaking) {
        beginListening(true);
      } else if (!document.hidden && S.settings.wake && !S.busy && !S.speaking && !S.listening) {
        B.wake(true); S.wakeOn = true; setState('wake', 'WAKE WORD'); setLive('Say “Evoxa…”');
      }
    });
    if (S.messages.length) renderHistory();
    refreshDevice();
    setInterval(refreshDevice, 45000);
    boot();

    setTimeout(function () {
      updateWelcome();
      if (!S.onboarded) return;
      if (!hasAnyKey()) $('setupNudge').hidden = false;
    }, 300);

    // unlock audio + speech voices on first interaction
    var unlock = function () {
      SFX.ensure();
      window.removeEventListener('pointerdown', unlock);
    };
    window.addEventListener('pointerdown', unlock);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();
