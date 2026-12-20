/* EVOXA 9.0 — Standalone Digital Assistant Overlay Runtime
 * Shares evoxa.store.v1, EvoxaTemporal, EvoxaAI, EvoxaTools, EvoxaJarvis, and EvoxaCore native runtime.
 */
(function () {
  'use strict';

  var STORE_KEY = 'evoxa.store.v1';
  var B = window.EvoxaBridge;
  var AI = window.EvoxaAI;
  var MD = window.EvoxaMarkdown;
  var H = window.EvoxaHearing;
  var CC = window.EvoxaConversationController;
  var hearingCtrl = H ? H.createController({ uiSource: 'digital_assistant' }) : null;

  function $(id) { return document.getElementById(id); }

  var state = {
    store: null,
    expanded: false,
    listening: false,
    busy: false,
    speaking: false,
    autoSpeak: true,
    muted: false,
    turnGen: 0,
    sessionMessages: [],
    screenCtx: null,
    cameraImage: null,
    device: {},
    assistantThreadId: ''
  };

  function showAsError(issue) {
    var banner = $('asErrorBanner');
    if (!banner || !issue) return;
    if ($('asErrTitle')) $('asErrTitle').textContent = issue.title || 'Recognition paused';
    if ($('asErrDetail')) $('asErrDetail').textContent = (issue.message || '') + (issue.suggestion ? (' ' + issue.suggestion) : '');
    banner.hidden = false;
  }
  function hideAsError() {
    if ($('asErrorBanner')) $('asErrorBanner').hidden = true;
  }
  function updateLangPill() {
    var hs = (state.store && state.store.settings && state.store.settings.hearing) || {};
    var pref = hs.preferredLang || 'auto';
    if ($('asLangBtn')) $('asLangBtn').textContent = pref === 'auto' ? 'AUTO' : pref;
  }
  function syncConvState(snap) {
    if (!snap) return;
    state.muted = !!snap.muted;
    if ($('asBtnMuteMic')) {
      $('asBtnMuteMic').classList.toggle('is-muted', state.muted);
      $('asBtnMuteMic').setAttribute('aria-pressed', state.muted ? 'true' : 'false');
    }
    if ($('asMuteMicLbl')) $('asMuteMicLbl').textContent = state.muted ? 'Unmute mic' : 'Mute mic';
    var st = snap.state;
    if (st === 'IDLE') {
      state.listening = false;
      state.busy = false;
      state.speaking = false;
      if (snap.subState === 'muted') {
        setStatus('idle', 'Microphone muted', 'Tap Unmute mic when ready');
      } else if (snap.subState === 'empty') {
        setStatus('idle', 'Ready', 'No clear speech matched — tap mic or Retry');
      } else {
        setStatus('idle', 'Ready', 'Tap the mic or ask a question');
      }
    } else if (st === 'INITIALIZING') {
      state.listening = false;
      setStatus('idle', snap.label || 'Initializing microphone', snap.subState === 'checking_language' ? 'Verifying speech engine & language support' : 'Opening audio capture');
    } else if (st === 'LISTENING') {
      state.busy = false;
      state.speaking = false;
      state.listening = !snap.muted;
      setStatus('listening', snap.label || 'Listening', state.muted ? 'Microphone muted' : 'Speak naturally — interrupt anytime');
    } else if (st === 'USER_TURN_FINALIZING') {
      state.busy = false;
      state.speaking = false;
      state.listening = !snap.muted;
      setStatus('listening', snap.label || 'Waiting for user completion', snap.pendingTurnText ? (snap.pendingTurnText + '…') : 'Waiting for completion…');
    } else if (st === 'SPEECH_DETECTED') {
      state.busy = false;
      state.speaking = false;
      state.listening = !snap.muted;
      setStatus('listening', snap.label || 'Speech detected', snap.pendingTurnText ? (snap.pendingTurnText + '…') : 'Capturing speech…');
    } else if (st === 'TRANSCRIBING') {
      state.listening = false;
      setStatus('thinking', snap.label || 'Transcribing', 'Finalizing words…');
    } else if (st === 'THINKING') {
      state.listening = false;
      state.busy = true;
      setStatus('thinking', 'Thinking', snap.partialText || 'Working on it…');
    } else if (st === 'ASSISTANT_SPEAKING') {
      state.listening = false;
      state.speaking = true;
      setStatus('speaking', 'Speaking', 'Speak naturally to interrupt');
    } else if (st === 'BARGE_IN_PENDING') {
      setStatus('listening', 'Possible interruption', 'Verifying speech…');
    } else if (st === 'BARGE_IN_CONFIRMED') {
      setStatus('listening', 'Interruption confirmed', 'Listening to you…');
    } else if (st === 'RECOVERING') {
      state.listening = false;
      setStatus('idle', 'Recovering recognition', 'Trying compatible speech configuration');
    } else if (st === 'ERROR') {
      state.listening = false;
      setStatus('idle', 'Recognition unavailable', (snap.lastError && snap.lastError.message) || 'Tap Retry or choose a supported language');
      if (snap.lastError) showAsError(snap.lastError);
    } else if (st === 'INTERRUPTED') {
      state.listening = false;
      state.busy = false;
      state.speaking = false;
      setStatus('idle', 'Interrupted', 'Tap mic when ready');
    } else if (st === 'CLOSED') {
      state.listening = false;
      state.busy = false;
      state.speaking = false;
    }
  }
  var convCtrl = CC ? CC.create({
    uiSource: 'digital_assistant',
    continuous: true,
    handsFree: true,
    hearingController: hearingCtrl,
    autoContinueOnTtsDone: true,
    onStateChange: syncConvState,
    onPartial: function (text) {
      if (text && $('asHeardLine')) $('asHeardLine').textContent = text;
    },
    onUserTurnReady: function (text, meta) {
      state.listening = false;
      handleSubmit(text, { turnGen: meta && meta.turnGen, voice: true, detectedLang: meta && meta.detectedLang });
    },
    onCancelAssistant: function () {
      state.turnGen++;
      state.busy = false;
      state.speaking = false;
      if (B) {
        try { B.stopSpeak(); } catch (e) { }
        try { if (B.cancelHttp) B.cancelHttp(); } catch (e) { }
        if (B.llm && B.llm.stop) try { B.llm.stop(); } catch (e) { }
      }
      updateEq(0);
    },
    onForceStopTts: function () {
      if (B) try { B.stopSpeak(); } catch (e) { }
      state.speaking = false;
    }
  }) : null;

  function loadSharedStore() {
    var base = {
      settings: {
        provider: 'auto',
        routingPolicy: 'automatic',
        theme: 'dark',
        accent: 'violet',
        speak: true,
        preferredLocalModel: '',
        hearing: {
          engineMode: 'auto',
          preferredLang: 'auto',
          scriptPref: 'mixed',
          patienceMode: 'balanced',
          allowCloudFallback: true
        },
        keys: {},
        models: {},
        customEndpoints: []
      },
      facts: [],
      notes: [],
      tasks: [],
      threads: [],
      activeThreadId: ''
    };
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          base = Object.assign(base, parsed);
          base.settings = Object.assign({}, base.settings, parsed.settings || {});
          if (!Array.isArray(base.facts)) base.facts = [];
          if (!Array.isArray(base.notes)) base.notes = [];
          if (!Array.isArray(base.tasks)) base.tasks = [];
          if (!Array.isArray(base.threads)) base.threads = [];
        }
      }
    } catch (e) { }
    state.store = base;
    if (AI && AI.registerCustom) {
      try { AI.registerCustom(base.settings); } catch (e) { }
    }
    applyTheme();
    try {
      var st = B && B.assistant ? B.assistant.status() : null;
      if (st && typeof st.autoSpeak === 'boolean') state.autoSpeak = st.autoSpeak;
    } catch (e) { }
    updateSpeakerBtn();
    updateBrainPill();
  }

  function saveSharedStore() {
    try {
      if (!state.store) return;
      localStorage.setItem(STORE_KEY, JSON.stringify(state.store));
    } catch (e) { }
  }

  function persistAssistantExchange(userText, botText, meta) {
    if (!state.store || !userText) return;
    try {
      var tid = state.assistantThreadId;
      var th = null;
      for (var i = 0; i < state.store.threads.length; i++) {
        if (state.store.threads[i] && state.store.threads[i].id === tid) { th = state.store.threads[i]; break; }
      }
      if (!th) {
        tid = 'ast_' + Date.now();
        state.assistantThreadId = tid;
        th = {
          id: tid,
          title: 'Assistant · ' + String(userText).slice(0, 36),
          createdAt: Date.now(),
          updatedAt: Date.now(),
          pinned: false,
          archived: false,
          messages: []
        };
        state.store.threads.unshift(th);
      }
      th.updatedAt = Date.now();
      th.messages.push({ id: 'u_' + Date.now(), role: 'user', content: userText, ts: Date.now(), state: 'Completed' });
      if (botText) {
        th.messages.push({
          id: 'a_' + Date.now(),
          role: 'assistant',
          content: botText,
          ts: Date.now(),
          state: (meta && meta.state) || 'Completed',
          provider: (meta && meta.provider) || ''
        });
      }
      if (state.store.threads.length > 60) state.store.threads = state.store.threads.slice(0, 60);
      saveSharedStore();
    } catch (e) { }
  }

  function applyTheme() {
    var th = (state.store && state.store.settings && state.store.settings.theme) || 'dark';
    var light = th === 'light' || (th === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    document.body.classList.toggle('theme-light', !!light);
    if ($('asBrand') && window.EvoxaBrand) {
      $('asBrand').innerHTML = window.EvoxaBrand.lockup({ variant: light ? 'light' : 'dark', size: 22 });
    }
  }

  function isLocalModeSelected(hasImg) {
    var s = (state.store && state.store.settings) || {};
    var p = String(s.provider || 'auto');
    if (p === 'local' || p.indexOf('local:') === 0 || s.routingPolicy === 'local_only') return true;
    if (AI && AI.chain) {
      var ch = AI.chain(s, !!hasImg);
      if (ch && ch.length && ch[0] && ch[0].id === 'local') return true;
    }
    return false;
  }

  function updateBrainPill(cfg) {
    var lbl = $('asBrainLabel');
    var priv = $('asPrivacyBadge');
    if (!lbl) return;
    var s = (state.store && state.store.settings) || {};
    var raw = String(s.provider || 'auto');
    var isLoc = (cfg && cfg.id === 'local') || raw === 'local' || raw.indexOf('local:') === 0 || s.routingPolicy === 'local_only';
    if (isLoc) {
      var lc = (AI && AI.resolveLocalConfig) ? AI.resolveLocalConfig(s, raw.indexOf('local:') === 0 ? raw.slice(6) : '') : null;
      var name = cfg ? (cfg.modelName || cfg.model) : (lc ? (lc.modelName || lc.model) : 'Local');
      lbl.textContent = 'LOCAL · ' + String(name).replace(/\s*\(4-bit\)/i, '').trim();
      if (priv) priv.hidden = false;
      return;
    }
    if (priv) priv.hidden = true;
    if (cfg && cfg.id) {
      var abCat = (window.EvoxaAgentBrains && window.EvoxaAgentBrains.CATALOG[cfg.id]) || null;
      var cLabel = (abCat && abCat.short) || String(cfg.id).toUpperCase();
      lbl.textContent = cLabel + (cfg.model ? ' · ' + String(cfg.model).slice(0, 14) : '');
    } else if (raw === 'auto') {
      lbl.textContent = 'AUTO';
    } else {
      lbl.textContent = raw.toUpperCase();
    }
  }

  function setStatus(kind, line, sub) {
    if ($('asOrb')) $('asOrb').dataset.state = kind || 'idle';
    if ($('asStateLine') && line !== undefined) $('asStateLine').textContent = line;
    if ($('asHeardLine') && sub !== undefined) $('asHeardLine').textContent = sub;
    var busyOrSpeak = !!(state.busy || state.speaking);
    if ($('asBtnMic')) {
      $('asBtnMic').classList.toggle('is-listening', !!state.listening && !busyOrSpeak);
      $('asBtnMic').classList.toggle('is-busy', busyOrSpeak);
    }
    if ($('asBtnSend')) $('asBtnSend').classList.toggle('is-busy', busyOrSpeak);
  }

  function updateEq(rms) {
    var eq = $('asEq');
    if (!eq) return;
    var bars = eq.querySelectorAll('i');
    var norm = Math.max(0, Math.min(1, Number(rms || 0) / 10));
    bars.forEach(function (b, idx) {
      var factor = [0.55, 0.8, 1.0, 0.9, 1.0, 0.78, 0.52][idx % 7];
      var h = Math.round(5 + norm * 16 * factor);
      b.style.height = h + 'px';
    });
  }

  function updateSpeakerBtn() {
    if ($('asBtnSpeaker')) $('asBtnSpeaker').setAttribute('aria-pressed', state.autoSpeak ? 'true' : 'false');
  }

  function appendMsg(role, text, opts) {
    opts = opts || {};
    if ($('asEmpty')) $('asEmpty').hidden = true;
    var feed = $('asFeed');
    var el = document.createElement('div');
    el.className = 'as-msg ' + (role === 'user' ? 'user' : 'bot');
    if (role !== 'user' && opts.meta) {
      var meta = document.createElement('div');
      meta.className = 'as-msg-meta';
      meta.textContent = opts.meta;
      el.appendChild(meta);
    }
    var body = document.createElement('div');
    body.className = 'as-msg-body';
    if (role === 'user') body.textContent = text;
    else body.innerHTML = MD ? MD.render(text || '') : String(text || '');
    el.appendChild(body);
    feed.appendChild(el);
    feed.scrollTop = feed.scrollHeight;
    return { root: el, body: body };
  }

  function renderSources(msgRef, sources) {
    if (!msgRef || !msgRef.root || !Array.isArray(sources) || !sources.length) return;
    var wrap = document.createElement('div');
    wrap.className = 'as-msg-sources';
    sources.slice(0, 4).forEach(function (s) {
      if (!s || !s.url) return;
      var a = document.createElement('a');
      a.className = 'as-src-chip';
      a.href = '#';
      a.textContent = s.title || s.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 26);
      a.addEventListener('click', function (e) {
        e.preventDefault();
        if (B && B.openUrl) B.openUrl(s.url);
      });
      wrap.appendChild(a);
    });
    if (wrap.children.length) msgRef.root.appendChild(wrap);
  }

  function updateAttachmentBar() {
    var bar = $('asAttachBar');
    var sc = $('asScreenChip');
    var cc = $('asCamChip');
    if (!bar) return;
    var hasScreen = !!(state.screenCtx && (state.screenCtx.screenText || state.screenCtx.screenshotBase64));
    var hasCam = !!state.cameraImage;
    bar.hidden = !(hasScreen || hasCam);
    if (sc) {
      sc.hidden = !hasScreen;
      if (hasScreen && $('asScreenChipTxt')) {
        $('asScreenChipTxt').textContent = state.screenCtx.screenTitle
          ? ('Screen: ' + state.screenCtx.screenTitle.slice(0, 24))
          : 'Screen context attached';
      }
    }
    if (cc) {
      cc.hidden = !hasCam;
      if (hasCam && $('asCamThumb')) $('asCamThumb').src = state.cameraImage;
    }
    if ($('asChipScreen')) $('asChipScreen').classList.toggle('active', hasScreen);
    if ($('asChipCamera')) $('asChipCamera').classList.toggle('active', hasCam);
  }

  function interruptAll(silent) {
    state.turnGen++;
    state.busy = false;
    state.listening = false;
    state.speaking = false;
    if (window.EvoxaComputerUse) EvoxaComputerUse.emergencyStop(B, 'Assistant interrupt');
    if (convCtrl) {
      convCtrl.endSession();
      convCtrl.reopen();
    } else if (B) {
      try { B.stopListen(); } catch (e) { }
      try { B.stopSpeak(); } catch (e) { }
      try { if (B.cancelHttp) B.cancelHttp(); } catch (e) { }
      if (B.llm && B.llm.stop) try { B.llm.stop(); } catch (e) { }
    }
    if (!silent) {
      setStatus('idle', 'Interrupted', 'Ready when you are');
      updateEq(0);
    }
  }

  function execTool(name, args, extraCtx) {
    extraCtx = extraCtx || {};
    var s = (state.store && state.store.settings) || {};
    if (name === 'remember' && args && args.fact) {
      var f = String(args.fact).trim();
      if (f && state.store.facts.indexOf(f) === -1) {
        state.store.facts.push(f);
        saveSharedStore();
      }
      return Promise.resolve({ ok: true, fact: f });
    }
    if (name === 'note' && args && args.text) {
      state.store.notes.unshift({ id: 'n_' + Date.now(), text: String(args.text), ts: Date.now() });
      saveSharedStore();
      return Promise.resolve({ ok: true });
    }
    if (name === 'task' && args && args.text) {
      state.store.tasks.unshift({ id: 't_' + Date.now(), text: String(args.text), done: false, ts: Date.now() });
      saveSharedStore();
      return Promise.resolve({ ok: true });
    }
    if (name === 'open_app' && B) return Promise.resolve(B.openApp(args && (args.q || args.app || args.name)));
    if (name === 'app_action' && B) return Promise.resolve(B.appAction(args || {}));
    if (name === 'play_youtube' && B) return Promise.resolve(B.playYouTube(args && args.query, args && args.url));
    if (name === 'play_spotify' && B) return Promise.resolve(B.playSpotify(args && args.query));
    if (name === 'open_maps' && B) return Promise.resolve(B.openMaps(args && args.query));
    if (name === 'open_url' && B) return Promise.resolve(B.openUrl(args && args.url));
    if (name === 'alarm' && B) return Promise.resolve(B.alarm(Number(args.hour) || 7, Number(args.minute) || 0, args.label || 'EVOXA Alarm'));
    if (name === 'timer' && B) return Promise.resolve(B.timer(Number(args.seconds) || 60, args.label || 'EVOXA Timer'));
    if (name === 'flashlight' && B) return Promise.resolve(B.torch(args && args.on !== false));
    if ((name === 'volume' || name === 'volume_set') && B) return Promise.resolve(B.setVolume(Number(args.percent != null ? args.percent : args.level) || 50));
    if (name === 'device_info' && B) return B.deviceInfo().then(function (info) { return Object.assign({ ok: true }, info); });
    if (name === 'whatsapp_send' && B) return Promise.resolve(B.whatsappSend(args || {}));
    if (name === 'whatsapp_contacts' && B) return Promise.resolve(B.whatsappContacts(args && args.query));
    if (name && name.indexOf('cu_') === 0 && B && B.capability) {
      return Promise.resolve(B.capability(name, args || {}));
    }

    if (window.EvoxaTools && window.EvoxaTools.has(name)) {
      return window.EvoxaTools.execute(name, args || {}, {
        settings: s,
        bridge: B,
        facts: state.store ? state.store.facts : [],
        originalUserQuery: extraCtx.originalUserQuery || ''
      });
    }
    if (name === 'web_search' && AI && AI.webSearch) {
      return AI.webSearch(args && args.query, s, { originalUserQuery: extraCtx.originalUserQuery || '' });
    }
    return Promise.resolve({ ok: false, error: 'Unsupported tool in overlay: ' + name });
  }

  function buildAssistantSystem() {
    var Temp = window.EvoxaTemporal || null;
    var d = Temp ? Temp.nowDate() : new Date();
    var tz = (state.device && state.device.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    var baseFacts = (state.store && state.store.facts) || [];
    if (isLocalModeSelected(!!state.cameraImage) && AI && AI.buildCompactLocalSystem) {
      return AI.buildCompactLocalSystem({ date: d, timezone: tz, facts: baseFacts, mode: 'brief' });
    }
    return [
      'You are EVOXA, a fast, intelligent Android Digital Assistant operating via an overlay over the user\'s screen.',
      'Current verified date & time: ' + d.toLocaleString([], { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz }) + ' (' + tz + ').',
      'User facts: ' + (baseFacts.length ? baseFacts.slice(-12).join('; ') : 'none stored yet'),
      'Keep answers crisp, direct, and easy to speak aloud cleanly. Avoid fluff.',
      'Call tools strictly using <tool name="TOOL_NAME">{"arg":"value"}</tool> when live info, web verification, memory, or phone actions are needed. NEVER invent facts or search results.',
      AI ? ('Available tools:\n' + AI.TOOL_HELP) : ''
    ].filter(Boolean).join('\n\n');
  }

  async function handleSubmit(rawText, submitOpts) {
    submitOpts = submitOpts || {};
    var text = String(rawText || '').trim();
    if (!text) return;
    if (!submitOpts.voice && (state.busy || state.speaking)) interruptAll(true);

    var myGen = ++state.turnGen;
    var myConvGen = submitOpts.turnGen || (convCtrl ? convCtrl.getTurnGen() : 0);
    if (convCtrl) convCtrl.onAssistantThinkingStart(myConvGen);
    state.busy = true;
    state.listening = false;
    hideAsError();
    setStatus('thinking', 'Thinking', text);

    appendMsg('user', text);
    if ($('asInput')) { $('asInput').value = ''; $('asInput').style.height = 'auto'; }

    // Grab latest passive screen AssistStructure if user asked about the screen or already attached it
    var asksScreen = /\b(screen|this page|this app|on my screen|what am i looking at|summarize this|explain this)\b/i.test(text);
    if ((asksScreen || state.screenCtx) && B && B.assistant && !state.screenCtx) {
      var sc = B.assistant.screenContext();
      if (sc && sc.allowed && (sc.hasScreenText || sc.hasScreenshot)) {
        state.screenCtx = sc;
        updateAttachmentBar();
      }
    }

    var botRef = appendMsg('bot', '_Working…_', { meta: $('asBrainLabel').textContent });
    var settings = (state.store && state.store.settings) || {};
    var attachedImg = state.cameraImage || null;
    if (!attachedImg && state.screenCtx && state.screenCtx.screenshotBase64 && !isLocalModeSelected(false)) {
      attachedImg = 'data:image/jpeg;base64,' + state.screenCtx.screenshotBase64;
    }

    var workingPrompt = text;
    if (state.screenCtx && state.screenCtx.screenText) {
      workingPrompt += '\n\n[VISIBLE ANDROID SCREEN CONTEXT' +
        (state.screenCtx.screenTitle ? ' · ' + state.screenCtx.screenTitle : '') +
        (state.screenCtx.webUrl ? ' · ' + state.screenCtx.webUrl : '') + ']:\n' +
        String(state.screenCtx.screenText).slice(0, isLocalModeSelected(false) ? 900 : 2200);
    }

    // Intelligent automatic memory capture
    if (window.EvoxaJarvis && window.EvoxaJarvis.extractAutoMemory && state.store) {
      var autoFacts = window.EvoxaJarvis.extractAutoMemory(text);
      autoFacts.forEach(function (f) {
        if (state.store.facts.indexOf(f) === -1) state.store.facts.push(f);
      });
      if (autoFacts.length) saveSharedStore();
    }

    var finalAnswer = '';
    var usedSources = [];
    var activeCfg = null;

    try {
      // Skydive Live Mode / Computer Use: execute locked cross-app actions with live HUD & safety gating
      if (!attachedImg && window.EvoxaComputerUse && window.EvoxaComputerUse.classifyIntent) {
        var cuInt = window.EvoxaComputerUse.classifyIntent(text, settings, B);
        if (cuInt) {
          setStatus('searching', 'Running ' + (cuInt.targetApp || 'Skydive') + '…', text);
          var cuRes = await window.EvoxaComputerUse.runWorkflow(cuInt, {
            bridge: B,
            settings: settings,
            isCancelled: function () { return myGen !== state.turnGen; },
            onChoices: function (title, items, onPick) {
              var wrap = document.createElement('div');
              wrap.className = 'as-cu-box';
              wrap.style.cssText = 'margin-top:8px;display:flex;flex-wrap:wrap;gap:6px';
              var lbl = document.createElement('div');
              lbl.style.cssText = 'width:100%;font-size:12px;opacity:.85;margin-bottom:2px';
              lbl.textContent = title || 'Choose an option:';
              wrap.appendChild(lbl);
              (items || []).forEach(function (it) {
                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn small solid';
                btn.textContent = (typeof it === 'string') ? it : (it.label || it.text || 'Select');
                btn.addEventListener('click', function () {
                  wrap.remove();
                  var chosen = (typeof it === 'string') ? it : (it.value || it.label || btn.textContent);
                  if (typeof onPick === 'function') onPick(chosen);
                });
                wrap.appendChild(btn);
              });
              var cancelB = document.createElement('button');
              cancelB.type = 'button';
              cancelB.className = 'btn small ghost';
              cancelB.textContent = 'Cancel';
              cancelB.addEventListener('click', function () { wrap.remove(); });
              wrap.appendChild(cancelB);
              botRef.body.appendChild(wrap);
              $('asFeed').scrollTop = $('asFeed').scrollHeight;
            },
            requestConfirm: function (req) {
              return new Promise(function (resolve) {
                var box = document.createElement('div');
                box.className = 'as-cu-confirm';
                box.style.cssText = 'margin-top:8px;padding:8px;border:1px solid rgba(255,255,255,.16);border-radius:10px';
                box.innerHTML = '<div style="font-size:12.5px;font-weight:600;margin-bottom:4px">' + ((req && req.title) || 'Confirm Action') + '</div>' +
                  '<div style="font-size:11.5px;opacity:.85;margin-bottom:8px">' + ((req && (req.description || req.summary)) || 'Proceed?') + '</div>';
                var row = document.createElement('div');
                row.style.cssText = 'display:flex;gap:8px';
                var okB = document.createElement('button');
                okB.type = 'button'; okB.className = 'btn small solid'; okB.textContent = (req && req.confirmLabel) || 'Confirm';
                var noB = document.createElement('button');
                noB.type = 'button'; noB.className = 'btn small ghost'; noB.textContent = 'Cancel';
                okB.addEventListener('click', function () { box.remove(); resolve(true); });
                noB.addEventListener('click', function () { box.remove(); resolve(false); });
                row.appendChild(okB); row.appendChild(noB); box.appendChild(row);
                botRef.body.appendChild(box);
                $('asFeed').scrollTop = $('asFeed').scrollHeight;
              });
            }
          });
          if (myGen !== state.turnGen) return;
          if (cuRes && cuRes.text) {
            botRef.body.innerHTML = MD ? MD.render(cuRes.text) : cuRes.text;
            state.sessionMessages.push({ role: 'user', content: text }, { role: 'assistant', content: cuRes.text });
            state.busy = false;
            setStatus('idle', cuRes.ok ? 'Done' : 'Attention', '');
            if (B && B.speak && settings.speak !== false) {
              if (convCtrl) convCtrl.onAssistantSpeakQueued(myConvGen);
              B.speak(cuRes.text);
            }
            return;
          }
        }
      }

      // Check Jarvis autonomous / Web Intelligence routing first when no image attaches
      var planPrompt = '';
      if (!attachedImg && window.EvoxaJarvis && window.EvoxaJarvis.analyzeAndPlan) {
        var planDecision = await window.EvoxaJarvis.analyzeAndPlan(text, {
          settings: settings,
          userFacts: state.store ? state.store.facts : [],
          threadId: state.assistantThreadId,
          recentMessages: state.sessionMessages
        });
        if (myGen !== state.turnGen) return;
        if (planDecision && planDecision.kind === 'plan' && planDecision.plan) {
          setStatus('searching', 'Researching & verifying…', text);
          await window.EvoxaJarvis.runPlan(planDecision.plan, {
            settings: settings,
            facts: state.store ? state.store.facts : [],
            toolExecutor: function (n, a) { return execTool(n, a, { originalUserQuery: text }); },
            isCancelled: function () { return myGen !== state.turnGen; }
          });
          if (myGen !== state.turnGen) return;
          var synth = window.EvoxaJarvis.buildSynthesisContext(planDecision.plan, { compact: isLocalModeSelected(false) });
          if (synth) {
            planPrompt = synth.prompt || '';
            usedSources = synth.sources || [];
          }
        }
      }

      if (myGen !== state.turnGen) return;

      var workingMsgs = state.sessionMessages.slice(-4).concat([
        { role: 'user', content: planPrompt || workingPrompt }
      ]);

      var rounds = 0;
      var localUse = isLocalModeSelected(!!attachedImg);
      while (rounds < 3) {
        if (myGen !== state.turnGen) return;
        rounds++;
        var rawRound = '';
        var res = await AI.stream({
          settings: settings,
          threadId: state.assistantThreadId || 'assistant',
          system: buildAssistantSystem(),
          messages: workingMsgs,
          image: rounds === 1 ? attachedImg : null,
          onDelta: function (piece) {
            if (myGen !== state.turnGen) return;
            rawRound += piece;
            var vis = AI.extractTools ? AI.extractTools(rawRound).text : rawRound;
            botRef.body.innerHTML = MD ? MD.render(vis || '…') : vis;
            $('asFeed').scrollTop = $('asFeed').scrollHeight;
          },
          onProvider: function (cfg) {
            activeCfg = cfg;
            updateBrainPill(cfg);
          },
          isCancelled: function () { return myGen !== state.turnGen; }
        });

        if (myGen !== state.turnGen) return;
        var parsed = AI.extractTools ? AI.extractTools(res.text || rawRound) : { text: res.text || rawRound, calls: [] };
        if (res && Array.isArray(res.toolRequests) && res.toolRequests.length) {
          res.toolRequests.forEach(function (tr) {
            if (!tr || !tr.name) return;
            var dup = parsed.calls.some(function (c) { return c.name === tr.name && JSON.stringify(c.args) === JSON.stringify(tr.args || {}); });
            if (!dup) parsed.calls.push({ name: tr.name, args: tr.args || {} });
          });
        }
        if (parsed.text) finalAnswer = parsed.text;
        if (!parsed.calls || !parsed.calls.length || rounds >= 3) break;

        setStatus('searching', 'Running ' + parsed.calls[0].name + '…', text);
        var toolRes = await AI.executeTools(parsed.calls, {
          tool: function (nm, ag) { return execTool(nm, ag, { originalUserQuery: text }); },
          settings: settings
        });
        if (myGen !== state.turnGen) return;
        toolRes.forEach(function (tr) {
          if (tr.result && Array.isArray(tr.result.results)) {
            tr.result.results.forEach(function (r) { if (r && r.url) usedSources.push({ title: r.title || r.url, url: r.url }); });
          }
        });
        var toolSummaryMsg = (localUse && AI.compactToolResultsMessage)
          ? AI.compactToolResultsMessage(toolRes, 1550)
          : AI.toolResultsMessage(toolRes);
        workingMsgs = workingMsgs.concat([
          { role: 'assistant', content: parsed.text || '(tool)' },
          { role: 'user', content: toolSummaryMsg }
        ]);
      }

      if (myGen !== state.turnGen) return;
      finalAnswer = (finalAnswer || '').trim();
      if (!finalAnswer && AI.offline) {
        finalAnswer = await AI.offline(text, {
          settings: settings,
          facts: state.store ? state.store.facts : [],
          tool: execTool
        });
      }
      if (!finalAnswer) finalAnswer = 'I finished checking, but no answer was returned.';

      botRef.body.innerHTML = MD ? MD.render(finalAnswer) : finalAnswer;
      renderSources(botRef, usedSources);
      state.sessionMessages.push({ role: 'user', content: text }, { role: 'assistant', content: finalAnswer });
      persistAssistantExchange(text, finalAnswer, { state: 'Completed', provider: activeCfg ? activeCfg.id : '' });

      state.cameraImage = null;
      updateAttachmentBar();

      if (myGen !== state.turnGen || (convCtrl && !convCtrl.isActiveGeneration(myConvGen))) return;
      state.busy = false;
      if (state.autoSpeak && B && B.speak) {
        state.speaking = true;
        if (convCtrl) convCtrl.onAssistantSpeakQueued(myConvGen);
        setStatus('speaking', 'Speaking', text);
        B.speak(finalAnswer.replace(/https?:\/\/\S+/g, ''));
      } else {
        setStatus('idle', 'Done', 'Tap mic to follow up');
      }
    } catch (err) {
      if (myGen !== state.turnGen || (err && err.cancelled)) return;
      state.busy = false;
      var errTxt = String((err && err.message) || err || 'Could not complete request.');
      botRef.body.innerHTML = MD ? MD.render(errTxt) : errTxt;
      setStatus('idle', 'Attention', errTxt);
    }
  }

  function togglePopover(popEl) {
    if (!popEl) return;
    var wasHidden = popEl.hidden;
    if ($('asMenuPop')) $('asMenuPop').hidden = true;
    if ($('asBrainPop')) $('asBrainPop').hidden = true;
    if ($('asLangPop')) $('asLangPop').hidden = true;
    popEl.hidden = !wasHidden;
  }
  function buildLangMenu() {
    var pop = $('asLangPop');
    if (!pop) return;
    pop.innerHTML = '';
    var hs = (state.store && state.store.settings && state.store.settings.hearing) || {};
    var cur = hs.preferredLang || 'auto';
    [
      { tag: 'auto', label: 'Auto (Multilingual)' },
      { tag: 'en-IN', label: 'English (India) · en-IN' },
      { tag: 'hi-IN', label: 'Hindi / Hinglish · hi-IN' },
      { tag: 'en-US', label: 'English (US) · en-US' }
    ].forEach(function (o) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = (o.tag === cur ? '✓ ' : '') + o.label;
      btn.addEventListener('click', function () {
        if (!state.store.settings.hearing) state.store.settings.hearing = {};
        state.store.settings.hearing.preferredLang = o.tag;
        saveSharedStore();
        updateLangPill();
        pop.hidden = true;
        hideAsError();
        var privLoc = (state.store.settings.routingPolicy === 'local_only' || String(state.store.settings.provider || '').indexOf('local') === 0);
        if (H) H.syncSettingsToNative(state.store.settings, !!privLoc);
        if (convCtrl) {
          convCtrl.setSettings(state.store.settings);
          convCtrl.retry();
        }
      });
      pop.appendChild(btn);
    });
  }

  function buildBrainMenu() {
    var pop = $('asBrainPop');
    if (!pop || !state.store) return;
    pop.innerHTML = '';
    var cur = String(state.store.settings.provider || 'auto');
    var opts = [{ id: 'auto', label: 'AUTO · Smart Routing' }];
    var readyLocals = (AI && AI.readyLocalModels) ? AI.readyLocalModels() : [];
    readyLocals.forEach(function (m) {
      opts.push({ id: 'local:' + m.id, label: 'LOCAL · ' + (m.name || m.id) + ' (Private)' });
    });
    ['gemini', 'groq', 'openrouter', 'mistral', 'xai', 'cerebras', 'evoxa'].forEach(function (pid) {
      var hasKey = pid === 'evoxa' || (state.store.settings.keys && state.store.settings.keys[pid]);
      if (hasKey && AI && AI.PROVIDERS && AI.PROVIDERS[pid]) {
        opts.push({ id: pid, label: AI.PROVIDERS[pid].label });
      }
    });
    opts.forEach(function (o) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = o.label;
      if (cur === o.id) btn.classList.add('selected');
      btn.addEventListener('click', function () {
        state.store.settings.provider = o.id;
        saveSharedStore();
        updateBrainPill();
        pop.hidden = true;
      });
      pop.appendChild(btn);
    });
  }

  function init() {
    loadSharedStore();
    updateLangPill();
    if (B && B.deviceInfo) B.deviceInfo().then(function (d) { state.device = d || {}; });

    $('asBackdrop').addEventListener('click', function (e) {
      if (e.target === $('asBackdrop')) {
        interruptAll(true);
        if (B && B.assistant) B.assistant.dismiss(true);
      }
    });
    $('asBtnClose').addEventListener('click', function () {
      interruptAll(true);
      if (B && B.assistant) B.assistant.dismiss(true);
    });
    $('asBtnExpand').addEventListener('click', function () {
      state.expanded = !state.expanded;
      document.body.classList.toggle('as-expanded', state.expanded);
      if (B && B.assistant) B.assistant.setExpanded(state.expanded);
    });

    $('asBtnKeyboard').addEventListener('click', function () {
      $('asVoiceDock').hidden = true;
      $('asTextDock').hidden = false;
      $('asInput').focus();
    });
    $('asBtnBackVoice').addEventListener('click', function () {
      $('asTextDock').hidden = true;
      $('asVoiceDock').hidden = false;
    });

    $('asBtnMic').addEventListener('click', function () {
      if (state.busy || state.speaking) {
        if (convCtrl) convCtrl.interrupt(false);
        else interruptAll(false);
        return;
      }
      if (state.listening) {
        state.listening = false;
        if (convCtrl) convCtrl.stopListeningOnly();
        else if (hearingCtrl) hearingCtrl.stop(false);
        else if (B) B.stopListen();
        setStatus('idle', 'Ready', 'Tap the mic or ask a question');
      } else if (B) {
        hideAsError();
        setStatus('idle', 'Initializing microphone', 'Opening audio capture');
        var privLocal = (state.store && state.store.settings && (state.store.settings.routingPolicy === 'local_only' || String(state.store.settings.provider || '').indexOf('local') === 0));
        if (convCtrl) {
          convCtrl.startListening({ uiSource: 'digital_assistant', continuous: true, handsFree: true, forceUnmute: true, settings: state.store && state.store.settings, privacyLocalOnly: !!privLocal });
        } else if (hearingCtrl) {
          hearingCtrl.start({ uiSource: 'digital_assistant', handsFree: true, settings: state.store && state.store.settings, privacyLocalOnly: !!privLocal });
        } else {
          B.listen();
        }
      }
    });
    if ($('asLangBtn')) $('asLangBtn').addEventListener('click', function () { buildLangMenu(); togglePopover($('asLangPop')); });
    if ($('asBtnRetry')) $('asBtnRetry').addEventListener('click', function () {
      hideAsError();
      if (convCtrl) convCtrl.retry();
    });
    if ($('asBtnSwitchLang')) $('asBtnSwitchLang').addEventListener('click', function () {
      buildLangMenu();
      togglePopover($('asLangPop'));
    });
    if ($('asBtnMuteMic')) $('asBtnMuteMic').addEventListener('click', function () {
      if (convCtrl) {
        convCtrl.setMuted(!state.muted);
      }
    });

    $('asBtnSend').addEventListener('click', function () {
      if (state.busy || state.speaking) { interruptAll(false); return; }
      handleSubmit($('asInput').value);
    });
    $('asInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSubmit($('asInput').value);
      }
    });

    $('asBtnSpeaker').addEventListener('click', function () {
      state.autoSpeak = !state.autoSpeak;
      if (!state.autoSpeak && state.speaking && B) {
        B.stopSpeak();
        state.speaking = false;
        setStatus('idle', 'Muted', 'Voice replies muted');
      }
      updateSpeakerBtn();
    });

    $('asBtnClear').addEventListener('click', function () {
      interruptAll(true);
      state.sessionMessages = [];
      state.cameraImage = null;
      state.screenCtx = null;
      updateAttachmentBar();
      $('asFeed').querySelectorAll('.as-msg').forEach(function (n) { n.remove(); });
      if ($('asEmpty')) $('asEmpty').hidden = false;
      setStatus('idle', 'Ready when you are', 'Tap the mic or ask a question');
    });

    $('asBtnPlus').addEventListener('click', function () { togglePopover($('asMenuPop')); });
    $('asBrainBtn').addEventListener('click', function () { buildBrainMenu(); togglePopover($('asBrainPop')); });

    function reqScreen() { if (B && B.assistant) B.assistant.requestScreen(); }
    function reqCam() { if (B && B.assistant) B.assistant.requestCamera(); }
    function openFull(tab) { if (B && B.assistant) B.assistant.openFullApp(tab || 'chat'); }

    $('asChipScreen').addEventListener('click', reqScreen);
    $('asMenuScreen').addEventListener('click', function () { $('asMenuPop').hidden = true; reqScreen(); });
    $('asChipCamera').addEventListener('click', reqCam);
    $('asMenuCam').addEventListener('click', function () { $('asMenuPop').hidden = true; reqCam(); });
    $('asChipFull').addEventListener('click', function () { openFull('chat'); });
    $('asMenuModel').addEventListener('click', function () { $('asMenuPop').hidden = true; openFull('brain'); });
    $('asMenuSettings').addEventListener('click', function () { $('asMenuPop').hidden = true; openFull('assistant'); });
    $('asMenuFullApp').addEventListener('click', function () { $('asMenuPop').hidden = true; openFull('chat'); });

    $('asClearScreen').addEventListener('click', function () { state.screenCtx = null; updateAttachmentBar(); });
    $('asClearCam').addEventListener('click', function () { state.cameraImage = null; updateAttachmentBar(); });

    document.querySelectorAll('#asSuggest button').forEach(function (btn) {
      btn.addEventListener('click', function () { handleSubmit(btn.dataset.prompt || btn.textContent); });
    });

    if (B) {
      B.on('hearingState', function (d) {
        if (!d) return;
        if (convCtrl) {
          convCtrl.onHearingState(d);
          return;
        }
        if (hearingCtrl && !hearingCtrl.onHearingState(d)) return;
        if (d.state === 'initializing_mic') { state.listening = false; setStatus('idle', 'Initializing microphone', 'Opening audio capture'); }
        else if (d.state === 'checking_language') { state.listening = false; setStatus('idle', 'Checking recognition language', 'Verifying language support'); }
        else if (d.state === 'recovering') { state.listening = false; setStatus('idle', 'Recovering recognition', 'Switching compatible configuration'); }
        else if (d.state === 'mic_ready' || d.state === 'listening') { state.listening = true; setStatus('listening', 'Listening', 'Speak now…'); }
        else if (d.state === 'speech_detected') { state.listening = true; setStatus('listening', 'User speaking', 'Capturing speech…'); }
        else if (d.state === 'transcribing' || d.state === 'processing') { state.listening = false; setStatus('thinking', 'Processing speech', 'Finalizing words'); }
        else if (d.state === 'mic_unavailable') { state.listening = false; setStatus('idle', 'Recognition unavailable', 'Check microphone access'); }
      });
      B.on('hearingQuality', function (d) {
        if (d && d.message) setStatus(state.listening ? 'listening' : 'idle', 'Audio notice', d.message);
      });
      B.on('speech', function (d) {
        if (!d) return;
        var s = (state.store && state.store.settings) || {};
        var hs = s.hearing || {};
        var vocab = typeof hs.customVocabText === 'string' ? hs.customVocabText.split(/[\n,]+/).filter(Boolean) : [];
        if (convCtrl) {
          convCtrl.setSettings(s);
          var priv = (s.routingPolicy === 'local_only' || String(s.provider || '').indexOf('local') === 0);
          var cRes = convCtrl.onSpeechEvent(d, { scriptPref: hs.scriptPref || 'mixed', customVocab: vocab, patienceMode: hs.patienceMode || 'balanced', privacyLocalOnly: !!priv });
          if (!cRes || cRes.stale || cRes.ignoredWhileSpeaking) return;
          if (!cRes.final) {
            if (cRes.combinedPartial) $('asHeardLine').textContent = cRes.combinedPartial;
            return;
          }
          if (cRes.heldForContinuation) {
            $('asHeardLine').textContent = cRes.combinedText + '…';
            return;
          }
          if (!cRes.committed && (cRes.ambiguous || cRes.lowConfidence)) {
            $('asTextDock').hidden = false;
            $('asVoiceDock').hidden = true;
            $('asInput').value = cRes.text;
            setStatus('idle', 'Review transcript', 'Low confidence — edit or tap Send');
          }
          return;
        }
        if (hearingCtrl) {
          var handled = hearingCtrl.handleSpeechEvent(d, { scriptPref: hs.scriptPref || 'mixed', customVocab: vocab });
          if (!handled || handled.stale) return;
          if (!handled.final) {
            $('asHeardLine').textContent = handled.partialText;
            return;
          }
          if (handled.duplicate || !handled.text) return;
          state.listening = false;
          if (handled.ambiguous || handled.lowConfidence) {
            $('asTextDock').hidden = false;
            $('asVoiceDock').hidden = true;
            $('asInput').value = handled.text;
            setStatus('idle', 'Review transcript', 'Low confidence — edit or tap Send');
            return;
          }
          handleSubmit(handled.text);
          return;
        }
        if (d.text) $('asHeardLine').textContent = d.text;
        if (d.final && d.text) {
          state.listening = false;
          handleSubmit(d.text);
        }
      });
      B.on('stt', function (d) {
        if (!d) return;
        if (convCtrl) {
          var cs = convCtrl.onSttEvent(d);
          if (cs && cs.stale) return;
          if (d.state === 'idle' || d.state === 'done' || d.state === 'error' || d.state === 'denied' || d.state === 'empty') {
            updateEq(0);
          }
          if (d.state === 'empty' && cs && cs.issue && !state.busy && !state.speaking) {
            setStatus('idle', cs.issue.title, cs.issue.message);
          }
          return;
        }
        if (d.state === 'listening' || d.state === 'ready') { state.listening = true; setStatus('listening', 'Listening', 'Speak now…'); }
        else if (d.state === 'speech') { state.listening = true; setStatus('listening', 'User speaking', 'Capturing speech…'); }
        else if (d.state === 'idle' || d.state === 'done' || d.state === 'error' || d.state === 'denied' || d.state === 'empty') {
          state.listening = false;
          if (!state.busy && !state.speaking) {
            var msg = d.state === 'denied' ? 'Grant Mic permission in Assistant Settings'
              : (d.reason || (d.state === 'empty' ? 'No words heard — tap mic and speak clearly' : 'Tap the mic or ask a question'));
            setStatus('idle', 'Ready', msg);
          }
          updateEq(0);
        }
      });
      B.on('tts', function (d) {
        if (!d) return;
        if (convCtrl) {
          if (d.state === 'done' || d.state === 'stopped' || d.state === 'error' || d.state === 'unavailable') {
            state.speaking = false;
          }
          convCtrl.onTtsEvent(d);
          return;
        }
        if (d.state === 'done') {
          state.speaking = false;
          if (!state.busy) setStatus('idle', 'Done', 'Tap the mic to follow up');
        }
      });
      B.on('rms', function (d) {
        if (!d) return;
        if (d.micActive === false && !state.speaking) { updateEq(0); return; }
        updateEq(d.rms != null ? d.rms : d.v);
      });
      B.on('assistContext', function () {
        if (B.assistant) {
          state.screenCtx = B.assistant.screenContext();
          updateAttachmentBar();
        }
      });
      B.on('screenCaptured', function (d) {
        if (d && d.ok && B.assistant) {
          state.screenCtx = B.assistant.screenContext();
          updateAttachmentBar();
          setStatus('idle', 'Screen attached', 'Ask a question about your screen');
        } else if (d && d.error) {
          setStatus('idle', 'Screen unavailable', d.error);
        }
      });
      B.on('cameraCaptured', function (d) {
        if (d && d.ok && B.assistant) {
          var media = B.assistant.consumeMedia();
          if (media && media.imageBase64) {
            state.cameraImage = 'data:image/jpeg;base64,' + media.imageBase64;
            updateAttachmentBar();
            setStatus('idle', 'Photo attached', 'Ask about this image');
          }
        } else if (d && d.error) {
          setStatus('idle', 'Camera unavailable', d.error);
        }
      });
      B.on('assistLaunch', function (d) {
        loadSharedStore();
        updateLangPill();
        hideAsError();
        if (!d) return;
        if (d.prompt) {
          handleSubmit(d.prompt);
        } else if (d.autoListen && !state.listening && !state.busy) {
          var privLoc = (state.store && state.store.settings && (state.store.settings.routingPolicy === 'local_only' || String(state.store.settings.provider || '').indexOf('local') === 0));
          if (convCtrl) {
            convCtrl.reopen();
            convCtrl.startListening({ uiSource: 'digital_assistant', continuous: true, handsFree: true, forceUnmute: true, settings: state.store && state.store.settings, privacyLocalOnly: !!privLoc });
          } else if (hearingCtrl) {
            setStatus('idle', 'Initializing microphone', 'Opening audio capture');
            hearingCtrl.start({ uiSource: 'digital_assistant', handsFree: true, settings: state.store && state.store.settings, privacyLocalOnly: !!privLoc });
          } else {
            B.listen();
          }
        }
      });
    }
  }

  window.EvoxaAssistantOverlay = {
    state: state,
    submit: handleSubmit,
    interrupt: interruptAll
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
