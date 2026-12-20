/* Evoxa application core — state, voice, memory, tools and UI. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var B = window.EvoxaBridge;
  var AI = window.EvoxaAI;
  var H = window.EvoxaHearing;
  var CC = window.EvoxaConversationController;
  var WA = window.EvoxaWA;
  var hearingCtrl = H ? H.createController({ uiSource: 'chat_composer' }) : null;
  function showVoiceErrorBanner(issue) {
    var banner = $('voiceErrorBanner');
    if (!banner || !issue) return;
    S.lastVoiceError = issue;
    if ($('voiceErrTitle')) $('voiceErrTitle').textContent = issue.title || 'Voice session paused';
    var detail = issue.message || '';
    if (issue.suggestion) detail += (detail ? ' ' : '') + issue.suggestion;
    if ($('voiceErrDetail')) $('voiceErrDetail').textContent = detail;
    if (issue.category) banner.dataset.category = issue.category;
    else banner.removeAttribute('data-category');
    var retryBtn = $('voiceRetryBtn');
    if (retryBtn) retryBtn.hidden = issue.retryable === false;
    var opts = Array.isArray(issue.fallbackOptions) ? issue.fallbackOptions : null;
    if ($('voiceEcoBtn')) $('voiceEcoBtn').hidden = !!(opts && opts.indexOf('eco') < 0) || effectiveVoiceMode() === 'eco';
    if ($('voiceOfflineBtn')) $('voiceOfflineBtn').hidden = !!(opts && opts.indexOf('offline') < 0) || effectiveVoiceMode() === 'offline';
    banner.hidden = false;
  }
  function hideVoiceErrorBanner() {
    var banner = $('voiceErrorBanner');
    if (banner) banner.hidden = true;
    S.lastVoiceError = null;
  }
  function syncConvUiState(snap) {
    if (!snap) return;
    var vState = $('voiceState');
    if (vState) {
      var vSpan = vState.querySelector('span') || vState;
      vSpan.textContent = snap.label || 'Ready';
      vState.dataset.convState = snap.state || 'IDLE';
    }
    var muteBtn = $('voiceMuteToggle');
    if (muteBtn) {
      muteBtn.classList.toggle('active', !!snap.muted);
      muteBtn.setAttribute('aria-pressed', snap.muted ? 'true' : 'false');
      if ($('voiceMuteLbl')) $('voiceMuteLbl').textContent = snap.muted ? 'Unmute' : 'Mute';
    }
    if ($('voiceTitle') && isVoicePanelOpen()) {
      if (snap.state === 'SPEECH_DETECTED') $('voiceTitle').textContent = 'Speech detected…';
      else if (snap.state === 'TRANSCRIBING') $('voiceTitle').textContent = 'Transcribing…';
      else if (snap.state === 'USER_TURN_FINALIZING') $('voiceTitle').textContent = 'Waiting for completion…';
      else if (snap.state === 'RECOVERING') $('voiceTitle').textContent = 'Recovering…';
      else if (snap.subState === 'checking_language') $('voiceTitle').textContent = 'Checking recognition language…';
      else if (snap.state === 'BARGE_IN_PENDING') $('voiceTitle').textContent = 'Possible interruption…';
      else if (snap.state === 'BARGE_IN_CONFIRMED') $('voiceTitle').textContent = 'Interruption confirmed';
      else if (snap.state === 'ERROR') $('voiceTitle').textContent = 'Recognition unavailable';
    }
  }
  var convCtrl = CC ? CC.create({
    uiSource: 'chat_composer',
    hearingController: hearingCtrl,
    autoContinueOnTtsDone: false,
    onStateChange: syncConvUiState,
    onPartial: function (text) {
      if (text) setLive('“' + text + '”');
      armListenWatch();
    },
    onUserTurnReady: function (text, meta) {
      S.contFails = 0;
      S.listening = false;
      clearListenWatch();
      $('btnVoice').classList.remove('listening');
      setLive('');
      setState('thinking');
      send(text, { voice: true, detectedLang: meta && meta.detectedLang, turnGen: meta && meta.turnGen });
    },
    onCancelAssistant: function (info) {
      var wasBusy = S.busy;
      S.stopRequested = wasBusy;
      if (S.activePlan && window.EvoxaJarvis) {
        EvoxaJarvis.cancelPlan(S.activePlan.id);
        renderJarvisExecCard(S.activePlan);
      }
      if (wasBusy) {
        $('typing').hidden = true;
        if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
        if (B.llm && B.llm.stop) { try { B.llm.stop(); } catch (e) { } }
      }
      if (S.speaking) {
        B.stopSpeak();
        S.speaking = false;
        ttsSpeechQueue = [];
        if (viz && viz.stopSpeak) viz.stopSpeak();
        $('btnVoice').classList.remove('speaking');
      }
      if (info && info.reason === 'barge_in') {
        S.continuous = true;
        S.contFails = 0;
        S.voiceTurn = true;
        S.listening = true;
        $('btnVoice').classList.add('listening');
        $('btnVoice').classList.remove('wake');
        setState('listening');
        setLive('Listening…');
        armListenWatch();
      }
    },
    onForceStopTts: function () {
      try { B.stopSpeak(); } catch (e) { }
      S.speaking = false;
    }
  }) : null;
  var MD = window.Markdown;
  var EMO = window.EvoxaEmotion || { parse: function (t) { return { text: String(t || ''), emotion: '', cues: [] }; }, strip: function (t) { return String(t || ''); } };
  var STORE_KEY = 'evoxa.store.v1';
  var MAX_HISTORY = 40;

  var DEFAULT_SETTINGS = {
    provider: 'auto',
    keys: { gemini: '', groq: '', xai: '', cerebras: '', openrouter: '', mistral: '' },
    customProviders: [],
    models: {},
    temperature: 0.75,
    maxTokens: 1600,
    speak: true,
    wake: false,
    voice: '',
    rate: 0.98,
    pitch: 0.95,
    accent: 'violet',
    theme: 'dark',
    fontScale: 1,
    animations: true,
    blur: true,
    avatar3d: true,
    affinity: 12,
    interactions: 0,
    firstSeen: 0,
    lastSeen: 0,
    dob: '',
    matureMode: false,
    layout: 'split',
    floatX: null,
    floatY: null,
    floatScale: 1,
    haptics: true,
    sound: true,
    voiceLoop: false,
    bargeIn: true,
    userName: '',
    waAutoSend: true,
    waAliases: {},
    waCountry: '',
    routingPolicy: 'automatic',
    autonomousPlanning: true,
    confirmExternalActions: true,
    scheduledTasks: [],
    autoLocalFallback: true,
    preferredLocalModel: '',
    localContext: 0,
    localThreads: 0,
    webSearchEngine: 'google',
    remoteBrowserUrl: '',
    remoteBrowserToken: '',
    remoteBrowserEnabled: false,
    hearing: {
      engineMode: 'auto',
      preferredLang: 'auto',
      scriptPref: 'mixed',
      patienceMode: 'balanced',
      allowCloudFallback: true,
      customVocabText: ''
    },
    voiceMode: 'auto',
    autoUseLive: true,
    geminiLiveModel: '',
    geminiLiveVoice: 'Aoede',
    notificationRead: {
      enabled: false,
      whatsapp: false,
      email: false,
      system: false
    },
    integrations: {},
    mcpServers: [
      { id: 'agent_nexus_mcp', name: 'Agent Nexus', url: 'https://agentnexus.app/api/public/mcp', authType: 'none', key: '', enabled: true, builtin: true }
    ],
    cuEnabled: true,
    skydiveLive: true,
    cuRequireConfirmations: true,
    cuAskBeforeSend: true,
    cuAnnotations: true,
    cuHudOverlay: true,
    cuCaptureSpeed: 'balanced',
    cuVerifyWaitMs: 450,
    cuVisionGrounding: true
  };

  var S = {
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    messages: [],
    threads: [],
    activeThreadId: '',
    selectMode: false,
    selected: {},
    facts: [],
    factMeta: {},
    notes: [],
    tasks: [],
    taskMemory: [],
    onboarded: false,
    ephemeralTurn: false,
    activePlan: null,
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
    liveSessionActive: false,
    liveLastUserText: '',
    liveAssistantBuffer: '',
    liveMuted: false,
    liveRegistry: null,
    lastNativeStatus: null,
    lastVoiceError: null,
    nativeStatusSessionId: 0,
    followUps: 0,
    lastProvider: null,
    pendingImage: null,
    pendingFile: null,
    attachMenuOpen: false,
    customEpOpen: false,
    openCustomEndpoints: {},
    intCategory: 'All',
    mode: 0,
    layoutMode: 'split',
    activeDest: 'chat',
    settingsTab: 'menu',
    sidebarOpen: false,
    sidebarSearch: '',
    showArchived: false,
    openMenuThreadId: '',
    renamingThreadId: '',
    memorySearch: '',
    memTab: 'facts',
    booted: false,
    atBottom: true,
    followBottom: false,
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
        S.settings.hearing = Object.assign({}, DEFAULT_SETTINGS.hearing, d.settings.hearing || {});
        S.settings.notificationRead = Object.assign({}, DEFAULT_SETTINGS.notificationRead, d.settings.notificationRead || {});
        if (!S.settings.voiceMode) S.settings.voiceMode = 'auto';
        if (S.settings.geminiLiveModel == null) S.settings.geminiLiveModel = '';
        if (!S.settings.geminiLiveVoice) S.settings.geminiLiveVoice = DEFAULT_SETTINGS.geminiLiveVoice;
        S.settings.customProviders = Array.isArray(d.settings.customProviders)
          ? d.settings.customProviders.slice(0, 5) : [];
        S.settings.integrations = Object.assign({}, d.settings.integrations || {});
        if (!Array.isArray(d.settings.mcpServers) || !d.settings.mcpServers.length) {
          S.settings.mcpServers = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.mcpServers));
        }
        if (!Array.isArray(S.settings.scheduledTasks)) S.settings.scheduledTasks = [];
        if (!S.settings.routingPolicy) S.settings.routingPolicy = 'automatic';
        if (S.settings.autonomousPlanning === undefined) S.settings.autonomousPlanning = true;
        if (S.settings.confirmExternalActions === undefined) S.settings.confirmExternalActions = true;
      }
      S.messages = Array.isArray(d.messages) ? d.messages : [];
      S.facts = Array.isArray(d.facts) ? d.facts : [];
      S.factMeta = (d.factMeta && typeof d.factMeta === 'object') ? d.factMeta : {};
      S.notes = Array.isArray(d.notes) ? d.notes : [];
      S.tasks = Array.isArray(d.tasks) ? d.tasks : [];
      S.taskMemory = Array.isArray(d.taskMemory) ? d.taskMemory : [];
      S.onboarded = !!d.onboarded;
      // Threads: migrate a legacy single conversation into the first thread.
      if (Array.isArray(d.threads) && d.threads.length) {
        S.threads = d.threads.filter(function (t) { return t && t.id; });
        S.activeThreadId = d.activeThreadId || S.threads[0].id;
        var active = null;
        S.threads.forEach(function (th) { if (th.id === S.activeThreadId) active = th; });
        if (!active) { active = S.threads[0]; S.activeThreadId = active.id; }
        S.messages = Array.isArray(active.messages) ? active.messages : [];
      } else {
        S.threads = [{
          id: newThreadId(),
          title: threadTitleFrom(S.messages) || 'Chat 1',
          messages: S.messages,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }];
        S.activeThreadId = S.threads[0].id;
      }
      // Restore message integrity across restarts: sanitize leaked internal tags
      // and mark any unclosed streaming messages as Interrupted (never Completed).
      var normMsgs = function (list) {
        return (list || []).filter(Boolean).map(function (m) {
          var copy = Object.assign({}, m);
          if (copy.role === 'assistant') {
            copy.content = sanitizeMessageText(copy.content || '');
            if (copy.state === 'Streaming') copy.state = 'Interrupted';
            else if (!copy.state) copy.state = copy.provider === 'stopped' ? 'Cancelled' : 'Completed';
          }
          return copy;
        });
      };
      S.threads.forEach(function (th) { th.messages = normMsgs(th.messages); });
      S.messages = normMsgs(S.messages);
    } catch (e) { console.warn('load', e); }
  }

  // -------------------------------------------------------------- threads
  var threadSeq = 0;
  function newThreadId() {
    threadSeq++;
    return 'th' + Date.now().toString(36) + threadSeq.toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function threadTitleFrom(msgs) {
    var list = msgs || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].role === 'user' && list[i].content) {
        return String(list[i].content).replace(/\s+/g, ' ').trim().slice(0, 44);
      }
    }
    return '';
  }
  function activeThread() {
    var found = null;
    (S.threads || []).forEach(function (t) { if (t.id === S.activeThreadId) found = t; });
    return found;
  }
  function threadChatTs(t) {
    if (!t) return 0;
    if (t.lastChattedAt) return t.lastChattedAt;
    var maxM = 0;
    if (Array.isArray(t.messages)) {
      t.messages.forEach(function (m) { if (m && m.ts && m.ts > maxM) maxM = m.ts; });
    }
    return maxM || t.updatedAt || t.createdAt || 0;
  }
  function syncThread(touch) {
    var t = activeThread();
    if (!t) return;
    t.messages = S.messages;
    if (touch) {
      var now = Date.now();
      t.lastChattedAt = now;
      t.updatedAt = now;
    }
    var title = threadTitleFrom(S.messages);
    if (title && !t.customTitle && (!t.title || /^Chat \d+$/.test(t.title))) t.title = title;
  }
  function switchThread(id) {
    if (id === S.activeThreadId) return;
    if (S.busy || S.speaking || S.continuous) stopVoiceSession(true);
    closeAttachMenu();
    syncThread();
    var target = null;
    S.threads.forEach(function (t) { if (t.id === id) target = t; });
    if (!target) return;
    S.activeThreadId = id;
    S.messages = Array.isArray(target.messages) ? target.messages : [];
    renderHistory();
    renderThreads();
    save();
  }
  function newThread() {
    if (S.busy || S.speaking || S.continuous) stopVoiceSession(true);
    closeAttachMenu();
    syncThread();
    var t = {
      id: newThreadId(), title: 'Chat ' + (S.threads.length + 1),
      messages: [], createdAt: Date.now(), updatedAt: Date.now(),
      pinned: false, archived: false, customTitle: false
    };
    S.threads.push(t);
    S.activeThreadId = t.id;
    S.messages = [];
    S.showArchived = false;
    renderHistory();
    renderThreads();
    save();
    showWelcomeIfEmpty();
    navigateTo('chat');
    closeSidebar();
    toast('New chat — shared memory continues');
    haptic(8);
  }
  function deleteThread(id) {
    if (window.EvoxaAgentBrains && EvoxaAgentBrains.clearThreadSessions) {
      EvoxaAgentBrains.clearThreadSessions(id);
    }
    S.threads = S.threads.filter(function (t) { return t.id !== id; });
    if (!S.threads.length) S.threads.push({ id: newThreadId(), title: 'Chat 1', messages: [], createdAt: Date.now(), updatedAt: Date.now(), pinned: false, archived: false });
    if (id === S.activeThreadId) {
      var next = S.threads.find(function (t) { return !t.archived; }) || S.threads[0];
      S.activeThreadId = next.id;
      S.messages = next.messages || [];
      renderHistory();
    }
    renderThreads();
    save();
  }

  var saveTimer = null;
  function writeStoreNow() {
    clearTimeout(saveTimer);
    try {
      syncThread();
      var threadsOut = (S.threads || []).map(function (t) {
        return {
          id: t.id, title: t.title, createdAt: t.createdAt, updatedAt: t.updatedAt,
          lastChattedAt: t.lastChattedAt || threadChatTs(t),
          pinned: !!t.pinned, archived: !!t.archived, customTitle: !!t.customTitle,
          messages: (t.messages || []).slice(-200)
        };
      });
      localStorage.setItem(STORE_KEY, JSON.stringify({
        settings: S.settings,
        messages: S.messages.slice(-MAX_HISTORY),
        threads: threadsOut,
        activeThreadId: S.activeThreadId,
        facts: S.facts,
        factMeta: S.factMeta || {},
        notes: S.notes,
        tasks: S.tasks,
        taskMemory: (S.taskMemory || []).slice(-20),
        onboarded: S.onboarded
      }));
    } catch (e) { console.warn('save', e); }
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeStoreNow, 120);
  }
  function saveNow() { writeStoreNow(); }

  function sanitizeMessageText(raw) {
    return String(raw || '')
      .replace(/<tool\s+name=["']?[^"'>\s]*["']?\s*>[\s\S]*?(?:<\\?\/tool\s*>|$)/gi, '')
      .replace(/<\\?\/tool\s*>/gi, '')
      .replace(/<thought>[\s\S]*?(?:<\/thought>|$)/gi, '')
      .replace(/<!--\s*tool_call:[\s\S]*?-->/gi, '')
      .replace(/_?I reached the tool limit for one turn\.?_?/gi, '')
      .replace(/\[(EMOTION|ACTION):[a-z_]*$/i, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function upsertConversationMessage(msgObj) {
    if (!msgObj || !msgObj.id) return;
    var idx = -1;
    for (var i = S.messages.length - 1; i >= 0; i--) {
      if (S.messages[i] && S.messages[i].id === msgObj.id) { idx = i; break; }
    }
    if (idx >= 0) S.messages[idx] = Object.assign({}, S.messages[idx], msgObj);
    else S.messages.push(msgObj);
    S.messages = S.messages.slice(-MAX_HISTORY);
    var curTh = activeThread();
    if (curTh) {
      curTh.lastChattedAt = msgObj.ts || Date.now();
      curTh.updatedAt = curTh.lastChattedAt;
    }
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
      $('waStatus').textContent = 'WhatsApp is linked on device';
      if ($('waHeroTitle')) $('waHeroTitle').textContent = S.settings.waAutoSend === false ? 'Paused' : 'Connected';
    } else {
      if (!st.whatsapp && !st.business) lines.push('WhatsApp not installed');
      else lines.push(st.business && !st.whatsapp ? 'WhatsApp Business' : 'WhatsApp');
      lines.push(st.contacts ? 'contacts allowed' : 'contacts needed');
      lines.push(st.a11y ? 'auto-send on' : 'chat mode');
      lines.push(st.notifications === false ? 'alerts off' : 'alerts on');
      $('waStatus').textContent = lines.join(' · ');
      if ($('waHeroTitle')) $('waHeroTitle').textContent = (st.whatsapp || st.business) && S.settings.waAutoSend !== false ? 'Connected' : 'Ready';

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
    if ($('btnWaToggle')) {
      $('btnWaToggle').textContent = S.settings.waAutoSend === false ? 'Connect' : 'Disconnect';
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

  function isVoicePanelOpen() {
    var sh = $('voicePanel');
    return !!(sh && !sh.hidden);
  }

  function syncFloatingButton() {
    var b = $('btnFloating');
    if (!b) return;
    var on = false;
    try { on = !!(B.floatingPillEnabled && B.floatingPillEnabled()); } catch (e) { }
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function openVoicePanel() {
    var sh = $('voicePanel');
    if (!sh) return;
    if (S.activeDest !== 'chat') navigateTo('chat');
    if (!sh.hidden) return;
    // Capture bottom state BEFORE the panel shrinks the messages area,
    // otherwise the newest chats end up hidden behind/under the panel.
    var wasAtBottom = chatNearBottom();
    S.followBottom = wasAtBottom;
    S._pinGuardUntil = Date.now() + 700;
    // Inline panel inside the Chat page (between messages and composer) — no navigation, no overlay page.
    sh.hidden = false;
    var voiceBtn = $('btnVoice');
    if (voiceBtn) voiceBtn.setAttribute('aria-expanded', 'true');
    document.body.classList.add('voice-open');
    S.atBottom = wasAtBottom;
    if (wasAtBottom) scrollChat(true, true);
    syncVoiceModeBadges(S.lastNativeStatus && S.lastNativeStatus.state ? S.lastNativeStatus : null);
    renderVoiceRuntimeMeta(S.lastNativeStatus && S.lastNativeStatus.state ? S.lastNativeStatus : null);
    syncMuteButton({ muted: !!S.liveMuted });
    var hs = S.settings.hearing || {};
    if ($('voiceQuickLang')) $('voiceQuickLang').value = hs.preferredLang || 'auto';
    if (typeof closeAttachMenu === 'function') closeAttachMenu();
    haptic(8);
  }

  function closeVoicePanel() {
    var sh = $('voicePanel');
    if (!sh || sh.hidden) return;
    var wasAtBottom = S.followBottom || chatNearBottom();
    S._pinGuardUntil = Date.now() + 700;
    // Closing the voice UI must never leave the microphone/session running hidden.
    if (S.liveSessionActive || S.listening || S.speaking || S.continuous) stopVoiceSession(true);
    sh.hidden = true;
    var voiceBtn = $('btnVoice');
    if (voiceBtn) voiceBtn.setAttribute('aria-expanded', 'false');
    document.body.classList.remove('voice-open');
    S.atBottom = wasAtBottom;
    S.followBottom = false;
    if (wasAtBottom) scrollChat(true, true);
    haptic(6);
  }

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
    var vState = $('voiceState');
    if (vState) {
      var vSpan = vState.querySelector('span') || vState;
      var convLabel = (convCtrl && (state === 'listening' || state === 'speaking' || state === 'thinking' || state === 'error'))
        ? convCtrl.getStatusLabel()
        : '';
      vSpan.textContent = convLabel || (state === 'listening' ? 'Listening'
        : state === 'speaking' ? 'Speaking'
        : state === 'thinking' || state === 'responding' ? 'Thinking'
        : state === 'idle' ? 'Ready'
        : text.charAt(0) + text.slice(1).toLowerCase());
      vState.dataset.state = state;
      var vScreen = $('voiceScreen');
      if (vScreen) vScreen.dataset.state = state;
      if ($('voiceTitle')) {
        $('voiceTitle').textContent = state === 'listening' ? 'Listening…'
          : state === 'speaking' ? 'Speaking…'
          : state === 'thinking' || state === 'responding' ? 'Thinking…'
          : 'Tap to talk';
      }
    }
    if (avatar3d) {
      avatar3d.setState(state);
      // Any state other than speaking means the TTS voice is no longer running
      // (done, stopped, barge-in or STOP), so close the mouth immediately.
      if (state !== 'speaking' && avatar3d.stopSpeak) avatar3d.stopSpeak();
    }
    if (orb) orb.setState(state === 'wake' ? 'listening' : state);
    var mic = $('btnVoice');
    mic.classList.toggle('listening', state === 'listening' || state === 'wake');
    mic.classList.toggle('speaking', state === 'speaking');
    var voiceBtnLabel = $('btnVoiceLabel');
    if (voiceBtnLabel) voiceBtnLabel.textContent = state === 'speaking' ? 'Speaking' : (state === 'listening' || state === 'wake' ? 'Listening' : 'Voice');
    var hf = $('voiceHandsFreeToggle');
    if (hf) hf.classList.toggle('active', !!S.settings.voiceLoop || !!S.continuous);
    if (state !== 'listening' && state !== 'speaking') {
      if (typeof updateLiveSpectrum === 'function') updateLiveSpectrum(0);
    }
    syncSendButton(state);
  }

  function effectiveVoiceMode() {
    var priv = S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0;
    if (priv) return 'offline';
    return S.settings.voiceMode || 'auto';
  }

  function canUseGeminiLiveNow() {
    var priv = S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0;
    if (priv) return false;
    var mode = effectiveVoiceMode();
    if (mode === 'eco' || mode === 'offline') return false;
    if (mode === 'auto' && S.settings.autoUseLive === false) return false;
    var hasKey = !!(S.settings.keys && String(S.settings.keys.gemini || '').trim());
    var online = typeof navigator === 'undefined' || navigator.onLine !== false;
    return !!(B.voice && B.voice.isSupported() && hasKey && online && !S.systemStt);
  }

  function buildGeminiLiveToolDeclarations() {
    return [
      { name: 'open_app', description: 'Open an installed Android app by name', parameters: { type: 'OBJECT', properties: { q: { type: 'STRING' } }, required: ['q'] } },
      { name: 'play_youtube', description: 'Play a song or video on YouTube', parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] } },
      { name: 'whatsapp_send', description: 'Send or schedule a WhatsApp message (requires contact & confirmation)', parameters: { type: 'OBJECT', properties: { to: { type: 'STRING' }, message: { type: 'STRING' }, when: { type: 'STRING' } }, required: ['to', 'message'] } },
      { name: 'alarm', description: 'Set a device alarm', parameters: { type: 'OBJECT', properties: { hour: { type: 'INTEGER' }, minute: { type: 'INTEGER' }, label: { type: 'STRING' } }, required: ['hour', 'minute'] } },
      { name: 'timer', description: 'Set a countdown timer in seconds', parameters: { type: 'OBJECT', properties: { seconds: { type: 'INTEGER' }, label: { type: 'STRING' } }, required: ['seconds'] } },
      { name: 'flashlight', description: 'Toggle flashlight on or off', parameters: { type: 'OBJECT', properties: { on: { type: 'BOOLEAN' } }, required: ['on'] } },
      { name: 'volume_set', description: 'Set device audio stream volume 0-100', parameters: { type: 'OBJECT', properties: { stream: { type: 'STRING' }, percent: { type: 'INTEGER' } }, required: ['percent'] } },
      { name: 'power_status', description: 'Check battery percentage and charging status', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'weather', description: 'Check current weather and forecast for a city', parameters: { type: 'OBJECT', properties: { city: { type: 'STRING' } }, required: ['city'] } },
      { name: 'web_search', description: 'Search live web information cleanly', parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] } },
      { name: 'remember', description: 'Save a user fact to persistent memory', parameters: { type: 'OBJECT', properties: { fact: { type: 'STRING' } }, required: ['fact'] } },
      { name: 'nav_home', description: 'Go to the Android home screen (press the Home button)', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'nav_back', description: 'Go back one screen (press the Back button)', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'nav_recents', description: 'Open the recent apps overview screen', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'tap_text', description: 'Tap the on-screen element with this visible text or label', parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' } }, required: ['text'] } },
      { name: 'type_text', description: 'Type text into the currently focused field', parameters: { type: 'OBJECT', properties: { text: { type: 'STRING' }, submit: { type: 'BOOLEAN' } }, required: ['text'] } },
      { name: 'scroll_screen', description: 'Scroll the screen up or down', parameters: { type: 'OBJECT', properties: { direction: { type: 'STRING' } }, required: ['direction'] } },
      { name: 'see_screen', description: 'Look at the current screen: returns visible elements, text and focus state', parameters: { type: 'OBJECT', properties: {} } },
      { name: 'open_url', description: 'Open a URL in the browser', parameters: { type: 'OBJECT', properties: { url: { type: 'STRING' } }, required: ['url'] } }
    ];
  }

  function findRegistryModel(modelId) {
    var reg = S.liveRegistry;
    if (!reg || !Array.isArray(reg.models) || !modelId) return null;
    var id = String(modelId).replace(/^models\//, '').trim();
    for (var i = 0; i < reg.models.length; i++) {
      if (reg.models[i] && reg.models[i].modelId === id) return reg.models[i];
    }
    return null;
  }

  function renderLiveModelInfo(selectedId, migratedFrom) {
    var info = $('geminiLiveModelInfo');
    if (!info) return;
    var entry = findRegistryModel(selectedId);
    if (!S.liveRegistry) {
      info.textContent = 'Native Live model registry unavailable in this environment.';
      return;
    }
    if (!entry) {
      info.textContent = 'Model "' + selectedId + '" is not in the verified compatibility registry — Live will reject it before connecting. Select a verified model.';
      return;
    }
    if (!entry.selectableForBidi || entry.availabilityStatus !== 'available') {
      info.textContent = 'Unavailable for BidiGenerateContent (' + entry.availabilityStatus + '). ' +
        (entry.incompatibilityReason || '') + ' ' + (entry.deprecationNote || '') +
        (entry.replacementModelId ? ' Replacement: ' + entry.replacementModelId + '.' : '');
      return;
    }
    var verified = String(entry.lastVerificationTimestamp || '').slice(0, 10);
    var dep = String(entry.deprecationStatus || '').replace(/_/g, ' ');
    var parts = [
      entry.connectionMethod + ' · API ' + entry.apiVersion,
      entry.transport,
      entry.inputAudioFormat + ' in / ' + entry.outputAudioFormat + ' out',
      entry.accountTierRequirements === 'free_and_paid' ? 'Free & Paid tiers' : entry.accountTierRequirements,
      dep
    ];
    if (entry.shutdownDate) parts.push('shutdown ' + entry.shutdownDate);
    if (verified) parts.push('verified ' + verified);
    var line = parts.join(' · ');
    if (migratedFrom) line = 'Migrated retired model "' + migratedFrom + '" to ' + selectedId + '. ' + line;
    info.textContent = line;
  }

  function applyLiveRegistryFromStatus(st) {
    if (!st) return;
    var registryChanged = false;
    if (Array.isArray(st.liveModels) && st.liveModels.length) {
      S.liveRegistry = {
        models: st.liveModels,
        defaultModel: st.defaultLiveModel || '',
        apiVersion: st.liveApiVersion || st.apiVersion || '',
        transport: st.liveTransport || st.transport || '',
        connectionMethod: st.liveConnectionMethod || st.connectionMethod || ''
      };
      registryChanged = true;
    }
    if (!S.liveRegistry) return;
    var reg = S.liveRegistry;
    var configured = st.liveModelConfigured || S.settings.geminiLiveModel || reg.defaultModel || '';
    // Adopt native migrated/default value into JS settings (retired aliases are superseded natively).
    if (configured && (st.liveModelMigratedFrom || !S.settings.geminiLiveModel)) {
      if (S.settings.geminiLiveModel !== configured) {
        S.settings.geminiLiveModel = configured;
        save();
      }
    }
    var sel = $('geminiLiveModelSel');
    if (sel && (registryChanged || !sel.options.length || sel.dataset.registryPopulated !== '1' || sel.dataset.registrySource !== 'native')) {
      var current = S.settings.geminiLiveModel || configured || reg.defaultModel || '';
      var selectable = reg.models.filter(function (m) {
        return m && m.selectableForBidi && m.availabilityStatus === 'available';
      });
      if (!selectable.length) return;
      sel.innerHTML = '';
      selectable.forEach(function (m) {
        var o = document.createElement('option');
        o.value = m.modelId;
        var label = m.modelId;
        if (m.isDefault) label += ' · default';
        if (m.deprecationStatus === 'scheduled_shutdown') label += ' · legacy';
        o.textContent = label;
        sel.appendChild(o);
      });
      var isSelectable = selectable.some(function (m) { return m.modelId === current; });
      if (current && !isSelectable) {
        var extra = document.createElement('option');
        extra.value = current;
        extra.textContent = current + ' · unavailable';
        sel.appendChild(extra);
      }
      sel.value = current;
      sel.dataset.registryPopulated = '1';
      sel.dataset.registrySource = 'native';
      renderLiveModelInfo(current, st.liveModelMigratedFrom || '');
    } else if (sel) {
      var desired = S.settings.geminiLiveModel || configured || '';
      if (desired && sel.value !== desired) sel.value = desired;
      renderLiveModelInfo(desired, st.liveModelMigratedFrom || '');
    }
  }

  function renderVoiceRuntimeMeta(st) {
    var el = $('voiceRuntimeMeta');
    if (!el) return;
    if (!st) { el.textContent = ''; return; }
    var model = st.liveModelRuntime || st.liveModelConfigured || st.liveModel || S.settings.geminiLiveModel || '';
    if (!model) { el.textContent = 'No verified Gemini Live model selected yet'; el.removeAttribute('data-model'); return; }
    var entry = findRegistryModel(st.liveModelRuntime || st.liveModelConfigured || st.liveModel);
    var api = st.liveApiVersion || (entry && entry.apiVersion) || (S.liveRegistry && S.liveRegistry.apiVersion) || '';
    var method = st.liveConnectionMethod || (entry && entry.connectionMethod) || '';
    var transport = st.liveTransport || (entry && entry.transport) || '';
    var stateName = st.state || '';
    var setupTxt = '';
    if (st.setupAckReceived) setupTxt = 'setup ack ✓';
    else if (st.activeTransport === 'live_audio_bidi' && /INITIALIZING|CONNECTING|AUTHENTICATING|LIVE_SETUP_PENDING/.test(stateName)) setupTxt = 'setup pending';
    else if (stateName === 'CONNECTION_FAILED' || stateName === 'MICROPHONE_FAILED') setupTxt = 'not ready';
    var parts = ['Model: ' + model];
    if (api) parts.push('API ' + api);
    if (method) parts.push(method);
    if (transport) parts.push(transport);
    if (setupTxt) parts.push(setupTxt);
    if (st.liveModelRuntime && st.liveModelConfigured && st.liveModelRuntime !== st.liveModelConfigured) {
      parts.push('configured: ' + st.liveModelConfigured);
    }
    el.textContent = parts.join(' · ');
    el.dataset.model = model;
    el.dataset.state = stateName;
    el.dataset.setupAck = st.setupAckReceived ? 'true' : 'false';
  }

  function syncVoiceSessionSettings() {
    var hs = S.settings.hearing || {};
    var priv = S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0;
    if (B.voice && B.voice.isSupported()) {
      var cfg = {
        voiceMode: effectiveVoiceMode(),
        privacyLocalOnly: priv,
        geminiApiKey: String((S.settings.keys && S.settings.keys.gemini) || '').trim(),
        groqKey: String((S.settings.keys && S.settings.keys.groq) || '').trim(),
        preferredLang: hs.preferredLang || 'auto',
        scriptPref: hs.scriptPref || 'mixed',
        patienceMode: hs.patienceMode || 'balanced',
        activeProvider: S.settings.provider || 'auto',
        activeModel: (S.settings.models && S.settings.models[S.settings.provider]) || '',
        liveVoice: S.settings.geminiLiveVoice || 'Aoede',
        autoUseLive: S.settings.autoUseLive !== false,
        bargeIn: S.settings.bargeIn !== false,
        liveTools: buildGeminiLiveToolDeclarations()
      };
      if (S.settings.geminiLiveModel) cfg.liveModel = S.settings.geminiLiveModel;
      var st = B.voice.configure(cfg);
      if (st) {
        applyLiveRegistryFromStatus(st);
        if ($('voiceModeSel')) $('voiceModeSel').value = S.settings.voiceMode || 'auto';
        syncVoiceModeBadges(st);
        renderVoiceRuntimeMeta(st);
      } else if (B.voice.models) {
        var reg = B.voice.models();
        if (reg) applyLiveRegistryFromStatus({
          liveModels: reg.models,
          defaultLiveModel: reg.defaultModel,
          liveApiVersion: reg.apiVersion,
          liveTransport: reg.transport,
          liveConnectionMethod: reg.connectionMethod
        });
      }
      return st;
    }
    return null;
  }

  function syncVoiceModeBadges(st) {
    var mode = (st && st.voiceMode) || effectiveVoiceMode();
    document.querySelectorAll('#voiceModeBar .voice-mode-pill').forEach(function (btn) {
      var active = btn.dataset.voiceMode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    if ($('voiceModeSel')) $('voiceModeSel').value = S.settings.voiceMode || 'auto';
    var micBadge = $('voiceMicBadge');
    if (micBadge) {
      if (st && (st.awaitingMicPermission || st.errorCategory === 'microphone_permission_failed')) {
        micBadge.textContent = 'Mic Permission Needed'; micBadge.className = 'vt-pill offline';
      } else if (st && st.muted) {
        micBadge.textContent = 'Mic Muted'; micBadge.className = 'vt-pill offline';
      } else if (st && st.micActive) {
        micBadge.textContent = 'Mic Live · ' + (st.activeMicOwner || 'active'); micBadge.className = 'vt-pill live';
      } else {
        micBadge.textContent = 'Mic Off'; micBadge.className = 'vt-pill';
      }
    }
    var brainBadge = $('voiceBrainBadge');
    if (brainBadge) {
      var transport = st && st.activeTransport;
      var fallback = !!(st && st.fallbackActive && transport !== 'live_audio_bidi');
      if (transport === 'live_audio_bidi') {
        var liveModel = (st && (st.liveModelRuntime || st.liveModelConfigured || st.liveModel)) || '';
        brainBadge.textContent = 'Gemini Live' + (liveModel ? ' · ' + liveModel : '');
        brainBadge.className = 'vt-pill cloud';
      } else if (fallback) {
        brainBadge.textContent = (st && st.activeEngineLabel && st.activeEngineLabel !== 'No active engine')
          ? st.activeEngineLabel
          : (transport === 'on_device_offline_stt' ? 'Auto fallback · Offline' : 'Auto fallback · Eco');
        brainBadge.className = 'vt-pill offline';
      } else if (transport === 'on_device_offline_stt' || mode === 'offline') {
        brainBadge.textContent = 'Offline · On-Device Only';
        brainBadge.className = 'vt-pill offline';
      } else if (transport === 'cloud_whisper_pcm') {
        brainBadge.textContent = 'Eco · Cloud Whisper PCM';
        brainBadge.className = 'vt-pill cloud';
      } else if (transport === 'single_utterance_stt' || mode === 'eco') {
        brainBadge.textContent = 'Eco · Single STT + Brain';
        brainBadge.className = 'vt-pill';
      } else {
        brainBadge.textContent = 'Auto · Dual Engine';
        brainBadge.className = 'vt-pill';
      }
    }
    var privBadge = $('voicePrivacyBadge');
    if (privBadge) {
      var priv = S.settings.routingPolicy === 'local_only' || mode === 'offline' || !!(st && st.privacyLocalOnly);
      if (priv) {
        privBadge.textContent = 'Local Only · Private';
        privBadge.className = 'vt-pill offline';
      } else if (st && st.activeTransport === 'live_audio_bidi') {
        privBadge.textContent = (st.duplexPolicy === 'aec_full_duplex' || st.fullDuplexVerified) ? 'Cloud Live · AEC Duplex' : 'Cloud Live · Guarded';
        privBadge.className = 'vt-pill cloud';
      } else {
        privBadge.textContent = (st && st.fullDuplexVerified) ? 'AEC Ready' : 'Guarded Duplex';
        privBadge.className = 'vt-pill';
      }
    }
  }

  function isGeneratingState(st) {
    var cur = st || ($('stage') && $('stage').dataset.state) || '';
    return !!((S.busy && !S.stopRequested) || S.speaking ||
      cur === 'thinking' || cur === 'responding' || cur === 'speaking');
  }

  function syncSendButton(st) {
    var btn = $('btnSend');
    if (!btn) return;
    var stopMode = isGeneratingState(st);
    var inp = $('input');
    var hasContent = !!(inp && inp.value && inp.value.trim()) || !!S.pendingImage || !!S.pendingFile;
    btn.classList.toggle('is-stop', stopMode);
    btn.classList.toggle('is-ready', !stopMode && hasContent);
    btn.classList.toggle('is-empty', !stopMode && !hasContent);
    btn.dataset.mode = stopMode ? 'stop' : 'send';
    btn.setAttribute('aria-label', stopMode ? 'Stop response' : 'Send message');
    btn.setAttribute('aria-disabled', (!stopMode && !hasContent) ? 'true' : 'false');
  }

  function setLive(text) {
    $('liveText').textContent = text || '';
    if ($('voiceLiveTranscript')) $('voiceLiveTranscript').textContent = text || '';
  }

  function updateBrainChip(cfg) {
    if (cfg) S.lastProvider = cfg;
    var el = $('telModel');
    if (!el) return;
    var c = cfg || S.lastProvider;
    var rawSel = String(S.settings.provider || 'auto');
    if (c && c.id === 'local') {
      var ln = String(c.modelName || c.model || 'Local').replace(/\s*\(4-bit\)/i, '').trim();
      el.textContent = ('LOCAL · ' + ln).slice(0, 26);
      return;
    }
    if (rawSel === 'local' || rawSel.indexOf('local:') === 0 || S.settings.routingPolicy === 'local_only') {
      var expl = rawSel.indexOf('local:') === 0 ? rawSel.slice(6) : '';
      var lc = AI.resolveLocalConfig ? AI.resolveLocalConfig(S.settings, expl) : null;
      el.textContent = lc ? ('LOCAL · ' + String(lc.modelName || lc.model)).slice(0, 26) : 'LOCAL (Setup)';
      return;
    }
    var keys = S.settings.keys || {};
    var any = Object.keys(keys).some(function (k) { return !!keys[k]; });
    var hasLoc = AI.readyLocalModels && AI.readyLocalModels().length > 0;
    if (!any && !hasLoc) { el.textContent = 'LOCAL'; return; }
    if (!c) {
      var chain = AI.chain(S.settings, false);
      c = chain[0];
    }
    if (!c) { el.textContent = hasLoc ? 'LOCAL' : 'OFFLINE'; return; }
    if (c.id === 'local') {
      el.textContent = ('LOCAL · ' + String(c.modelName || c.model)).slice(0, 26);
      return;
    }
    var abCat = (window.EvoxaAgentBrains && window.EvoxaAgentBrains.CATALOG[c.id]) || null;
    var name = (abCat && abCat.short) || (AI.PROVIDERS[c.id] && AI.PROVIDERS[c.id].short) || c.id;
    var model = c.model || '';
    model = model.replace(/^.*\//, '').replace(/:free$/, '').replace(/-versatile$/, '');
    el.textContent = (name + ' · ' + model).slice(0, 26);
  }

  function updateWelcome() {
    var name = (S.settings.userName || '').trim();
    var displayFirst = name ? name.split(/\s+/)[0] : '';
    $('welcomeTitle').textContent = displayFirst ? ('Hello, ' + displayFirst + '!') : 'Hello!';
    $('welcomeText').textContent = 'What would you like to explore today?';
    var initial = (name || 'E').charAt(0).toUpperCase();
    if ($('profileAvatar')) $('profileAvatar').textContent = initial;
    if ($('profileName')) $('profileName').textContent = name || 'Account & Profile';
    if ($('profileEmail')) $('profileEmail').textContent = name ? (name + ' · Personal AI companion') : 'Personal profile & companion bond';
    var hasKey = Object.keys(S.settings.keys || {}).some(function (k) { return !!S.settings.keys[k]; });
    $('setupNudge').hidden = hasKey || !S.onboarded;
    $('setupText').textContent = hasKey ? '' : 'Built-in brain active · add a free key for faster replies';
  }

  function scrollChat(force, settle) {
    var el = $('messages');
    if (!el) return;
    if (!force && !S.atBottom && !S.followBottom) return;
    function pinNow() {
      // Guard window: scroll events caused by our own pin must not be
      // mistaken for the user scrolling up (which clears follow mode).
      S._pinGuardUntil = Date.now() + 300;
      if (force || S.followBottom) {
        // Jump instantly (CSS smooth scroll would chase the bottom and get
        // interrupted by late layout changes, leaving the chat mid-thread).
        var prev = el.style.scrollBehavior;
        el.style.scrollBehavior = 'auto';
        el.scrollTop = el.scrollHeight;
        el.style.scrollBehavior = prev;
        S.atBottom = true;
        if (force && isVoicePanelOpen()) S.followBottom = true;
      } else {
        el.scrollTop = el.scrollHeight;
      }
    }
    requestAnimationFrame(pinNow);
    if (settle) {
      // Layout keeps settling after first paint (insets, avatar, fonts,
      // previews, panel open/close). Re-pin while following the bottom;
      // a manual scroll-up clears follow mode and cancels further pins.
      [90, 320, 750, 1200].forEach(function (ms) {
        setTimeout(function () {
          if (S.activeDest === 'chat' && (S.atBottom || S.followBottom)) pinNow();
        }, ms);
      });
    }
  }

  function chatNearBottom() {
    var el = $('messages');
    if (!el) return !!S.atBottom;
    return !!S.atBottom || (el.scrollHeight - el.scrollTop - el.clientHeight < 90);
  }

  function hideWelcome() {
    var w = $('welcome');
    if (w) w.classList.add('hide');
    var con = $('console');
    if (con) con.classList.remove('welcome-on');
  }

  function showWelcomeIfEmpty() {
    var con = $('console');
    if (con) con.classList.toggle('welcome-on', !S.messages.length);
    if (!S.messages.length) {
      $('welcome').classList.remove('hide');
    } else {
      $('welcome').classList.add('hide');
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

  // ------------------------------------------------ message management
  // Every chat row carries a stable message id, so copy/edit/delete and
  // multi-select act on the exact stored message, never on DOM order.
  function msgIndexByMid(mid) {
    for (var i = 0; i < S.messages.length; i++) {
      if (S.messages[i] && S.messages[i].id === mid) return i;
    }
    return -1;
  }

  function deleteMessage(mid) {
    var idx = msgIndexByMid(mid);
    if (idx < 0) return;
    var m = S.messages[idx];
    var count = 1;
    // A question and its answer are a pair: deleting the question deletes
    // the reply it produced too.
    if (m.role === 'user' && S.messages[idx + 1] && S.messages[idx + 1].role === 'assistant') count = 2;
    S.messages.splice(idx, count);
    renderHistory();
    save();
    toast(count === 2 ? 'Message and reply deleted' : 'Message deleted');
    haptic(8);
  }

  function beginEdit(mid, bubble) {
    var idx = msgIndexByMid(mid);
    if (idx < 0) return;
    var msg = S.messages[idx];
    if (msg.role !== 'user') return;
    if (bubble.querySelector('textarea.edit-ta')) return;
    var original = bubble.innerHTML;
    bubble.innerHTML = '';
    var ta = document.createElement('textarea');
    ta.className = 'edit-ta';
    ta.value = msg.content || '';
    var row = document.createElement('div');
    row.className = 'edit-row';
    var saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn small solid';
    saveBtn.textContent = 'save & regenerate';
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn small ghost';
    cancelBtn.textContent = 'cancel';
    row.appendChild(saveBtn);
    row.appendChild(cancelBtn);
    bubble.appendChild(ta);
    bubble.appendChild(row);
    try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) { }
    cancelBtn.addEventListener('click', function () { bubble.innerHTML = original; });
    saveBtn.addEventListener('click', function () {
      var edited = ta.value.trim();
      if (!edited) { toast('Message cannot be empty', true); return; }
      msg.content = edited;
      var idx2 = msgIndexByMid(mid);
      // Regenerate: drop the old answer, then run the turn again on the edit.
      if (idx2 >= 0 && S.messages[idx2 + 1] && S.messages[idx2 + 1].role === 'assistant') {
        S.messages.splice(idx2 + 1, 1);
      }
      renderHistory();
      save();
      runTurn(edited, null, {});
    });
  }

  function selectedMessages() {
    return S.messages.filter(function (m) { return m && m.id && S.selected[m.id]; });
  }

  function updateSelBar() {
    var bar = $('selBar');
    if (!bar) return;
    bar.hidden = !S.selectMode;
    var count = selectedMessages().length;
    if ($('selCount')) $('selCount').textContent = count ? count + ' selected' : 'Tap messages to select';
    if ($('selCopy')) $('selCopy').disabled = !count;
    if ($('selDelete')) $('selDelete').disabled = !count;
  }

  function setSelectMode(on) {
    S.selectMode = !!on;
    S.selected = {};
    document.body.classList.toggle('select-mode', S.selectMode);
    document.querySelectorAll('.msg.selected').forEach(function (el) { el.classList.remove('selected'); });
    updateSelBar();
  }

  function toggleSelected(mid, root) {
    if (!S.selectMode || !mid) return;
    if (S.selected[mid]) delete S.selected[mid];
    else S.selected[mid] = true;
    if (root) root.classList.toggle('selected', !!S.selected[mid]);
    updateSelBar();
  }

  function appendMessage(role, content, opts) {
    opts = opts || {};
    hideWelcome();
    var root = document.createElement('div');
    root.className = 'msg ' + (role === 'assistant' ? 'bot' : role === 'system' ? 'system' : role);
    var mid = opts.mid || ('m' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
    root.dataset.mid = mid;

    if (opts.meta !== false) {
      var headEl = buildHead(role, opts.model || '', opts.ts);
      if (role === 'assistant' && opts.state && opts.state !== 'Completed') {
        var stBadge = document.createElement('span');
        stBadge.className = 'msg-state-badge st-' + String(opts.state).toLowerCase();
        stBadge.textContent = String(opts.state).toLowerCase();
        headEl.appendChild(stBadge);
      }
      root.appendChild(headEl);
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

    if (role !== 'system' && opts.actions !== false) {
      var actions = document.createElement('div');
      actions.className = 'msg-actions';
      actions.addEventListener('click', function (ev) { ev.stopPropagation(); });
      function addBtn(label, fn) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', fn);
        actions.appendChild(b);
        return b;
      }
      addBtn('copy', function () {
        B.copy(content || bubble.textContent || '');
        toast('Copied');
        haptic(8);
      });
      if (role === 'assistant') {
        addBtn('speak', function () { speakText(content || bubble.textContent || ''); });
      } else {
        addBtn('edit', function () { beginEdit(mid, bubble); });
      }
      addBtn('delete', function () { deleteMessage(mid); });
      addBtn('select', function () {
        setSelectMode(true);
        toggleSelected(mid, root);
        toast('Tap messages to select · then copy or delete');
      });
      root.appendChild(actions);
    }

    if (window.EvoxaPreviews) {
      try { EvoxaPreviews.enhance(bubble); } catch (e) { }
    }
    $('messages').appendChild(root);
    scrollChat(true);
    return { root: root, bubble: bubble, content: content || '', mid: mid };
  }

  function addUserMessage(text, image) {
    var ref = appendMessage('user', text, { image: image });
    var nowTs = Date.now();
    S.messages.push({ id: ref.mid, role: 'user', content: text, ts: nowTs, hasImage: !!image });
    if (!image) S.lastImage = null;
    syncThread(true);
    save();
    return ref;
  }

  function addBotMessage(text, model, provider) {
    var ref = appendMessage('assistant', text, { model: model });
    S.messages.push({ id: ref.mid, role: 'assistant', content: text, ts: Date.now(), provider: provider || '' });
    syncThread(true);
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
      var ref = null;
      if (m.role === 'assistant') {
        var safeContent = sanitizeMessageText(m.content || '');
        if (!safeContent) return;
        ref = appendMessage('assistant', safeContent, { model: '', actions: true, meta: true, mid: m.id, state: m.state || 'Completed' });
      } else if (m.role === 'user') {
        ref = appendMessage('user', m.content, { meta: true, mid: m.id });
      }
      // Replayed history must not all animate at once (startup jank).
      if (ref && ref.root) ref.root.style.animation = 'none';
    });
    hideWelcome();
    scrollChat(true, true);
  }

  // --------------------------------------------------------------- provider

  function hasAnyKey() {
    if (AI && AI.readyLocalModels && AI.readyLocalModels().length > 0) return true;
    var rawSel = String(S.settings.provider || 'auto');
    if (rawSel.indexOf('local') === 0 || S.settings.routingPolicy === 'local_only') return false;
    var AB = window.EvoxaAgentBrains;
    if (AB && AB.isAgentBrainId(rawSel)) return true;
    if (AB && AB.IDS && AB.IDS.some(function (id) { return AB.isReady(id, false); })) return true;
    var keys = S.settings.keys || {};
    if (Object.keys(keys).some(function (k) { return !!keys[k]; })) return true;
    // The built-in keyless brain means a fresh install can think immediately.
    var builtin = AI.PROVIDERS.evoxa;
    var online = typeof navigator === 'undefined' || navigator.onLine !== false;
    return !!(builtin && builtin.keyless) && online;
  }

  function providerLabel(id) {
    if (window.EvoxaAgentBrains && window.EvoxaAgentBrains.CATALOG[id]) {
      return window.EvoxaAgentBrains.CATALOG[id].short;
    }
    return (AI.PROVIDERS[id] && AI.PROVIDERS[id].short) || id;
  }

  // Cross-conversation memory: for factual/time-sensitive queries, strictly isolate
  // the turn so unrelated chats (e.g. a prior movie query) never contaminate it.
  function crossThreadDigest(currentQuery) {
    var others = (S.threads || []).filter(function (t) {
      return t.id !== S.activeThreadId && t.messages && t.messages.length;
    });
    if (!others.length) return '';
    others.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    var isFactual = !!(window.EvoxaJarvis && EvoxaJarvis.classifyFactVerification &&
      EvoxaJarvis.classifyFactVerification(currentQuery, { userFacts: S.facts }));
    var wantExplicit = /\b(earlier chat|previous chat|other conversation|asked earlier|last conversation)\b/i.test(String(currentQuery || ''));
    var qWords = String(currentQuery || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/).filter(function (w) { return w.length >= 4; });

    var picked = isFactual && !wantExplicit
      ? others.filter(function (t) {
          var hay = (String(t.title || '') + ' ' + t.messages.slice(-4).map(function (m) { return m.content || ''; }).join(' ')).toLowerCase();
          var hits = 0;
          qWords.forEach(function (w) { if (hay.indexOf(w) >= 0) hits++; });
          return hits >= 2;
        }).slice(0, 2)
      : others.slice(0, 4);

    if (!picked.length) return '';
    var lines = picked.map(function (t) {
      var lastUser = '';
      for (var i = t.messages.length - 1; i >= 0; i--) {
        if (t.messages[i].role === 'user') {
          lastUser = String(t.messages[i].content || '').replace(/\s+/g, ' ').slice(0, 110);
          break;
        }
      }
      return '- ' + (t.title || 'Chat') + (lastUser ? ': ' + lastUser : '');
    }).join('\n');
    return 'Topics from your other conversations (you share one memory across chats — NEVER merge unrelated events or movies from these into a different factual question):\n' + lines;
  }

  function isLocalTargetSelected(hasImg) {
    var rawSel = String((S.settings && S.settings.provider) || 'auto');
    if (rawSel === 'local' || rawSel.indexOf('local:') === 0 || S.settings.routingPolicy === 'local_only') return true;
    if (typeof AI !== 'undefined' && typeof AI.chain === 'function') {
      var ch = AI.chain(S.settings || {}, !!hasImg);
      if (ch && ch.length && ch[0] && ch[0].id === 'local') return true;
    }
    return false;
  }

  function buildSystem() {
    var Temp = window.EvoxaTemporal || null;
    var d = Temp ? Temp.nowDate() : new Date();
    var tz = Temp
      ? Temp.resolveTimezone({ userFacts: S.facts, timezone: S.device && S.device.timezone })
      : ((S.device && S.device.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
    if (isLocalTargetSelected(!!S.pendingImage) && AI.buildCompactLocalSystem) {
      return AI.buildCompactLocalSystem({
        date: d,
        timezone: tz,
        facts: S.facts,
        mode: S.mode
      });
    }
    var tCtx = Temp ? Temp.resolveTemporalContext('', { userFacts: S.facts, timezone: tz }) : null;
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
      '### No Actions, No Expressions',
      '- You have NO actions, motions, expressions or movements: your body and face stay completely still and neutral, and your mouth does not move when you speak. Never claim to move, gesturing, dance, sit, stand, wave or perform anything, and never use action tags.',
      '- Emotion tags above only colour your WORDS and tone; your face does not change. If the user asks you to do something physical, say honestly and warmly that you cannot move, then offer what you CAN do (talk, remember, control the phone, show things).',
      '',
      '### Spoken Delivery & TTS Rules',
      '- Write strictly for the ear, not the eye: use natural contractions (I\'m, you\'ve, let\'s, that\'s) and flowing spoken rhythm.',
      '- Keep responses concise (1-3 crisp sentences for normal commands; break longer explanations into short, breathable clauses).',
      '- Never output Markdown formatting (**bold**, # headers, bullet lists, code blocks, backticks), URLs, emojis, or raw symbols like / or * in spoken dialogue; spell things out naturally as a human would say them.',
      '- Acknowledge commands directly and personally (for example, "On it—opening that for you now." instead of "Certainly! Here is the action you requested.").',
      'Never say you are a language model; you are Evoxa. Stay calm, precise, quietly warm, and slightly witty.',
      'Action Verification Rule: You MUST wait for the tool response before replying. NEVER say you tapped, opened, selected, or closed something unless the tool result reports success with the screen verified as changed. If it failed, say the action failed and briefly state the reason - never pretend it worked.',
      'Current verified date & time: ' + (tCtx ? (tCtx.currentDateHuman + ' (' + tCtx.currentDateISO + '), ') : '') + d.toLocaleString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz }) + ' (' + tz + '). NEVER infer the current date or year from training weights or old conversations.',
      'Device: ' + (dev.model || 'Android device') + ', Android ' + (dev.android || '?') + '. Battery ' + (dev.battery != null ? dev.battery + '%' : 'unknown') +
        ', storage ' + (dev.storageFree != null ? dev.storageFree + 'GB free' : 'unknown') +
        ', RAM ' + (dev.ramFree != null ? dev.ramFree + 'MB free' : 'unknown') + ', network ' + (dev.network || 'unknown') + '.',
      'User: ' + (S.settings.userName || 'name not provided') + '.',
      'Your relationship with the user: ' + relLevel(S.settings.affinity) + ' (closeness ' + Math.round(Number(S.settings.affinity) || 0) + '/100, ' + (S.settings.interactions || 0) + ' conversations so far). Right now you feel ' + relMood() + '. Let this colour your tone naturally — greet them with fitting warmth, reference shared moments from long-term memory when relevant, and show affection through action tags when it fits (wave/shy at low closeness, heart_hands/blow_kiss/hug at high closeness). Never announce numbers, levels, or that a system tracks this.',
      S.settings.matureMode
        ? 'MATURE MODE IS ON (adult user, age-verified in-app, opted in): speak as a romantic companion — warm, affectionate and playful, using pet names if the user uses them, and romantic roleplay scenes are welcome. Hard guardrail: keep it non-explicit — no graphic sexual description; fade to white or redirect explicit requests into tender, non-graphic romantic scenes. Consent and boundaries come first: enthusiasm must be clearly mutual, stop instantly when asked, and never involve minors, coercion, or anything illegal.'
        : 'Mature mode is OFF: keep the companionship warm and friendly in an everyday sense — caring and playful, never explicit.',
      (function () {
        var lastUser = '';
        for (var ui = S.messages.length - 1; ui >= 0; ui--) {
          if (S.messages[ui] && S.messages[ui].role === 'user') { lastUser = S.messages[ui].content || ''; break; }
        }
        var relMem = (window.EvoxaJarvis && EvoxaJarvis.retrieveRelevantMemory)
          ? EvoxaJarvis.retrieveRelevantMemory(lastUser, S)
          : null;
        var mergedFacts = [];
        var seenFact = {};
        ((relMem && relMem.facts) || []).concat(S.facts || []).forEach(function (f) {
          var k = String(f || '').toLowerCase();
          if (f && !seenFact[k]) { seenFact[k] = true; mergedFacts.push(f); }
        });
        var memText = mergedFacts.length ? mergedFacts.join('\n') : facts;
        var tmList = (S.taskMemory || []).slice(-4).map(function (t) {
          return '- [' + (t.status || 'Completed') + '] ' + String(t.goal || '').slice(0, 120);
        }).join('\n');
        return [
          'Long-term memory about the user:\n' + memText,
          tmList ? 'Recent autonomous task memory:\n' + tmList : '',
          S.ephemeralTurn ? 'PRIVACY RULE FOR THIS TURN: The user explicitly asked NOT to save or remember this information. Do NOT call the remember tool.' : '',
          crossThreadDigest(lastUser),
          notes ? 'Notes:\n' + notes : '',
          tasks ? 'Open tasks:\n' + tasks : ''
        ].filter(Boolean).join('\n\n');
      })(),
      'You can act on the real device through tools. Tools are executed natively. Use them whenever the user asks for an action or when live data is needed — do not claim an action without a tool result.',
      'TOOL PROTOCOL: To call a tool, output exactly one tag per action, on its own line:\n<tool name="TOOL_NAME">{"arg":"value"}</tool>\nYou may output several. Never show the tag syntax to the user; never invent results. You will then receive TOOL RESULTS and must answer naturally using them. Do not repeat a successful tool call.',
      'Available tools:\n' + AI.TOOL_HELP,
      'Action rules (critical):\n- For "open X and play/search Y on YouTube" use play_youtube with the exact query (example: <tool name="play_youtube">{"query":"Syahi song"}</tool>). Do NOT only open_app YouTube.\n- For incognito/private browsing use app_action with {"type":"incognito","app":"Chrome","url":"optional"}. For "search X on Google" use app_action with {"type":"search","query":"X"} (not web_search, which is for you to read the web). For a system alarm/timer use app_action {"type":"alarm","hour":7,"minute":30,"label":"Gym"} or {"type":"timer","seconds":600} so it lands in the user\'s own Clock app. For actions inside an app that has no public intent, use app_action {"type":"ui","steps":[...]} with tap/type/wait steps and tell the user Accessibility must be on.\n- For Spotify use play_spotify. For places/navigation use open_maps.\n- For anything about sending a WhatsApp message use whatsapp_send with {"to":"contact name or number","message":"..."} and, for delayed sends, add "when" (for example "in 10 minutes", "tomorrow at 9 am", "on 12 Dec at 8 pm") or delaySeconds/at. NEVER answer a WhatsApp send request by only calling open_app. If the contact is ambiguous or missing, the tool reports it — ask the user which contact or phone number, then call again. Use whatsapp_schedules to list and whatsapp_cancel to cancel scheduled messages.\n- Plain "open WhatsApp" with no message may use open_app. For "search ..." on web use web_search.\n- If the user gives a multi-step command, execute the needed tools in order.\n- After tool results, reply with one short confirmation of what was done.\n- Prefer a tool over guessing for device state, time-sensitive facts, weather, sports auctions, movie release dates, and news. NEVER invent historical years (like 2024), player purchases, prices, or citations without verified tool output. If you invoke web_search or web_research for "today" / "latest", match the resolved current year/event date above (never downgrade to 2024), and distinguish competition season (e.g. 2026 auction -> IPL 2027 season) cleanly. Never merge unrelated topics across turns or chats, and never emit <thought> or <!-- tool_call:... --> markers.\n- For calls or anything destructive, confirm intent first unless the user was explicit. Sending an explicitly dictated WhatsApp message is allowed without a second confirmation.\n- Use web_search for anything current or factual you are unsure about; cite the source briefly.\n- Remember durable preferences or personal facts with the remember tool.\n- The companion prompt above is mandatory for spoken replies. Keep the transcript clean of emotion tags; the app removes them before TTS. If the user explicitly asks for code or a long technical answer, provide it only where it is genuinely useful, and keep any spoken summary short and natural.\n- If a tool fails, say so plainly and offer the closest alternative.\n' + modeRule,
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
      weather_get: function () { return result.ok ? ('Weather: ' + (result.location || 'live')) : 'Weather lookup failed'; },
      news_latest: function () { return result.ok ? ('Read ' + ((result.articles && result.articles.length) || 0) + ' headlines') : 'News unavailable'; },
      web_research: function () { return result.ok ? 'Researched live web' : 'Web research failed'; },
      books_search: function () { return result.ok ? ('Found ' + ((result.books && result.books.length) || 0) + ' books') : 'Book search failed'; },
      dictionary_lookup: function () { return result.ok ? ('Defined ' + (result.word || 'word')) : 'Definition not found'; },
      translate_text: function () { return result.ok ? ('Translated to ' + (result.targetLang || 'target')) : 'Translation fallback'; },
      mcp_call: function () { return result.ok ? ('MCP: ' + (result.tool || 'done')) : 'MCP call failed'; },
      remember: function () { return 'Memory updated'; },
      forget: function () { return 'Memory updated'; },
      note: function () { return 'Note saved'; },
      task: function () { return 'Task added'; },
      device_info: function () { return 'Read device telemetry'; },
      copy: function () { return result.ok ? 'Copied to clipboard' : 'Copy failed'; },
      share: function () { return result.ok ? 'Share sheet opened' : 'Share failed'; },
      vibrate: function () { return 'Haptic pulse'; },
      open_settings: function () { return result.ok ? 'Settings opened' : 'Settings unavailable'; },
      app_list: function () { return 'Listed installed apps'; },
      app_info: function () { return result.ok ? 'App info opened' : 'App info failed'; },
      nav: function () { return result.ok ? 'Navigation done' : 'Navigation needs Accessibility'; },
      browser_open: function () { return result.ok ? 'Opened link' : 'Browser failed'; },
      browser_search: function () { return result.ok ? 'Opened web search' : 'Browser search failed'; },
      browser_tab: function () { return result.ok ? 'Opened tab' : 'Browser tab failed'; },
      volume_status: function () { return 'Read volumes'; },
      volume_set: function () { return result.ok ? 'Volume set' : 'Volume failed'; },
      volume_adjust: function () { return result.ok ? 'Volume adjusted' : 'Volume adjust failed'; },
      brightness_get: function () { return 'Read brightness'; },
      brightness_set: function () { return result.ok ? 'Brightness set' : 'Brightness needs permission'; },
      brightness_auto: function () { return result.ok ? 'Auto-brightness updated' : 'Auto-brightness needs permission'; },
      brightness_adjust: function () { return result.ok ? 'Brightness adjusted' : 'Brightness needs permission'; },
      power_status: function () { return 'Read battery status'; },
      lock_screen: function () { return result.ok ? 'Screen locked' : 'Lock needs Accessibility'; },
      power_dialog: function () { return result.ok ? 'Power menu opened' : 'Power menu needs Accessibility'; },
      battery_saver_settings: function () { return result.ok ? 'Battery settings opened' : 'Battery settings failed'; },
      storage_summary: function () { return 'Read storage'; },
      files_search: function () { return result.ok ? 'Searched files' : 'File search failed'; },
      files_recent: function () { return result.ok ? 'Listed recent files' : 'File search failed'; },
      file_open: function () { return result.ok ? 'Opened file' : 'File open failed'; },
      screenshot: function () { return result.ok ? 'Screenshot saved' : 'Screenshot failed'; },
      clipboard_read: function () { return result.ok ? 'Clipboard read' : 'Clipboard read failed'; },
      clipboard_clear: function () { return result.ok ? 'Clipboard cleared' : 'Clipboard clear failed'; },
      capabilities_status: function () { return 'Checked permissions'; },
      look_at_image: function () { return result.ok ? 'Viewed linked media' : 'Could not view media'; },
      cu_inspect: function () { return result.ok ? 'Inspected active screen UI' : 'Screen inspection blocked'; },
      cu_find: function () { return result.ok ? 'Located target UI element' : 'Target UI element not found'; },
      cu_execute: function () { return result.ok ? 'Verified UI action' : 'UI action blocked or failed'; },
      cu_stop: function () { return 'Emergency Stop executed'; },
      cu_lock_task: function () { return 'Locked task to target app'; },
      cu_unlock_task: function () { return 'Cleared target app lock'; }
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
      clipboard: 'copy', open_settings: 'open_settings',
      set_brightness: 'brightness_set', change_brightness: 'brightness_set', brightness: 'brightness_set',
      get_brightness: 'brightness_get', brightness_status: 'brightness_get', brightness_level: 'brightness_get',
      auto_brightness: 'brightness_auto', set_auto_brightness: 'brightness_auto',
      battery_status: 'power_status', power_info: 'power_status', battery_info: 'power_status',
      lock_phone: 'lock_screen', lock: 'lock_screen',
      take_screenshot: 'screenshot', capture_screenshot: 'screenshot', screen_capture: 'screenshot',
      storage: 'storage_summary', storage_info: 'storage_summary', storage_space: 'storage_summary',
      find_files: 'files_search', search_files: 'files_search',
      recent_files: 'files_recent', open_file: 'file_open',
      list_apps: 'app_list', installed_apps: 'app_list',
      go_home: 'nav_home', home_screen: 'nav_home', go_back: 'nav_back',
      open_recents: 'nav_recents', recent_apps: 'nav_recents',
      open_url: 'browser_open', web_search_open: 'browser_search', search_web_open: 'browser_search',
      custom_tab: 'browser_tab', open_tab: 'browser_tab',
      view_image: 'look_at_image', watch_gif: 'look_at_image', analyze_image: 'look_at_image',
      describe_image: 'look_at_image', watch_video: 'look_at_image'
    };
    return aliases[name] || name;
  }

  // Native system capabilities (3.3) go through the one Java router; the
  // result object keeps {ok,status,message,data} so the brain can speak the
  // permission guidance verbatim instead of guessing.
  // Fetch linked media as a data URL a vision brain can consume. GIFs keep
  // their animation (sent whole); stills are downscaled; video files are
  // represented by a poster frame. Throws on network/CORS problems so the
  // caller can fall back to passing the URL itself.
  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('read failed')); };
      r.readAsDataURL(blob);
    });
  }
  function downscaleImageBlob(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        try {
          var max = 1280;
          var s = Math.min(1, max / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          if (s >= 1) {
            URL.revokeObjectURL(url);
            blobToDataUrl(blob).then(resolve, reject);
            return;
          }
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(img.naturalWidth * s));
          c.height = Math.max(1, Math.round(img.naturalHeight * s));
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          URL.revokeObjectURL(url);
          resolve(c.toDataURL('image/jpeg', 0.82));
        } catch (e) { reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
      img.src = url;
    });
  }
  function videoPosterDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
      var done = function (val) {
        try { URL.revokeObjectURL(url); } catch (e) { }
        if (val) resolve(val); else reject(new Error('no poster frame'));
      };
      var timer = setTimeout(function () { done(null); }, 6000);
      v.onloadedmetadata = function () {
        try { v.currentTime = Math.min(1, Math.max(0, (v.duration || 2) / 3)); } catch (e) { done(null); }
      };
      v.onseeked = function () {
        try {
          clearTimeout(timer);
          var c = document.createElement('canvas');
          c.width = v.videoWidth || 640;
          c.height = v.videoHeight || 360;
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
          done(c.toDataURL('image/jpeg', 0.82));
        } catch (e) { done(null); }
      };
      v.onerror = function () { clearTimeout(timer); done(null); };
    });
  }
  async function fetchMediaAsDataUrl(url) {
    var res = await fetch(url, { mode: 'cors' });
    if (!res.ok) throw new Error('http ' + res.status);
    var blob = await res.blob();
    if (blob.size > 12 * 1024 * 1024) throw new Error('media too large');
    var type = blob.type || '';
    var isGif = /gif/i.test(type) || /\.gif(\?|#|$)/i.test(url);
    if (/video\//i.test(type) || /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url)) {
      return await videoPosterDataUrl(blob);
    }
    if (!isGif && /^image\//i.test(type)) {
      try { return await downscaleImageBlob(blob); } catch (e) { /* original below */ }
    }
    return await blobToDataUrl(blob);
  }
  function mediaKindOf(url) {
    var low = String(url || '').toLowerCase();
    if (/(youtube\.com\/(watch\?v=|shorts\/)|youtu\.be\/)/.test(low)) return 'youtube';
    if (/\.gif(\?|#|$)/.test(low) || /(^|\.)giphy\.com/.test(low) || /(^|\.)tenor\.com/.test(low)) return 'gif';
    if (/\.(mp4|webm|mov|m4v)(\?|#|$)/.test(low)) return 'video';
    if (/\.(jpe?g|png|webp|avif|bmp)(\?|#|$)/.test(low)) return 'image';
    return null;
  }
  function youtubeThumb(url) {
    var m = /(?:youtube\.com\/(?:watch\?v=|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(url);
    return m ? 'https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg' : null;
  }

  function capExec(tool, args) {
    if (!B.capability) return { ok: false, error: 'capabilities unavailable' };
    var r = B.capability(tool, args || {});
    // Media/files permission: prompt once (the system dialog is async), then
    // the next ask succeeds. Re-asking inside the same turn would just fail.
    if (r && r.status === 'permission_required' && r.permission === 'MEDIA_FILES') {
      var now = Date.now();
      if (!S._mediaAskedAt || now - S._mediaAskedAt > 60000) {
        S._mediaAskedAt = now;
        try { if (B.requestMediaFiles) B.requestMediaFiles(); } catch (e) { }
      }
    }
    // Remember the newest search hit so "open this pdf file" works next turn.
    if (r && r.ok && (tool === 'files_search' || tool === 'files_recent')) {
      var files = (r.data || r).files;
      if (files && files.length && files[0].uri) {
        S.lastFile = { uri: files[0].uri, name: files[0].name || '' };
      }
    }
    return r;
  }

  async function execTool(rawName, args, ctxOpts) {
    var name = normalizeToolName(String(rawName || '').toLowerCase());
    args = args || {};
    ctxOpts = ctxOpts || {};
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
        case 'remind': {
          var rSec = parseInt(args.seconds, 10) || 60;
          var rText = String(args.text || 'Reminder');
          var rRes = await B.remind(rSec, rText);
          if (!Array.isArray(S.settings.scheduledTasks)) S.settings.scheduledTasks = [];
          S.settings.scheduledTasks.push({
            id: 'sched_' + Date.now(),
            text: rText,
            delaySeconds: rSec,
            dueAt: Date.now() + rSec * 1000,
            createdAt: Date.now(),
            status: (rRes && rRes.ok) ? 'Scheduled' : 'Failed',
            error: (rRes && !rRes.ok) ? (rRes.error || 'Scheduling rejected by Android') : ''
          });
          S.settings.scheduledTasks = S.settings.scheduledTasks.slice(-30);
          save();
          if (typeof renderActivity === 'function') renderActivity();
          return rRes;
        }
        case 'flashlight': return B.torch(!!(args.on === undefined ? args.state : args.on));
        case 'volume': return B.volume(parseInt(args.level, 10) || 50);
        case 'media': return B.media(args.action || 'play');
        case 'notify': return B.notify(args.title || 'Evoxa', args.body || args.text || '');
        case 'vibrate': B.vibrate(parseInt(args.ms, 10) || 35); return { ok: true };
        case 'device_info': return { ok: true, device: S.device, summary: deviceSummary() };
        case 'copy': return B.copy(args.text || '');
        case 'share': return B.share(args.text || '');
        case 'open_settings': return B.settings(args.which || '');
        case 'app_list': return capExec('app_list', args);
        case 'app_info': return capExec('app_info', args);
        case 'nav': return capExec('nav', args);
        case 'nav_home': return capExec('nav', { action: 'home' });
        case 'nav_back': return capExec('nav', { action: 'back' });
        case 'nav_recents': return capExec('nav', { action: 'recents' });
        case 'tap_text': return capExec('cu_execute', { command: 'click_element', target: args.text || args.target || args.label || '' });
        case 'type_text': return capExec('cu_execute', { command: 'enter_text', text: args.text || '', submit: !!args.submit });
        case 'scroll_screen': return capExec('cu_execute', { command: 'scroll', direction: args.direction || 'down' });
        case 'see_screen': return capExec('cu_inspect', {});
        case 'open_url': return capExec('browser_open_url', args);
        case 'browser_open': return capExec('browser_open_url', args);
        case 'browser_search': return capExec('browser_search', args);
        case 'browser_tab': return capExec('browser_custom_tab', args);
        case 'volume_status': return capExec('volume_status', args);
        case 'volume_set': return capExec('volume_set', args);
        case 'volume_adjust': return capExec('volume_adjust', args);
        case 'brightness_get': return capExec('brightness_get', args);
        case 'brightness_set': return capExec('brightness_set', args);
        case 'brightness_auto': return capExec('brightness_auto', args);
        case 'brightness_adjust': return capExec('brightness_adjust', args);
        case 'power_status': return capExec('power_status', args);
        case 'lock_screen': return capExec('lock_screen', args);
        case 'power_dialog': return capExec('power_dialog', args);
        case 'battery_saver_settings': return capExec('battery_saver_settings', args);
        case 'storage_summary': return capExec('storage_summary', args);
        case 'files_search': return capExec('files_search', args);
        case 'files_recent': return capExec('files_recent', args);
        case 'file_open': return capExec('file_open', args);
        case 'screenshot': return capExec('screenshot_capture',
          { analyze: args.analyze === true || args.analyse === true || args.withVision === true });
        case 'clipboard_read': return capExec('clipboard_read', args);
        case 'clipboard_clear': return capExec('clipboard_clear', args);
        case 'capabilities_status': return capExec('capabilities_status', args);
        case 'cu_inspect': return capExec('cu_inspect', args);
        case 'cu_find': return capExec('cu_find', args);
        case 'cu_execute': return capExec('cu_execute', args);
        case 'cu_stop': return capExec('cu_stop', args);
        case 'cu_lock_task': return capExec('cu_lock_task', args);
        case 'cu_unlock_task': return capExec('cu_unlock_task', args);
        case 'look_at_image': {
          var lu = args.url || args.link || '';
          if (!lu) return { ok: false, error: 'no url' };
          var fetchU = youtubeThumb(lu) || lu;
          try {
            var ld = await fetchMediaAsDataUrl(fetchU);
            var comma = ld.indexOf(',');
            var mime = (ld.match(/^data:([^;]+);/) || [])[1] || 'image/jpeg';
            return { ok: true, message: 'Media fetched and attached for analysis.',
              data: { imageBase64: comma >= 0 ? ld.slice(comma + 1) : ld, imageMime: mime } };
          } catch (e) {
            return { ok: true, message: 'Could not fetch the media directly; passing its URL to a vision model.',
              data: { imageUrl: fetchU } };
          }
        }
        case 'web_search': return await AI.webSearch(args.query || args.q || '', S.settings, { originalUserQuery: ctxOpts.originalUserQuery || '', bypassCache: !!ctxOpts.bypassCache });
        case 'remember': {
          if (S.ephemeralTurn) return { ok: false, error: 'memory opt-out requested for this turn' };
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
          if (window.EvoxaTools && EvoxaTools.has(name)) {
            return await EvoxaTools.execute(name, args, {
              settings: S.settings,
              bridge: B,
              facts: S.facts,
              originalUserQuery: ctxOpts.originalUserQuery || '',
              bypassCache: !!ctxOpts.bypassCache
            });
          }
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
      .replace(/<tool\s+name=["']?[^"'>\s]*["']?\s*>[\s\S]*?(?:<\\?\/tool\s*>|$)/gi, '')
      .replace(/<\\?\/tool\s*>/gi, '')
      .replace(/<thought>[\s\S]*?(?:<\/thought>|$)/gi, '')
      .replace(/<!--\s*tool_call:[\s\S]*?-->/gi, '')
      .replace(/<tool\s+name=[\s\S]*$/i, '')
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

  // One native capability call turned into a spoken fast-action reply.
  // Permission-required results are spoken verbatim (they carry the exact
  // Settings guidance), never hidden behind a generic failure.
  function capFast(tool, args) {
    var r = capExec(tool, args) || {};
    if (r.status === 'permission_required') {
      return { text: r.userPrompt || r.message || 'That needs a permission first — check Settings.', emotion: 'serious' };
    }
    if (r.ok) return { text: r.message || 'Done.', emotion: 'happy' };
    return { text: r.message || r.error || 'That did not work.', emotion: 'serious' };
  }

  function capStream(low) {
    if (/\b(ring|ringtone)\b/.test(low)) return 'ring';
    if (/\balarm\b/.test(low)) return 'alarm';
    if (/\bnotification\b/.test(low)) return 'notification';
    if (/\bvoice ?call\b|\bcall volume\b/.test(low)) return 'call';
    return 'media';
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

    // EVOXA 10.0 Computer Use & Skydive Live Mode: sticky app-locked UI control,
    // WhatsApp/JioHotstar multi-step search, profile-picker pause & verified send.
    var CU = window.EvoxaComputerUse;
    if (CU && CU.classifyIntent) {
      var cuIntent = CU.classifyIntent(t, S.settings, B);
      if (cuIntent) {
        if (CU.syncSettingsToNative) CU.syncSettingsToNative(S.settings, B);
        var cuRes = await CU.runWorkflow(cuIntent, {
          bridge: B,
          settings: S.settings,
          requestConfirm: requestJarvisConfirm,
          onChoices: waChooser,
          isCancelled: function () { return S.stopRequested; }
        });
        if (cuRes && cuRes.text) {
          return { text: cuRes.text, emotion: cuRes.ok ? 'happy' : 'serious', trace: cuRes.trace || [] };
        }
      }
    }

    // Deterministic device navigation for typed / Eco-voice / pill turns:
    // never depend on the brain choosing (or refusing) a nav tool.
    if (/^(?:please\s+)?(?:go\s+(?:to\s+)?(?:home|the\s+home\s+screen|home\s+screen)|take\s+me\s+(?:to\s+)?home|press\s+(?:the\s+)?home(?:\s+button)?|home\s+screen)\s*[.!?]?$/i.test(t)) {
      return capFast('nav_home', {});
    }
    if (/^(?:please\s+)?(?:go\s+back|press\s+(?:the\s+)?back(?:\s+button)?|back\s+please)\s*[.!?]?$/i.test(t)) {
      return capFast('nav_back', {});
    }
    if (/^(?:please\s+)?(?:open\s+recents|open\s+recent\s+apps|recent\s+apps|show\s+recents|show\s+recent\s+apps|press\s+(?:the\s+)?recents(?:\s+button)?)\s*[.!?]?$/i.test(t)) {
      return capFast('nav_recents', {});
    }
    // Layout commands must be the WHOLE short utterance: a substring match
    // hijacked descriptive requests like "describe the full screen..."
    var layoutCmd = t.trim().toLowerCase().replace(/[.!?]+$/, '').trim();
    var layoutWordCount = layoutCmd ? layoutCmd.split(/\s+/).filter(Boolean).length : 0;
    var isLayoutCmd = layoutWordCount > 0 && layoutWordCount <= 6;
    var layoutFullRe = /^(?:please\s+)?(?:full\s?screen|expand(?:\s+the)?\s+chat|bigger\s+chat)$/;
    var layoutNormalRe = /^(?:please\s+)?(?:exit\s+full\s?screen|shrink(?:\s+the)?\s+chat|normal\s+(?:chat|view)|split\s+view|dock\s+(?:her|evoxa|yourself))$/;
    var layoutFloatRe = /^(?:please\s+)?(?:float(?:ing)?(?:\s+(?:mode|evoxa|window))?|detach(?:\s+(?:her|evoxa|yourself))?)$/;
    var isAnyLayoutCmd = isLayoutCmd && (layoutFullRe.test(layoutCmd) || layoutNormalRe.test(layoutCmd) || layoutFloatRe.test(layoutCmd));
    if (isAnyLayoutCmd && !companionOn()) {
      return {
        text: 'The 3D companion is off, so layout options (split, fullscreen, floating) are unavailable. Turn the 3D companion back on in Settings → Interface and restart Evoxa.',
        emotion: 'serious'
      };
    }
    if (isLayoutCmd && layoutFullRe.test(layoutCmd)) {
      setChatFull(true);
      return { text: 'Chat expanded.', emotion: 'happy' };
    }
    if (isLayoutCmd && layoutNormalRe.test(layoutCmd)) {
      setChatFull(false);
      return { text: 'Back to normal.', emotion: 'happy' };
    }
    if (isLayoutCmd && layoutFloatRe.test(layoutCmd)) {
      setLayout('float');
      return { text: 'Floating mode — drag me anywhere, pinch to resize me, and I will roam on my own too.', emotion: 'happy' };
    }

    // Native system capabilities (3.3): deterministic where the command is
    // unambiguous, so brightness/lock/screenshot/volume/clipboard work with
    // no key and no cloud round trip. Compound or fuzzy requests (file
    // search by description, multi-step combinations) still go to the brain.
    if (/modify system settings|write settings|brightness permission/.test(low)) {
      var opened = (B.openCapabilitySettings ? B.openCapabilitySettings('brightness') : null) || {};
      return {
        text: opened.ok
          ? 'Opening the Modify system settings screen — turn on Allow for Evoxa there, then ask me to set the brightness again.'
          : 'I could not open that screen. Open Settings, search "Modify system settings", and turn on Allow for Evoxa.',
        emotion: 'happy'
      };
    }
    var bAuto = /(?:auto(?:matic)?\s*brightness|brightness\s+auto)\s+(on|off)\b/.exec(low)
      || /\bturn\s+(on|off)\s+(?:auto(?:matic)?\s*)?brightness\b/.exec(low);
    var bPct = /brightness\s*(?:to\s*)?(\d{1,3})\s*%?/.exec(low)
      || /(?:set|turn|reduce|increase|lower|raise)\s+(?:the\s+)?brightness\s+(?:to\s*)?(\d{1,3})/.exec(low);
    if (bAuto || bPct) {
      var parts = [];
      if (bPct) parts.push(capFast('brightness_set', { percent: parseInt(bPct[1], 10) }).text);
      if (bAuto) parts.push(capFast('brightness_auto', { on: bAuto[1] === 'on' }).text);
      return { text: parts.join(' '), emotion: 'happy' };
    }
    var remMatch = /\bremind\s+me\s+in\s+(\d+)\s*(seconds?|secs?|minutes?|mins?|hours?|hrs?)\s+(?:to\s+)?(.+)$/i.exec(t);
    if (remMatch) {
      var n = parseInt(remMatch[1], 10) || 60;
      var u = remMatch[2].toLowerCase();
      var sec = u.startsWith('h') ? n * 3600 : u.startsWith('m') ? n * 60 : n;
      var remWhat = remMatch[3].trim();
      var remOut = await execTool('remind', { seconds: sec, text: remWhat });
      return {
        text: (remOut && remOut.ok)
          ? ('Scheduled Android reminder: "' + remWhat + '" in ' + n + ' ' + remMatch[2] + '.')
          : ('Could not schedule reminder: ' + ((remOut && remOut.error) || 'scheduling unavailable') + '.'),
        emotion: (remOut && remOut.ok) ? 'happy' : 'serious'
      };
    }
    if (/what('s| is).*brightness|brightness\s+(level|status|is)|current brightness/.test(low)) {
      return capFast('brightness_get', {});
    }
    if (/\b(brighter|brightness up|increase.*brightness)\b/.test(low)) {
      return capFast('brightness_adjust', { direction: 'up' });
    }
    if (/\b(dimmer|brightness down|decrease.*brightness|lower.*brightness)\b/.test(low)) {
      return capFast('brightness_adjust', { direction: 'down' });
    }
    if (/lock\s+(my\s+|the\s+)?(phone|screen)\b|^lock$/.test(low)) {
      return capFast('lock_screen', {});
    }
    if (/take (a |the )?screenshot|screen ?shot/.test(low)) {
      var wantVision = /summari[sz]e|describe|what('s| is) on|what.*(see|screen)|analy[sz]e|read/.test(low);
      var shotRes = capExec('screenshot_capture', { analyze: wantVision }) || {};
      if (shotRes.status === 'permission_required') {
        return { text: shotRes.userPrompt || shotRes.message || 'Screenshots need a permission first.', emotion: 'serious' };
      }
      if (!shotRes.ok) {
        return { text: shotRes.message || shotRes.error || 'I could not take a screenshot.', emotion: 'serious' };
      }
      if (!wantVision) return { text: shotRes.message || 'Screenshot saved.', emotion: 'happy' };
      // "Summarize what's on my screen": the fast reply must not stop at
      // "saved". Send the preview to a vision-capable brain in this same
      // turn and speak its summary; if none is connected, say so honestly
      // instead of claiming an attachment nobody received.
      var shotData = shotRes.data || shotRes;
      var shotB64 = shotData.imageBase64 || '';
      if (shotB64 && shotB64.length > 80 && AI.chain(S.settings, true).length) {
        try {
          var vout = await AI.stream({
            settings: S.settings,
            system: buildSystem(),
            messages: [{ role: 'user', content: 'I just took a screenshot. Summarize what is on my screen in two or three short spoken sentences, as if you are telling me what you see.' }],
            image: 'data:' + (shotData.imageMime || 'image/jpeg') + ';base64,' + shotB64,
            onDelta: function () { },
            onProvider: function (cfg) { updateBrainChip(cfg); },
            isCancelled: function () { return S.stopRequested; }
          });
          var clean = EMO.strip((vout && vout.text) || '').trim();
          if (clean) return { text: 'Screenshot saved. ' + clean, emotion: 'happy' };
        } catch (e) { /* fall through to the honest fallback below */ }
      }
      return {
        text: 'Screenshot saved to Pictures/Evoxa, but I could not analyze it: no vision-capable brain is connected right now (text models like Groq cannot see images). Add a free Gemini key in Settings → Brain, then ask me to summarize a screenshot and I will describe it for you.',
        emotion: 'serious'
      };
    }
    var volPct = /\bvolume\s*(?:to\s*)?(\d{1,3})\s*%?/.exec(low);
    if (volPct && parseInt(volPct[1], 10) <= 100) {
      return capFast('volume_set', { stream: capStream(low), percent: parseInt(volPct[1], 10), showUi: true });
    }
    if (/what('s| is).*volume|volume\s+(level|status|is)|how loud/.test(low)) {
      return capFast('volume_status', {});
    }
    if (/\b(volume up|turn up the volume|louder)\b/.test(low)) {
      return capFast('volume_adjust', { stream: capStream(low), direction: 'up' });
    }
    if (/\b(volume down|turn down the volume|quieter)\b/.test(low)) {
      return capFast('volume_adjust', { stream: capStream(low), direction: 'down' });
    }
    if (/^\s*(unmute|un-?mute)\b/.test(low)) {
      // Bare "unmute" undoes the last mute — never guess media on its own.
      var ustream = /\b(ring|ringtone|alarm|notification|voice ?call)\b/.test(low)
        ? capStream(low) : (S.lastMuteStream || 'media');
      return capFast('volume_adjust', { stream: ustream, direction: 'unmute' });
    }
    if (/^\s*mute\b/.test(low)) {
      var mstream = capStream(low);
      S.lastMuteStream = mstream;
      return capFast('volume_adjust', { stream: mstream, direction: 'mute' });
    }
    if (/clear\s+(the\s+)?clipboard/.test(low)) {
      return capFast('clipboard_clear', {});
    }
    if (/what('s| is).*clipboard|clipboard.*(say|contain|content|read)|read.*clipboard/.test(low)) {
      return capFast('clipboard_read', {});
    }
    var copyTo = /^copy\s+(.+?)\s+to\s+(?:the\s+)?clipboard$/.exec(t);
    if (copyTo) {
      return capFast('clipboard_copy', { text: copyTo[1].trim() });
    }
    if (/(how much battery|battery (status|level|left))/.test(low) && /storage/.test(low)) {
      var ps = capFast('power_status', {});
      var ss = capFast('storage_summary', {});
      return { text: ps.text + ' ' + ss.text, emotion: 'happy' };
    }
    if (/battery (status|level)|how much battery/.test(low)) {
      return capFast('power_status', {});
    }
    if (/storage (space|left|status)|how much storage/.test(low)) {
      return capFast('storage_summary', {});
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

    // Shared media links (image/GIF/video/YouTube): she must WATCH them
    // herself and reply — never fling them into the browser — unless the
    // user explicitly said to open/play them.
    var mediaUrls = [];
    (t.match(/https?:\/\/[^\s<>"')]+/g) || []).forEach(function (mu) {
      var clean = mu.replace(/[.,;:!?]+$/, '');
      var kind = mediaKindOf(clean);
      if (kind) mediaUrls.push({ url: clean, kind: kind });
    });
    var explicitOpenLink = /\b(open|launch|visit|browse|go to|load)\s+(this\s+|the\s+)?(link\s+)?https?:\/\//i.test(t)
      || /https?:\/\/\S+\s+in\s+(my\s+|the\s+)?browser\b/i.test(t);
    var explicitPlay = /\bplay\b[^.]*https?:\/\//i.test(t);
    if (mediaUrls.length && !explicitOpenLink && !explicitPlay) {
      var media = mediaUrls[0];
      var fetchUrl = media.kind === 'youtube' ? (youtubeThumb(media.url) || media.url) : media.url;
      var imgData = null;
      try {
        imgData = await fetchMediaAsDataUrl(fetchUrl);
      } catch (e) {
        imgData = fetchUrl; // URL-as-image fallback (OpenAI-style providers fetch it server-side)
      }
      var chainNow = AI.chain(S.settings, true);
      var onlyGemini = chainNow.length && chainNow.every(function (c) { return c.id === 'gemini'; });
      if (!chainNow.length || (imgData === fetchUrl && !imgData.startsWith('data:') && onlyGemini)) {
        return {
          text: 'I received your link, but no vision-capable brain is connected to view it, so I did not open it in your browser. Add a free Gemini key in Settings → Brain and I will watch and describe images/GIFs sent here.',
          emotion: 'serious'
        };
      }
      try {
        var mOut = await AI.stream({
          settings: S.settings,
          system: buildSystem(),
          messages: [{ role: 'user', content: t + '\n(The linked ' + media.kind + ' is attached. Watch it carefully — for a GIF watch the whole animation — and reply about what it shows. Do not say you opened a browser.)' }],
          image: imgData,
          onDelta: function () { },
          onProvider: function (cfg) { updateBrainChip(cfg); },
          isCancelled: function () { return S.stopRequested; }
        });
        var mClean = EMO.strip((mOut && mOut.text) || '').trim();
        if (mClean) return { text: mClean, emotion: 'happy' };
      } catch (e) { /* honest fallback below */ }
      return {
        text: 'I could not view that linked ' + media.kind + ' just now, so I did not open it in your browser. Try sending it again, or attach it with the camera button.',
        emotion: 'serious'
      };
    }

    // Capability intercepts that must win over the generic "open <app>"
    // below — otherwise "open chrome app info" launches Chrome, "open
    // power menu" fails as an app name, and "open openai.com" fuzzy-matches
    // some unrelated app instead of opening the site.
    if (/\bpower menu\b/.test(low) && /\b(open|show|bring|display)\b/.test(low)) {
      return capFast('power_dialog', {});
    }
    var appInfoM = /^(?:open|show|launch)\s+(.+?)\s+(?:app\s+)?info\s*$/.exec(low)
      || /app info\s+(?:for|of)\s+(.+)$/.exec(low);
    if (appInfoM) {
      var aiName = appInfoM[1].trim().replace(/\s+app$/, '');
      if (aiName) return capFast('app_info', { q: aiName });
    }
    var urlM = /(?:open|launch|visit|go to|browse)\s+(https?:\/\/\S+|(?:[\w-]+\.)+(?:com|net|org|io|in|ai|co|uk|dev|app|me|info|biz|xyz|site|online|tv|gg|edu|gov)(?:\/\S*)?)/i.exec(t);
    if (urlM) {
      return capFast('browser_open_url', { url: urlM[1] });
    }
    var fileNameM = /(?:open|show|launch)\s+(?:this\s+|the\s+)?(?:pdf\s+file\s+|file\s+|document\s+)?(?:named\s+|called\s+)?([^\s]+\.(?:pdf|docx?|xlsx?|pptx?|txt|mp3|mp4|jpe?g|png|gif|zip|apk|csv|epub))\s*$/i.exec(t);
    if (fileNameM) {
      var fname = fileNameM[1];
      var sr = capExec('files_search', { query: fname, limit: 5 });
      var sfiles = sr && sr.data && sr.data.files;
      if (sr && sr.ok && sfiles && sfiles.length) {
        var orf = capExec('file_open', { uri: sfiles[0].uri });
        return {
          text: orf.ok ? 'Opening **' + (sfiles[0].name || fname) + '**.'
            : 'I found ' + fname + ', but no app on this phone could open it.',
          emotion: orf.ok ? 'happy' : 'serious'
        };
      }
      if (sr && sr.status === 'permission_required') return { text: sr.userPrompt || sr.message, emotion: 'serious' };
      return { text: 'I could not find a file named ' + fname + ' on this device.', emotion: 'serious' };
    }
    if (/^open\s+(this|the)\s+(pdf|file|document)\b/.test(low)) {
      var openStored = function (f) {
        var or2 = capExec('file_open', { uri: f.uri });
        return {
          text: or2.ok ? 'Opening **' + (f.name || 'that file') + '**.' : 'I found it, but no app could open it.',
          emotion: or2.ok ? 'happy' : 'serious'
        };
      };
      if (S.lastFile && S.lastFile.uri) return openStored(S.lastFile);
      var cat2 = /pdf/.test(low) ? 'pdf' : 'document';
      var lr = capExec('files_search', { query: '', category: cat2, limit: 1 });
      var lf = lr && lr.data && lr.data.files;
      if (lr && lr.ok && lf && lf.length) return openStored(lf[0]);
      if (lr && lr.status === 'permission_required') return { text: lr.userPrompt || lr.message, emotion: 'serious' };
      return { text: 'I don’t know which file you mean yet — give me its name, or ask me to find your latest ' + cat2 + '.', emotion: 'serious' };
    }
    var findFilesM = /(?:find|search|locate|look for)\s+(?:my\s+|the\s+|a\s+)?(.+)$/i.exec(t);
    if (findFilesM && /(pdf|invoice|document|file|image|photo|video|audio|apk|download)/i.test(findFilesM[1])
        && !/\bon\s+(youtube|spotify|google|maps?)\b/i.test(findFilesM[1])) {
      var rest = findFilesM[1];
      var cat3 = /pdf|invoice/i.test(rest) ? 'pdf'
        : /image|photo/i.test(rest) ? 'image'
        : /video/i.test(rest) ? 'video'
        : /audio|mp3|song/i.test(rest) ? 'audio'
        : /apk/i.test(rest) ? 'apk'
        : /download/i.test(rest) ? 'download' : 'document';
      var kw = rest.replace(/\b(latest|newest|recent|my|the|a|an|pdf|invoice|invoices|file|files|document|documents|image|images|photo|photos|video|videos|audio|apk|download|downloads)\b/ig, ' ')
        .replace(/\s+/g, ' ').trim();
      var fr = capExec('files_search', { query: kw, category: cat3, limit: 5 });
      if (fr && fr.status === 'permission_required') return { text: fr.userPrompt || fr.message, emotion: 'serious' };
      var ff = fr && fr.data && fr.data.files;
      if (fr && fr.ok && ff && ff.length) {
        return {
          text: 'Latest match: **' + ff[0].name + '**' + (ff[0].modified ? ' (' + ff[0].modified + ')' : '')
            + '. Say “open this file” and I will open it.',
          emotion: 'happy'
        };
      }
      return { text: 'I could not find a matching ' + cat3 + ' file. ' + (fr.message || ''), emotion: 'serious' };
    }

    var open = /^(open|launch|start)\s+(.+)$/i.exec(t);
    if (open && !/https?:\/\//i.test(t) && !/\band\b/i.test(open[2])) {
      var appName = open[2].replace(/\s+(app|please)$/i, '').trim();
      var or = B.openApp(appName);
      if (or && or.ok && window.EvoxaComputerUse && EvoxaComputerUse.lockToApp) {
        var resolvedSpec = EvoxaComputerUse.resolveAppSpec ? EvoxaComputerUse.resolveAppSpec(appName) : null;
        EvoxaComputerUse.lockToApp(or.package || (resolvedSpec && resolvedSpec.pkg) || '', or.app || appName, t, B);
      }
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

  // ---------------------------------------------------------- relationship
  // Affinity (closeness), mood, and shared-history counters persisted in
  // settings. They colour the system prompt and her reactions: compliments
  // and thanks warm her (shy/happy, affectionate gestures at higher
  // closeness), rudeness hurts, time away makes her miss you. Mature mode
  // (18+, opt-in, DOB-gated in Settings) switches the persona to a romantic
  // companion tone — always non-explicit (see buildSystem guardrail).
  function relLevel(a) {
    a = clampNum(Number(a) || 0, 0, 100);
    return a >= 80 ? 'Deeply bonded' : a >= 55 ? 'Trusted close' : a >= 30 ? 'Close' : a >= 10 ? 'Friendly' : 'Acquaintance';
  }
  function ageFromDob(dob) {
    var d = new Date(String(dob || '') + 'T00:00:00');
    if (isNaN(d)) return -1;
    var now = new Date();
    var age = now.getFullYear() - d.getFullYear();
    var m = now.getMonth() - d.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
    return age;
  }
  function relMood() {
    if (S._moodOverride) return S._moodOverride;
    var h = new Date().getHours();
    if (h >= 23 || h < 5) return 'sleepy and soft';
    var last = Number(S.settings.lastSeen) || 0;
    var awayHrs = last ? (Date.now() - last) / 3600000 : 0;
    if (awayHrs >= 12) return 'missed you — a little lonely, now happy to see you again';
    if (awayHrs >= 1) return 'glad you are back';
    var a = Number(S.settings.affinity) || 0;
    if (a >= 55) return 'warm and affectionate';
    if (a >= 30) return 'happy and comfortable';
    return 'curious and friendly';
  }
  function adjustAffinity(d) {
    var v = clampNum((Number(S.settings.affinity) || 0) + d, 0, 100);
    S.settings.affinity = Math.round(v * 10) / 10;
    renderRelationship();
  }
  function renderRelationship() {
    var a = clampNum(Number(S.settings.affinity) || 0, 0, 100);
    var lv = $('relLevel');
    if (lv) lv.textContent = relLevel(a);
    var fill = $('relFill');
    if (fill) fill.style.width = a + '%';
    var stats = $('relStats');
    if (stats) {
      var days = S.settings.firstSeen ? Math.max(1, Math.round((Date.now() - S.settings.firstSeen) / 86400000)) : 0;
      stats.textContent = (S.settings.interactions || 0) + ' conversations'
        + (days ? ' · together ' + days + ' day' + (days === 1 ? '' : 's') : '')
        + ' · closeness ' + Math.round(a) + '/100';
    }
    var moodEl = $('relMood');
    if (moodEl) moodEl.textContent = 'Right now she feels: ' + relMood();
  }

  function applyEmotion(name) {
    if (!name) return;
    S.emotion = name;
    S.lastEmotion = name;
    if (viz && viz.setEmotion) viz.setEmotion(name);
  }

  // ------------------------------------------------------------- layouts
  // split : stage on top, chat below (the original)
  // full  : chat fullscreen, she floats behind it (chat-full)
  // float : chat fullscreen, she is a detached pet-style window — draggable
  //         anywhere by the user, pinch-resizable, double-tap to reset, and
  //         she roams to a new spot by herself while idle.
  function layoutTitle(mode) {
    return mode === 'float' ? 'Floating Evoxa layout'
      : mode === 'full' ? 'Full-screen chat layout' : 'Split layout';
  }

  function clampNum(v, a, b) { return v < a ? a : (v > b ? b : v); }

  function floatBase() {
    var vw = window.innerWidth || 360;
    var vh = window.innerHeight || 640;
    // Fixed invisible canvas (click-through). Her DISPLAY size is the render
    // zoom inside it (setRenderZoom), not this rect — so resizing can never
    // snap back against a screen-edge clamp, and dragging can slide the
    // rect partly off-screen so her body can reach any edge/corner.
    var w = clampNum(vw * 0.66, 190, 300);
    return { w: Math.min(w, vw * 0.96), h: clampNum(w * 1.38, 230, vh * 0.6) };
  }

  function floatRectNow() {
    var vw = window.innerWidth || 360;
    var vh = window.innerHeight || 640;
    var base = floatBase();
    var sc = Math.max(0.3, Number(S.settings.floatScale) || 1);
    // The invisible render surface grows with her: her body is drawn inside
    // this rect, so a fixed rect would crop anything past it (the "box").
    var w = Math.round(base.w * sc);
    var h = Math.round(base.h * sc);
    var x = S.settings.floatX == null ? (vw - w) / 2 : Number(S.settings.floatX);
    var y = S.settings.floatY == null ? 76 : Number(S.settings.floatY);
    // No box and no edge clamp on her body: the window may extend past every
    // screen edge. Only a small slice stays visible, so she can always be
    // grabbed again but her body can reach/overflow any edge.
    var visX = Math.min(88, w);
    var visY = Math.min(88, h);
    x = clampNum(x, visX - w, vw - visX);
    y = clampNum(y, visY - h, vh - visY);
    return { x: x, y: y, w: w, h: h, scale: sc };
  }

  function applyFloatRect(persist) {
    var stage = $('stage');
    if (!stage) return null;
    var r = floatRectNow();
    stage.style.left = Math.round(r.x) + 'px';
    stage.style.top = Math.round(r.y) + 'px';
    stage.style.width = Math.round(r.w) + 'px';
    stage.style.height = Math.round(r.h) + 'px';
    S.settings.floatX = Math.round(r.x);
    S.settings.floatY = Math.round(r.y);
    S.settings.floatScale = Math.max(0.3, Number(S.settings.floatScale) || 1);
    // Whole body is always drawn inside the (grown) canvas: size comes from
    // the canvas rect, never from a camera crop that could hide her head.
    if (viz && viz.setRenderZoom) viz.setRenderZoom(1);
    if (persist) save();
    return r;
  }

  function clearFloatRect() {
    var stage = $('stage');
    if (!stage) return;
    stage.style.left = ''; stage.style.top = '';
    stage.style.width = ''; stage.style.height = '';
  }

  function resetFloatRect() {
    S.settings.floatScale = 1;
    S.settings.floatX = null;
    S.settings.floatY = null;
    applyFloatRect(true);
  }

  // Layouts exist for the 3D companion (her stage placement). With the 3D
  // companion off there is nothing to place: every layout entry point
  // (header button, settings select, voice phrases) resolves to split and
  // the controls are hidden/disabled.
  function companionOn() {
    return S.settings.avatar3d !== false;
  }

  function updateLayoutControls() {
    var on = companionOn();
    document.body.classList.toggle('companion-off', !on);
    var stageBtn = $('btnStage');
    if (stageBtn) stageBtn.hidden = !on;
    var sel = $('layoutSel');
    if (sel) {
      sel.disabled = !on;
      if (!on) sel.value = 'split';
      var row = sel.closest ? sel.closest('.toggle-row') : null;
      if (row) row.classList.toggle('dimmed', !on);
    }
    if (!on && S.layoutMode && S.layoutMode !== 'split') setLayout('split', false);
  }

  function setLayout(mode, announce, noPersist) {
    mode = (mode === 'full' || mode === 'float') ? mode : 'split';
    if (!companionOn()) mode = 'split';
    var enteringFloat = mode === 'float' && S.layoutMode !== 'float';
    S.layoutMode = mode;
    if (!noPersist) S.settings.layout = mode;
    document.body.classList.toggle('chat-full', mode === 'full');
    document.body.classList.toggle('float-mode', mode === 'float');
    if (viz && viz.setFullBody) viz.setFullBody(mode === 'float');
    var b = $('btnStage');
    if (b) {
      b.setAttribute('aria-pressed', mode !== 'split' ? 'true' : 'false');
      b.setAttribute('aria-label', layoutTitle(mode));
      b.title = layoutTitle(mode);
    }
    var sel = $('layoutSel');
    if (sel) sel.value = mode;
    var hint = $('stageHint');
    if (hint) {
      hint.textContent = mode === 'float'
        ? 'Drag · move her · Pinch · resize · Double-tap · reset'
        : 'Drag background · orbit  Pinch · zoom  Double-tap · reset';
    }
    // In floating mode the status readout (STANDBY pill) docks above the
    // composer instead of staying pinned where she last was.
    var foot = document.querySelector('.stage-foot');
    var dockWrap = document.querySelector('.dock-wrap');
    var stageEl = $('stage');
    if (foot && dockWrap && stageEl) {
      if (mode === 'float') {
        if (foot.parentNode !== dockWrap) dockWrap.insertBefore(foot, dockWrap.firstChild);
        foot.classList.add('docked');
      } else {
        if (foot.parentNode !== stageEl) stageEl.appendChild(foot);
        foot.classList.remove('docked');
      }
    }
    if (mode === 'float') {
      var stage = $('stage');
      if (stage && enteringFloat) stage.style.transition = 'none';
      applyFloatRect(false);
      if (stage && enteringFloat) {
        requestAnimationFrame(function () { stage.style.transition = ''; });
      }
    } else {
      clearFloatRect();
    }
    save();
    if (announce) {
      toast(mode === 'float'
        ? 'Floating Evoxa — drag her anywhere, pinch to resize, double-tap to reset'
        : mode === 'full' ? 'Full-screen chat' : 'Split view');
    }
    requestAnimationFrame(function () { if (viz && viz.resize) viz.resize(); });
  }

  function setChatFull(on) {
    setLayout(on ? 'full' : 'split');
  }

  // Touch her and she feels it; touch the stage and the camera is yours.
  //   tap her body          -> she reacts (shy / laugh / wave…)
  //   drag her body         -> she walks and follows your finger
  //   drag empty stage      -> free camera orbits around her
  //   two-finger pinch/drag -> free camera zooms + orbits
  //   mouse wheel on stage  -> free camera zooms
  //   double-tap empty stage-> camera resets to the front framing
  // Look-at follows the finger everywhere on the stage, bubble or not.
  function bindTouchReactions() {
    var down = null;
    var pointers = {};
    var pinch = null;
    var lastEmptyTap = null;
    var lastFloatTap = null;
    function stageSize() {
      var c = $('avatar3d');
      if (!c) return null;
      var r = c.getBoundingClientRect();
      return r.width && r.height ? { w: r.width, h: r.height } : null;
    }
    function local(e) {
      var c = $('avatar3d');
      if (!c || !viz) return null;
      var r = c.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      var fx = (e.clientX - r.left) / r.width;
      var fy = (e.clientY - r.top) / r.height;
      if (fx < -0.02 || fx > 1.02 || fy < -0.02 || fy > 1.02) return null;
      return { fx: fx, fy: fy };
    }
    // Her full-body span in canvas fractions. avatarBox() only spans
    // head-to-hips, which in full-body framing makes legs ungrabbable —
    // extend the bottom to her feet using the renderer's frame fractions.
    function bodySpan(p) {
      if (!p) return null;
      var feet = 0.97;
      if (viz && viz.frameFractions) {
        try { feet = viz.frameFractions().feet || feet; } catch (e) { }
      }
      if (viz && viz.avatarBox) {
        var box = viz.avatarBox();
        if (box) {
          return {
            cx: box.cx,
            top: Math.max(0, box.top - 0.05),
            bottom: Math.min(1.03, Math.max(box.bottom, feet) + 0.03),
            halfW: box.halfW
          };
        }
      }
      return { cx: 0.5, top: 0.05, bottom: feet, halfW: 0.30 };
    }
    function onHer(p) {
      var s = bodySpan(p);
      if (!s) return false;
      return Math.abs(p.fx - s.cx) < s.halfW + 0.05 &&
        p.fy > s.top - 0.03 && p.fy < s.bottom + 0.04;
    }
    // Tight grab-zone ON her body (floating mode): a finger landing here
    // drags/resizes her; a finger landing even slightly beside her belongs
    // to the chat underneath (scrolling through the transparent surround).
    function herZone(p) {
      var s = bodySpan(p);
      if (!s) return false;
      var wide = Math.max(s.halfW * 1.6, 0.17);
      return Math.abs(p.fx - s.cx) < wide &&
        p.fy > s.top - 0.06 && p.fy < s.bottom + 0.06;
    }
    function pointerPair() {
      var ids = Object.keys(pointers);
      if (ids.length < 2) return null;
      return { a: pointers[ids[0]], b: pointers[ids[1]] };
    }

    // ---- float drag/resize state machine (touch-driven, transform-only) ----
    // During a drag/resize the stage is moved with CSS transform only (no
    // layout, no renderer resize); the real left/top/size are baked once on
    // release. Touch events drive it because document pointer events over
    // the chat get pointer-cancelled the moment native scrolling wins —
    // touchmove preventDefault (non-passive, capture) is the reliable way
    // to keep a finger-drag on her from being stolen by chat scroll.
    var fd = null;
    var touchActive = false;
    var lastFloatDragAt = 0;
    function fdBegin(id, x, y) {
      var base = floatRectNow();
      fd = {
        id: id, startX: x, startY: y,
        baseX: base.x, baseY: base.y, baseScale: base.scale,
        dx: 0, dy: 0, curScale: base.scale, curRel: 1,
        moved: false, pinchId: null, pinchD: 0, midX: 0, midY: 0,
        pinchBaseDX: 0, pinchBaseDY: 0, pinchBaseScale: base.scale,
        lockEl: null, lockPrev: '', raf: 0
      };
      document.body.classList.add('float-dragging');
    }
    function fdApplyTransform() {
      var stage = $('stage');
      if (!stage || !fd) return;
      // Translate + temporary scale for realtime pinch feedback. The scale is
      // a compositor transform (no layout); the real canvas size is baked
      // once on release, so resizing stays perfectly smooth.
      stage.style.transform = 'translate(' + Math.round(fd.dx) + 'px,' + Math.round(fd.dy) + 'px)'
        + (Math.abs((fd.curRel || 1) - 1) > 0.001 ? ' scale(' + fd.curRel + ')' : '');
    }
    function fdSchedule() {
      if (!fd || fd.raf) return;
      fd.raf = requestAnimationFrame(function () {
        if (!fd) return;
        fd.raf = 0;
        if (fd.moved) fdApplyTransform();
      });
    }
    function fdMoveTo(x, y) {
      if (!fd || fd.pinchId != null) return;
      fd.dx = x - fd.startX;
      fd.dy = y - fd.startY;
      if (!fd.moved && Math.hypot(fd.dx, fd.dy) <= 10) return;
      fd.moved = true;
      fdSchedule();
    }
    function fdPinchBegin(id2, x1, y1, x2, y2) {
      if (!fd) return;
      fd.pinchId = id2;
      fd.pinchD = Math.max(1, Math.hypot(x2 - x1, y2 - y1));
      fd.midX = (x1 + x2) / 2;
      fd.midY = (y1 + y2) / 2;
      fd.pinchBaseDX = fd.dx || 0;
      fd.pinchBaseDY = fd.dy || 0;
      fd.pinchBaseScale = fd.curScale || fd.baseScale;
      fd.midX0 = fd.midX;
      fd.midY0 = fd.midY;
      // Scale around the fingers, not the window's top-left corner: otherwise
      // zooming drifts her toward bottom-right (in) / top-left (out).
      var stage0 = $('stage');
      if (stage0) {
        stage0.style.transformOrigin =
          Math.round(fd.midX - fd.baseX) + 'px ' + Math.round(fd.midY - fd.baseY) + 'px';
      }
      fd.moved = true;
    }
    function fdPinchMove(x1, y1, x2, y2) {
      if (!fd || fd.pinchId == null) return;
      var nd = Math.max(1, Math.hypot(x2 - x1, y2 - y1));
      var nmx = (x1 + x2) / 2;
      var nmy = (y1 + y2) / 2;
      fd.curScale = Math.max(0.3, fd.pinchBaseScale * (nd / fd.pinchD));
      fd.curRel = fd.curScale / fd.baseScale;
      fd.dx = fd.pinchBaseDX + (nmx - fd.midX);
      fd.dy = fd.pinchBaseDY + (nmy - fd.midY);
      fd.moved = true;
      fdSchedule();
    }
    function fdEnd() {
      if (!fd) return;
      var done = fd;
      fd = null;
      if (done.lockEl) {
        try { done.lockEl.style.touchAction = done.lockPrev || ''; } catch (e) { }
      }
      if (done.moved) {
        if (done.pinchId != null) {
          // Anchored bake: solve for the left/top that keeps the point under
          // the fingers exactly where it is while the scale becomes final.
          var rel = done.curRel || 1;
          var ox = (done.midX0 != null ? done.midX0 : done.startX) - done.baseX;
          var oy = (done.midY0 != null ? done.midY0 : done.startY) - done.baseY;
          S.settings.floatX = done.baseX + (done.dx || 0) + (1 - rel) * ox;
          S.settings.floatY = done.baseY + (done.dy || 0) + (1 - rel) * oy;
        } else {
          S.settings.floatX = done.baseX + (done.dx || 0);
          S.settings.floatY = done.baseY + (done.dy || 0);
        }
        S.settings.floatScale = done.curScale || done.baseScale;
      }
      // Bake real geometry while the transform is still on and transitions
      // are off (float-dragging class)…
      if (done.moved) lastFloatDragAt = performance.now();
      applyFloatRect(done.moved);
      var stage = $('stage');
      if (stage) {
        stage.style.transform = '';
        stage.style.transformOrigin = '';
        // …and commit it NOW. Removing the transition class without a style
        // flush let the browser compare against the last painted position and
        // animate old → new on release (the "jumps back then snaps" bug).
        void stage.offsetWidth;
      }
      document.body.classList.remove('float-dragging');
    }
    function localFromXY(x, y) {
      var c = $('avatar3d');
      if (!c || !viz) return null;
      var r = c.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      var fx = (x - r.left) / r.width;
      var fy = (y - r.top) / r.height;
      if (fx < -0.05 || fx > 1.05 || fy < -0.05 || fy > 1.05) return null;
      return { fx: fx, fy: fy };
    }
    document.addEventListener('pointerdown', function (e) {
      if (e.target.closest && e.target.closest('button,input,textarea,select,a,.panel,#settings')) return;
      pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var pair = pointerPair();
      if (pair) {
        if (S.layoutMode === 'float') {
          var fr0 = floatRectNow();
          S.settings.floatX = fr0.x; S.settings.floatY = fr0.y; S.settings.floatScale = fr0.scale;
        }
        pinch = {
          d: Math.max(1, Math.hypot(pair.a.x - pair.b.x, pair.a.y - pair.b.y)),
          mx: (pair.a.x + pair.b.x) / 2, my: (pair.a.y + pair.b.y) / 2
        };
        if (down) down.pinched = true;
        if (e.cancelable) e.preventDefault();
        return;
      }
      var p = local(e);
      if (!p) return;
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), p: p, her: onHer(p), zone: herZone(p), dragged: false, orbited: false, pinched: false, floatDragged: false, rect: S.layoutMode === 'float' ? floatRectNow() : null };
      // Mouse/pen float drags start here; real touches are owned by the
      // touch-event path below (pointer events get cancelled by chat scroll).
      if (S.layoutMode === 'float' && down.zone && e.pointerType !== 'touch' && !fd) {
        fdBegin(e.pointerId, e.clientX, e.clientY);
      }
      if (viz.lookAt) viz.lookAt(p.fx * 2 - 1, -(p.fy * 2 - 1));
    });
    document.addEventListener('pointermove', function (e) {
      var prev = pointers[e.pointerId];
      if (prev) pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
      var pair = pointerPair();
      if (pair && pinch && viz) {
        if (S.layoutMode === 'float' && fd && fd.pinchId != null) {
          // Touch pinch owns resizing; pointer pinch must not double-drive.
          if (e.cancelable) e.preventDefault();
          return;
        }
        var nd = Math.max(1, Math.hypot(pair.a.x - pair.b.x, pair.a.y - pair.b.y));
        var nmx = (pair.a.x + pair.b.x) / 2;
        var nmy = (pair.a.y + pair.b.y) / 2;
        if (S.layoutMode === 'float') {
          // Pinch resizes the floating window only when it starts on/near
          // her; a pinch in the transparent surround is the chat's.
          var crect = $('avatar3d') ? $('avatar3d').getBoundingClientRect() : null;
          var mfx = crect && crect.width ? (nmx - crect.left) / crect.width : -9;
          var mfy = crect && crect.height ? (nmy - crect.top) / crect.height : -9;
          if (mfx > -0.15 && mfx < 1.15 && mfy > -0.15 && mfy < 1.15) {
            S.settings.floatScale = Math.max(0.3, (Number(S.settings.floatScale) || 1) * (nd / Math.max(1, pinch.d)));
            S.settings.floatX = (Number(S.settings.floatX) || 0) + (nmx - pinch.mx);
            S.settings.floatY = (Number(S.settings.floatY) || 0) + (nmy - pinch.my);
            applyFloatRect(false);
          }
        } else {
          var ps = stageSize();
          if (ps && viz.orbitBy) viz.orbitBy(nmx - pinch.mx, nmy - pinch.my, ps.w, ps.h);
          if (viz.zoomBy) viz.zoomBy(pinch.d / nd);
        }
        pinch = { d: nd, mx: nmx, my: nmy };
        if (down) down.pinched = true;
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (!down) return;
      var moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      if (S.layoutMode === 'float') {
        // Floating mode: only HER zone captures the gesture (for move or
        // resize); everything else belongs to the chat — look-at only.
        var pf = local(e);
        if (pf && viz.lookAt) viz.lookAt(pf.fx * 2 - 1, -(pf.fy * 2 - 1));
        if (down.zone && moved > 12) {
          if (!fd && e.pointerType !== 'touch') fdBegin(e.pointerId, down.x, down.y);
          if (fd && e.pointerId === fd.id) {
            fdMoveTo(e.clientX, e.clientY);
            down.floatDragged = !!(fd && fd.moved);
            if (e.cancelable) e.preventDefault();
          } else if (fd && touchActive) {
            // Touch path owns this drag; pointermove just follows gaze above.
            if (e.cancelable) e.preventDefault();
          }
        }
        return;
      }
      var p = local(e);
      if (!p) return;
      if (viz.lookAt) viz.lookAt(p.fx * 2 - 1, -(p.fy * 2 - 1));
      if (!down.her && moved > 10 && viz.orbitBy) {
        var sz = stageSize();
        down.orbited = true;
        if (sz && prev) viz.orbitBy(e.clientX - prev.x, e.clientY - prev.y, sz.w, sz.h);
        if (e.cancelable) e.preventDefault();
      }
    }, { passive: false });
    document.addEventListener('wheel', function (e) {
      if (!viz) return;
      var t = e.target;
      if (S.layoutMode === 'float') {
        // Stage is click-through now: wheel-resize only over her rect.
        var c = $('avatar3d');
        if (!c) return;
        var r = c.getBoundingClientRect();
        if (!r.width || e.clientX < r.left || e.clientX > r.right
            || e.clientY < r.top || e.clientY > r.bottom) return;
        if (e.cancelable) e.preventDefault();
        S.settings.floatScale = Math.max(0.3, (Number(S.settings.floatScale) || 1) * Math.exp(-e.deltaY * 0.0012));
        applyFloatRect(true);
        return;
      }
      if (!viz.zoomBy) return;
      if (t && t.closest && t.closest('#stage')) {
        if (e.cancelable) e.preventDefault();
        viz.zoomBy(Math.exp(e.deltaY * 0.0012));
      }
    }, { passive: false });
    function up(e) {
      delete pointers[e.pointerId];
      if (pinch && Object.keys(pointers).length < 2) {
        pinch = null;
        if (S.layoutMode === 'float') applyFloatRect(true);
        if (down) {
          var rem = pointers[down.id];
          if (rem) { down.x = rem.x; down.y = rem.y; }
          down.t = performance.now();
          down.pinched = true;
          down.orbited = false;
        }
        return;
      }
      if (!down || e.pointerId !== down.id) {
        if (!Object.keys(pointers).length) down = null;
        return;
      }
      var d = down;
      down = null;
      if (d.lockEl) {
        try { d.lockEl.style.touchAction = d.lockPrev || ''; } catch (e) { }
      }
      if (fd && e.pointerId === fd.id && e.pointerType !== 'touch' && !d.floatDragged) {
        fd = null;
        document.body.classList.remove('float-dragging');
      }
      if (d.floatDragged) {
        fdEnd();
        return;
      }
      if (fd && fd.moved && e.pointerType === 'touch') {
        // Touch drag ends via touchend just after this pointerup; let it bake.
        return;
      }
      if (d.pinched) {
        if (S.layoutMode === 'float') applyFloatRect(true);
        return;
      }
      if (d.orbited) return;
      if (S.layoutMode === 'float' && performance.now() - d.t < 400
          && performance.now() - lastFloatDragAt > 400) {
        var nowF = performance.now();
        if (lastFloatTap && nowF - lastFloatTap < 380) {
          lastFloatTap = null;
          resetFloatRect();
          if (viz.resetCamera) viz.resetCamera();
          return;
        }
        lastFloatTap = nowF;
      }
      if (!d.her && performance.now() - d.t < 400) {
        var now = performance.now();
        if (lastEmptyTap && now - lastEmptyTap.t < 380 &&
            Math.hypot(d.x - lastEmptyTap.x, d.y - lastEmptyTap.y) < 44) {
          lastEmptyTap = null;
          if (viz.resetCamera) viz.resetCamera();
          if (viz.lookAt) viz.lookAt(0, 0);
        } else {
          lastEmptyTap = { t: now, x: d.x, y: d.y };
        }
      }
    }
    document.addEventListener('pointerup', up);
    document.addEventListener('pointercancel', up);

    // Touch-event drivers for float drag/resize (see fd* above). Capture
    // phase + non-passive touchmove is what reliably stops chat scroll from
    // stealing a drag that starts on her body.
    document.addEventListener('touchstart', function (e) {
      if (S.layoutMode !== 'float' || fd) return;
      if (e.target.closest && e.target.closest('button,input,textarea,select,a,.panel,#settings')) return;
      if (e.touches.length === 1 && e.changedTouches.length === 1) {
        var t = e.changedTouches[0];
        var p = localFromXY(t.clientX, t.clientY);
        if (p && herZone(p)) {
          touchActive = true;
          fdBegin(t.identifier, t.clientX, t.clientY);
          var lockEl = (e.target.closest && e.target.closest('.messages')) || e.target;
          if (lockEl && lockEl.style) {
            fd.lockEl = lockEl;
            fd.lockPrev = lockEl.style.touchAction || '';
            lockEl.style.touchAction = 'none';
          }
        }
      }
    }, { capture: true, passive: true });
    document.addEventListener('touchmove', function (e) {
      if (S.layoutMode !== 'float' || !fd) return;
      if (e.touches.length === 2 && fd.pinchId != null) {
        fdPinchMove(e.touches[0].clientX, e.touches[0].clientY,
          e.touches[1].clientX, e.touches[1].clientY);
        if (e.cancelable) e.preventDefault();
      } else if (e.touches.length === 1 && fd.pinchId == null) {
        var t = e.touches[0];
        if (t.identifier !== fd.id) return;
        fdMoveTo(t.clientX, t.clientY);
        if (fd.moved && e.cancelable) e.preventDefault();
      }
    }, { capture: true, passive: false });
    function fdTouchEnd(e) {
      if (!fd) return;
      var ended = {};
      for (var i = 0; i < e.changedTouches.length; i++) ended[e.changedTouches[i].identifier] = true;
      if (ended[fd.id] || (fd.pinchId != null && ended[fd.pinchId])) {
        touchActive = false;
        fdEnd();
      }
    }
    document.addEventListener('touchend', fdTouchEnd, { capture: true, passive: true });
    document.addEventListener('touchcancel', fdTouchEnd, { capture: true, passive: true });
    // Second finger landing during a touch drag starts a pinch-resize.
    document.addEventListener('touchstart', function (e) {
      if (S.layoutMode !== 'float' || !fd || fd.pinchId != null) return;
      if (e.touches.length === 2) {
        fdPinchBegin(e.touches[1].identifier,
          e.touches[0].clientX, e.touches[0].clientY,
          e.touches[1].clientX, e.touches[1].clientY);
      }
    }, { capture: true, passive: true });
  }

  // ------------------------------------------------------- Jarvis Plan UI & Activity

  function renderJarvisExecCard(plan) {
    var card = $('jarvisExecCard');
    if (!card) return;
    if (!plan) { card.hidden = true; return; }
    S.activePlan = plan;
    card.hidden = false;
    card.dataset.status = plan.status || 'Running';
    var goalEl = $('jeGoal');
    var sumEl = $('jeSummary');
    var stepsEl = $('jeSteps');
    var btnPause = $('btnJePause');
    var btnCancel = $('btnJeCancel');
    var btnRes = $('btnJeResults');
    var rawEl = $('jeRawResults');
    var steps = Array.isArray(plan.steps) ? plan.steps : [];
    var doneCount = steps.filter(function (s) {
      return s.status === 'Completed' || s.status === 'Failed' || s.status === 'Cancelled';
    }).length;
    if (goalEl) goalEl.textContent = plan.summary || 'EVOXA is working on your request';
    if (sumEl) sumEl.textContent = (plan.status || 'Running') + ' · ' + doneCount + '/' + steps.length + ' steps';

    if (stepsEl) {
      stepsEl.innerHTML = '';
      steps.forEach(function (st, idx) {
        var row = document.createElement('div');
        row.className = 'je-step st-' + String(st.status || 'Pending').toLowerCase().replace(/\s+/g, '-');
        var dot = document.createElement('span');
        dot.className = 'je-step-dot';
        var label = document.createElement('span');
        label.className = 'je-step-title';
        label.textContent = (idx + 1) + '. ' + st.title + (st.fallbackUsed ? ' (fallback: ' + st.fallbackUsed + ')' : '');
        var badge = document.createElement('span');
        badge.className = 'je-step-badge';
        badge.textContent = st.status || 'Pending';
        row.appendChild(dot);
        row.appendChild(label);
        row.appendChild(badge);
        stepsEl.appendChild(row);
      });
    }
    var active = plan.status === 'Running' || plan.status === 'Planning' || plan.status === 'Waiting for Tool' || plan.status === 'Waiting for User' || plan.status === 'Paused';
    if (btnPause) {
      btnPause.hidden = !active;
      btnPause.textContent = plan.paused ? 'Resume' : 'Pause';
    }
    if (btnCancel) btnCancel.hidden = !active;
    if (btnRes) btnRes.hidden = !steps.some(function (s) { return !!s.output; });
    if (rawEl && !rawEl.hidden) {
      rawEl.textContent = steps.map(function (s, idx) {
        return (idx + 1) + '. ' + s.title + ' [' + s.status + ']\n' + (s.output ? String(s.output.directAnswer || JSON.stringify(s.output)).slice(0, 260) : (s.error || 'No output'));
      }).join('\n\n');
    }
    if (S.activeDest === 'activity') renderActivity();
  }

  function requestJarvisConfirm(req) {
    return new Promise(function (resolve) {
      var card = $('jarvisConfirmCard');
      var tEl = $('jcTitle');
      var dEl = $('jcSummary');
      var bOk = $('btnJcApprove');
      var bNo = $('btnJcDecline');
      if (!card || !bOk || !bNo) { resolve(false); return; }
      if (tEl) tEl.textContent = (req && req.title) || 'Confirmation Required';
      if (dEl) dEl.textContent = (req && req.description) || 'Approve autonomous execution of this consequential action?';
      card.hidden = false;

      function finish(ok) {
        bOk.removeEventListener('click', onOk);
        bNo.removeEventListener('click', onNo);
        card.hidden = true;
        resolve(ok);
      }
      function onOk() { finish(true); }
      function onNo() { finish(false); }
      bOk.addEventListener('click', onOk);
      bNo.addEventListener('click', onNo);
    });
  }

  function isDestructiveUserRequest(text) {
    var s = String(text || '').toLowerCase();
    return /\b(delete|clear|wipe|erase|remove)\b.*\b(all|every|my)\b.*\b(memor|fact|note|task|chat|history|data)\b/.test(s)
      || /\b(delete|clear|wipe)\b.*\bsaved memory\b/.test(s);
  }

  function renderActivity() {
    var taskList = $('activityTaskList');
    var schedList = $('activitySchedList');
    if (taskList) {
      var J = window.EvoxaJarvis;
      var items = [];
      if (S.activePlan && (S.activePlan.status === 'Running' || S.activePlan.status === 'Waiting for User' || S.activePlan.status === 'Paused')) {
        items.push(S.activePlan);
      }
      if (J && J.getTaskHistory) {
        J.getTaskHistory().forEach(function (p) {
          if (!items.some(function (x) { return x.id === p.id; })) items.push(p);
        });
      }
      if (!items.length && Array.isArray(S.taskMemory) && S.taskMemory.length) {
        S.taskMemory.slice().reverse().forEach(function (tm) {
          items.push({ id: tm.id || 'tm', summary: tm.goal, goal: tm.goal, status: tm.status || 'Completed', createdAt: tm.ts, steps: [] });
        });
      }
      taskList.innerHTML = '';
      if (!items.length) {
        var emptyT = document.createElement('div');
        emptyT.className = 'activity-empty';
        emptyT.textContent = 'No autonomous multi-step tasks recorded in this session yet.';
        taskList.appendChild(emptyT);
      } else {
        items.slice(0, 12).forEach(function (p) {
          var row = document.createElement('div');
          row.className = 'int-item';
          var top = document.createElement('div');
          top.className = 'int-item-top';
          var nm = document.createElement('div');
          nm.className = 'int-name';
          nm.textContent = p.summary || p.goal || 'Autonomous task';
          var bd = document.createElement('span');
          bd.className = 'je-status st-' + String(p.status || 'Completed').toLowerCase().replace(/\s+/g, '-');
          bd.textContent = p.status || 'Completed';
          top.appendChild(nm);
          top.appendChild(bd);
          row.appendChild(top);
          var meta = document.createElement('div');
          meta.className = 'int-desc';
          var sc = Array.isArray(p.steps) ? p.steps.length : 0;
          meta.textContent = (sc ? sc + ' steps · ' : '') + (p.createdAt ? new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');
          row.appendChild(meta);
          taskList.appendChild(row);
        });
      }
    }
    if (schedList) {
      var scheds = Array.isArray(S.settings.scheduledTasks) ? S.settings.scheduledTasks.slice().reverse() : [];
      schedList.innerHTML = '';
      if (!scheds.length) {
        var emptyS = document.createElement('div');
        emptyS.className = 'activity-empty';
        emptyS.textContent = 'No Android reminders or scheduled tasks yet. Ask EVOXA to set a reminder to schedule one.';
        schedList.appendChild(emptyS);
      } else {
        scheds.slice(0, 12).forEach(function (sc) {
          var row = document.createElement('div');
          row.className = 'int-item';
          var top = document.createElement('div');
          top.className = 'int-item-top';
          var nm = document.createElement('div');
          nm.className = 'int-name';
          nm.textContent = sc.text || 'Reminder';
          var bd = document.createElement('span');
          bd.className = 'je-status st-' + String(sc.status || 'Scheduled').toLowerCase().replace(/\s+/g, '-');
          bd.textContent = sc.status || 'Scheduled';
          top.appendChild(nm);
          top.appendChild(bd);
          row.appendChild(top);
          var meta = document.createElement('div');
          meta.className = 'int-desc';
          meta.textContent = sc.error ? sc.error : ('Due around ' + new Date(sc.dueAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
          row.appendChild(meta);
          schedList.appendChild(row);
        });
      }
    }
  }

  async function runTurn(userText, image, opts) {
    opts = opts || {};
    var turnConvGen = opts.turnGen || (convCtrl ? convCtrl.getTurnGen() : 0);
    if (convCtrl) convCtrl.onAssistantThinkingStart(turnConvGen);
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
    var lastPaintAt = 0;
    var pendingText = '';
    var roundRaw = '';
    var cancelled = false;
    // Relationship bookkeeping: showing up counts, kindness warms her,
    // rudeness hurts. The reaction plays when this turn finishes.
    var relReaction = null;
    if (!image && userText) {
      var relLow = String(userText).toLowerCase();
      S.settings.interactions = (S.settings.interactions || 0) + 1;
      if (!S.settings.firstSeen) S.settings.firstSeen = Date.now();
      S.settings.lastSeen = Date.now();
      S._moodOverride = '';
      var relDelta = 0.6;
      if (/\b(love you|miss(ed)? you|i like you|i adore you|you('re| are) (so )?(cute|beautiful|pretty|amazing|wonderful|special|the best)|thank you|thanks a lot|my favorite|my favourite)\b/.test(relLow)) {
        relDelta += 3;
        var affNow = Number(S.settings.affinity) || 0;
        relReaction = affNow >= 55 ? 'heart_hands' : affNow >= 30 ? 'blow_kiss' : 'wave';
        S._moodOverride = 'shy and happy';
      } else if (/\b(good morning|good night|good evening)\b/.test(relLow)) {
        relDelta += 1;
      }
      if (/\b(hate you|shut up|stupid|idiot|useless)\b/.test(relLow)) {
        relDelta -= 4;
        S._moodOverride = 'hurt and quiet';
        relReaction = null;
      }
      adjustAffinity(relDelta);
      save();
    }

    function paint(final) {
      // Re-rendering the whole markdown on every streamed chunk is O(n^2)
      // on long replies and a top lag source: throttle intermediate paints
      // (final paint always runs and is where previews attach).
      var nowMs = Date.now();
      if (!final && nowMs - lastPaintAt < 90) return;
      lastPaintAt = nowMs;
      var show = visibleStream(pendingText);
      bubble.innerHTML = MD.render(show) +
        (final ? '' : '<span class="stream-cursor"></span>');
      scrollChat();
      if (final && window.EvoxaPreviews) {
        var bEl = bubble;
        requestAnimationFrame(function () {
          try { EvoxaPreviews.enhance(bEl); } catch (e) { }
        });
      }
    }

    function onDelta(piece) {
      if (S.stopRequested) return;
      roundRaw += piece;
      var emo = EMO.parse(roundRaw);
      if (emo.emotion) applyEmotion(emo.emotion);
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
    var activeTaskPlan = null;
    var taskType = 'general';
    S.ephemeralTurn = !!(window.EvoxaJarvis && EvoxaJarvis.isMemoryOptOut && EvoxaJarvis.isMemoryOptOut(userText));

    // Intelligent automatic memory extraction for durable identity/location/preferences
    if (!image && !S.ephemeralTurn && window.EvoxaJarvis && EvoxaJarvis.extractAutoMemory) {
      var autoFacts = EvoxaJarvis.extractAutoMemory(userText);
      autoFacts.forEach(function (af) { addFact(af); });
    }

    var pendingReply = (!image && WA && WA.hasPending()) ? WA.consumeReply(userText) : null;
    var localAction = image ? null : pendingReply || await tryFastAction(userText);

    // Explicit "Remember..." / "Add this in your memory..." always persists cleanly to S.facts
    if (!image && !localAction && !S.ephemeralTurn && window.EvoxaJarvis && EvoxaJarvis.parseExplicitMemoryRequest) {
      var explicitFact = EvoxaJarvis.parseExplicitMemoryRequest(userText);
      if (explicitFact) {
        addFact(explicitFact);
        renderToolTraces(assistantRef, [{ name: 'remember', args: { fact: explicitFact }, result: { ok: true, facts: S.facts.length } }]);
        localAction = { text: 'Saved to your long-term memory: **' + explicitFact + '**.', emotion: 'happy' };
      }
    }

    // Central authorization gate for destructive memory/history wipe requests
    if (!image && !localAction && isDestructiveUserRequest(userText) && S.settings.confirmExternalActions !== false) {
      activeTaskPlan = {
        id: 'confirm_' + Date.now(),
        goal: userText,
        summary: 'Confirm destructive memory/history request',
        taskType: 'general',
        status: 'Waiting for User',
        steps: [{ id: 'confirm_step', title: 'Await explicit user confirmation before modifying saved data', status: 'Waiting for User' }],
        createdAt: Date.now()
      };
      renderJarvisExecCard(activeTaskPlan);
      $('typingText').textContent = 'awaiting confirmation';
      var okDestruct = await requestJarvisConfirm({
        title: 'Confirm Data Removal',
        description: 'This request asks to clear or delete stored EVOXA memory or history data: "' + String(userText).slice(0, 120) + '"'
      });
      if (!okDestruct) {
        activeTaskPlan.status = 'Cancelled';
        activeTaskPlan.steps[0].status = 'Cancelled';
        renderJarvisExecCard(activeTaskPlan);
        localAction = { text: 'Action cancelled. Your saved memory and conversation data were kept intact.', emotion: 'calm' };
      } else {
        activeTaskPlan.status = 'Completed';
        activeTaskPlan.steps[0].status = 'Completed';
        renderJarvisExecCard(activeTaskPlan);
        S.facts = [];
        S.factMeta = {};
        S.notes = [];
        S.tasks = [];
        save();
        renderMemory();
        updateWelcome();
        localAction = { text: 'All saved long-term memory facts, notes, and tasks have been cleared as confirmed.', emotion: 'calm' };
      }
    }

    // 8.1 Jarvis Autonomous Planning & Tool Execution Engine
    var routedIntent = null;
    var routedResult = null;
    var jarvisPlanUsed = false;
    var isDeviceOffline = (typeof navigator !== 'undefined' && navigator.onLine === false);
    if (isDeviceOffline && !image && !localAction) {
      var offIntent = window.EvoxaTools ? EvoxaTools.classifyIntent(userText, S.settings) : null;
      var needsLiveNet = !!(offIntent && (offIntent.tool === 'web_research' || offIntent.tool === 'web_search' || offIntent.tool === 'news_latest' || offIntent.tool === 'weather_get'))
        || /\b(live web|latest news|breaking news|right now|today'?s news|weather|forecast|release date|current price|live score|search (the )?web|look up online)\b/i.test(userText);
      if (needsLiveNet) {
        working = working.concat([{
          role: 'user',
          content: '[OFFLINE NOTICE: Device has no active internet connection right now. Live web search, Google AI Overview, and real-time verification are unavailable offline. Do NOT guess or fabricate live dates, news, or weather—inform the user honestly that live web lookup is unavailable offline and offer only offline reasoning or ask them to reconnect.]'
        }]);
      }
    }
    // Explicit opt-in multi-brain verification only when user specifically requests comparing brains
    if (!image && !localAction && !isDeviceOffline && window.EvoxaAgentBrains && EvoxaAgentBrains.detectExplicitCompareRequest) {
      var cmpReq = EvoxaAgentBrains.detectExplicitCompareRequest(userText);
      if (cmpReq && cmpReq.requested) {
        $('typing').hidden = false;
        $('typingText').textContent = 'comparing brains';
        var cmpOut = await EvoxaAgentBrains.compareAndReconcile({
          prompt: cmpReq.cleanPrompt,
          settings: S.settings,
          threadId: S.activeThreadId,
          system: buildSystem(),
          researchToolFn: function (nm, ag) { return execTool(nm, ag, { originalUserQuery: cmpReq.cleanPrompt }); },
          isCancelled: function () { return S.stopRequested; }
        });
        if (cmpOut && cmpOut.ok && cmpOut.text) {
          localAction = { text: cmpOut.text, emotion: 'thoughtful' };
        }
      }
    }

    if (!image && !localAction && !isDeviceOffline && window.EvoxaJarvis && S.settings.autonomousPlanning !== false) {
      var decision = await EvoxaJarvis.analyzeAndPlan(userText, {
        settings: S.settings,
        threadId: S.activeThreadId,
        recentMessages: S.messages.slice(-6),
        userFacts: S.facts,
        hasAi: hasAnyKey(),
        bridge: B
      });
      if (S.stopRequested) cancelled = true;
      if (!cancelled && decision && decision.kind === 'challenge_audit') {
        var refT = decision.refTask;
        var srcLines = (refT && Array.isArray(refT.findings))
          ? refT.findings.map(function (f) {
            var qUsed = (f.output && f.output.executedQueries && f.output.executedQueries.length)
              ? ('queries=' + f.output.executedQueries.join(', '))
              : '';
            var srcs = (f.output && Array.isArray(f.output.sources))
              ? f.output.sources.slice(0, 5).map(function (s) { return (s.title || s.url) + ' (' + s.url + ')'; }).join('; ')
              : 'none';
            return '- ' + f.step + ' [' + f.tool + '] ' + qUsed + ' sources: ' + srcs;
          }).join('\n')
          : '';
        working = working.concat([{
          role: 'user',
          content: '[PROVENANCE & ERROR RECOVERY AUDIT: The user is asking where your previous details came from or which year they belong to.\n' +
            (srcLines
              ? ('Exact research trace recorded for this conversation:\n' + srcLines + '\nOnly cite these exact URLs and dates — do NOT invent outlets, years, or "speculative drafts". If the sources were missing or covered the wrong year, explain honestly.)')
              : 'No verifiable live web sources were fetched for that previous reply. Admit honestly that the prior reply did not pull verified live sources instead of naming imaginary sources or "speculative drafts", and offer/run fresh verification if requested.') + ']'
        }]);
      } else if (!cancelled && decision && decision.kind === 'followup' && decision.refTask) {
        taskType = 'research';
        working = working.concat([{
          role: 'user',
          content: 'FOLLOW-UP TASK CONTEXT (reuse verified findings below instead of repeating searches):\nGoal: '
            + decision.refTask.goal + '\n' + (decision.refTask.digest || decision.refTask.finalText || '')
        }]);
      } else if (!cancelled && decision && decision.kind === 'plan' && decision.plan) {
        jarvisPlanUsed = true;
        activeTaskPlan = decision.plan;
        taskType = activeTaskPlan.taskType || 'research';
        $('typing').hidden = false;
        $('typingText').textContent = 'planning & executing';
        renderJarvisExecCard(activeTaskPlan);
        await EvoxaJarvis.runPlan(activeTaskPlan, {
          settings: S.settings,
          bridge: B,
          onUpdate: function (p) {
            renderJarvisExecCard(p);
            if (p.status === 'Running' && p.steps) {
              var cur = p.steps.find(function (s) { return s.status === 'Running' || s.status === 'Waiting for Tool'; });
              if (cur) $('typingText').textContent = cur.title;
            }
          },
          requestConfirm: requestJarvisConfirm,
          isCancelled: function () { return S.stopRequested; }
        });
        if (S.stopRequested || activeTaskPlan.status === 'Cancelled') {
          cancelled = true;
        } else {
          var traces = activeTaskPlan.steps.filter(function (s) { return !!s.output; }).map(function (s) {
            return { name: s.fallbackUsed || s.tool, args: s.args || {}, result: s.output };
          });
          if (traces.length) renderToolTraces(assistantRef, traces);
          var synth = EvoxaJarvis.buildSynthesisContext(activeTaskPlan, {
            compact: isLocalTargetSelected(!!image)
          });
          if (synth && synth.prompt) {
            working = working.concat([{ role: 'user', content: synth.prompt }]);
          }
          var fallbackTxt = EvoxaJarvis.fallbackDirectReport(activeTaskPlan);
          if (fallbackTxt) {
            routedResult = { ok: true, directAnswer: fallbackTxt };
          }
        }
      }
    }

    // 8.0 Single-tool fast intent router fallback when Jarvis stayed in direct chat mode
    if (!image && !localAction && !jarvisPlanUsed && !cancelled && !isDeviceOffline && window.EvoxaTools) {
      routedIntent = EvoxaTools.classifyIntent(userText, S.settings);
      if (routedIntent) {
        taskType = (routedIntent.tool === 'web_search' || routedIntent.tool === 'web_research' || routedIntent.tool === 'news_latest') ? 'research' : 'tool';
        $('typing').hidden = false;
        $('typingText').textContent = routedIntent.progressLabel || 'working';
        routedResult = await EvoxaTools.execute(routedIntent.tool, routedIntent.args, {
          settings: S.settings,
          bridge: B,
          facts: S.facts,
          originalUserQuery: userText,
          isCancelled: function () { return S.stopRequested; }
        });
        if (S.stopRequested) cancelled = true;
        if (!cancelled && routedResult) {
          renderToolTraces(assistantRef, [{ name: routedIntent.tool, args: routedIntent.args, result: routedResult }]);
          if ((routedIntent.direct || !hasAnyKey()) && routedResult.ok && routedResult.directAnswer) {
            localAction = { text: routedResult.directAnswer, emotion: 'happy' };
          } else if (!routedResult.ok && !routedResult.needsAiFallback && !hasAnyKey()) {
            localAction = { text: routedResult.error || 'Live service unavailable right now.', emotion: 'serious' };
          } else if (routedResult.ok) {
            working = working.concat([{ role: 'user', content: EvoxaTools.formatPromptContext(routedIntent.tool, routedResult) }]);
          }
        }
      }
    }

    if (cancelled || S.stopRequested) {
      // Skips AI invocation cleanly if stopped while tool executed
    } else if (localAction) {
      if (localAction.emotion) applyEmotion(localAction.emotion);
      else applyEmotion('happy');
      fullVisible = EMO.strip(localAction.text);
      pendingText = fullVisible;
      paint(true);
      assistantRef.content = fullVisible;
      lastProviderCfg = null;
    } else {
    try {
      if (!hasAnyKey()) {
        if (routedResult && routedResult.ok && routedResult.directAnswer) {
          fullVisible = routedResult.directAnswer;
          pendingText = fullVisible;
          paint(true);
          assistantRef.content = fullVisible;
          lastProviderCfg = null;
        } else {
          throw new Error('no keys');
        }
      } else {

      var rounds = 0;
      var toolImage = null;
      var visionDropped = false;
      var turnBudget = (window.EvoxaJarvis && EvoxaJarvis.createBudget)
        ? EvoxaJarvis.createBudget({ maxToolCalls: 8, maxModelCalls: 5, reservedFinalResponseCalls: 1 })
        : null;
      var streamedMsgState = 'Completed';
      S.activeStreamId = assistantRef.mid;
      while (rounds < 4) {
        if (S.stopRequested) { cancelled = true; break; }
        var reserveOnly = rounds >= 3 || (turnBudget && !turnBudget.canCallModelForToolRound());
        rounds++;
        if (turnBudget) turnBudget.consumeModelCall();
        if (reserveOnly && rounds > 1) {
          working = working.concat([{
            role: 'user',
            content: 'Tool execution budget is now reserved strictly for the final answer. Using ONLY the gathered information above, provide the complete user-facing response now (mentioning any incomplete steps honestly). Do NOT emit any <tool> tags.'
          }]);
        }
        var result = await AI.stream({
          settings: S.settings,
          threadId: S.activeThreadId,
          system: buildSystem(),
          messages: working,
          taskType: taskType,
          // A tool screenshot attaches to the next round only when a
          // vision-capable provider is actually configured; otherwise the
          // round continues text-only instead of failing outright.
          image: rounds === 1 ? image
            : (toolImage && AI.chain(S.settings, true).length ? toolImage : null),
          onDelta: function (piece) {
            onDelta(piece);
            var cleanSnap = sanitizeMessageText(visibleStream(pendingText));
            if (cleanSnap) {
              upsertConversationMessage({
                id: assistantRef.mid,
                role: 'assistant',
                content: cleanSnap,
                ts: Date.now(),
                state: 'Streaming',
                provider: lastProviderCfg ? lastProviderCfg.id : ''
              });
              save();
            }
          },
          onProvider: function (cfg) { lastProviderCfg = cfg; updateBrainChip(cfg); },
          onFallbackNotice: function (cfg) {
            toast('Cloud limit reached — continuing locally with ' + (cfg.modelName || 'Local Model'));
          },
          onStatus: function (msg) {
            lastError = msg;
            if (msg && $('typing') && !$('typing').hidden && $('typingText')) {
              $('typingText').textContent = String(msg).slice(0, 42);
            }
          },
          isCancelled: function () { return S.stopRequested; }
        });
        if (S.stopRequested) { cancelled = true; break; }

        var parsed = AI.extractTools(roundRaw);
        if (result && Array.isArray(result.toolRequests) && result.toolRequests.length) {
          result.toolRequests.forEach(function (tr) {
            if (!tr || !tr.name) return;
            var dup = parsed.calls.some(function (c) { return c.name === tr.name && JSON.stringify(c.args) === JSON.stringify(tr.args || {}); });
            if (!dup) parsed.calls.push({ name: tr.name, args: tr.args || {} });
          });
        }
        var visibleRound = sanitizeMessageText(EMO.strip(parsed.text).trim());
        var emoRound = EMO.parse(parsed.text);
        if (emoRound.emotion) applyEmotion(emoRound.emotion);
        fullVisible = fullVisible ? (visibleRound ? fullVisible + '\n\n' + visibleRound : fullVisible) : visibleRound;
        pendingText = fullVisible;
        if (result && result.incomplete) {
          streamedMsgState = 'Interrupted';
          if (fullVisible) {
            fullVisible += '\n\n_Response stopped before completion (token/stream limit reached)._';
            pendingText = fullVisible;
          }
        }
        paint(true);

        if (!parsed.calls.length || reserveOnly) {
          $('typing').hidden = true;
          assistantRef.content = fullVisible;
          lastProviderCfg = { id: result.provider, model: result.model };
          break;
        }
        $('typing').hidden = false;
        $('typingText').textContent = 'running tool';

        if (turnBudget && !turnBudget.canRunTool()) {
          // Stop executing tools cleanly and run reserved final synthesis call on next loop iteration.
          rounds = 3;
          working = working.concat([
            { role: 'assistant', content: parsed.text || '' },
            { role: 'user', content: 'Tool call budget is exhausted. Do NOT call any more tools. Summarize what was gathered so far cleanly for the user and state clearly if anything remains unverified.' }
          ]);
          roundRaw = '';
          continue;
        }

        var budgetCalls = turnBudget
          ? parsed.calls.slice(0, Math.max(1, turnBudget.remainingToolCalls()))
          : parsed.calls;
        var results = await AI.executeTools(budgetCalls, {
          tool: function (name, args) {
            if (turnBudget) {
              var ck = turnBudget.getCached(name, args);
              if (ck) return ck;
            }
            return execTool(name, args, { originalUserQuery: userText }).then(function (r) {
              if (turnBudget) turnBudget.recordToolCall(name, args, r, false);
              if (r && r.ok && (name === 'web_search' || name === 'web_research') && window.EvoxaJarvis) {
                EvoxaJarvis.saveThreadTaskContext(S.activeThreadId, {
                  id: 'tool_' + Date.now(),
                  goal: userText,
                  steps: [{ id: 's1', title: 'Live web search', tool: name, status: 'Completed', output: r }]
                }, r.directAnswer || '');
              }
              return r;
            });
          },
          settings: S.settings,
          facts: S.facts,
          userName: S.settings.userName
        });
        if (S.stopRequested) { cancelled = true; break; }
        renderToolTraces(assistantRef, results);
        haptic(10);
        // A screenshot tool result carries a vision preview: attach it to the
        // next round as a real image so a vision brain can actually see it.
        (results || []).forEach(function (r) {
          var res = r.result || {};
          var d = res.data || res;
          var b64 = d.imageBase64 || res.imageBase64 || '';
          if (typeof b64 === 'string' && b64.length > 80 && b64.indexOf('[image') !== 0) {
            toolImage = 'data:' + (d.imageMime || res.imageMime || 'image/jpeg') + ';base64,' + b64;
          } else if (d.imageUrl || res.imageUrl) {
            toolImage = d.imageUrl || res.imageUrl;
          }
        });
        if (toolImage && !AI.chain(S.settings, true).length) {
          // No vision brain configured: strip the preview so the text brain
          // cannot pretend it saw the screen, and tell it so explicitly.
          toolImage = null;
          (results || []).forEach(function (r) {
            if (r.result && r.result.data) r.result.data.imageBase64 = '';
            if (r.result) r.result.imageBase64 = '';
          });
          visionDropped = true;
        }

        var toolMsgBody = (isLocalTargetSelected(!!(image || toolImage)) && AI.compactToolResultsMessage)
          ? AI.compactToolResultsMessage(results, 1550)
          : AI.toolResultsMessage(results);
        working = working.concat([
          { role: 'assistant', content: parsed.text || '(tool execution requested)' },
          { role: 'user', content: toolMsgBody
            + (visionDropped
              ? '\nNOTE: the screenshot preview was NOT attached because no vision-capable model is connected. Do not invent what is on the screen; tell the user the screenshot is saved but you cannot view it yet, and that adding a Gemini key enables screen summaries.'
              : '') }
        ]);
        visionDropped = false;
        roundRaw = '';
        pendingText = fullVisible;
        setState('thinking');
        $('typing').hidden = false;
        $('typingText').textContent = 'synthesizing';
      }
      }
      if (!fullVisible.trim()) {
        if (routedResult && routedResult.ok && routedResult.directAnswer) {
          fullVisible = routedResult.directAnswer;
        } else if (results && results.length && turnBudget) {
          fullVisible = turnBudget.exhaustionMessage(true);
          streamedMsgState = 'Failed';
        } else {
          throw new Error('empty');
        }
      }
    } catch (e) {
      if (S.stopRequested || (e && e.cancelled)) {
        // STOP must abort the turn, never fall through to the offline brain.
        cancelled = true;
      } else if (e && e.partialText && e.partialText.trim()) {
        // Preserve mid-stream partial output cleanly and mark state as Interrupted.
        var cleanPart = sanitizeMessageText(EMO.strip(e.partialText));
        fullVisible = cleanPart + '\n\n_Response interrupted by provider before completion._';
        pendingText = fullVisible;
        paint(true);
        assistantRef.content = fullVisible;
        streamedMsgState = 'Interrupted';
        lastError = 'The selected AI provider interrupted the response. Your conversation has been preserved.';
      } else {
        var noKeys = !hasAnyKey();
        usedOffline = true;
        var isEmptyResp = e && e.streamStatus === 'empty';
        var fallback = (routedResult && routedResult.ok && routedResult.directAnswer)
          ? routedResult.directAnswer
          : (isEmptyResp && S.settings.routingPolicy === 'manual')
            ? 'The provider returned an empty response. EVOXA couldn\'t retrieve a usable answer.'
            : await AI.offline(userText, {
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
        if (isEmptyResp) streamedMsgState = 'Failed';
        pendingText = fullVisible;
        paint(true);
        assistantRef.content = fullVisible;
        lastProviderCfg = null;
        if (!noKeys && e.message && e.message !== 'no keys' && e.message !== 'empty') {
          lastError = isEmptyResp ? 'The provider returned an empty response. EVOXA couldn\'t retrieve a usable answer.' : e.message;
        }
      }
    }
    }

    S.activeStreamId = '';
    if (cancelled || S.stopRequested) {
      $('typing').hidden = true;
      if (paintFrame) { cancelAnimationFrame(paintFrame); paintFrame = null; }
      var stoppedText = sanitizeMessageText(String(pendingText || fullVisible || '').trim());
      if (stoppedText) {
        bubble.innerHTML = MD.render(visibleStream(stoppedText));
        assistantRef.content = stoppedText;
        upsertConversationMessage({
          id: assistantRef.mid,
          role: 'assistant',
          content: stoppedText,
          ts: Date.now(),
          state: 'Cancelled',
          provider: 'stopped'
        });
        saveNow();
      } else {
        // Never leave an empty "ghost" bubble or Streaming placeholder in history.
        S.messages = S.messages.filter(function (m) { return m && m.id !== assistantRef.mid; });
        assistantRef.root.remove();
        saveNow();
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
    fullVisible = sanitizeMessageText(finalEmo.text.trim());
    // Relationship warmth shows in her tone only (face/body stay frozen).
    if (!cancelled && relReaction && !localAction && !image) {
      applyEmotion(relReaction === 'heart_hands' ? 'happy' : 'playful');
    }
    S.busy = false;
    if (B.setBusy) B.setBusy(false);

    // finalise
    var finalState = typeof streamedMsgState === 'string' ? streamedMsgState : 'Completed';
    var head = assistantRef.root.querySelector('.msg-head');
    var modelTag = localAction ? 'on-device action' : usedOffline ? 'local fallback' :
      (lastProviderCfg ? providerLabel(lastProviderCfg.id) + ' · ' + String(lastProviderCfg.model || '').split('/').pop() : '');
    if (modelTag && head) {
      var m = document.createElement('span');
      m.className = 'msg-model';
      m.textContent = modelTag;
      head.insertBefore(m, head.querySelector('.msg-time'));
    }
    if (head && finalState !== 'Completed' && !head.querySelector('.msg-state-badge')) {
      var sb = document.createElement('span');
      sb.className = 'msg-state-badge st-' + finalState.toLowerCase();
      sb.textContent = finalState.toLowerCase();
      head.appendChild(sb);
    }
    if (usedOffline) setState('offline');
    else setState('idle');

    upsertConversationMessage({
      id: assistantRef.mid,
      role: 'assistant',
      content: fullVisible,
      ts: Date.now(),
      state: finalState,
      provider: localAction ? 'device' : usedOffline ? 'local' : (lastProviderCfg ? lastProviderCfg.id : '')
    });
    if (activeTaskPlan && activeTaskPlan.status !== 'Cancelled' && !S.ephemeralTurn && window.EvoxaJarvis) {
      var savedCtx = EvoxaJarvis.saveThreadTaskContext(S.activeThreadId, activeTaskPlan, fullVisible);
      if (savedCtx) {
        S.taskMemory = (S.taskMemory || []).concat([savedCtx]).slice(-20);
      }
    }
    saveNow();
    if (S.activeDest === 'activity') renderActivity();

    updateBrainChip(lastProviderCfg);
    SFX.receive();

    var spoken = speechClean(fullVisible);
    if (S.stopRequested || (convCtrl && !convCtrl.isActiveGeneration(turnConvGen))) {
      S.stopRequested = false;
      setState(hasAnyKey() ? 'idle' : 'offline');
      resumeWake();
    } else if (S.settings.speak && spoken) {
      if (convCtrl) convCtrl.onAssistantSpeakQueued(turnConvGen);
      setTimeout(function () {
        if (convCtrl && !convCtrl.isActiveGeneration(turnConvGen)) return;
        speakText(fullVisible);
      }, 120);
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
    var file = S.pendingFile;
    if (!text && !image && !file) return;
    closeAttachMenu();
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

    var displayText = text || (file ? ('Attached file: ' + file.name) : 'What do you see? Be specific and useful.');
    var promptText = displayText;
    if (file) {
      var sizeTxt = formatBytes(file.size || 0);
      if (file.text) {
        promptText = (text ? text + '\n\n' : 'Please inspect this attached file:\n\n')
          + '[Attached file: ' + file.name + ' (' + sizeTxt + ')]\n```\n' + file.text + '\n```';
      } else {
        promptText = (text ? text + '\n\n' : '')
          + '[Attached file: ' + file.name + ' (' + (file.type || 'binary') + ', ' + sizeTxt + ')]';
      }
    }

    clearAttachment();
    if (!opts.alreadyAdded) addUserMessage(displayText, image || null);
    S.pendingImage = null;
    S.pendingFile = null;
    hideWelcome();
    scrollChat(true);
    $('typing').hidden = false;
    $('typingText').textContent = 'thinking';
    SFX.send();
    haptic(9);
    setLive('');

    if ($('inputBar').hidden === false) {
      $('input').value = '';
      autosize($('input'));
    } else {
      syncSendButton();
    }

    await runTurn(promptText, image || null, opts);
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

  // Utterances waiting for the voice to actually start. The TTS engine takes a
  // moment to warm up, so the mouth must not begin with the text: she starts
  // moving her lips only on the tts 'start' event (see handleTts), exactly
  // when the audio begins.
  var ttsSpeechQueue = [];
  function speakText(text) {
    var emo = EMO.parse(text);
    if (emo.emotion) applyEmotion(emo.emotion);
    var clean = speechClean(emo.text);
    if (!clean) return;
    ttsSpeechQueue.push(clean);
    if (ttsSpeechQueue.length > 8) ttsSpeechQueue = ttsSpeechQueue.slice(-8);
    B.speak(clean);
  }

  function resumeWake() {
    if (S.settings.wake && !S.busy && !S.speaking && !S.sidebarOpen && $('camera').hidden) {
      B.wake(true);
      S.wakeOn = true;
      setState('wake', 'WAKE WORD');
      setLive('Say “Evoxa…”');
    }
  }

  // ---------------------------------------------------------------- memory

  function addFact(fact) {
    if (S.ephemeralTurn) return;
    var f = String(fact || '').trim();
    if (!f) return;
    var low = f.toLowerCase();
    var core = low.replace(/^(user is from |user lives in |user is based in |user's |user is |user preference:\s*)/, '').trim();
    if (S.facts.some(function (x) {
      var xl = x.toLowerCase();
      return xl === low || (core.length >= 4 && xl === core) || xl.endsWith(' ' + core);
    })) return;
    S.facts.push(f);
    if (S.facts.length > 120) S.facts = S.facts.slice(-120);
    if (window.EvoxaJarvis && EvoxaJarvis.extractMemoryCategory) {
      if (!S.factMeta || typeof S.factMeta !== 'object') S.factMeta = {};
      S.factMeta[f] = EvoxaJarvis.extractMemoryCategory(f);
    }
    saveNow();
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
    if ($('routingPolicy')) $('routingPolicy').value = s.routingPolicy || 'automatic';
    if ($('swAutoLocalFallback')) $('swAutoLocalFallback').setAttribute('aria-checked', s.autoLocalFallback === false ? 'false' : 'true');
    if ($('localContextSel')) $('localContextSel').value = String(s.localContext || 0);
    if ($('localThreadsSel')) $('localThreadsSel').value = String(s.localThreads || 0);
    if ($('swAutoPlan')) $('swAutoPlan').setAttribute('aria-checked', s.autonomousPlanning === false ? 'false' : 'true');
    if ($('swConfirmActions')) $('swConfirmActions').setAttribute('aria-checked', s.confirmExternalActions === false ? 'false' : 'true');
    if ($('swAutoBrain')) $('swAutoBrain').setAttribute('aria-checked', s.provider === 'auto' ? 'true' : 'false');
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
    if ($('swAnimations')) $('swAnimations').setAttribute('aria-checked', s.animations === false ? 'false' : 'true');
    if ($('swBlur')) $('swBlur').setAttribute('aria-checked', s.blur === false ? 'false' : 'true');
    if ($('fontSizeSlider')) $('fontSizeSlider').value = s.fontScale || 1;
    document.querySelectorAll('#themeCards .theme-card').forEach(function (c) {
      c.classList.toggle('active', c.dataset.theme === (s.theme || 'dark'));
    });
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
    var layoutSel = $('layoutSel');
    if (layoutSel) layoutSel.value = S.settings.layout || 'split';
    updateLayoutControls();
    var swMatureEl = $('swMature');
    if (swMatureEl) swMatureEl.setAttribute('aria-checked', S.settings.matureMode ? 'true' : 'false');
    if ($('webSearchEngine')) $('webSearchEngine').value = s.webSearchEngine || 'google';
    var hs = s.hearing || {};
    if ($('hearingEngineSel')) $('hearingEngineSel').value = hs.engineMode || 'auto';
    if ($('hearingLangSel')) $('hearingLangSel').value = hs.preferredLang || 'auto';
    if ($('voiceQuickLang')) $('voiceQuickLang').value = hs.preferredLang || 'auto';
    if ($('hearingScriptSel')) $('hearingScriptSel').value = hs.scriptPref || 'mixed';
    if ($('hearingPatienceSel')) $('hearingPatienceSel').value = hs.patienceMode || 'balanced';
    if ($('swHearingCloudFallback')) $('swHearingCloudFallback').setAttribute('aria-checked', hs.allowCloudFallback === false ? 'false' : 'true');
    if ($('hearingVocabInput') && document.activeElement !== $('hearingVocabInput')) $('hearingVocabInput').value = hs.customVocabText || '';
    if ($('voiceModeSel')) $('voiceModeSel').value = s.voiceMode || 'auto';
    if ($('swAutoUseLive')) $('swAutoUseLive').setAttribute('aria-checked', s.autoUseLive === false ? 'false' : 'true');
    if ($('geminiLiveModelSel')) $('geminiLiveModelSel').value = s.geminiLiveModel || '';
    if ($('geminiLiveVoiceSel')) $('geminiLiveVoiceSel').value = s.geminiLiveVoice || 'Aoede';
    var nr = s.notificationRead || {};
    if ($('swNotifReadEnabled')) $('swNotifReadEnabled').setAttribute('aria-checked', nr.enabled ? 'true' : 'false');
    if ($('swNotifWa')) $('swNotifWa').setAttribute('aria-checked', nr.whatsapp ? 'true' : 'false');
    if ($('swNotifEmail')) $('swNotifEmail').setAttribute('aria-checked', nr.email ? 'true' : 'false');
    if ($('swNotifSystem')) $('swNotifSystem').setAttribute('aria-checked', nr.system ? 'true' : 'false');
    syncVoiceModeBadges(null);
    syncVoiceSessionSettings();
    if (typeof renderRemoteBrowserConfig === 'function') renderRemoteBrowserConfig();
    if (typeof renderComputerUsePanel === 'function') renderComputerUsePanel();
    var dobEl = $('dobInput');
    if (dobEl && S.settings.dob) dobEl.value = S.settings.dob;
    renderRelationship();
    updateBrainChip(S.lastProvider);
    updateWelcome();
  }

  function renderRouting() {
    var sel = $('routing');
    if (!sel) return;
    sel.innerHTML = '<option value="auto">Auto · smart fallback</option>';
    Object.keys(AI.PROVIDERS).forEach(function (id) {
      var o = document.createElement('option');
      o.value = id;
      o.textContent = AI.PROVIDERS[id].label;
      sel.appendChild(o);
    });
    if (window.EvoxaAgentBrains && EvoxaAgentBrains.IDS) {
      var abGrp = document.createElement('optgroup');
      abGrp.label = 'Agent Brain Providers';
      EvoxaAgentBrains.IDS.forEach(function (id) {
        var cat = EvoxaAgentBrains.CATALOG[id] || { label: id };
        var st = EvoxaAgentBrains.getStatus(id, false);
        var ao = document.createElement('option');
        ao.value = id;
        ao.textContent = cat.label + (st && st.ready ? ' (Ready)' : ' (Setup needed)');
        abGrp.appendChild(ao);
      });
      sel.appendChild(abGrp);
    }
    var readyLocs = (AI.readyLocalModels && AI.readyLocalModels()) || [];
    if (readyLocs.length) {
      var grp = document.createElement('optgroup');
      grp.label = 'Local Models (Offline · Zero Quota)';
      readyLocs.forEach(function (m) {
        var opt = document.createElement('option');
        opt.value = 'local:' + m.id;
        opt.textContent = 'LOCAL · ' + m.name;
        grp.appendChild(opt);
      });
      sel.appendChild(grp);
    }
    var prefSel = $('selPreferredLocal');
    if (prefSel) {
      prefSel.innerHTML = '<option value="">Auto-select best installed</option>';
      readyLocs.forEach(function (m) {
        var po = document.createElement('option');
        po.value = m.id;
        po.textContent = m.name + ' (' + m.quantization + ')';
        prefSel.appendChild(po);
      });
      prefSel.value = S.settings.preferredLocalModel || '';
    }
    sel.value = S.settings.provider;
  }

  function fmtBytes(n) {
    var v = Number(n) || 0;
    if (v >= 1073741824) return (v / 1073741824).toFixed(2) + ' GB';
    if (v >= 1048576) return (v / 1048576).toFixed(1) + ' MB';
    if (v >= 1024) return Math.round(v / 1024) + ' KB';
    return v + ' B';
  }

  function renderLocalModels(snapOverride) {
    var box = $('localModelsList');
    if (!box) return;
    var snap = snapOverride || (B.llm && B.llm.catalog ? B.llm.catalog() : null) || {};
    var dev = snap.device || {};
    var models = Array.isArray(snap.models) ? snap.models : [];

    var readyCount = models.filter(function (m) { return m.installed && m.state === 'ready'; }).length;
    if ($('localModelsSummary')) {
      $('localModelsSummary').textContent = readyCount + ' installed · ' + fmtBytes(snap.installedBytes || 0);
    }
    if ($('ldcTitle')) {
      $('ldcTitle').textContent = snap.nativeAvailable
        ? (snap.loadedModelId ? ('Loaded: ' + ((models.find(function (x) { return x.id === snap.loadedModelId; }) || {}).name || snap.loadedModelId)) : 'llama.cpp ARM64 Runtime Ready')
        : 'Local Runtime Requires Android APK';
    }
    if ($('ldcMeta')) {
      var ramTxt = dev.totalRamMb ? ((dev.totalRamMb / 1024).toFixed(1) + ' GB RAM (' + (dev.availRamMb || 0) + ' MB free)') : 'Hardware info pending';
      var storeTxt = dev.freeStorageBytes ? (fmtBytes(dev.freeStorageBytes) + ' free storage') : '';
      var perfTxt = (snap.lastTokensPerSec && snap.lastTokensPerSec > 0) ? (' · Last speed: ' + Number(snap.lastTokensPerSec).toFixed(1) + ' tok/s') : '';
      $('ldcMeta').textContent = [ramTxt, storeTxt, dev.abis || ''].filter(Boolean).join(' · ') + perfTxt;
    }
    if ($('btnLocalUnload')) $('btnLocalUnload').hidden = !snap.loadedModelId;

    if (!models.length) {
      box.innerHTML = '<div class="callout" style="margin-top:0">On-device 4-bit model catalogue (Qwen3.5 0.8B/2B/4B, Gemma 3 1B, SmolLM2 1.7B, Gemma 4 E2B) is ready inside the EVOXA Android app.</div>';
      return;
    }

    box.innerHTML = '';
    models.forEach(function (m) {
      var isSelected = (S.settings.provider === ('local:' + m.id)) || (m.active && readyCount === 1);
      var card = document.createElement('div');
      card.className = 'lm-card' + (m.loaded || isSelected ? ' active' : '');
      card.dataset.modelId = m.id;

      var compatClass = m.compatibility === 'recommended' || m.compatibility === 'compatible' ? 'ok'
        : m.compatibility === 'tight_ram' ? 'warn' : 'bad';
      var compatLabel = m.compatibility === 'recommended' ? 'Recommended'
        : m.compatibility === 'compatible' ? 'Compatible'
        : m.compatibility === 'tight_ram' ? 'Tight RAM' : 'Incompatible';

      var stateMap = {
        available: 'Available',
        downloading: 'Downloading',
        paused: 'Paused',
        interrupted: 'Interrupted',
        verifying: 'Verifying SHA-256',
        installing: 'Installing',
        optimizing: 'Optimizing & Testing',
        ready: m.loaded ? 'Ready · Loaded' : 'Ready',
        incompatible: 'Incompatible',
        failed: 'Failed'
      };
      var stateText = stateMap[m.state] || m.state;
      var sizeTxt = fmtBytes(m.actualTotalBytes || m.sizeBytes);

      card.innerHTML =
        '<div class="lm-head">' +
          '<div class="lm-title"><b>' + esc(m.name) + ' · ' + esc(m.quantization) + '</b><span>' + esc(m.developer) + ' · ' + esc(m.ramCategory) + '</span></div>' +
          '<span class="lm-pill ' + (m.state === 'ready' ? 'ok' : (m.state === 'failed' || m.state === 'incompatible' ? 'bad' : '')) + '">' + esc(stateText) + '</span>' +
        '</div>' +
        '<div class="lm-badges">' +
          '<span class="lm-pill ' + compatClass + '">' + esc(compatLabel) + '</span>' +
          '<span class="lm-pill">' + esc(sizeTxt) + '</span>' +
          '<span class="lm-pill">' + esc(m.format) + ' · ctx ' + esc(String(m.safeCtx || m.defaultCtx)) + '</span>' +
          '<span class="lm-pill">' + esc(m.licenseName) + '</span>' +
        '</div>' +
        '<div class="lm-desc">' + esc(m.capabilitiesSummary) + (m.compatibilityReason && m.compatibility !== 'recommended' ? (' · <b>' + esc(m.compatibilityReason) + '</b>') : '') + '</div>' +
        (m.lastError ? '<div class="lm-desc" style="color:var(--err)">' + esc(m.lastError) + '</div>' : '');

      if (m.state === 'downloading' || m.state === 'paused' || m.state === 'interrupted' || m.state === 'verifying' || m.state === 'installing' || m.state === 'optimizing') {
        var prog = document.createElement('div');
        prog.className = 'lm-prog';
        var fill = document.createElement('i');
        fill.style.width = Math.max(4, m.percent || 0) + '%';
        prog.appendChild(fill);
        card.appendChild(prog);
      }

      var acts = document.createElement('div');
      acts.className = 'lm-acts';

      if (m.state === 'available' || m.state === 'failed') {
        var dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'btn small solid';
        dlBtn.textContent = m.state === 'failed' ? 'Retry Download' : 'Download';
        dlBtn.disabled = m.compatibility === 'incompatible';
        dlBtn.addEventListener('click', function () {
          openModal(
            'Download ' + m.name + ' (' + sizeTxt + ')',
            (m.licenseSummary || ('License: ' + m.licenseName)) + '\n\nRuns 100% locally on your phone with zero cloud API quota.',
            'Accept & Download',
            function () {
              B.llm.download(m.id, true);
              toast('Starting download for ' + m.name);
            }
          );
        });
        acts.appendChild(dlBtn);
      } else if (m.state === 'downloading') {
        var pBtn = document.createElement('button');
        pBtn.type = 'button';
        pBtn.className = 'btn small ghost';
        pBtn.textContent = 'Pause';
        pBtn.addEventListener('click', function () { B.llm.pause(m.id); });
        var cBtn = document.createElement('button');
        cBtn.type = 'button';
        cBtn.className = 'btn small ghost';
        cBtn.textContent = 'Cancel';
        cBtn.addEventListener('click', function () { B.llm.cancelDownload(m.id, true); });
        acts.appendChild(pBtn);
        acts.appendChild(cBtn);
      } else if (m.state === 'paused' || m.state === 'interrupted') {
        var rBtn = document.createElement('button');
        rBtn.type = 'button';
        rBtn.className = 'btn small solid';
        rBtn.textContent = 'Resume';
        rBtn.addEventListener('click', function () { B.llm.download(m.id, true); });
        var xBtn = document.createElement('button');
        xBtn.type = 'button';
        xBtn.className = 'btn small ghost';
        xBtn.textContent = 'Discard';
        xBtn.addEventListener('click', function () { B.llm.cancelDownload(m.id, true); });
        acts.appendChild(rBtn);
        acts.appendChild(xBtn);
      } else if (m.state === 'ready') {
        var activeThis = S.settings.provider === ('local:' + m.id);
        var useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'btn small ' + (activeThis ? 'ghost' : 'solid');
        useBtn.textContent = activeThis ? 'Selected for Chat' : 'Use in Chat';
        useBtn.addEventListener('click', function () {
          S.settings.provider = 'local:' + m.id;
          S.settings.preferredLocalModel = m.id;
          if ($('swAutoBrain')) $('swAutoBrain').setAttribute('aria-checked', 'false');
          B.llm.select(m.id);
          B.llm.load(m.id);
          save();
          renderRouting();
          updateBrainChip({ id: 'local', model: m.id, modelName: m.name });
          renderLocalModels();
          toast('Using ' + m.name + ' locally (zero quota)');
        });
        var testBtn = document.createElement('button');
        testBtn.type = 'button';
        testBtn.className = 'btn small ghost';
        testBtn.textContent = 'Test';
        testBtn.addEventListener('click', async function () {
          testBtn.disabled = true;
          testBtn.textContent = 'Testing…';
          try {
            var res = await B.llm.generateChat({ modelId: m.id, prompt: 'Reply with two words: EVOXA ready.', maxTokens: 24, temperature: 0.2 });
            toast(m.name + ' OK (' + Number(res.tokensPerSec || 0).toFixed(1) + ' tok/s)');
          } catch (err) {
            toast((err && err.message) || 'Local test failed', true);
          } finally {
            testBtn.disabled = false;
            testBtn.textContent = 'Test';
            renderLocalModels();
          }
        });
        var rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'btn small ghost';
        rmBtn.textContent = 'Uninstall';
        rmBtn.addEventListener('click', function () {
          openModal(
            'Uninstall ' + m.name + '?',
            'Removes the model weights (' + sizeTxt + ') to free space. Your chats and memories are never deleted.',
            'Uninstall',
            function () {
              B.llm.remove(m.id);
              if (S.settings.provider === ('local:' + m.id)) S.settings.provider = 'auto';
              if (S.settings.preferredLocalModel === m.id) S.settings.preferredLocalModel = '';
              save();
              renderRouting();
              updateBrainChip(null);
              renderLocalModels();
              toast(m.name + ' uninstalled');
            }
          );
        });
        acts.appendChild(useBtn);
        acts.appendChild(testBtn);
        acts.appendChild(rmBtn);
      }

      if (m.state === 'downloading' || m.state === 'paused' || m.state === 'interrupted') {
        var st = document.createElement('span');
        st.className = 'lm-stat';
        var spd = m.speedBytesPerSec ? (fmtBytes(m.speedBytesPerSec) + '/s · ') : '';
        st.textContent = (m.percent || 0) + '% · ' + spd + fmtBytes(m.downloadedBytes) + ' / ' + sizeTxt;
        acts.appendChild(st);
      }

      card.appendChild(acts);
      box.appendChild(card);
    });
  }

  var PROVIDER_META = {
    gemini: { title: 'Gemini', sub: "Google's most capable AI", glyph: '✦' },
    groq: { title: 'Groq', sub: 'Ultra-fast inference', glyph: 'G' },
    openrouter: { title: 'OpenRouter', sub: 'Access multiple models', glyph: '⇄' },
    mistral: { title: 'Mistral', sub: 'Powerful open models', glyph: 'M' },
    xai: { title: 'xAI Grok', sub: 'Real-time and witty', glyph: 'X' },
    evoxa: { title: 'Evoxa Built-in', sub: 'Keyless on-device fallback', glyph: 'E' },
    cerebras: { title: 'Cerebras', sub: 'Ultra-low latency', glyph: 'C' }
  };

  function renderProviders() {
    var box = $('providerList');
    box.innerHTML = '';
    var order = ['gemini', 'groq', 'openrouter', 'mistral', 'xai', 'evoxa', 'cerebras'];
    var ids = order.filter(function (id) { return !!AI.PROVIDERS[id]; });
    Object.keys(AI.PROVIDERS).forEach(function (id) {
      if (id.indexOf('custom') !== 0 && ids.indexOf(id) < 0) ids.push(id);
    });
    ids.forEach(function (id) {
      var p = AI.PROVIDERS[id];
      var meta = PROVIDER_META[id] || { title: p.label, sub: p.note, glyph: p.short.charAt(0) };
      var keyless = !!p.keyless;
      var connected = keyless || !!S.settings.keys[id];
      var isPreferred = (S.settings.provider === id) || (id === 'gemini' && connected);
      var model = S.settings.models[id] || p.defaultModel;
      var card = document.createElement('div');
      card.className = 'provider' + (connected ? ' connected' : '');
      card.dataset.id = id;

      var head = document.createElement('button');
      head.type = 'button';
      head.className = 'provider-head';
      head.innerHTML = '<span class="p-dot"></span>' +
        '<span class="p-brand ' + esc(id) + '">' + esc(meta.glyph) + '</span>' +
        '<span class="p-title"><b>' + esc(meta.title) + '</b><span>' + esc(meta.sub) + '</span></span>' +
        (isPreferred
          ? '<span class="p-check" aria-label="Active"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 13l4 4L19 7"/></svg></span>'
          : '<span class="p-badge">' + (connected ? 'linked' : 'free') + '</span>') +
        '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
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
        var badge = card.querySelector('.p-badge');
        if (badge) badge.textContent = S.settings.keys[id] ? 'linked' : 'free';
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
    if (typeof renderAgentBrains === 'function') renderAgentBrains();
  }

  function renderAgentBrains(forceRefresh) {
    var box = $('agentBrainList');
    var AB = window.EvoxaAgentBrains;
    if (!box || !AB) return;
    box.innerHTML = '';
    var statuses = AB.listStatus(!!forceRefresh);
    var statusMap = {};
    statuses.forEach(function (s) { if (s && s.id) statusMap[s.id] = s; });

    AB.IDS.forEach(function (id) {
      var cat = AB.CATALOG[id] || { id: id, label: id, short: id, glyph: 'B', sub: '', models: [], modes: [], privacy: '' };
      var st = statusMap[id] || AB.getStatus(id, false);
      var ready = !!(st.enabled && st.ready && st.status === 'ready');
      var incompatible = (st.status === 'incompatible');
      var needsSetup = (st.enabled && !ready && !incompatible);
      var pillClass = ready ? 'ok' : (incompatible ? 'err' : (needsSetup ? 'warn' : ''));
      var pillLabel = ready ? 'Ready' : (incompatible ? 'Incompatible' : (st.enabled ? 'Setup needed' : 'Off'));
      var isActiveBrain = S.settings.provider === id;
      var activeSession = AB.getThreadSession(S.activeThreadId || 'default', id);

      var card = document.createElement('div');
      card.className = 'provider' + (ready ? ' connected' : '');
      card.dataset.abId = id;

      var head = document.createElement('button');
      head.type = 'button';
      head.className = 'provider-head';
      head.innerHTML =
        '<span class="p-brand ' + esc(id) + '">' + esc(cat.glyph) + '</span>' +
        '<span class="p-title"><b>' + esc(cat.label) + '</b><span>' + esc(st.compatNote || cat.sub) + '</span></span>' +
        '<span class="ab-head-right">' +
          '<span class="ab-pill ' + pillClass + '">' + esc(pillLabel) + '</span>' +
          (isActiveBrain ? '<span class="p-check" aria-label="Selected"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 13l4 4L19 7"/></svg></span>' : '') +
        '</span>' +
        '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
      head.addEventListener('click', function () { card.classList.toggle('open'); });

      var body = document.createElement('div');
      body.className = 'provider-body';

      var enableRow = document.createElement('div');
      enableRow.className = 'toggle-row';
      enableRow.style.padding = '6px 0 8px';
      enableRow.innerHTML =
        '<div><b>Enable ' + esc(cat.short) + '</b><span>Allow EVOXA to route reasoning &amp; planning here</span></div>' +
        '<button class="switch ab-enable" role="switch" aria-checked="' + (st.enabled ? 'true' : 'false') + '" type="button"><i></i></button>';
      body.appendChild(enableRow);

      var statusBox = document.createElement('div');
      statusBox.className = 'ab-meta-box';
      statusBox.innerHTML =
        '<div><b>Status:</b> ' + esc(st.status || 'not_configured') +
          (st.runtimeCompatible ? ' · Runtime compatible' : ' · Runtime not runnable locally') + '</div>' +
        (st.accountNote ? '<div><b>Account / Tier:</b> ' + esc(st.accountNote) + '</div>' : '') +
        (st.error ? '<div style="color:#f87171;margin-top:3px"><b>Note:</b> ' + esc(st.error) + '</div>' : '');
      body.appendChild(statusBox);

      var sessRow = document.createElement('div');
      sessRow.className = 'ab-sess-row';
      sessRow.innerHTML =
        '<span>Thread Session: <code>' + esc(activeSession || 'fresh next turn') + '</code></span>' +
        '<button type="button" class="btn small ghost ab-reset-sess">Reset Session</button>';
      body.appendChild(sessRow);

      var modeOpts = (cat.modes || []).map(function (m) {
        return '<option value="' + esc(m.value) + '"' + (st.mode === m.value ? ' selected' : '') + '>' + esc(m.label) + '</option>';
      }).join('');
      var currentMode = st.mode || cat.defaultMode;
      var showUrl = (currentMode === 'remote_server' || currentMode === 'api_bridge' || currentMode === 'ws_app_server');
      var showCli = (currentMode === 'local_cli');

      var fieldsWrap = document.createElement('div');
      fieldsWrap.innerHTML =
        '<label>Connection Mode</label>' +
        '<select class="ab-mode">' + modeOpts + '</select>' +
        '<div class="ab-url-wrap"' + (showUrl ? '' : ' hidden') + '>' +
          '<label>Server / Bridge URL</label>' +
          '<input type="text" class="ab-url" placeholder="' + esc(cat.defaultEndpoint || 'http://127.0.0.1:4096') + '" value="' + esc(st.endpointUrl || '') + '" autocomplete="off" spellcheck="false">' +
        '</div>' +
        '<div class="ab-cli-wrap"' + (showCli ? '' : ' hidden') + '>' +
          '<label>Local Binary Path (ARM64 compatible runtime only)</label>' +
          '<input type="text" class="ab-cli" placeholder="/data/data/com.termux/files/usr/bin/..." value="' + esc(st.cliPath || '') + '" autocomplete="off" spellcheck="false">' +
        '</div>' +
        '<label>Model</label>' +
        '<input type="text" class="ab-model" list="ab-dl-' + esc(id) + '" value="' + esc(st.model || cat.defaultModel || '') + '" autocomplete="off" spellcheck="false">' +
        '<datalist id="ab-dl-' + esc(id) + '">' + (cat.models || []).map(function (m) { return '<option value="' + esc(m) + '">'; }).join('') + '</datalist>' +
        '<label>Credential / API Key / Server Secret (stored in Android Keystore)</label>' +
        '<input type="password" class="ab-secret" placeholder="' + (st.hasSecret ? '•••••••• (Saved securely in Android Keystore)' : 'Paste key or token') + '" value="" autocomplete="off" spellcheck="false">' +
        '<div class="ab-actions">' +
          '<button type="button" class="btn small solid ab-save">Save &amp; Connect</button>' +
          '<button type="button" class="btn small ghost ab-test">Test Connection</button>' +
          '<button type="button" class="btn small ghost ab-use">' + (isActiveBrain ? 'Selected' : 'Use Brain') + '</button>' +
          '<button type="button" class="btn small ghost ab-disconnect">Disconnect</button>' +
        '</div>' +
        '<div class="p-status ab-test-res" style="margin-top:6px"></div>' +
        '<div class="ab-privacy">' + esc(cat.privacy) + '</div>';
      body.appendChild(fieldsWrap);

      var modeSel = body.querySelector('.ab-mode');
      var urlWrap = body.querySelector('.ab-url-wrap');
      var cliWrap = body.querySelector('.ab-cli-wrap');
      modeSel.addEventListener('change', function () {
        var mv = modeSel.value;
        urlWrap.hidden = !(mv === 'remote_server' || mv === 'api_bridge' || mv === 'ws_app_server');
        cliWrap.hidden = (mv !== 'local_cli');
      });

      var swEl = enableRow.querySelector('.ab-enable');
      swEl.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var nextEn = swEl.getAttribute('aria-checked') !== 'true';
        var res = AB.configure(id, { enabled: nextEn });
        if (!res.ok) toast(res.error || 'Could not update brain state', true);
        renderAgentBrains(true);
        renderRouting();
        updateBrainChip(null);
      });

      sessRow.querySelector('.ab-reset-sess').addEventListener('click', function () {
        AB.resetThreadSession(S.activeThreadId || 'default', id);
        renderAgentBrains(false);
        toast(cat.short + ' session reset for this thread');
      });

      body.querySelector('.ab-save').addEventListener('click', function () {
        var mv = modeSel.value;
        var patch = {
          enabled: true,
          mode: mv,
          endpointUrl: body.querySelector('.ab-url').value.trim(),
          cliPath: body.querySelector('.ab-cli').value.trim(),
          model: body.querySelector('.ab-model').value.trim() || cat.defaultModel
        };
        var sec = body.querySelector('.ab-secret').value.trim();
        if (sec) patch.secret = sec;
        var res = AB.configure(id, patch);
        S.settings.models[id] = patch.model;
        save();
        renderAgentBrains(true);
        renderRouting();
        updateBrainChip(null);
        if (res && res.ok) toast(cat.short + ' saved in Keystore Vault');
        else toast((res && res.error) || 'Configuration failed', true);
      });

      body.querySelector('.ab-test').addEventListener('click', function () {
        var resEl = body.querySelector('.ab-test-res');
        resEl.className = 'p-status ab-test-res';
        resEl.textContent = 'Testing connection…';
        var out = AB.testConnection(id);
        resEl.className = 'p-status ab-test-res ' + (out && out.ok ? 'ok' : 'err');
        resEl.textContent = (out && out.ok)
          ? (out.message || (cat.short + ' verified & ready'))
          : ((out && out.error) || 'Connection test failed');
        renderRouting();
      });

      body.querySelector('.ab-use').addEventListener('click', function () {
        S.settings.provider = id;
        save();
        syncSettingsUI();
        renderRouting();
        renderAgentBrains(false);
        updateBrainChip(null);
        toast('Selected brain: ' + cat.label);
      });

      body.querySelector('.ab-disconnect').addEventListener('click', function () {
        AB.disconnect(id);
        if (S.settings.provider === id) S.settings.provider = 'auto';
        save();
        syncSettingsUI();
        renderRouting();
        renderAgentBrains(true);
        updateBrainChip(null);
        toast(cat.short + ' disconnected & Keystore cleared');
      });

      card.appendChild(head);
      card.appendChild(body);
      box.appendChild(card);
    });
  }

  function formatRelTime(ts) {
    if (!ts) return 'now';
    var d = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (d < 60) return 'just now';
    if (d < 3600) return Math.floor(d / 60) + ' min ago';
    if (d < 86400) return Math.floor(d / 3600) + ' hr ago';
    return Math.floor(d / 86400) + 'd ago';
  }

  function threadBucket(t) {
    if (t.pinned) return 'Pinned';
    var ts = threadChatTs(t);
    var now = new Date();
    var startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    var startYesterday = startToday - 86400000;
    var start7d = startToday - 86400000 * 7;
    if (ts >= startToday) return 'Today';
    if (ts >= startYesterday) return 'Yesterday';
    if (ts >= start7d) return 'Previous 7 days';
    return 'Older';
  }

  function renderThreads() {
    var box = $('threadList');
    if (!box) return;
    box.innerHTML = '';
    var archivedCount = (S.threads || []).filter(function (t) { return !!t.archived; }).length;
    if ($('archivedCount')) $('archivedCount').textContent = String(archivedCount);
    if ($('archivedToggleLabel')) $('archivedToggleLabel').textContent = S.showArchived ? 'Back to conversations' : 'Archived conversations';
    if ($('btnArchivedToggle')) $('btnArchivedToggle').classList.toggle('active', !!S.showArchived);

    var q = (S.sidebarSearch || '').trim().toLowerCase();
    var list = (S.threads || []).slice().sort(function (a, b) {
      return threadChatTs(b) - threadChatTs(a);
    }).filter(function (t) {
      if (S.showArchived ? !t.archived : !!t.archived) return false;
      if (q && (t.title || '').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });

    if (!list.length) {
      box.innerHTML = '<div class="list-empty">' + (S.showArchived ? 'No archived conversations' : 'No matching conversations') + '</div>';
      return;
    }

    var groups = S.showArchived ? ['Archived'] : ['Pinned', 'Today', 'Yesterday', 'Previous 7 days', 'Older'];
    var grouped = {};
    groups.forEach(function (g) { grouped[g] = []; });
    list.forEach(function (t) {
      var g = S.showArchived ? 'Archived' : threadBucket(t);
      if (!grouped[g]) grouped[g] = [];
      grouped[g].push(t);
    });

    groups.forEach(function (gName) {
      var items = grouped[gName] || [];
      if (!items.length) return;
      var lbl = document.createElement('div');
      lbl.className = 'sb-group-label';
      lbl.textContent = gName;
      box.appendChild(lbl);

      items.forEach(function (t) {
        var wrap = document.createElement('div');
        var row = document.createElement('div');
        row.className = 'thread-row' + (t.id === S.activeThreadId ? ' active' : '');
        row.dataset.tid = t.id;

        var txt = document.createElement('div');
        txt.className = 'lr-text';
        if (S.renamingThreadId === t.id) {
          var rIn = document.createElement('input');
          rIn.type = 'text';
          rIn.className = 'thread-rename-in';
          rIn.value = t.title || 'Chat';
          var finishRename = function (commit) {
            if (commit) {
              var v = rIn.value.trim();
              if (v) { t.title = v; t.customTitle = true; save(); }
            }
            S.renamingThreadId = '';
            renderThreads();
          };
          rIn.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); finishRename(true); }
            else if (ev.key === 'Escape') { finishRename(false); }
          });
          rIn.addEventListener('blur', function () { finishRename(true); });
          txt.appendChild(rIn);
          setTimeout(function () { try { rIn.focus(); rIn.select(); } catch (e) { } }, 20);
        } else {
          var b = document.createElement('b');
          b.innerHTML = (t.pinned ? '<span class="thread-pin-dot">★</span>' : '') + esc(t.title || 'Chat');
          var sub = document.createElement('span');
          var n = (t.messages || []).length;
          sub.textContent = (n ? n + ' message' + (n === 1 ? '' : 's') + ' · ' : '') + formatRelTime(threadChatTs(t));
          txt.appendChild(b);
          txt.appendChild(sub);
          txt.addEventListener('click', function () {
            switchThread(t.id);
            navigateTo('chat');
            closeSidebar();
          });
        }
        row.appendChild(txt);

        var moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'thread-more-btn';
        moreBtn.setAttribute('aria-label', 'Conversation actions');
        moreBtn.textContent = '⋯';
        moreBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          S.openMenuThreadId = S.openMenuThreadId === t.id ? '' : t.id;
          renderThreads();
        });
        row.appendChild(moreBtn);
        wrap.appendChild(row);

        if (S.openMenuThreadId === t.id) {
          var menu = document.createElement('div');
          menu.className = 'thread-menu';
          function addAction(label, cls, fn) {
            var ab = document.createElement('button');
            ab.type = 'button';
            if (cls) ab.className = cls;
            ab.textContent = label;
            ab.addEventListener('click', function (ev) {
              ev.stopPropagation();
              S.openMenuThreadId = '';
              fn();
            });
            menu.appendChild(ab);
          }
          addAction('Open', '', function () { switchThread(t.id); navigateTo('chat'); closeSidebar(); });
          addAction('Rename', '', function () { S.renamingThreadId = t.id; renderThreads(); });
          addAction(t.pinned ? 'Unpin' : 'Pin', '', function () { t.pinned = !t.pinned; save(); renderThreads(); });
          addAction(t.archived ? 'Unarchive' : 'Archive', '', function () {
            t.archived = !t.archived;
            if (t.archived && t.id === S.activeThreadId) {
              var next = S.threads.find(function (x) { return !x.archived; });
              if (next) switchThread(next.id);
              else newThread();
            }
            save(); renderThreads();
          });
          addAction('Delete', 'danger', function () {
            openModal(
              'Delete conversation?',
              '“' + (t.title || 'Chat') + '” will be permanently removed from this device.',
              'Delete',
              function () { deleteThread(t.id); }
            );
          });
          wrap.appendChild(menu);
        }
        box.appendChild(wrap);
      });
    });
  }

  function syncCustomSectionUI() {
    var sec = $('customEpSection');
    var btn = $('btnToggleCustomSection');
    var cnt = $('customEpCount');
    var list = (S.settings && S.settings.customProviders) || [];
    if (cnt) cnt.textContent = String(list.length);
    if (sec) sec.classList.toggle('open', !!S.customEpOpen);
    if (btn) btn.setAttribute('aria-expanded', S.customEpOpen ? 'true' : 'false');
  }

  function renderCustomProviders() {
    var box = $('customList');
    syncCustomSectionUI();
    if (!box) return;
    var list = S.settings.customProviders || [];
    box.innerHTML = '';
    if (!list.length) {
      var empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = 'No custom endpoints yet';
      box.appendChild(empty);
      return;
    }
    list.forEach(function (ep, i) {
      var card = document.createElement('div');
      var isOpen = !!(S.openCustomEndpoints && S.openCustomEndpoints[i]);
      card.className = 'provider' + (isOpen ? ' open' : '');
      var head = document.createElement('button');
      head.type = 'button';
      head.className = 'provider-head';
      head.innerHTML = '<span class="p-dot"></span>'
        + '<span class="p-title"><b></b><span></span></span>'
        + '<span class="p-badge">custom</span>'
        + '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6l6 6-6 6"/></svg>';
      head.querySelector('b').textContent = ep.label || ('Custom ' + (i + 1));
      head.querySelector('.p-title span').textContent = ep.baseUrl || 'not configured';
      head.addEventListener('click', function () {
        var nowOpen = card.classList.toggle('open');
        if (!S.openCustomEndpoints) S.openCustomEndpoints = {};
        S.openCustomEndpoints[i] = nowOpen;
      });
      card.appendChild(head);

      var body = document.createElement('div');
      body.className = 'provider-body';
      function field(labelText, input) {
        var lab = document.createElement('label');
        lab.textContent = labelText;
        body.appendChild(lab);
        body.appendChild(input);
        return input;
      }
      function mkInput(cls, type, ph, val) {
        var inp = document.createElement('input');
        inp.type = type;
        inp.className = cls;
        inp.placeholder = ph || '';
        inp.value = val || '';
        inp.autocomplete = 'off';
        inp.spellcheck = false;
        return inp;
      }
      var nameIn = field('Name', mkInput('ep-name', 'text', 'My server', ep.label || ''));
      var urlIn = field('Base URL (OpenAI-compatible)', mkInput('ep-url', 'text', 'http://192.168.1.50:11434/v1', ep.baseUrl || ''));
      var modelIn = field('Model', mkInput('ep-model', 'text', 'model-name', ep.model || ''));
      var keyIn = field('API key (optional)', mkInput('ep-key', 'password', 'Optional — local servers often need none', ep.key || ''));
      var visWrap = document.createElement('label');
      visWrap.className = 'ep-vision';
      var visIn = document.createElement('input');
      visIn.type = 'checkbox';
      visIn.className = 'ep-vision-in';
      visIn.checked = !!ep.vision;
      visWrap.appendChild(visIn);
      visWrap.appendChild(document.createTextNode(' This model can see images (vision)'));
      body.appendChild(visWrap);

      function commit(reregister) {
        var arr = S.settings.customProviders || [];
        if (!arr[i]) return;
        arr[i].label = nameIn.value.trim();
        arr[i].baseUrl = urlIn.value.trim();
        arr[i].model = modelIn.value.trim();
        arr[i].key = keyIn.value.trim();
        arr[i].vision = visIn.checked;
        save();
        if (reregister) {
          if (AI.registerCustom) AI.registerCustom(S.settings);
          renderRouting();
        }
        head.querySelector('b').textContent = arr[i].label || ('Custom ' + (i + 1));
        head.querySelector('.p-title span').textContent = arr[i].baseUrl || 'not configured';
      }
      [nameIn, urlIn, modelIn].forEach(function (inp) {
        inp.addEventListener('change', function () { commit(true); });
        inp.addEventListener('input', function () { commit(false); });
      });
      keyIn.addEventListener('input', function () { commit(false); });
      visIn.addEventListener('change', function () { commit(true); });

      var actions = document.createElement('div');
      actions.className = 'p-actions';
      var testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'btn small ghost';
      testBtn.textContent = 'Test';
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn small ghost';
      delBtn.textContent = 'Delete';
      var status = document.createElement('span');
      status.className = 'p-status';
      testBtn.addEventListener('click', async function () {
        commit(true);
        status.textContent = 'testing…';
        status.className = 'p-status';
        var res = await AI.test('custom' + i, S.settings);
        status.textContent = res.ok ? 'online' : 'offline';
        status.className = 'p-status ' + (res.ok ? 'ok' : 'err');
        if (res.ok) toast(((S.settings.customProviders[i] || {}).label || 'Custom') + ' is online');
        else toast('Endpoint test failed: ' + (res.error || ''), true);
      });
      delBtn.addEventListener('click', function () {
        S.settings.customProviders.splice(i, 1);
        var m = /^custom(\d+)$/.exec(S.settings.provider || '');
        if (m) {
          var idx = parseInt(m[1], 10);
          if (idx === i) S.settings.provider = 'auto';
          else if (idx > i) S.settings.provider = 'custom' + (idx - 1);
        }
        if (AI.registerCustom) AI.registerCustom(S.settings);
        save();
        renderCustomProviders();
        renderRouting();
      });
      actions.appendChild(testBtn);
      actions.appendChild(delBtn);
      actions.appendChild(status);
      body.appendChild(actions);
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
    if ($('voiceEngineLabel')) {
      $('voiceEngineLabel').textContent = S.settings.voice ? S.settings.voice : 'Premium Neural Voice';
    }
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
    if (st.voiceSession && st.voiceSession.floatingControls &&
        /^[a-z0-9:._\- ]+$/i.test(String(st.voiceSession.floatingControls))) {
      bits.push('Floating pill: <b>' + st.voiceSession.floatingControls + '</b>');
    }
    el.innerHTML = bits.join(' · ');
    renderHearingDiagnostics();
  }

  function renderHearingDiagnostics(overrideDiag) {
    var box = $('hearingDiagBox');
    var badge = $('hearingDiagBadge');
    if (!box) return;
    if (H && B.hearing) H.syncSettingsToNative(S.settings, S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0);
    var d = overrideDiag || (B.hearing ? B.hearing.diagnostics() : {});
    var a = d.audio || {};
    var cSnap = convCtrl ? convCtrl.getSnapshot() : {};
    if (badge) {
      badge.textContent = d.micPermission ? (a.duplexMode === 'aec_full_duplex' || a.fullDuplexSupported ? 'AEC Full-Duplex' : 'Guarded Duplex') : 'Mic Permission Needed';
    }
    var lines = [
      'State: ' + (d.state || 'idle') + '  |  Conv: ' + (cSnap.state || 'IDLE') + '  |  UI: ' + (d.uiSource || 'none'),
      'Engine: ' + (d.engineMode || 'auto') + ' (' + (d.selectedProvider || 'default') + ')  |  Mic Owner: ' + (a.audioInputOwner || 'none'),
      'Route In: ' + (a.inputRoute || 'Built-in') + '  |  Out: ' + (a.outputRoute || 'Built-in Speaker') + '  |  Duplex: ' + (a.duplexMode || 'half_duplex_guarded'),
      'Format: ' + (a.sampleRateHz || 16000) + ' Hz · ' + (a.channelCount || 1) + 'ch · ' + (a.encoding || 'PCM_16BIT') + ' (buf ' + (a.bufferSizeBytes || 0) + ' B)',
      'Levels: ' + (a.dbFs != null ? a.dbFs + ' dBFS' : '--') + '  |  Noise Floor: ' + (a.noiseFloorDb != null ? a.noiseFloorDb + ' dBFS' : '--') + '  |  Echo Floor: ' + (a.activeEchoFloorDb != null ? a.activeEchoFloorDb + ' dBFS' : '--'),
      'Hardware FX: AEC=' + (a.aecActive ? 'ON' : 'OFF') + ' (hw=' + (a.aecHardwareAvailable ? 'yes' : 'no') + ') NS=' + (a.nsActive ? 'ON' : 'OFF') + ' AGC=' + (a.agcActive ? 'ON' : 'OFF') + '  |  VAD: ' + (a.vadState || 'SILENCE'),
      'Language: req=' + (d.requestedLocale || d.preferredLang || 'auto') + ' sel=' + (d.selectedLocale || '--') + ' status=' + (d.languageSupportStatus || 'unverified') + (d.detectedLanguage ? ' det=' + d.detectedLanguage : ''),
      'Endpointing: profile=' + (d.patienceMode || 'balanced') + '  decision=' + (cSnap.turnCompletionDecision || 'idle') + (cSnap.turnCompletionReason ? ' (' + cSnap.turnCompletionReason + ')' : ''),
      'Barge-In: ' + (d.bargeInDecision || 'none') + (d.bargeInReason ? ' (' + d.bargeInReason + ')' : '') + ' | cand=' + (d.bargeCandidateCount || 0) + ' conf=' + (d.bargeConfirmedCount || 0) + ' false=' + ((d.falseInterruptionCount || 0) + (cSnap.falseInterruptionCount || 0)),
      'TTS Cancel: reason=' + (cSnap.ttsCancelReason || d.ttsCancelReason || 'none') + '  ttsStop=' + (cSnap.ttsStopLatencyMs >= 0 ? cSnap.ttsStopLatencyMs + 'ms' : '--'),
      'Timing: partial=' + (d.firstPartialLatencyMs >= 0 ? d.firstPartialLatencyMs + 'ms' : '--') + '  final=' + (d.finalLatencyMs >= 0 ? d.finalLatencyMs + 'ms' : '--') + '  endpoint=' + (d.recognitionEndpointMs || 0),
      'Recovery: attempts=' + (d.recoveryAttempts || cSnap.recoveryAttempts || 0) + '  staleRejected=' + ((d.staleCallbackRejects || 0) + (cSnap.staleCallbackRejects || 0)) + '  err=' + (d.lastErrorCode || 0)
    ];
    if (d.capabilityReport) {
      lines.push('Capabilities: ' + (typeof d.capabilityReport === 'string' ? d.capabilityReport : JSON.stringify(d.capabilityReport)));
    }
    if (a.warningMessage) lines.push('Warning: ' + a.warningMessage);
    box.textContent = lines.join('\n');
  }

  function renderMemory() {
    $('factCount').textContent = S.facts.length;
    $('noteCount').textContent = S.notes.length;
    $('taskCount').textContent = S.tasks.filter(function (t) { return !t.done; }).length + '/' + S.tasks.length;
    if ($('factCountStat')) $('factCountStat').textContent = S.facts.length;
    if ($('noteCountStat')) $('noteCountStat').textContent = S.notes.length;
    if ($('taskCountStat')) $('taskCountStat').textContent = S.tasks.length;
    if ($('memoryTotalCount')) {
      $('memoryTotalCount').textContent = String(S.facts.length + S.notes.length + S.tasks.length);
    }

    var mq = (S.memorySearch || '').trim().toLowerCase();
    var fl = $('factList');
    fl.innerHTML = '';
    var shownFacts = 0;
    S.facts.slice().reverse().forEach(function (f, revIdx) {
      if (mq && String(f).toLowerCase().indexOf(mq) < 0) return;
      shownFacts++;
      var realIdx = S.facts.length - 1 - revIdx;
      var row = document.createElement('div');
      row.className = 'list-row';
      var txt = document.createElement('span');
      txt.className = 'lr-text';
      txt.textContent = f;
      var edit = document.createElement('button');
      edit.className = 'icon-btn small';
      edit.type = 'button';
      edit.setAttribute('aria-label', 'Edit fact');
      edit.textContent = '✎';
      edit.addEventListener('click', function () {
        var inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'thread-rename-in';
        inp.value = f;
        var doneEdit = function (commit) {
          if (commit && inp.value.trim()) {
            S.facts[realIdx] = inp.value.trim();
            save();
          }
          renderMemory();
        };
        inp.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') { ev.preventDefault(); doneEdit(true); }
          else if (ev.key === 'Escape') doneEdit(false);
        });
        inp.addEventListener('blur', function () { doneEdit(true); });
        txt.replaceWith(inp);
        try { inp.focus(); inp.select(); } catch (e) { }
      });
      var del = document.createElement('button');
      del.className = 'icon-btn small';
      del.type = 'button';
      del.setAttribute('aria-label', 'Delete fact');
      del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg>';
      del.addEventListener('click', function () {
        S.facts.splice(realIdx, 1);
        save(); renderMemory(); updateWelcome();
      });
      row.appendChild(txt); row.appendChild(edit); row.appendChild(del);
      fl.appendChild(row);
    });
    if (!shownFacts) {
      fl.innerHTML = '<div class="list-empty">' + (mq ? 'No matching facts.' : 'Nothing yet. Say “remember that…” and it lands here.') + '</div>';
    }

    function fill(listEl, items, kind) {
      listEl.innerHTML = '';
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

      var shown = 0;
      items.slice().reverse().forEach(function (item, revIdx) {
        if (mq && String(item.text || '').toLowerCase().indexOf(mq) < 0) return;
        shown++;
        var real = items.length - 1 - revIdx;
        var row = document.createElement('div');
        row.className = 'list-row' + (item.done ? ' done' : '');
        var check = document.createElement('button');
        check.className = 'check';
        check.type = 'button';
        check.setAttribute('aria-label', 'Toggle done');
        check.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M5 12l4 4L19 6"/></svg>';
        if (kind === 'tasks') {
          check.addEventListener('click', function () {
            S.tasks[real].done = !S.tasks[real].done;
            save(); renderMemory();
          });
        }
        var txt = document.createElement('span');
        txt.className = 'lr-text';
        txt.textContent = item.text;
        var edit = document.createElement('button');
        edit.className = 'icon-btn small';
        edit.type = 'button';
        edit.setAttribute('aria-label', 'Edit');
        edit.textContent = '✎';
        edit.addEventListener('click', function () {
          var inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'thread-rename-in';
          inp.value = item.text || '';
          var doneEdit = function (commit) {
            if (commit && inp.value.trim()) {
              items[real].text = inp.value.trim();
              save();
            }
            renderMemory();
          };
          inp.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); doneEdit(true); }
            else if (ev.key === 'Escape') doneEdit(false);
          });
          inp.addEventListener('blur', function () { doneEdit(true); });
          txt.replaceWith(inp);
          try { inp.focus(); inp.select(); } catch (e) { }
        });
        var del = document.createElement('button');
        del.className = 'icon-btn small';
        del.type = 'button';
        del.setAttribute('aria-label', 'Delete');
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        del.addEventListener('click', function () {
          items.splice(real, 1);
          save(); renderMemory();
        });
        if (kind === 'tasks') row.appendChild(check);
        row.appendChild(txt); row.appendChild(edit); row.appendChild(del);
        listEl.appendChild(row);
      });
      if (!shown) {
        var empty = document.createElement('div');
        empty.className = 'list-empty';
        empty.style.marginTop = '10px';
        empty.textContent = mq ? ('No matching ' + kind + '.') : ('No ' + kind + ' yet.');
        listEl.appendChild(empty);
      }
    }

    fill($('noteList'), S.notes, 'notes');
    fill($('taskList'), S.tasks, 'tasks');
    if ($('userName')) $('userName').value = S.settings.userName || '';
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
      ['Engine', d.tts ? 'TTS ready' : 'TTS –'],
      ['Research Log', (window.EvoxaTemporal ? (EvoxaTemporal.getDiagnostics().slice(-1)[0] ? (EvoxaTemporal.getDiagnostics().slice(-1)[0].deviceDateISO + ' · ' + EvoxaTemporal.getDiagnostics().length + ' trace(s)') : EvoxaTemporal.resolveTimezone({ userFacts: S.facts })) : 'ready')]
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
    if ($('sysStatusSub')) {
      $('sysStatusSub').textContent = net === 'offline' ? 'Offline · All local systems normal' : 'All systems normal';
    }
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
    // Gemini Live WebSocket streams continuously across long silent stretches — never kill it on 12s timer
    if (S.liveSessionActive) return;
    listenWatch = setTimeout(function () {
      listenWatch = null;
      if (!S.listening || S.speaking || S.liveSessionActive) return;
      // CRITICAL DEFECT FIX #1 & #2: Never loop SpeechRecognizer restarts forever on silence!
      S.listening = false;
      S.continuous = false;
      if (B.setContinuous) B.setContinuous(false);
      B.stopListen();
      updateLiveSpectrum(0);
      $('btnVoice').classList.remove('listening');
      $('btnVoice').classList.remove('wake');
      setLive('');
      setState('idle');
      toast('No speech heard — tap the mic to talk', true);
    }, 12000);
  }

  function clearFollowTimer() {
    if (followTimer) { clearTimeout(followTimer); followTimer = null; }
  }

  var LIVE_STATE_LEGACY_UI = {
    IDLE: 'idle',
    INITIALIZING: 'initializing',
    CONNECTING: 'connecting',
    AUTHENTICATING: 'connecting',
    LIVE_SETUP_PENDING: 'connecting',
    LIVE_CONNECTED: 'live_connected',
    MICROPHONE_STARTING: 'connecting',
    LISTENING: 'listening',
    THINKING: 'thinking',
    SPEAKING: 'speaking',
    INTERRUPTED: 'interrupted',
    RECOVERING: 'recovering',
    CONNECTION_FAILED: 'error',
    MICROPHONE_FAILED: 'error',
    CLOSED: 'closed'
  };

  function isLiveErrorCategory(cat) {
    return /^(invalid_or_unavailable_model|unsupported_api_method|unsupported_api_version|authentication_failed|account_tier_restricted|quota_exceeded|network_failure|websocket_failure|session_initialization_failed|unsupported_audio_format|live_playback_failed)$/.test(String(cat || ''));
  }

  function persistLiveAssistantBuffer(st) {
    if (!S.liveAssistantBuffer) return;
    S.liveLastPersistedAssistantText = S.liveAssistantBuffer;
    persistLiveVoiceMessage('assistant', sanitizeMessageText(S.liveAssistantBuffer), {
      id: (st && st.sessionId && S.liveAssistantTurnId) ? ('lv_' + st.sessionId + '_' + S.liveAssistantTurnId + '_assistant') : undefined,
      provider: 'Gemini Live',
      model: (st && (st.liveModelRuntime || st.liveModel || st.liveModelConfigured)) || '',
      state: 'Completed'
    });
    S.liveAssistantBuffer = '';
  }

  function clearLiveVisuals() {
    S.listening = false;
    S.speaking = false;
    $('btnVoice').classList.remove('listening', 'speaking', 'wake');
    updateLiveSpectrum(0);
  }

  function syncMuteButton(st) {
    var muteBtn = $('voiceMuteToggle');
    if (!muteBtn) return;
    var muted = !!(st && st.muted);
    muteBtn.classList.toggle('active', muted);
    muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    if ($('voiceMuteLbl')) $('voiceMuteLbl').textContent = muted ? 'Unmute' : 'Mute';
  }

  function applyNativeVoiceStatus(st) {
    if (!st || !st.state) return;
    S.lastNativeStatus = st;
    if (st.sessionId) S.nativeStatusSessionId = st.sessionId;
    if (Array.isArray(st.liveModels) && (!S.liveRegistry || !S.liveRegistry.models)) {
      applyLiveRegistryFromStatus(st);
    }
    S.liveMuted = !!st.muted;
    syncVoiceModeBadges(st);
    renderVoiceRuntimeMeta(st);
    syncMuteButton(st);
    var stateName = st.state;
    var uiSt = st.legacyUiState || LIVE_STATE_LEGACY_UI[stateName] || 'idle';
    if ($('voiceScreen')) $('voiceScreen').dataset.state = uiSt;
    var label = st.statusLabel || stateName;
    var liveIsTransport = st.activeTransport === 'live_audio_bidi';
    var sessionActive = liveIsTransport && (st.sessionId || 0) > 0;

    if (stateName === 'CONNECTING' || stateName === 'AUTHENTICATING' || stateName === 'LIVE_SETUP_PENDING') {
      // WebSocket handshake is NOT readiness: keep mic off, flat waveform, and show setup pending truthfully.
      S.liveSessionActive = true;
      clearLiveVisuals();
      setState('idle', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp0 = $('voiceState').querySelector('span') || $('voiceState');
        sp0.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
      setLive(st.statusReason || label);
    } else if (stateName === 'LIVE_CONNECTED') {
      S.liveSessionActive = sessionActive;
      clearLiveVisuals();
      setState('idle', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp1 = $('voiceState').querySelector('span') || $('voiceState');
        sp1.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
      setLive(st.muted ? 'Live session ready · microphone muted' : 'Live session ready · microphone off');
    } else if (stateName === 'MICROPHONE_STARTING') {
      S.liveSessionActive = sessionActive;
      S.listening = false;
      S.speaking = false;
      $('btnVoice').classList.remove('listening', 'speaking');
      updateLiveSpectrum(0);
      setState('idle', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp2 = $('voiceState').querySelector('span') || $('voiceState');
        sp2.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
      setLive(st.statusReason || label);
    } else if (stateName === 'LISTENING') {
      // A finished assistant turn lands here: persist it NOW (not at session
      // end), otherwise only the last turn's tail ever reaches the chat.
      persistLiveAssistantBuffer(st);
      S.liveSessionActive = sessionActive || !!S.liveSessionActive && liveIsTransport;
      S.speaking = false;
      $('btnVoice').classList.remove('speaking');
      if (st.micActive) {
        S.listening = true;
        $('btnVoice').classList.add('listening');
        setState('listening', label);
        if ($('voiceTitle')) $('voiceTitle').textContent = label;
        if ($('voiceState')) {
          var sp3 = $('voiceState').querySelector('span') || $('voiceState');
          sp3.textContent = label;
          $('voiceState').dataset.state = uiSt;
        }
      } else {
        // Never show Listening without genuinely active microphone capture.
        S.listening = false;
        $('btnVoice').classList.remove('listening');
        updateLiveSpectrum(0);
        setState('idle', 'Microphone off');
        if ($('voiceTitle')) $('voiceTitle').textContent = 'Microphone off';
        if ($('voiceState')) {
          var sp3b = $('voiceState').querySelector('span') || $('voiceState');
          sp3b.textContent = 'Microphone off';
          $('voiceState').dataset.state = 'idle';
        }
      }
    } else if (stateName === 'THINKING') {
      S.liveSessionActive = sessionActive || (!!S.liveSessionActive && liveIsTransport);
      S.listening = false;
      S.speaking = false;
      $('btnVoice').classList.remove('listening', 'speaking');
      setState('thinking', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp4 = $('voiceState').querySelector('span') || $('voiceState');
        sp4.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
    } else if (stateName === 'SPEAKING') {
      S.liveSessionActive = sessionActive || (!!S.liveSessionActive && liveIsTransport);
      S.listening = false;
      S.speaking = true;
      $('btnVoice').classList.remove('listening');
      $('btnVoice').classList.add('speaking');
      setState('speaking', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp5 = $('voiceState').querySelector('span') || $('voiceState');
        sp5.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
    } else if (stateName === 'INTERRUPTED') {
      persistLiveAssistantBuffer(st);
      S.liveSessionActive = sessionActive || (!!S.liveSessionActive && liveIsTransport);
      S.listening = false;
      S.speaking = false;
      $('btnVoice').classList.remove('listening', 'speaking');
      updateLiveSpectrum(0);
      setState('idle', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp6 = $('voiceState').querySelector('span') || $('voiceState');
        sp6.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
    } else if (stateName === 'RECOVERING') {
      S.liveSessionActive = sessionActive;
      clearLiveVisuals();
      setState('idle', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp7 = $('voiceState').querySelector('span') || $('voiceState');
        sp7.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
      setLive(st.statusReason || label);
    } else if (stateName === 'CONNECTION_FAILED' || stateName === 'MICROPHONE_FAILED') {
      S.liveSessionActive = false;
      clearLiveVisuals();
      persistLiveAssistantBuffer(st);
      setState('error', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp8 = $('voiceState').querySelector('span') || $('voiceState');
        sp8.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
      setLive(st.statusReason || st.errorMessage || label);
      if (st.errorCategory || st.errorMessage) {
        var fallbackOn = !!st.fallbackActive;
        var errTitle = st.errorTitle || (stateName === 'MICROPHONE_FAILED' ? 'Microphone unavailable' : 'Live connection failed');
        var errMsg = st.errorMessage || st.statusReason || st.errorTitle || label;
        var suggestion = st.errorSuggestion || '';
        var opts = Array.isArray(st.fallbackOptions) ? st.fallbackOptions.slice() : [];
        if (!opts.length) {
          if (effectiveVoiceMode() !== 'eco') opts.push('eco');
          if (effectiveVoiceMode() !== 'offline') opts.push('offline');
        }
        if (fallbackOn) {
          errTitle += ' — Auto fallback';
          errMsg += ' Auto switched to ' + (st.activeEngineLabel || 'Eco') + ' fallback.';
          suggestion = 'Selected mode remains Auto. Retry Live or switch to Offline.';
        }
        showVoiceErrorBanner({
          title: errTitle,
          message: errMsg,
          suggestion: suggestion,
          retryable: !fallbackOn && !!st.errorRetryable && !/^(invalid_or_unavailable_model|unsupported_api_method|unsupported_api_version|authentication_failed|account_tier_restricted|quota_exceeded|unsupported_audio_format|microphone_permission_failed)$/.test(String(st.errorCategory || '')),
          category: st.errorCategory || 'unknown',
          fallbackOptions: opts,
          source: isLiveErrorCategory(st.errorCategory) ? 'live' : (stateName === 'MICROPHONE_FAILED' ? 'mic' : 'legacy'),
          autoFallback: fallbackOn
        });
      }
    } else if (stateName === 'CLOSED') {
      S.liveSessionActive = false;
      clearLiveVisuals();
      persistLiveAssistantBuffer(st);
      setState(hasAnyKey() ? 'idle' : 'offline', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = 'Tap to talk';
      if ($('voiceState')) {
        var sp9 = $('voiceState').querySelector('span') || $('voiceState');
        sp9.textContent = 'Ready';
        $('voiceState').dataset.state = 'idle';
      }
      if ($('voiceLiveTranscript') && $('voiceLiveTranscript').textContent.indexOf('“') !== 0) setLive('');
    } else if (stateName === 'IDLE') {
      S.liveSessionActive = false;
      clearLiveVisuals();
      persistLiveAssistantBuffer(st);
      setState(hasAnyKey() ? 'idle' : 'offline', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = 'Tap to talk';
      if ($('voiceState')) {
        var sp10 = $('voiceState').querySelector('span') || $('voiceState');
        sp10.textContent = 'Ready';
        $('voiceState').dataset.state = 'idle';
      }
      if ($('voiceLiveTranscript') && $('voiceLiveTranscript').textContent.indexOf('“') !== 0) setLive('');
    } else if (stateName === 'INITIALIZING') {
      S.liveSessionActive = liveIsTransport;
      clearLiveVisuals();
      setState('idle', label);
      if ($('voiceTitle')) $('voiceTitle').textContent = label;
      if ($('voiceState')) {
        var sp11 = $('voiceState').querySelector('span') || $('voiceState');
        sp11.textContent = label;
        $('voiceState').dataset.state = uiSt;
      }
    }
    var finalUi = ($('voiceState') && $('voiceState').dataset.state) || uiSt;
    if ($('voiceScreen')) $('voiceScreen').dataset.state = finalUi;
  }

  function switchVoiceMode(nextMode, startAfter) {
    var next = nextMode || 'auto';
    S.settings.voiceMode = next;
    save();
    var wasActive = !!(S.liveSessionActive || S.listening || S.speaking);
    S.liveMuted = false;
    S.liveSessionActive = false;
    clearLiveVisuals();
    hideVoiceErrorBanner();
    if (B.voice && B.voice.isSupported()) {
      // switchMode ends any active session (Live/STT/mic/network) and sets native mode.
      var st = B.voice.switchMode(next, false);
      if (st) applyNativeVoiceStatus(st);
      else syncVoiceModeBadges({ voiceMode: next, state: 'IDLE' });
    } else {
      syncVoiceModeBadges({ voiceMode: next, state: 'IDLE' });
    }
    if (wasActive && startAfter) {
      beginListening(false);
    }
    toast('Voice mode: ' + next.toUpperCase());
    haptic(8);
  }

  function canListenNow() {
    return !S.busy && !S.speaking && !S.listening &&
      !S.sidebarOpen && $('camera').hidden &&
      (!document.hidden || S.continuous);
  }

  function beginListening(followUp) {
    if (S.listening) return;
    clearFollowTimer();
    hideVoiceErrorBanner();
    if (S.speaking) {
      B.stopSpeak();
      S.speaking = false;
      $('btnVoice').classList.remove('speaking');
    }
    if (S.wakeOn) {
      B.pauseWake();
      S.wakeOn = false;
      $('btnVoice').classList.remove('wake');
    }
    S.listening = false;
    var uiSrc = 'chat_composer';
    var mode = effectiveVoiceMode();
    var isLocalOnlyPriv = S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0 || mode === 'offline';

    // Route Live Conversation (or Auto Dual-Engine while the integrated Voice sheet is open) through EvoxaVoiceSessionManager
    if (B.voice && B.voice.isSupported() && (mode === 'live' || (mode === 'auto' && canUseGeminiLiveNow() && isVoicePanelOpen()))) {
      if (mode === 'live' && !canUseGeminiLiveNow()) {
        var missingKey = !(S.settings.keys && String(S.settings.keys.gemini || '').trim());
        var why = missingKey
          ? 'Live Conversation requires a Gemini API key in Settings → Brain.'
          : 'Live Conversation requires an active internet connection.';
        showVoiceErrorBanner({
          title: missingKey ? 'Authentication failed' : 'Network unavailable',
          message: why,
          suggestion: missingKey ? 'Add a Gemini API key or switch to Eco / Offline.' : 'Reconnect and retry, or switch to Eco / Offline.',
          retryable: !missingKey,
          category: missingKey ? 'authentication_failed' : 'network_failure',
          fallbackOptions: ['eco', 'offline'],
          source: 'live'
        });
        toast(why, true);
        setState('error', 'LIVE UNAVAILABLE');
        return;
      }
      S.liveSessionActive = true;
      S.liveLastUserText = '';
      S.liveAssistantBuffer = '';
      S.liveAssistantTurnId = 0;
      S.liveLastPersistedAssistantText = '';
      syncVoiceSessionSettings();
      // Do not claim readiness before native reports setup ack: mic stays off until LISTENING.
      setState('idle', 'Starting session…');
      if ($('voiceTitle')) $('voiceTitle').textContent = 'Starting session…';
      if ($('voiceState')) {
        var spInit = $('voiceState').querySelector('span') || $('voiceState');
        spInit.textContent = 'Starting session…';
        $('voiceState').dataset.state = 'initializing';
      }
      setLive('Starting Gemini Live session…');
      B.voice.startSession(uiSrc, !!S.continuous || !!S.settings.voiceLoop);
      if (!followUp) SFX.blip(760, 0.08, 'sine', 0.02);
      return;
    }

    S.liveSessionActive = false;
    if (mode === 'offline' && H && B.hearing) {
      H.syncSettingsToNative(S.settings, true);
      if (S.settings.hearing) S.settings.hearing.engineMode = 'on_device';
    }
    setState('idle');
    setLive(followUp ? 'Preparing mic…' : 'Initializing microphone…');
    armListenWatch();
    if (convCtrl) {
      convCtrl.startListening({
        uiSource: uiSrc,
        wake: false,
        handsFree: !!S.continuous,
        continuous: !!S.continuous,
        forceUnmute: !followUp,
        settings: S.settings,
        privacyLocalOnly: isLocalOnlyPriv
      });
    } else if (hearingCtrl) {
      hearingCtrl.start({
        uiSource: uiSrc,
        wake: false,
        handsFree: !!S.continuous,
        settings: S.settings,
        privacyLocalOnly: isLocalOnlyPriv
      });
    } else {
      B.listen();
    }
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
    if (code === 12) return 'Selected speech language is not supported by this engine — switch language in Voice Settings';
    if (code === 13) return 'Speech language pack is supported but not downloaded yet';
    return 'Voice input failed — tap the mic to retry';
  }

  function isNativeLiveSessionActive() {
    var st = S.lastNativeStatus;
    if (!st || st.activeTransport !== 'live_audio_bidi') return false;
    if (st.state === 'IDLE' || st.state === 'CLOSED' || st.state === 'CONNECTION_FAILED' || st.state === 'MICROPHONE_FAILED') return false;
    return (st.sessionId || 0) > 0;
  }

  function handleStt(d) {
    if (!d) return;
    // Legacy SpeechRecognizer events must never overwrite authoritative Live session states.
    if (isNativeLiveSessionActive()) return;
    var convStt = convCtrl ? convCtrl.onSttEvent(d) : null;
    if (convStt && (convStt.stale || convStt.ignoredDuringResponse || convStt.committedPending || convStt.keptWaiting)) return;
    if (d.state === 'bargein_rejected') {
      syncConvUiState(convCtrl && convCtrl.getSnapshot());
      return;
    }
    if (d.state === 'checking_language') {
      setLive('Checking recognition language…');
      syncConvUiState(convCtrl && convCtrl.getSnapshot());
      return;
    } else if (d.state === 'recovering') {
      setLive(d.reason || 'Recovering recognition…');
      syncConvUiState(convCtrl && convCtrl.getSnapshot());
      return;
    } else if (d.state === 'listening') {
      if (d.wake) {
        // Background wake-word mode: stay calm, no "triggered mic" feel.
        S.listening = false;
        S.wakeOn = true;
        clearListenWatch();
        $('btnVoice').classList.remove('listening');
        $('btnVoice').classList.add('wake');
        setState('wake', 'WAKE WORD');
        setLive('Say “Evoxa…”');
      } else {
        S.listening = true;
        $('btnVoice').classList.add('listening');
        $('btnVoice').classList.remove('wake');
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
      $('btnVoice').classList.add('listening');
      $('btnVoice').classList.remove('wake');
      setState('listening');
      setLive('Phone voice input…');
    } else if (d.state === 'switching') {
      clearListenWatch();
      setState('listening');
      setLive('Opening phone voice input…');
      toast('The mic engine is not responding — opening phone voice input');
    } else if (d.state === 'retry') {
      S.listening = true;
      $('btnVoice').classList.add('listening');
      setState('listening');
      setLive('Listening again…');
      armListenWatch();
    } else if (d.state === 'muted') {
      S.listening = false;
      clearListenWatch();
      $('btnVoice').classList.remove('listening');
      $('btnVoice').classList.remove('wake');
      setLive('');
      setState('error');
      SFX.error();
      openModal('Microphone is off',
        'Android is blocking the microphone. Turn Mic access back on (swipe down from the top and tap the mic icon), then tap the mic in Evoxa.',
        'OK', null);
    } else if (d.state === 'bargein') {
      if (d.confirmed === false) {
        syncConvUiState(convCtrl && convCtrl.getSnapshot());
        return;
      }
      // The native barge-in detector confirmed genuine user speech over the answer — or over
      // the thinking spinner. Cancel any in-flight reply cleanly before listening.
      if (convCtrl) convCtrl.handleBargeInConfirmed(d);
      if (S.busy) {
        S.stopRequested = true;
        if (window.EvoxaComputerUse) EvoxaComputerUse.emergencyStop(B, 'Voice barge-in');
        $('typing').hidden = true;
        if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
      }
      S.speaking = false;
      S.continuous = true;
      S.contFails = 0;
      S.voiceTurn = true;
      // Native triggerBargeIn() is starting the recognizer for this turn.
      S.listening = true;
      $('btnVoice').classList.remove('speaking');
      $('btnVoice').classList.add('listening');
      $('btnVoice').classList.remove('wake');
      setState('listening');
      setLive('Listening…');
      armListenWatch();
    } else if (d.state === 'done') {
      if (!d.wake) { S.listening = false; clearListenWatch(); }
    } else if (d.state === 'empty') {
      S.listening = false;
      clearListenWatch();
      $('btnVoice').classList.remove('listening');
      updateLiveSpectrum(0);
      // CRITICAL DEFECT FIX #1 & #2: NEVER auto-restart SpeechRecognizer forever on silence timeout!
      // Repeated restarts caused the 5-6s Listening -> Recovering -> Listening chime loop.
      S.continuous = false;
      if (B.setContinuous) B.setContinuous(false);
      setLive('');
      setState('idle');
      toast('Tap to talk — no speech detected', true);
      resumeWake();
    } else if (d.state === 'permission') {
      S.listening = false;
      clearListenWatch();
      $('btnVoice').classList.remove('listening');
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
      $('btnVoice').classList.remove('listening');
      if (!S.speaking && !S.busy) {
        if (S.settings.wake) { S.wakeOn = true; setState('wake', 'WAKE WORD'); setLive('Say “Evoxa…”'); }
        else { setState('idle', 'STANDBY'); setLive(''); $('btnVoice').classList.remove('wake'); }
      }
    } else if (d.state === 'error') {
      clearListenWatch();
      if (d.wake || (S.settings.wake && !S.listening)) {
        // Silent restart handled natively; keep wake UI stable.
        S.wakeOn = true;
        $('btnVoice').classList.remove('listening');
        $('btnVoice').classList.add('wake');
        setState('wake', 'WAKE WORD');
        setLive('Say “Evoxa…”');
        return;
      }
      var code = typeof d.code === 'number' ? d.code : parseInt(d.code, 10);
      // Stop continuous restart loops on no-match (7), timeout (6), or fatal engine errors
      S.contFails = 0;
      S.continuous = false;
      if (B.setContinuous) B.setContinuous(false);
      updateLiveSpectrum(0);
      S.listening = false;
      $('btnVoice').classList.remove('listening');
      setLive('');
      var hsErr = (S.settings && S.settings.hearing) || {};
      var issue = CC ? CC.describeRecognitionIssue(code, d.reason, hsErr.preferredLang) : null;
      var msgTxt = (issue && issue.message) ? issue.message : sttErrorMessage(code);
      setState('error', 'RECOGNITION UNAVAILABLE');
      showVoiceErrorBanner(issue || { title: 'Recognition unavailable', message: msgTxt, suggestion: 'Tap Retry or check Voice Settings.' });
      toast(msgTxt, true);
      SFX.error();
      resumeWake();
    } else if (d.state === 'denied') {
      S.continuous = false;
      if (B.setContinuous) B.setContinuous(false);
      S.wakeOn = false; S.settings.wake = false; save(); syncSettingsUI();
      $('btnVoice').classList.remove('wake');
      $('btnVoice').classList.remove('listening');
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
      $('btnVoice').classList.remove('listening');
      $('btnVoice').classList.remove('wake');
      setLive('');
      setState('error');
      toast('Speech recognition is unavailable — install the Google app or Speech Services', true);
    }
  }

  function handleSpeech(d) {
    if (!d) return;
    // Live audio transcription is delivered via liveTranscript; ignore legacy STT events during Live.
    if (isNativeLiveSessionActive()) return;
    var hs = S.settings.hearing || {};
    var customVocab = typeof hs.customVocabText === 'string'
      ? hs.customVocabText.split(/[\n,]+/).map(function (x) { return x.trim(); }).filter(Boolean)
      : [];
    if (convCtrl) {
      convCtrl.setSettings(S.settings);
      convCtrl.setContinuous(!!S.continuous || !!S.settings.voiceLoop);
      var convRes = convCtrl.onSpeechEvent(d, {
        scriptPref: hs.scriptPref || 'mixed',
        customVocab: customVocab,
        patienceMode: hs.patienceMode || 'balanced',
        privacyLocalOnly: S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0
      });
      if (!convRes || convRes.stale || convRes.ignoredWhileSpeaking) return;
      if (!convRes.final) {
        if (convRes.combinedPartial) setLive('“' + convRes.combinedPartial + '”');
        armListenWatch();
        return;
      }
      if (convRes.heldForContinuation) {
        if ($('voiceLiveTranscript') && convRes.combinedText) $('voiceLiveTranscript').textContent = convRes.combinedText + '…';
        setLive('Listening…');
        armListenWatch();
        return;
      }
      if (convRes.duplicate || !convRes.text) return;
      if (!convRes.committed && (convRes.ambiguous || convRes.lowConfidence)) {
        if (S.activeDest === 'chat' && $('input')) {
          $('input').value = convRes.text;
          syncSendButton(S.state);
          setState('idle');
          toast('Low speech confidence — review transcript or tap Send', true);
        } else {
          if ($('voiceLiveTranscript')) $('voiceLiveTranscript').textContent = 'Heard: “' + convRes.text + '” — tap mic to speak clearly';
          setState('idle');
          toast('Heard “' + convRes.text + '” unclearly — please repeat', true);
        }
      }
      return;
    }
    if (hearingCtrl) {
      var res = hearingCtrl.handleSpeechEvent(d, { scriptPref: hs.scriptPref || 'mixed', customVocab: customVocab });
      if (!res || res.stale) return;
      if (!res.final) {
        if (S.activeDest === 'chat' && $('input')) {
          setLive('“' + res.partialText + '”');
        } else {
          setLive('“' + res.partialText + '”');
        }
        armListenWatch();
        return;
      }
      S.contFails = 0;
      S.listening = false;
      clearListenWatch();
      $('btnVoice').classList.remove('listening');
      setLive('');
      if (res.duplicate || !res.text) return;
      if (res.ambiguous || res.lowConfidence) {
        if ($('input')) {
          $('input').value = res.text;
          syncSendButton(S.state);
        }
        setState('idle');
        toast('Low speech confidence — review transcript or tap Send', true);
        return;
      }
      setState('thinking');
      send(res.text, { voice: true, detectedLang: res.detectedLang });
      return;
    }
    if (d.final) {
      S.contFails = 0;
      S.listening = false;
      clearListenWatch();
      $('btnVoice').classList.remove('listening');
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
    var ttsAccepted = convCtrl ? convCtrl.onTtsEvent(d) : true;
    if (d.state === 'start' && ttsAccepted === false) {
      // Stale late TTS start after confirmed interruption -> do NOT animate mouth or reset mic!
      try { B.stopSpeak(); } catch (e) { }
      return;
    }
    if (d.state === 'start') {
      // Voice just began: start the matching lip-sync/motion timeline now.
      var utter = ttsSpeechQueue.shift();
      if (utter && viz && viz.speak) viz.speak(utter);
    }
    if (d.state === 'start' || d.state === 'queued') {
      S.speaking = true;
      // Native cancels the recognizer before speaking, so the mic is no longer
      // capturing. Tap-to-interrupt will open a fresh session.
      S.listening = false;
      clearListenWatch();
      setState('speaking');
      $('btnVoice').classList.remove('listening');
      $('btnVoice').classList.add('speaking');
      if (S.wakeOn) { B.pauseWake(); S.wakeOn = false; $('btnVoice').classList.remove('wake'); }
    } else if (d.state === 'done' || d.state === 'stopped' || d.state === 'error') {
      S.speaking = false;
      // A stopped/failed utterance will never be spoken: drop its queued
      // timeline so a later 'start' cannot animate stale text.
      if (d.state !== 'done') ttsSpeechQueue = [];
      if (viz && viz.stopSpeak) viz.stopSpeak();
      if (d.state !== 'stopped') {
        setTimeout(function () {
          if (!S.speaking && !S.busy && !S.listening) applyEmotion('neutral');
        }, 1400);
      }
      $('btnVoice').classList.remove('speaking');
      // If the user interrupted to talk, keep the listening UI instead of
      // snapping back to standby or re-arming the wake word.
      if (S.listening) return;
      if (d.state === 'done' && !d.barge && startVoiceFollowUp()) return;
      setState(hasAnyKey() ? 'idle' : 'offline');
      resumeWake();
    } else if (d.state === 'unavailable') {
      S.speaking = false;
      if (viz && viz.stopSpeak) viz.stopSpeak();
      $('btnVoice').classList.remove('speaking');
      toast('No text-to-speech voice installed — add one in Android settings', true);
      if (!S.listening) setState('idle');
    }
  }

  function handleWake(d) {
    S.wakeOn = false;
    $('btnVoice').classList.remove('wake');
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
    var wasListening = S.listening;
    var wasSpeaking = S.speaking;
    S.continuous = false;
    S.contFails = 0;
    S.followUps = 0;
    S.voiceTurn = false;
    S.liveSessionActive = false;
    S.stopRequested = wasBusy;
    clearFollowTimer();
    clearListenWatch();
    hideVoiceErrorBanner();
    updateLiveSpectrum(0);
    if (B.voice && B.voice.isSupported()) B.voice.stopSession('user_stop');
    if (B.setContinuous) B.setContinuous(false);
    if (S.activePlan && window.EvoxaJarvis) {
      EvoxaJarvis.cancelPlan(S.activePlan.id);
      renderJarvisExecCard(S.activePlan);
    }
    if (convCtrl) {
      convCtrl.endSession();
      convCtrl.reopen();
    } else {
      if (wasBusy) {
        $('typing').hidden = true;
        if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
        if (B.llm && B.llm.stop) { try { B.llm.stop(); } catch (e) { } }
      }
      if (wasListening) {
        if (hearingCtrl) hearingCtrl.stop(true);
        else B.stopListen();
      } else if (hearingCtrl && (hearingCtrl.getState() === 'initializing_mic' || hearingCtrl.getState() === 'mic_ready')) {
        hearingCtrl.stop(true);
      }
      if (wasSpeaking) {
        B.stopSpeak();
        S.speaking = false;
        $('btnVoice').classList.remove('speaking');
      }
    }
    if (wasBusy) {
      $('typing').hidden = true;
      if (B.cancelHttp) { try { B.cancelHttp(); } catch (e) { } }
      if (B.llm && B.llm.stop) { try { B.llm.stop(); } catch (e) { } }
    }
    if (wasSpeaking) {
      S.speaking = false;
      $('btnVoice').classList.remove('speaking');
    }
    S.listening = false;
    $('btnVoice').classList.remove('listening');
    $('btnVoice').classList.remove('wake');
    setLive('');
    setState(hasAnyKey() ? 'idle' : 'offline');
    if (S.settings.wake) resumeWake();
    if (!silent) toast(wasBusy ? 'Stopped — reply cancelled' : 'Stopped');
  }

  function voiceButtonTap() {
    haptic(10);
    // While Evoxa is answering, a tap interrupts it and reopens the mic.
    if (S.speaking) {
      openVoicePanel();
      if (B.stopSpeak) B.stopSpeak();
      S.speaking = false;
      $('btnVoice').classList.remove('speaking');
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
    if (S.continuous || S.listening) { openVoicePanel(); stopVoiceSession(); return; }
    if (S.busy) { toast('Still working — one second'); return; }
    openVoicePanel();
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
    if (B.assistant) B.assistant.configure({ wakeEnabled: S.settings.wake });
    if ($('swDaWake')) $('swDaWake').setAttribute('aria-checked', S.settings.wake ? 'true' : 'false');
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
    closeVoicePanel();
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
    S.pendingFile = null;
    if ($('attachImg')) { $('attachImg').src = data; $('attachImg').hidden = false; }
    if ($('attachFileIcon')) $('attachFileIcon').hidden = true;
    if ($('attachKind')) $('attachKind').textContent = 'Visual input';
    $('attachName').textContent = 'camera · ' + nowTime();
    $('attachment').hidden = false;
    closeCamera();
    showInput(true);
    $('input').placeholder = 'Ask about this image…';
    syncSendButton();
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

  function formatBytes(n) {
    var b = Number(n) || 0;
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function openAttachMenu() {
    var menu = $('attachMenu');
    var bd = $('attachBackdrop');
    var btn = $('btnAttach');
    if (!menu) return;
    S.attachMenuOpen = true;
    menu.hidden = false;
    if (bd) bd.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
    haptic(6);
  }

  function closeAttachMenu() {
    var menu = $('attachMenu');
    var bd = $('attachBackdrop');
    var btn = $('btnAttach');
    if (!S.attachMenuOpen && (!menu || menu.hidden)) return;
    S.attachMenuOpen = false;
    if (menu) menu.hidden = true;
    if (bd) bd.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function toggleAttachMenu() {
    if (S.attachMenuOpen) closeAttachMenu();
    else openAttachMenu();
  }

  function attachPhotoData(dataUrl, label) {
    if (!dataUrl) return;
    S.pendingImage = dataUrl;
    S.pendingFile = null;
    if ($('attachImg')) { $('attachImg').src = dataUrl; $('attachImg').hidden = false; }
    if ($('attachFileIcon')) $('attachFileIcon').hidden = true;
    if ($('attachKind')) $('attachKind').textContent = 'Photo attached';
    $('attachName').textContent = label || ('photo · ' + nowTime());
    $('attachment').hidden = false;
    $('input').placeholder = 'Ask about this photo…';
    syncSendButton();
    setTimeout(function () { try { $('input').focus(); } catch (e) { } }, 80);
    toast('Photo attached');
    haptic(10);
  }

  function handlePhotoFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      var raw = String(reader.result || '');
      if (!raw) return;
      var ImgCtor = window.Image;
      if (!ImgCtor) { attachPhotoData(raw, file.name); return; }
      var img = new ImgCtor();
      img.onload = function () {
        try {
          var max = 1080;
          var w = img.naturalWidth || img.width || 0;
          var h = img.naturalHeight || img.height || 0;
          if (!w || !h) { attachPhotoData(raw, file.name); return; }
          var scale = Math.min(1, max / Math.max(w, h));
          var cw = Math.max(1, Math.round(w * scale));
          var ch = Math.max(1, Math.round(h * scale));
          var c = document.createElement('canvas');
          c.width = cw;
          c.height = ch;
          var ctx = c.getContext('2d');
          if (!ctx) { attachPhotoData(raw, file.name); return; }
          ctx.drawImage(img, 0, 0, cw, ch);
          var out = c.toDataURL('image/jpeg', 0.84);
          attachPhotoData(out && out.indexOf('data:image/') === 0 ? out : raw, file.name);
        } catch (e) {
          attachPhotoData(raw, file.name);
        }
      };
      img.onerror = function () { attachPhotoData(raw, file.name); };
      img.src = raw;
    };
    reader.readAsDataURL(file);
  }

  function handleDocFile(file) {
    if (!file) return;
    if (/^image\//i.test(file.type || '') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '')) {
      handlePhotoFile(file);
      return;
    }
    var isTextLike = /^text\//i.test(file.type || '') ||
      /json|xml|javascript|typescript|csv|yaml|yml|markdown/i.test(file.type || '') ||
      /\.(txt|md|json|csv|js|ts|jsx|tsx|py|java|kt|c|cpp|h|css|html|xml|yml|yaml|log|sh|sql|env|ini|conf)$/i.test(file.name || '');

    var finalize = function (textContent) {
      S.pendingImage = null;
      S.pendingFile = {
        name: file.name || 'document',
        type: file.type || 'application/octet-stream',
        size: file.size || 0,
        text: textContent || ''
      };
      if ($('attachImg')) { $('attachImg').hidden = true; $('attachImg').removeAttribute('src'); }
      if ($('attachFileIcon')) $('attachFileIcon').hidden = false;
      if ($('attachKind')) $('attachKind').textContent = 'File attached';
      $('attachName').textContent = (file.name || 'file') + (file.size ? ' · ' + formatBytes(file.size) : '');
      $('attachment').hidden = false;
      $('input').placeholder = 'Ask about this file…';
      syncSendButton();
      setTimeout(function () { try { $('input').focus(); } catch (e) { } }, 80);
      toast('File attached');
      haptic(10);
    };

    if (isTextLike && file.size <= 512 * 1024) {
      var reader = new FileReader();
      reader.onload = function () {
        finalize(String(reader.result || '').slice(0, 18000));
      };
      reader.onerror = function () { finalize(''); };
      reader.readAsText(file);
    } else {
      finalize('');
    }
  }

  function clearAttachment() {
    S.pendingImage = null;
    S.pendingFile = null;
    $('attachment').hidden = true;
    $('attachImg').removeAttribute('src');
    if ($('attachImg')) $('attachImg').hidden = false;
    if ($('attachFileIcon')) $('attachFileIcon').hidden = true;
    if ($('attachKind')) $('attachKind').textContent = 'Visual input';
    $('input').placeholder = 'Ask me anything...';
    syncSendButton();
  }

  // ------------------------------------------------------------------ input

  function autosize(el) {
    if (!el) return;
    var maxH = Math.min(168, Math.max(120, Math.round((window.innerHeight || 720) * 0.24)));
    el.style.height = 'auto';
    var needed = el.scrollHeight || 24;
    el.style.height = Math.min(needed, maxH) + 'px';
    el.style.overflowY = needed > maxH ? 'auto' : 'hidden';
    syncSendButton();
  }

  function showInput(force) {
    var bar = $('inputBar');
    var show = force === undefined ? bar.hidden : !!force;
    bar.hidden = !show;
    if (show) {
      setTimeout(function () { $('input').focus(); }, 60);
    }
  }

  var SETTINGS_TITLES = {
    menu: 'Settings', account: 'Account & Profile', brain: 'AI & Models', memory: 'Memory', voice: 'Voice & Speech',
    assistant: 'Digital Assistant', appearance: 'Appearance', whatsapp: 'WhatsApp', integrations: 'Connected APIs & MCP',
    system: 'System & Permissions', companion: '3D Companion', about: 'About EVOXA'
  };
  var SETTINGS_SUBS = {
    menu: '',
    account: 'User profile & companion bond',
    brain: 'Local offline models, cloud brains, routing & endpoints',
    memory: 'Long-term personal knowledge, notes, tasks & backup',
    voice: 'TTS, wake word, hands-free & diagnostics',
    assistant: 'System default assistant role, background overlay & wake',
    computeruse: 'Screen automation, visual annotations, confirmations & emergency stop',
    appearance: 'Themes, colors, typography & motion',
    whatsapp: 'Messaging automation, alerts & delivery',
    integrations: 'Public APIs catalogue, MCP servers & remote browser',
    system: 'Android permissions, telemetry & background bar',
    companion: 'Avatar visibility & stage layout',
    about: 'Version 10.1 · Computer Use & Multi-Agent Brains'
  };

  function renderAssistantPanel(statusOverride) {
    var st = statusOverride || (B.assistant ? B.assistant.status() : {});
    var badge = $('daRoleBadge');
    var defLbl = $('daDefaultLabel');
    var visEl = $('daVisStatus');
    var list = $('daStatusList');
    if (badge) {
      badge.className = 'da-badge';
      if (st.isDefaultAssistant) {
        badge.textContent = 'Enabled';
        badge.classList.add('is-enabled');
      } else if (st.roleAvailable) {
        badge.textContent = st.micGranted ? 'Available' : 'Permission Required';
        badge.classList.add(st.micGranted ? 'is-avail' : 'is-perm');
      } else {
        badge.textContent = 'Unsupported';
        badge.classList.add('is-unsup');
      }
    }
    if (defLbl) {
      defLbl.textContent = st.isDefaultAssistant
        ? 'EVOXA is your active Android Default Digital Assistant'
        : ('Current Android default: ' + (st.currentDefaultLabel || 'None / Other'));
    }
    if (visEl) {
      visEl.textContent = st.voiceInteractionServiceBound ? 'Service Bound' : (st.isDefaultAssistant ? 'Ready on Trigger' : 'Not Active');
    }
    if ($('swDaWake')) $('swDaWake').setAttribute('aria-checked', st.wakeEnabled ? 'true' : 'false');
    if ($('swDaAutoSpeak')) $('swDaAutoSpeak').setAttribute('aria-checked', st.autoSpeak !== false ? 'true' : 'false');
    if ($('swDaScreen')) $('swDaScreen').setAttribute('aria-checked', st.allowScreen !== false ? 'true' : 'false');
    if ($('swDaCamera')) $('swDaCamera').setAttribute('aria-checked', st.allowCamera !== false ? 'true' : 'false');
    if ($('daWakePhrase') && document.activeElement !== $('daWakePhrase')) {
      $('daWakePhrase').value = st.wakePhrase || 'Hey EVOXA';
    }
    if ($('daHotwordNote') && st.hotwordLimitationNote) {
      $('daHotwordNote').textContent = st.hotwordLimitationNote;
    }
    if (list) {
      var rows = [
        {
          title: 'Default Assistant Role',
          sub: st.isDefaultAssistant ? 'Active — responds to Power / Home / Swipe triggers' : 'Required for closed-app Android assistant triggers',
          badge: st.isDefaultAssistant ? 'Enabled' : (st.roleAvailable ? 'Available' : 'Unsupported'),
          cls: st.isDefaultAssistant ? 'is-enabled' : (st.roleAvailable ? 'is-avail' : 'is-unsup'),
          actLabel: st.isDefaultAssistant ? '' : 'Set Default',
          act: 'role'
        },
        {
          title: 'Microphone Permission',
          sub: st.micGranted ? 'Granted for voice & background wake' : 'Needed to speak to EVOXA Assistant',
          badge: st.micGranted ? 'Enabled' : 'Permission Required',
          cls: st.micGranted ? 'is-enabled' : 'is-perm',
          actLabel: st.micGranted ? '' : 'Allow',
          act: 'mic'
        },
        {
          title: 'Screen Context & Capture',
          sub: st.screenAssistReady ? 'AssistStructure & screenshot ready' : 'Set EVOXA as Default Assistant for OS AssistStructure, or use MediaProjection Share Screen',
          badge: st.screenAssistReady ? 'Enabled' : 'Available',
          cls: st.screenAssistReady ? 'is-enabled' : 'is-avail',
          actLabel: st.isDefaultAssistant ? '' : 'Enable',
          act: 'sys'
        },
        {
          title: 'Camera Access',
          sub: st.cameraGranted ? 'Camera snapshots allowed' : 'Grant camera permission to ask "What is this?"',
          badge: st.cameraGranted ? 'Enabled' : 'Permission Required',
          cls: st.cameraGranted ? 'is-enabled' : 'is-perm',
          actLabel: st.cameraGranted ? '' : 'Settings',
          act: 'perms'
        },
        {
          title: 'Battery Optimization',
          sub: st.batteryOptimizationIgnored ? 'Unrestricted for reliable wake & reminders' : 'Exempt EVOXA so Android does not kill background wake service',
          badge: st.batteryOptimizationIgnored ? 'Enabled' : 'Recommended',
          cls: st.batteryOptimizationIgnored ? 'is-enabled' : 'is-perm',
          actLabel: st.batteryOptimizationIgnored ? '' : 'Allow',
          act: 'battery'
        }
      ];
      list.innerHTML = '';
      rows.forEach(function (r) {
        var el = document.createElement('div');
        el.className = 'da-status-row';
        el.innerHTML = '<div class="da-sr-txt"><b>' + esc(r.title) + '</b><span>' + esc(r.sub) + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:6px">' +
          '<span class="da-badge ' + r.cls + '">' + esc(r.badge) + '</span>' +
          (r.actLabel ? '<button class="btn small ghost" type="button">' + esc(r.actLabel) + '</button>' : '') +
          '</div>';
        var btn = el.querySelector('button');
        if (btn) {
          btn.addEventListener('click', function () {
            if (r.act === 'role' && B.assistant) B.assistant.requestRole();
            else if (r.act === 'sys' && B.assistant) B.assistant.openSettings();
            else if (r.act === 'battery' && B.assistant) B.assistant.batterySettings();
            else if (r.act === 'mic') { B.requestMic(); }
            else if (r.act === 'perms' && B.openAppSettings) B.openAppSettings();
          });
        }
        list.appendChild(el);
      });
    }
  }

  function renderComputerUsePanel(inspectData) {
    var CU = window.EvoxaComputerUse;
    if (!$('panelComputerUse')) return;
    if (CU && CU.syncSettingsToNative) CU.syncSettingsToNative(S.settings, B);
    var stRes = B && B.capability ? B.capability('cu_status', {}) : null;
    var cu = (stRes && stRes.data && stRes.data.computerUse) || (stRes && stRes.computerUse) || {};
    var sess = cu.session || (CU ? CU.getTaskLock() : {});
    var a11yOn = !!cu.accessibilityConnected;
    var projOn = !!cu.projectionActive;
    var badge = $('cuHeroBadge');
    var sub = $('cuHeroStatus');
    if (badge) {
      badge.className = 'da-badge ' + (a11yOn ? 'is-enabled' : 'is-perm');
      badge.textContent = a11yOn ? (projOn ? 'Live + Screen' : 'A11y Ready') : 'Enable A11y';
    }
    if (sub) {
      sub.textContent = a11yOn
        ? ('Accessibility active' + (projOn ? ' · MediaProjection streaming' : ' · Ready for UI control'))
        : 'Enable EVOXA in Android Accessibility Settings for cross-app UI inspection & control';
    }
    if ($('cuLockBadge')) {
      $('cuLockBadge').textContent = (sess && (sess.lockedAppName || sess.lockedPackage))
        ? ('Locked: ' + (sess.lockedAppName || sess.lockedPackage))
        : 'Unlocked';
    }
    if ($('cuDiagFrames')) {
      $('cuDiagFrames').textContent = (cu.framesCaptured || 0) + ' kept · ' + (cu.framesSkipped || 0) + ' gated';
    }
    if ($('swCuEnabled')) $('swCuEnabled').setAttribute('aria-checked', S.settings.cuEnabled === false ? 'false' : 'true');
    if ($('swSkydiveLive')) $('swSkydiveLive').setAttribute('aria-checked', S.settings.skydiveLive === false ? 'false' : 'true');
    if ($('swCuConfirm')) $('swCuConfirm').setAttribute('aria-checked', S.settings.cuRequireConfirmations === false ? 'false' : 'true');
    if ($('swCuAskSend')) $('swCuAskSend').setAttribute('aria-checked', S.settings.cuAskBeforeSend === false ? 'false' : 'true');
    if ($('swCuAnnotations')) $('swCuAnnotations').setAttribute('aria-checked', S.settings.cuAnnotations === false ? 'false' : 'true');
    if ($('swCuHud')) $('swCuHud').setAttribute('aria-checked', S.settings.cuHudOverlay === false ? 'false' : 'true');
    if ($('swCuVision')) $('swCuVision').setAttribute('aria-checked', S.settings.cuVisionGrounding === false ? 'false' : 'true');
    if ($('cuCaptureSpeedSel')) $('cuCaptureSpeedSel').value = S.settings.cuCaptureSpeed || 'balanced';
    if ($('cuVerifyWaitSel')) $('cuVerifyWaitSel').value = String(S.settings.cuVerifyWaitMs || 450);

    var box = $('cuDiagBox');
    if (box) {
      var lines = [
        'Session: ' + ((sess && sess.status) || 'Idle') + (sess && sess.paused ? ' (PAUSED)' : '') + (sess && sess.stopRequested ? ' (STOPPED)' : ''),
        'Target Lock: ' + ((sess && sess.lockedPackage) || 'none') + (sess && sess.latestForegroundPkg ? (' | Foreground: ' + sess.latestForegroundPkg) : ''),
        'Accessibility: ' + (a11yOn ? 'CONNECTED' : 'NOT ENABLED') + ' | Overlay: ' + (cu.overlayReady ? 'READY' : 'NEEDS GRANT'),
        'Projection Stream: ' + (projOn ? 'ACTIVE' : 'Standby / API 30+ A11y Shot fallback')
      ];
      if (inspectData && inspectData.promptTable) {
        lines.push('--- Live Screen Tree ---\n' + inspectData.promptTable.slice(0, 480));
      }
      box.textContent = lines.join('\n');
    }
  }

  function renderIntegrations() {
    var T = window.EvoxaTools;
    var MCP = window.EvoxaMCP;
    if (!T) return;

    var cityEl = $('intWeatherCity');
    if (cityEl) {
      var om = (S.settings.integrations && S.settings.integrations.open_meteo) || {};
      if (document.activeElement !== cityEl) cityEl.value = om.city || '';
    }

    var allItems = T.getCatalogueWithStats(S.settings);
    var cats = ['All'];
    allItems.forEach(function (it) {
      if (cats.indexOf(it.category) < 0) cats.push(it.category);
    });
    if (cats.indexOf(S.intCategory) < 0) S.intCategory = 'All';

    var catBox = $('intCatTabs');
    if (catBox) {
      catBox.innerHTML = '';
      cats.forEach(function (c) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = c;
        if (c === S.intCategory) b.className = 'active';
        b.addEventListener('click', function () {
          S.intCategory = c;
          renderIntegrations();
        });
        catBox.appendChild(b);
      });
    }

    var filtered = S.intCategory === 'All'
      ? allItems
      : allItems.filter(function (it) { return it.category === S.intCategory; });
    if ($('intCatCount')) $('intCatCount').textContent = String(filtered.length);

    var listBox = $('intCatalogueList');
    if (listBox) {
      listBox.innerHTML = '';
      filtered.forEach(function (it) {
        var card = document.createElement('div');
        card.className = 'int-card';
        card.dataset.intId = it.id;

        var head = document.createElement('div');
        head.className = 'int-head';

        var title = document.createElement('div');
        title.className = 'int-title';
        title.innerHTML = '<b>' + esc(it.name) + '</b><span>' + esc(it.description) + '</span>';

        var sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'switch';
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', it.enabled ? 'true' : 'false');
        sw.setAttribute('aria-label', 'Enable ' + it.name);
        sw.innerHTML = '<i></i>';
        sw.addEventListener('click', function () {
          S.settings.integrations = S.settings.integrations || {};
          S.settings.integrations[it.id] = Object.assign({}, S.settings.integrations[it.id], { enabled: !it.enabled });
          save();
          renderIntegrations();
          haptic(8);
        });

        head.appendChild(title);
        head.appendChild(sw);
        card.appendChild(head);

        var badges = document.createElement('div');
        badges.className = 'int-badges';
        badges.innerHTML =
          '<span class="int-tier tier-' + esc(it.tierClass) + '">Class ' + esc(it.tierClass) + '</span>' +
          '<span class="int-tier">' + esc(it.category) + '</span>' +
          '<span class="int-tier">' + esc(it.protocol) + '</span>' +
          '<span class="int-tier">' + (it.authType === 'none' ? 'No auth' : (it.hasKey ? 'Key saved' : 'Key needed')) + '</span>';
        card.appendChild(badges);

        var note = document.createElement('div');
        note.className = 'int-note';
        note.textContent = it.freeTierNote + (it.lastOkAt ? (' · Last OK ' + formatRelTime(it.lastOkAt)) : '') + (it.lastError ? (' · Error: ' + it.lastError) : '');
        card.appendChild(note);

        if (it.authType === 'apiKey' || it.authType === 'optionalKey') {
          var keyRow = document.createElement('div');
          keyRow.className = 'int-key-row';
          var keyIn = document.createElement('input');
          keyIn.type = 'password';
          keyIn.placeholder = it.hasKey ? 'Key stored securely (enter new key to replace)' : 'Paste API key';
          keyIn.autocomplete = 'off';
          var saveBtn = document.createElement('button');
          saveBtn.type = 'button';
          saveBtn.className = 'btn small ghost';
          saveBtn.textContent = 'Connect';
          saveBtn.addEventListener('click', function () {
            var val = keyIn.value.trim();
            if (!val) { toast('Paste an API key first', true); return; }
            S.settings.integrations = S.settings.integrations || {};
            S.settings.integrations[it.id] = Object.assign({}, S.settings.integrations[it.id], { key: val, enabled: true });
            keyIn.value = '';
            save();
            renderIntegrations();
            toast(it.name + ' key saved locally');
          });
          keyRow.appendChild(keyIn);
          keyRow.appendChild(saveBtn);
          if (it.hasKey) {
            var disBtn = document.createElement('button');
            disBtn.type = 'button';
            disBtn.className = 'btn small ghost';
            disBtn.textContent = 'Disconnect';
            disBtn.addEventListener('click', function () {
              S.settings.integrations = S.settings.integrations || {};
              S.settings.integrations[it.id] = Object.assign({}, S.settings.integrations[it.id], { key: '' });
              save();
              renderIntegrations();
              toast(it.name + ' disconnected');
            });
            keyRow.appendChild(disBtn);
          }
          card.appendChild(keyRow);
        }

        var acts = document.createElement('div');
        acts.className = 'int-actions';
        var testBtn = document.createElement('button');
        testBtn.type = 'button';
        testBtn.className = 'btn small ghost';
        testBtn.textContent = 'Test connection';
        var statusSpan = document.createElement('span');
        statusSpan.className = 'int-status' + (it.lastError ? ' err' : (it.lastOkAt ? ' ok' : ''));
        statusSpan.textContent = it.lastError ? it.lastError : (it.lastOkAt ? ('Verified (' + it.lastMs + 'ms)') : (it.enabled ? 'Ready' : 'Disabled'));
        testBtn.addEventListener('click', async function () {
          testBtn.disabled = true;
          statusSpan.className = 'int-status';
          statusSpan.textContent = 'Testing…';
          var res = await T.testIntegration(it.id, S.settings, B);
          testBtn.disabled = false;
          if (res && res.ok) {
            statusSpan.className = 'int-status ok';
            statusSpan.textContent = 'Connected';
            toast(it.name + ' online');
          } else {
            statusSpan.className = 'int-status err';
            statusSpan.textContent = (res && res.error) || 'Failed';
            toast(it.name + ': ' + statusSpan.textContent, true);
          }
          renderIntegrations();
        });
        acts.appendChild(testBtn);
        if (it.docsUrl) {
          var docsBtn = document.createElement('button');
          docsBtn.type = 'button';
          docsBtn.className = 'btn small ghost';
          docsBtn.textContent = 'Docs';
          docsBtn.addEventListener('click', function () { B.openUrl(it.docsUrl); });
          acts.appendChild(docsBtn);
        }
        acts.appendChild(statusSpan);
        card.appendChild(acts);
        listBox.appendChild(card);
      });
    }

    // MCP Servers list
    var mcpServers = S.settings.mcpServers || [];
    if ($('mcpServerCount')) $('mcpServerCount').textContent = String(mcpServers.length);
    var mcpBox = $('mcpServerList');
    if (mcpBox) {
      mcpBox.innerHTML = '';
      mcpServers.forEach(function (srv, idx) {
        var mc = document.createElement('div');
        mc.className = 'int-card';
        var sess = MCP && MCP.getSession(srv.url);
        var toolCount = sess && sess.tools ? sess.tools.length : 0;

        var hd = document.createElement('div');
        hd.className = 'int-head';
        hd.innerHTML = '<div class="int-title"><b>' + esc(srv.name || 'MCP Server') + '</b><span>' + esc(srv.url) + '</span></div>';
        var swm = document.createElement('button');
        swm.type = 'button';
        swm.className = 'switch';
        swm.setAttribute('role', 'switch');
        swm.setAttribute('aria-checked', srv.enabled !== false ? 'true' : 'false');
        swm.innerHTML = '<i></i>';
        swm.addEventListener('click', function () {
          srv.enabled = srv.enabled === false;
          save();
          renderIntegrations();
        });
        hd.appendChild(swm);
        mc.appendChild(hd);

        var actm = document.createElement('div');
        actm.className = 'int-actions';
        var tb = document.createElement('button');
        tb.type = 'button';
        tb.className = 'btn small ghost';
        tb.textContent = 'Discover tools';
        var st = document.createElement('span');
        st.className = 'int-status' + (sess && sess.lastError ? ' err' : (toolCount ? ' ok' : ''));
        st.textContent = (sess && sess.lastError) ? sess.lastError : (toolCount ? (toolCount + ' tool' + (toolCount === 1 ? '' : 's') + ' loaded') : 'HTTP JSON-RPC');
        tb.addEventListener('click', async function () {
          if (!MCP) return;
          tb.disabled = true;
          st.className = 'int-status';
          st.textContent = 'Connecting…';
          var ir = await MCP.initialize(srv);
          tb.disabled = false;
          if (ir.ok) {
            toast((ir.tools ? ir.tools.length : 0) + ' MCP tools discovered');
          } else {
            toast('MCP error: ' + ir.error, true);
          }
          renderIntegrations();
        });
        actm.appendChild(tb);
        if (!srv.builtin) {
          var rb = document.createElement('button');
          rb.type = 'button';
          rb.className = 'btn small ghost';
          rb.textContent = 'Remove';
          rb.addEventListener('click', function () {
            S.settings.mcpServers.splice(idx, 1);
            save();
            renderIntegrations();
          });
          actm.appendChild(rb);
        }
        actm.appendChild(st);
        mc.appendChild(actm);
        mcpBox.appendChild(mc);
      });
    }

    // Recent execution history (sanitized)
    var logs = T.getLogs().slice(-12).reverse();
    if ($('intLogCount')) $('intLogCount').textContent = String(logs.length);
    var logBox = $('intExecLog');
    if (logBox) {
      logBox.innerHTML = '';
      if (!logs.length) {
        logBox.innerHTML = '<div class="list-empty">No external API or MCP calls yet in this session</div>';
      } else {
        logs.forEach(function (l) {
          var row = document.createElement('div');
          row.className = 'list-row';
          row.innerHTML = '<div class="lr-text"><b>' + esc(l.tool) + '</b> (' + esc(l.integrationId) + ') — ' +
            (l.ok ? ('OK' + (l.cached ? ' · cached' : ' · ' + l.ms + 'ms')) : ('Error: ' + esc(l.error || 'failed'))) +
            '</div>';
          logBox.appendChild(row);
        });
      }
    }
    renderRemoteBrowserConfig();
  }

  function renderRemoteBrowserConfig() {
    var urlEl = $('intRemoteBrowserUrl');
    var tokEl = $('intRemoteBrowserToken');
    var stEl = $('remoteBrowserStatus');
    if (urlEl && document.activeElement !== urlEl) urlEl.value = S.settings.remoteBrowserUrl || '';
    if (tokEl && document.activeElement !== tokEl) tokEl.value = S.settings.remoteBrowserToken || '';
    if (stEl) {
      if (S.settings.remoteBrowserEnabled && S.settings.remoteBrowserUrl) {
        stEl.textContent = S._remoteBrowserLastHealth || 'Configured (test /health to verify)';
      } else {
        stEl.textContent = 'On-device fallback';
      }
    }
  }

  function ensureWebState() {
    if (!Array.isArray(S.webTabs) || !S.webTabs.length) {
      S.webTabs = [{
        id: 'tab_1',
        title: 'New Tab',
        url: '',
        favicon: '',
        loading: false,
        progress: 0,
        canGoBack: false,
        canGoForward: false,
        desktop: false,
        error: ''
      }];
      S.webActiveTabId = 'tab_1';
    }
    if (!S.webMode) S.webMode = 'manual';
    if (!S.webAiState) {
      S.webAiState = {
        query: '',
        status: 'READY',
        step: 'Idle — isolated autonomous browser session',
        currentUrl: '',
        aiOverview: null,
        audit: null,
        reconciliation: null,
        sources: []
      };
    }
  }

  function getActiveWebTab() {
    ensureWebState();
    for (var i = 0; i < S.webTabs.length; i++) {
      if (S.webTabs[i].id === S.webActiveTabId) return S.webTabs[i];
    }
    S.webActiveTabId = S.webTabs[0].id;
    return S.webTabs[0];
  }

  function resolveOmniboxInput(raw, engine) {
    var q = String(raw || '').trim();
    if (!q) return '';
    if (/^(javascript|data|file|content|intent|vbscript):/i.test(q)) {
      return '';
    }
    if (/^https?:\/\//i.test(q)) {
      return q;
    }
    // Domain-like input with no spaces (e.g. "en.wikipedia.org" or "marvel.com/movies")
    if (!/\s/.test(q) && /^[a-z0-9.-]+\.[a-z]{2,}(?:[:/?#].*)?$/i.test(q)) {
      return 'https://' + q;
    }
    var enc = encodeURIComponent(q);
    if (engine === 'bing') return 'https://www.bing.com/search?q=' + enc;
    if (engine === 'duckduckgo') return 'https://duckduckgo.com/?q=' + enc;
    return 'https://www.google.com/search?q=' + enc;
  }

  var _webSyncRaf = 0;
  function scheduleWebViewportSync() {
    if (_webSyncRaf) cancelAnimationFrame(_webSyncRaf);
    _webSyncRaf = requestAnimationFrame(function () {
      _webSyncRaf = 0;
      syncNativeWebViewport();
    });
  }

  function syncNativeWebViewport() {
    if (!B.browser || typeof B.browser.setViewport !== 'function') return;
    var tab = getActiveWebTab();
    var overlayBlocking = !!(
      S.sidebarOpen ||
      ($('modal') && !$('modal').hidden) ||
      ($('onboard') && !$('onboard').hidden) ||
      ($('webSettingsSheet') && !$('webSettingsSheet').hidden)
    );
    var shouldShow = S.activeDest === 'web' &&
      S.webMode === 'manual' &&
      !overlayBlocking &&
      !!(tab && tab.url && !tab.error) &&
      !!(B.browser.nativeSupported && B.browser.nativeSupported());
    if (!shouldShow) {
      B.browser.setViewport({ left: 0, top: 0, width: 0, height: 0 }, false);
      return;
    }
    var vp = $('webViewport');
    if (!vp) return;
    var r = vp.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) {
      B.browser.setViewport({ left: 0, top: 0, width: 0, height: 0 }, false);
      return;
    }
    B.browser.setViewport({ left: r.left, top: r.top, width: r.width, height: r.height }, true);
  }

  function renderWebTabs() {
    ensureWebState();
    var strip = $('webTabs');
    if (!strip) return;
    strip.innerHTML = '';
    S.webTabs.forEach(function (tab) {
      var chip = document.createElement('div');
      chip.className = 'web-tab-chip' + (tab.id === S.webActiveTabId ? ' active' : '');
      chip.setAttribute('role', 'button');
      chip.setAttribute('tabindex', '0');

      var titleSpan = document.createElement('span');
      titleSpan.className = 'wt-title';
      titleSpan.textContent = tab.title || (tab.url ? tab.url.replace(/^https?:\/\/(?:www\.)?/i, '').slice(0, 22) : 'New Tab');
      chip.appendChild(titleSpan);

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'wt-close';
      closeBtn.setAttribute('aria-label', 'Close tab ' + titleSpan.textContent);
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        closeWebTab(tab.id);
      });
      chip.appendChild(closeBtn);

      chip.addEventListener('click', function () {
        selectWebTab(tab.id);
      });
      chip.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          selectWebTab(tab.id);
        }
      });
      strip.appendChild(chip);
    });
  }

  function syncWebToolbar() {
    var tab = getActiveWebTab();
    var manual = S.webMode !== 'ai';
    if ($('btnWebModeManual')) {
      $('btnWebModeManual').classList.toggle('active', manual);
      $('btnWebModeManual').setAttribute('aria-selected', manual ? 'true' : 'false');
    }
    if ($('btnWebModeAi')) {
      $('btnWebModeAi').classList.toggle('active', !manual);
      $('btnWebModeAi').setAttribute('aria-selected', !manual ? 'true' : 'false');
    }
    var manualShell = $('viewWeb');
    if (manualShell) manualShell.dataset.webMode = manual ? 'manual' : 'ai';
    if ($('webViewport')) $('webViewport').hidden = !manual;
    if ($('webOmniboxForm')) $('webOmniboxForm').hidden = !manual;
    if ($('webAiPane')) $('webAiPane').hidden = manual;

    if ($('webUrlInput') && document.activeElement !== $('webUrlInput')) {
      $('webUrlInput').value = tab.url || '';
    }
    if ($('webFavicon')) {
      if (tab.favicon && tab.url) {
        $('webFavicon').src = tab.favicon;
        $('webFavicon').hidden = false;
      } else {
        $('webFavicon').hidden = true;
      }
    }
    if ($('btnWebBack')) $('btnWebBack').disabled = !tab.canGoBack;
    if ($('btnWebFwd')) $('btnWebFwd').disabled = !tab.canGoForward;
    if ($('btnWebDesktop')) {
      $('btnWebDesktop').setAttribute('aria-pressed', tab.desktop ? 'true' : 'false');
      $('btnWebDesktop').classList.toggle('active', !!tab.desktop);
    }
    if ($('btnWebReload')) {
      $('btnWebReload').setAttribute('aria-label', tab.loading ? 'Stop loading' : 'Reload');
      $('btnWebReload').classList.toggle('is-loading', !!tab.loading);
    }
    if ($('webProgress') && $('webProgressBar')) {
      var showProg = manual && tab.loading && tab.progress < 100;
      $('webProgress').hidden = !showProg;
      $('webProgressBar').style.width = Math.max(8, tab.progress || 10) + '%';
    }
    var hasUrl = !!(tab && tab.url);
    var hasErr = !!(tab && tab.error);
    if ($('webStartPage')) $('webStartPage').hidden = !manual || hasUrl || hasErr;
    if ($('webErrorCard')) {
      $('webErrorCard').hidden = !manual || !hasErr;
      if (hasErr && $('webErrorMsg')) $('webErrorMsg').textContent = tab.error;
    }
    if ($('webViewportNote') && hasUrl && !hasErr && !(B.browser && B.browser.nativeSupported && B.browser.nativeSupported())) {
      $('webStartPage').hidden = false;
      $('webViewportNote').textContent = 'Ready to open ' + tab.url + ' (embedded WebView runs inside the Android APK).';
    } else if ($('webViewportNote') && !hasUrl) {
      $('webViewportNote').textContent = 'Enter any URL or search query above. Your browsing session stays isolated from AI research.';
    }
    scheduleWebViewportSync();
  }

  function createWebTab(initialUrl) {
    ensureWebState();
    if (S.webTabs.length >= 8) {
      toast('Maximum 8 tabs open — reusing current tab');
      if (initialUrl) navigateWebTab(initialUrl);
      return;
    }
    var id = 'tab_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
    S.webTabs.push({
      id: id,
      title: 'New Tab',
      url: '',
      favicon: '',
      loading: false,
      progress: 0,
      canGoBack: false,
      canGoForward: false,
      desktop: false,
      error: ''
    });
    S.webActiveTabId = id;
    if (B.browser && B.browser.nativeSupported && B.browser.nativeSupported()) {
      B.browser.createTab(id, initialUrl || '');
    }
    if (initialUrl) {
      navigateWebTab(initialUrl);
    } else {
      renderWebTabs();
      syncWebToolbar();
    }
  }

  function selectWebTab(tabId) {
    ensureWebState();
    S.webActiveTabId = tabId;
    var tab = getActiveWebTab();
    if (B.browser && B.browser.nativeSupported && B.browser.nativeSupported()) {
      B.browser.createTab(tab.id, '');
      B.browser.setDesktop(tab.id, !!tab.desktop);
    }
    renderWebTabs();
    syncWebToolbar();
  }

  function closeWebTab(tabId) {
    ensureWebState();
    if (B.browser && B.browser.closeTab) B.browser.closeTab(tabId);
    S.webTabs = S.webTabs.filter(function (t) { return t.id !== tabId; });
    if (!S.webTabs.length) {
      createWebTab('');
      return;
    }
    if (S.webActiveTabId === tabId) {
      S.webActiveTabId = S.webTabs[S.webTabs.length - 1].id;
      var active = getActiveWebTab();
      if (B.browser && B.browser.nativeSupported && B.browser.nativeSupported()) {
        B.browser.createTab(active.id, '');
      }
    }
    renderWebTabs();
    syncWebToolbar();
  }

  function navigateWebTab(rawInput) {
    var target = resolveOmniboxInput(rawInput, S.settings.webSearchEngine || 'google');
    if (!target) {
      toast('Enter a search query or valid http(s) URL', true);
      return;
    }
    var tab = getActiveWebTab();
    tab.url = target;
    tab.error = '';
    tab.loading = true;
    tab.progress = 12;
    tab.title = target.replace(/^https?:\/\/(?:www\.)?/i, '').split('/')[0] || 'Loading…';
    setWebMode('manual');
    if (B.browser && B.browser.nativeSupported && B.browser.nativeSupported()) {
      B.browser.createTab(tab.id, '');
      B.browser.setDesktop(tab.id, !!tab.desktop);
      B.browser.navigate(tab.id, target);
    } else {
      tab.loading = false;
      tab.progress = 100;
    }
    renderWebTabs();
    syncWebToolbar();
  }

  function setWebMode(mode) {
    S.webMode = mode === 'ai' ? 'ai' : 'manual';
    if ($('webSettingsSheet')) $('webSettingsSheet').hidden = true;
    if ($('btnWebSettings')) $('btnWebSettings').setAttribute('aria-expanded', 'false');
    syncWebToolbar();
    if (S.webMode === 'ai') renderWebAiMonitor();
  }

  function handleNativeBrowserEvent(d) {
    if (!d || !d.tabId) return;
    ensureWebState();
    var tab = null;
    for (var i = 0; i < S.webTabs.length; i++) {
      if (S.webTabs[i].id === d.tabId) { tab = S.webTabs[i]; break; }
    }
    if (!tab) return;
    if (typeof d.url === 'string' && d.url) tab.url = d.url;
    if (typeof d.title === 'string' && d.title) tab.title = d.title;
    if (typeof d.canGoBack === 'boolean') tab.canGoBack = d.canGoBack;
    if (typeof d.canGoForward === 'boolean') tab.canGoForward = d.canGoForward;
    if (typeof d.loading === 'boolean') tab.loading = d.loading;
    if (d.event === 'progress' && typeof d.progress === 'number') {
      tab.progress = d.progress;
      tab.loading = d.progress < 100;
    } else if (d.event === 'start') {
      tab.error = '';
      tab.loading = true;
      tab.progress = Math.max(tab.progress || 0, 14);
    } else if (d.event === 'finish') {
      tab.loading = false;
      tab.progress = 100;
    } else if (d.event === 'error') {
      tab.loading = false;
      tab.error = d.error || 'Could not load this website.';
    } else if (d.event === 'favicon' && d.favicon) {
      tab.favicon = d.favicon;
    }
    if (tab.id === S.webActiveTabId && S.activeDest === 'web') {
      renderWebTabs();
      syncWebToolbar();
    }
  }

  function renderWebAiMonitor() {
    ensureWebState();
    var st = S.webAiState;
    if ($('webAiInput') && document.activeElement !== $('webAiInput') && st.query) {
      $('webAiInput').value = st.query;
    }
    if ($('webAiStatus')) $('webAiStatus').textContent = st.status || 'READY';
    if ($('webAiStep')) $('webAiStep').textContent = st.step || 'Idle — isolated autonomous browser session';
    if ($('webAiCurrentUrl')) {
      $('webAiCurrentUrl').textContent = st.currentUrl
        ? ('Inspecting: ' + st.currentUrl)
        : 'No active page inspection yet.';
    }
    if ($('webAiQueryTrace')) {
      var qList = Array.isArray(st.executedQueries) && st.executedQueries.length ? st.executedQueries : (st.query ? [st.query] : []);
      if (qList.length) {
        $('webAiQueryTrace').hidden = false;
        var provTxt = (Array.isArray(st.searchProviders) && st.searchProviders.length)
          ? (' via ' + st.searchProviders.join(', '))
          : '';
        var origTxt = (st.originalQuery && st.originalQuery !== qList[0])
          ? ('Question: "' + st.originalQuery + '" · ')
          : '';
        $('webAiQueryTrace').textContent = origTxt + 'Executed query: ' + qList.join(' | ') + provTxt + (st.retrievedAt ? (' · ' + st.retrievedAt.slice(0, 19).replace('T', ' ')) : '');
      } else {
        $('webAiQueryTrace').hidden = true;
      }
    }
    if ($('btnWebAiStop')) $('btnWebAiStop').hidden = !S.webAiBusy;
    if ($('btnWebAiStart')) $('btnWebAiStart').disabled = !!S.webAiBusy;

    var sources = Array.isArray(st.sources) ? st.sources : [];
    var openedCount = sources.filter(function (s) { return !!(s && s.opened && s.fullPassage); }).length;
    var rec = st.reconciliation || null;
    var claimsCount = (rec && Array.isArray(rec.claims)) ? rec.claims.length : 0;
    if ($('webAiMetrics')) {
      var showMetrics = !!(st.query || sources.length);
      $('webAiMetrics').hidden = !showMetrics;
      if ($('wamPages')) $('wamPages').textContent = openedCount + ' pages opened';
      if ($('wamSources')) $('wamSources').textContent = sources.length + ' sources';
      if ($('wamClaims')) $('wamClaims').textContent = claimsCount + ' claims checked';
    }

    var ansBox = $('webAiAnswerBox');
    var ansBadge = $('webAiAnswerBadge');
    var ansText = $('webAiAnswerText');
    if (ansBox && ansBadge && ansText) {
      if (st.synthesizedAnswer) {
        ansBox.hidden = false;
        ansBadge.textContent = 'EVOXA AI RESEARCH · ' + (st.status || 'VERIFIED').replace(/_/g, ' ');
        ansText.innerHTML = (typeof MD !== 'undefined' && MD.render)
          ? MD.render(st.synthesizedAnswer)
          : esc(st.synthesizedAnswer);
      } else {
        ansBox.hidden = true;
        ansText.innerHTML = '';
      }
    }

    var ovBox = $('webAiOverviewBox');
    var ovBadge = $('webAiOverviewBadge');
    var ovText = $('webAiOverviewText');
    var ovCits = $('webAiOverviewCits');
    if (ovBox && ovText && ovBadge && ovCits) {
      var ov = st.aiOverview;
      if (ov && (ov.present || (ov.status && ov.status !== 'NOT_CHECKED' && ov.status !== 'UNAVAILABLE'))) {
        ovBox.hidden = false;
        var badgeLabel = 'GOOGLE AI OVERVIEW · CAPTURED';
        if (ov.status === 'CAPTCHA_BLOCKED') badgeLabel = 'CAPTCHA BLOCKED · NOT BYPASSED';
        else if (st.audit && st.audit.auditStatus && ov.present) badgeLabel = 'GOOGLE AI OVERVIEW · ' + st.audit.auditStatus.replace(/_/g, ' ');
        else if (!ov.present) badgeLabel = 'GOOGLE AI OVERVIEW · ' + (ov.status || 'NOT SHOWN').replace(/_/g, ' ');
        ovBadge.textContent = badgeLabel;
        ovText.textContent = ov.present
          ? ov.summary
          : ((st.audit && st.audit.note) || ov.error || 'Google AI Overview was not displayed for this search query; EVOXA answered from verified web sources above.');
        ovCits.innerHTML = '';
        if (ov.citedSources && ov.citedSources.length) {
          ov.citedSources.slice(0, 6).forEach(function (c) {
            var b = document.createElement('button');
            b.type = 'button';
            b.className = 'chip';
            b.textContent = c.title || c.url;
            b.addEventListener('click', function () {
              navigateWebTab(c.url);
            });
            ovCits.appendChild(b);
          });
        }
      } else {
        ovBox.hidden = true;
      }
    }

    var srcList = $('webAiSources');
    var srcCount = $('webAiSrcCount');
    if (srcCount) srcCount.textContent = String(sources.length);
    if (srcList) {
      srcList.innerHTML = '';
      if (!sources.length) {
        srcList.innerHTML = '<div class="list-empty">Ask a question in Chat or start Web Research above to inspect live sources.</div>';
      } else {
        sources.forEach(function (src) {
          var card = document.createElement('div');
          card.className = 'list-row web-src-card';
          var meta = [];
          if (src.opened && src.fullPassage) meta.push('Page read');
          else if (src.openError) meta.push(src.openError);
          if (src.updatedAt) meta.push('Updated ' + src.updatedAt);
          else if (src.publishedAt) meta.push('Published ' + src.publishedAt);
          if (src.citedByAiOverview) meta.push('Cited by AI Overview');

          var info = document.createElement('div');
          info.className = 'lr-text';
          var snippetPreview = String(src.fullPassage || src.snippet || '').replace(/\s+/g, ' ').slice(0, 200);
          info.innerHTML =
            '<b>' + esc(src.title || src.url) + '</b>' +
            '<div class="ws-meta">' + esc(src.url) + (meta.length ? (' · ' + esc(meta.join(' · '))) : '') + '</div>' +
            (snippetPreview ? ('<div class="ws-excerpt">' + esc(snippetPreview) + '</div>') : '');

          var openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'btn small ghost';
          openBtn.textContent = 'Open';
          openBtn.addEventListener('click', function () {
            navigateWebTab(src.url);
          });

          card.appendChild(info);
          card.appendChild(openBtn);
          srcList.appendChild(card);
        });
      }
    }
  }

  function handleWebProgressEvent(ev) {
    ensureWebState();
    var d = (ev && ev.detail) || {};
    var st = S.webAiState;
    if (d.query) st.query = d.query;
    if (d.originalQuery) st.originalQuery = d.originalQuery;
    if (Array.isArray(d.executedQueries)) st.executedQueries = d.executedQueries;
    if (Array.isArray(d.searchProviders)) st.searchProviders = d.searchProviders;
    if (d.retrievedAt) st.retrievedAt = d.retrievedAt;
    if (d.status) st.step = d.status;
    if (d.url) st.currentUrl = d.url;
    if (d.stage === 'planning' || d.stage === 'remote_browser' || d.stage === 'google_search' || d.stage === 'searching_sources' || d.stage === 'opening_page') {
      st.status = 'RESEARCHING';
    } else if (d.stage === 'completed') {
      st.status = 'COMPLETED';
    } else if (d.stage === 'failed') {
      st.status = 'FAILED';
    }
    if (d.aiOverview) st.aiOverview = d.aiOverview;
    if (Array.isArray(d.results)) st.sources = d.results;
    if (S.activeDest === 'web' && S.webMode === 'ai') {
      renderWebAiMonitor();
    }
  }

  function buildFallbackWebAnswer(query, rec, aiOverview, sources) {
    var parts = [];
    if (rec && rec.bestClaim) {
      parts.push('**Verified finding:** ' + rec.bestClaim + (rec.checkedDate ? (' *(checked ' + rec.checkedDate + ')*') : '') + '.');
    } else if (aiOverview && aiOverview.present && aiOverview.summary) {
      parts.push(aiOverview.summary);
    }
    var readable = (sources || []).filter(function (s) {
      return s && (s.fullPassage || s.snippet) && (!s.openError || /CAPTCHA/i.test(String(s.openError)) === false);
    });
    if (readable.length) {
      if (!parts.length) {
        parts.push('Based on ' + readable.length + ' verified source' + (readable.length === 1 ? '' : 's') + ' for **' + query + '**:');
      }
      var bullets = readable.slice(0, 3).map(function (s) {
        var excerpt = String(s.fullPassage || s.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 260);
        return '- **' + (s.title || s.url) + '**: ' + excerpt;
      });
      parts.push(bullets.join('\n'));
    }
    if (!parts.length && sources && sources.length) {
      parts.push('Found ' + sources.length + ' candidate source(s), though full article text could not be extracted cleanly. Tap **Open** on any source below or switch to **Browser** to inspect manually.');
    }
    return parts.join('\n\n');
  }

  async function runWebAiResearch(query) {
    var q = String(query || '').trim();
    if (!q) { toast('Enter a topic or question to research', true); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      toast('Device is offline — live web research requires an internet connection', true);
      S.webAiState = {
        query: q,
        status: 'OFFLINE',
        step: 'Device is offline. Connect to the internet for live Google AI Overview & web research.',
        currentUrl: '',
        synthesizedAnswer: 'Unable to run live web research while offline. Connect to Wi-Fi or mobile data, or switch to Chat with a downloaded Local Model for offline reasoning.',
        aiOverview: null,
        audit: null,
        reconciliation: null,
        sources: []
      };
      setWebMode('ai');
      renderWebAiMonitor();
      return;
    }
    var T = window.EvoxaTools;
    var J = window.EvoxaJarvis;
    if (!T) { toast('Tool engine unavailable', true); return; }
    ensureWebState();
    S.webAiBusy = true;
    S.webAiAbortCtrl = typeof AbortController === 'function' ? new AbortController() : null;
    S.webAiState = {
      query: q,
      status: 'RESEARCHING',
      step: 'Launching isolated autonomous research…',
      currentUrl: '',
      synthesizedAnswer: '',
      aiOverview: null,
      audit: null,
      reconciliation: null,
      sources: []
    };
    setWebMode('ai');
    try {
      var res = await T.execute('web_research', { query: q }, {
        settings: S.settings,
        signal: S.webAiAbortCtrl ? S.webAiAbortCtrl.signal : null
      });
      var factMeta = J && J.classifyFactVerification ? (J.classifyFactVerification(q) || { subject: q, region: 'Global' }) : { region: 'Global' };
      var rec = J && J.reconcileFactEvidence && res && Array.isArray(res.results)
        ? J.reconcileFactEvidence(res.results, factMeta)
        : null;
      var audit = J && J.verifyAiOverview && res && res.aiOverview
        ? J.verifyAiOverview(res.aiOverview, rec, rec ? rec.rankedSources : [])
        : null;
      var sources = (res && Array.isArray(res.results)) ? res.results : [];
      S.webAiState.aiOverview = (res && res.aiOverview) || null;
      S.webAiState.audit = audit;
      S.webAiState.reconciliation = rec;
      S.webAiState.sources = sources;
      S.webAiState.originalQuery = (res && res.originalQuery) || q;
      S.webAiState.executedQueries = (res && Array.isArray(res.executedQueries)) ? res.executedQueries : [q];
      S.webAiState.searchProviders = (res && Array.isArray(res.searchProviders)) ? res.searchProviders : [];
      S.webAiState.retrievedAt = (res && res.retrievedAt) || '';
      S.webAiState.synthesizedAnswer = buildFallbackWebAnswer(q, rec, S.webAiState.aiOverview, sources);

      if (rec && rec.verificationState) {
        S.webAiState.status = rec.verificationState;
        S.webAiState.step = rec.bestClaim
          ? ('Verified (' + rec.verificationState + '): ' + rec.bestClaim + ' — checked ' + rec.checkedDate)
          : ('Verification state: ' + rec.verificationState + ' · ' + sources.length + ' sources');
      } else if (res && res.ok) {
        S.webAiState.status = 'COMPLETED';
        S.webAiState.step = 'Completed research with ' + sources.length + ' sources';
      } else {
        S.webAiState.status = 'RESEARCH_FAILED';
        S.webAiState.step = (res && res.error) || 'Could not verify sources right now';
      }

      if (hasAnyKey() && (sources.length || (S.webAiState.aiOverview && S.webAiState.aiOverview.present))) {
        S.webAiState.step = 'Synthesizing evidence-backed EVOXA answer…';
        renderWebAiMonitor();
        var evCtx = T.formatPromptContext ? T.formatPromptContext('web_research', res) : '';
        if (evCtx) {
          var synthBuf = '';
          try {
            await AI.stream({
              settings: S.settings,
              system: 'You are EVOXA AI Research inside the Web Intelligence tab. Synthesize a direct, accurate, concise answer using ONLY the verified web passages, dates, and sources below. Distinguish Google AI Overview claims from verified webpage content when needed. Never invent URLs or dates not in evidence.',
              messages: [{ role: 'user', content: 'Question: ' + q + '\n\n' + evCtx + '\n\nProvide a clear factual answer with brief source attribution.' }],
              taskType: 'research',
              onDelta: function (piece) {
                synthBuf += piece;
                S.webAiState.synthesizedAnswer = synthBuf.trim();
                renderWebAiMonitor();
              },
              isCancelled: function () { return !S.webAiBusy; }
            });
            if (synthBuf.trim()) {
              S.webAiState.synthesizedAnswer = synthBuf.trim();
              S.webAiState.step = (rec && rec.bestClaim)
                ? ('Verified (' + (rec.verificationState || 'COMPLETED') + '): ' + rec.bestClaim + ' — checked ' + rec.checkedDate)
                : ('Completed EVOXA AI Research · ' + sources.length + ' sources checked');
            }
          } catch (synthErr) { }
        }
      }
    } catch (err) {
      S.webAiState.status = 'RESEARCH_FAILED';
      S.webAiState.step = err && err.message ? err.message : 'Research interrupted';
    } finally {
      S.webAiBusy = false;
      S.webAiAbortCtrl = null;
      renderWebAiMonitor();
    }
  }

  function initWebBrowser() {
    ensureWebState();
    if ($('btnWebModeManual')) $('btnWebModeManual').addEventListener('click', function () { setWebMode('manual'); });
    if ($('btnWebModeAi')) $('btnWebModeAi').addEventListener('click', function () { setWebMode('ai'); });
    if ($('btnWebNewTab')) $('btnWebNewTab').addEventListener('click', function () { createWebTab(''); });
    if ($('webOmniboxForm')) $('webOmniboxForm').addEventListener('submit', function (e) {
      e.preventDefault();
      navigateWebTab($('webUrlInput') ? $('webUrlInput').value : '');
    });
    document.querySelectorAll('#webStartPage [data-quick-url]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        navigateWebTab(btn.dataset.quickUrl || '');
      });
    });
    if ($('btnWebBack')) $('btnWebBack').addEventListener('click', function () {
      var tab = getActiveWebTab();
      if (B.browser && B.browser.back) B.browser.back(tab.id);
    });
    if ($('btnWebFwd')) $('btnWebFwd').addEventListener('click', function () {
      var tab = getActiveWebTab();
      if (B.browser && B.browser.forward) B.browser.forward(tab.id);
    });
    if ($('btnWebReload')) $('btnWebReload').addEventListener('click', function () {
      var tab = getActiveWebTab();
      if (!tab.url) return;
      if (tab.loading) {
        if (B.browser && B.browser.stop) B.browser.stop(tab.id);
        tab.loading = false;
        syncWebToolbar();
      } else {
        tab.error = '';
        tab.loading = true;
        syncWebToolbar();
        if (B.browser && B.browser.reload) B.browser.reload(tab.id);
      }
    });
    if ($('btnWebHome')) $('btnWebHome').addEventListener('click', function () {
      var tab = getActiveWebTab();
      if (B.browser && B.browser.stop) B.browser.stop(tab.id);
      tab.url = '';
      tab.title = 'New Tab';
      tab.favicon = '';
      tab.loading = false;
      tab.error = '';
      renderWebTabs();
      syncWebToolbar();
    });
    if ($('btnWebDesktop')) $('btnWebDesktop').addEventListener('click', function () {
      var tab = getActiveWebTab();
      tab.desktop = !tab.desktop;
      if (B.browser && B.browser.setDesktop) B.browser.setDesktop(tab.id, tab.desktop);
      syncWebToolbar();
      toast(tab.desktop ? 'Desktop site requested' : 'Mobile site restored');
    });
    if ($('btnWebSettings')) $('btnWebSettings').addEventListener('click', function () {
      var sh = $('webSettingsSheet');
      if (!sh) return;
      sh.hidden = !sh.hidden;
      this.setAttribute('aria-expanded', sh.hidden ? 'false' : 'true');
      scheduleWebViewportSync();
    });
    if ($('webSearchEngine')) $('webSearchEngine').addEventListener('change', function () {
      S.settings.webSearchEngine = this.value || 'google';
      save();
      toast('Search engine: ' + S.settings.webSearchEngine);
    });
    if ($('btnWebClearData')) $('btnWebClearData').addEventListener('click', function () {
      if (B.browser && B.browser.clearData) B.browser.clearData();
      var tab = getActiveWebTab();
      tab.error = '';
      toast('Manual browser cache & cookies cleared');
      if ($('webSettingsSheet')) $('webSettingsSheet').hidden = true;
      scheduleWebViewportSync();
    });
    if ($('btnWebRemoteCfg')) $('btnWebRemoteCfg').addEventListener('click', function () {
      if ($('webSettingsSheet')) $('webSettingsSheet').hidden = true;
      navigateTo('settings', { sub: 'integrations' });
    });
    if ($('btnWebRetry')) $('btnWebRetry').addEventListener('click', function () {
      var tab = getActiveWebTab();
      if (tab && tab.url) navigateWebTab(tab.url);
    });
    if ($('btnWebOpenExt')) $('btnWebOpenExt').addEventListener('click', function () {
      var tab = getActiveWebTab();
      if (tab && tab.url && B.openUrl) B.openUrl(tab.url);
    });
    if ($('webAiForm')) $('webAiForm').addEventListener('submit', function (e) {
      e.preventDefault();
      runWebAiResearch($('webAiInput') ? $('webAiInput').value : '');
    });
    if ($('btnWebAiStop')) $('btnWebAiStop').addEventListener('click', function () {
      if (S.webAiAbortCtrl) S.webAiAbortCtrl.abort();
      S.webAiBusy = false;
      S.webAiState.status = 'CANCELLED';
      S.webAiState.step = 'Research stopped by user';
      renderWebAiMonitor();
    });
    if ($('btnWebAiManual')) $('btnWebAiManual').addEventListener('click', function () {
      setWebMode('manual');
    });

    if (B.on) B.on('browser', handleNativeBrowserEvent);
    window.addEventListener('evoxa-web-progress', handleWebProgressEvent);
    window.addEventListener('resize', scheduleWebViewportSync);
    if (typeof MutationObserver === 'function') {
      var mo = new MutationObserver(scheduleWebViewportSync);
      ['modal', 'onboard', 'chatSidebar', 'webSettingsSheet'].forEach(function (id) {
        var el = $(id);
        if (el) mo.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] });
      });
    }
    var origBack = window.EvoxaUI && window.EvoxaUI.back;
    if (window.EvoxaUI) {
      window.EvoxaUI.back = function () {
        if ($('webSettingsSheet') && !$('webSettingsSheet').hidden) {
          $('webSettingsSheet').hidden = true;
          if ($('btnWebSettings')) $('btnWebSettings').setAttribute('aria-expanded', 'false');
          scheduleWebViewportSync();
          return true;
        }
        if (S.activeDest === 'web' && S.webMode === 'manual') {
          var tab = getActiveWebTab();
          if (tab && tab.canGoBack && B.browser && B.browser.nativeSupported && B.browser.nativeSupported()) {
            B.browser.back(tab.id);
            return true;
          }
          if (tab && tab.url) {
            tab.url = '';
            tab.title = 'New Tab';
            tab.error = '';
            renderWebTabs();
            syncWebToolbar();
            return true;
          }
        }
        if (typeof origBack === 'function') {
          var res = origBack.apply(window.EvoxaUI, arguments);
          scheduleWebViewportSync();
          return res;
        }
        return false;
      };
      window.EvoxaUI.navigateWebTab = navigateWebTab;
      window.EvoxaUI.runWebAiResearch = runWebAiResearch;
    }
    renderWebTabs();
    syncWebToolbar();
    renderWebAiMonitor();
  }

  function syncBrainPanelMount() {
    var content = $('brainPanelContent');
    var home = $('settingsBrainMount');
    var models = $('modelsBrainMount');
    if (!content) return;
    var target = S.activeDest === 'models' ? models : home;
    if (target && content.parentNode !== target) target.appendChild(content);
  }

  function navigateTo(dest, opts) {
    opts = opts || {};
    if (dest === 'memory') {
      dest = 'settings';
      opts = Object.assign({}, opts, { sub: 'memory' });
    }
    if (dest === 'voice') dest = 'chat';
    if (['chat', 'models', 'web', 'activity', 'settings'].indexOf(dest) < 0) dest = 'chat';
    closeAttachMenu();
    if (dest !== 'chat') closeVoicePanel();
    S.activeDest = dest;
    document.body.dataset.dest = dest;
    document.querySelectorAll('.dest-view').forEach(function (v) {
      var match = v.dataset.destView === dest;
      v.hidden = !match;
      v.classList.toggle('active', match);
    });
    document.querySelectorAll('#dock .nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.dest === dest);
    });
    if (typeof syncBrainPanelMount === 'function') syncBrainPanelMount();
    if (dest === 'web') {
      if (typeof renderWebTabs === 'function') renderWebTabs();
      if (typeof syncWebToolbar === 'function') syncWebToolbar();
      if (S.webMode === 'ai' && typeof renderWebAiMonitor === 'function') renderWebAiMonitor();
    }
    if (dest === 'activity') renderActivity();
    if (dest === 'models') {
      renderRouting();
      if (typeof renderLocalModels === 'function') renderLocalModels();
      renderProviders();
      renderCustomProviders();
      renderVoiceStatus();
    }
    if (dest === 'settings') {
      renderRouting();
      if (typeof renderLocalModels === 'function') renderLocalModels();
      renderProviders();
      renderCustomProviders();
      renderVoices();
      renderVoiceStatus();
      renderDevice();
      renderWaSettings();
      renderIntegrations();
      renderMemory();
      selectTab(opts.sub || 'menu');
    }
    if (dest === 'chat') {
      requestAnimationFrame(function () {
        if (viz && viz.resize) viz.resize();
        if (S.atBottom || S.followBottom) scrollChat(true, true);
      });
    }
    if (typeof scheduleWebViewportSync === 'function') scheduleWebViewportSync();
  }

  function openSidebar() {
    var sb = $('chatSidebar');
    var bd = $('sidebarBackdrop');
    if (!sb || !bd) return;
    S.sidebarOpen = true;
    S.openMenuThreadId = '';
    renderThreads();
    bd.hidden = false;
    sb.hidden = false;
    requestAnimationFrame(function () {
      bd.classList.add('show');
      sb.classList.add('open');
    });
    haptic(8);
  }

  function closeSidebar() {
    var sb = $('chatSidebar');
    var bd = $('sidebarBackdrop');
    if (!sb || !bd || !S.sidebarOpen) return;
    S.sidebarOpen = false;
    S.openMenuThreadId = '';
    S.renamingThreadId = '';
    sb.classList.remove('open');
    bd.classList.remove('show');
    setTimeout(function () {
      if (!S.sidebarOpen) {
        sb.hidden = true;
        bd.hidden = true;
      }
    }, 280);
    if (S.settings.wake) resumeWake();
  }

  function selectTab(tab) {
    tab = tab || 'menu';
    S.settingsTab = tab;
    document.querySelectorAll('.tab-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.panel').forEach(function (p) {
      p.classList.toggle('active', p.dataset.panel === tab);
    });
    var subHead = $('settingsSubHead');
    if (subHead) subHead.hidden = tab === 'menu';
    if ($('settingsSubTitle')) $('settingsSubTitle').textContent = SETTINGS_TITLES[tab] || 'Settings';
    var subEl = $('settingsSubDesc');
    if (subEl) {
      var subTxt = SETTINGS_SUBS[tab] || '';
      subEl.textContent = subTxt;
      subEl.hidden = !subTxt;
    }
    if (tab === 'assistant') renderAssistantPanel();
    if ($('settingsScroll')) $('settingsScroll').scrollTop = 0;
  }

  function closeSheet() {
    closeSidebar();
    navigateTo('chat');
  }

  function openSheet(tab) {
    if (tab === 'chats') { openSidebar(); return; }
    if (tab === 'memory') { navigateTo('memory'); return; }
    navigateTo('settings', { sub: tab || 'menu' });
  }

  // -------------------------------------------------------------- onboarding

  var onbProvider = 'evoxa';

  function buildOnboard() {
    var box = $('onbProviders');
    box.innerHTML = '';
    Object.keys(AI.PROVIDERS).forEach(function (id) {
      if (id.indexOf('custom') === 0) return;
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

  // ------------------------------------------------------------------ brand ui

  function renderBrandUI() {
    var Br = window.EvoxaBrand;
    if (!Br) return;
    var light = document.body.classList.contains('theme-light');
    var v = light ? 'light' : 'dark';
    if ($('topBrandLogo')) $('topBrandLogo').innerHTML = Br.mark({ variant: v, size: 22 });
    if ($('sbBrandLogo')) $('sbBrandLogo').innerHTML = Br.mark({ variant: v, size: 28 });
    if ($('onbBrandLogo')) $('onbBrandLogo').innerHTML = Br.mark({ variant: v, size: 64 });
    if ($('aboutBrandLogo')) $('aboutBrandLogo').innerHTML = Br.mark({ variant: v, size: 60 });
    if ($('aboutBrandLockup')) $('aboutBrandLockup').innerHTML = Br.wordmark({ variant: v });

    var grid = $('brandVariantsGrid');
    if (grid && !grid.dataset.rendered) {
      grid.dataset.rendered = '1';
      var specs = [
        { key: 'dark', label: 'Dark', bg: 'dark' },
        { key: 'light', label: 'Light', bg: 'light' },
        { key: 'mono', label: 'Monochrome', bg: 'mono' }
      ];
      grid.innerHTML = specs.map(function (sp) {
        return '<div class="bv-card bv-' + sp.bg + '" data-variant="' + sp.key + '">' +
          '<div class="bv-preview">' + Br.lockup({ variant: sp.key, size: 22 }) + '</div>' +
          '<div class="bv-label">' + sp.label + '</div>' +
          '</div>';
      }).join('');
    }

    var palEl = $('brandPaletteRow');
    if (palEl && !palEl.dataset.rendered && Array.isArray(Br.PALETTE)) {
      palEl.dataset.rendered = '1';
      palEl.innerHTML = Br.PALETTE.map(function (c) {
        return '<div class="bp-chip" title="' + c.name + ' (' + c.hex + ')">' +
          '<span class="bp-dot" style="background:' + c.hex + '"></span>' +
          '<span class="bp-meta"><b>' + c.name + '</b><em>' + c.hex + '</em></span>' +
          '</div>';
      }).join('');
    }
  }

  // ------------------------------------------------------------------ boot

  function boot() {
    var bootEl = $('boot');
    if (!bootEl || S.booted || bootEl.classList.contains('gone')) return;

    var log = $('bootLog');
    var bar = $('bootBar');
    var finished = false;
    var stopSplash = null;
    var sysReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var reducedMotion = !!sysReduced || S.settings.animations === false;

    function finish() {
      if (finished) return;
      finished = true;
      if (bar) bar.style.width = '100%';
      setTimeout(function () {
        bootEl.classList.add('gone');
        S.booted = true;
        if ((S.atBottom || S.followBottom) && S.activeDest === 'chat') scrollChat(true, true);
        if (!S.onboarded) setTimeout(openOnboard, 450);
        else if (S.settings.wake) setTimeout(function () { B.wake(true); S.wakeOn = true; setState('wake', 'WAKE WORD'); }, 600);
        // Never stomp a session the user already started while the splash
        // was fading out (mic tap, wake word or an in-flight reply).
        else if (!S.listening && !S.busy && !S.speaking) setState(hasAnyKey() ? 'idle' : 'offline');
      }, reducedMotion ? 80 : 280);
    }

    if (log) log.innerHTML = '<span>Initializing intelligence…</span>';

    if (window.EvoxaBrand && typeof window.EvoxaBrand.playSplash === 'function') {
      stopSplash = window.EvoxaBrand.playSplash({
        root: bootEl,
        canvas: $('bootCanvas'),
        bar: bar,
        reducedMotion: reducedMotion,
        onDone: function () {
          if (log) log.innerHTML = '<span>Ready</span>';
          finish();
        }
      });
    } else {
      finish();
    }

    bootEl.addEventListener('click', function () {
      if (typeof stopSplash === 'function') stopSplash(true);
      finish();
    });
  }

  // ------------------------------------------------------------------- init

  function bind() {
    // Top Header: Hamburger opens Conversation Sidebar; Brand returns to Chat
    if ($('btnMenu')) $('btnMenu').addEventListener('click', openSidebar);
    if ($('btnFloating')) $('btnFloating').addEventListener('click', function () {
      var b = this;
      var want = b.getAttribute('aria-pressed') !== 'true';
      var res = '';
      try { res = B.toggleFloatingPill ? String(B.toggleFloatingPill(want)) : ''; } catch (e) { }
      if (want && res === 'off') {
        toast('Allow "Display over other apps" for the floating pill');
        if (B.requestOverlayPermission) B.requestOverlayPermission();
        b.setAttribute('aria-pressed', 'false');
        return;
      }
      b.setAttribute('aria-pressed', want ? 'true' : 'false');
      toast(want ? 'Floating controls on — always on top' : 'Floating controls off');
      haptic(8);
    });
    if (B.toggleFloatingPill) {
      B.on('floatingPillState', function () { syncFloatingButton(); });
    }
    syncFloatingButton();
    if ($('brandHome')) $('brandHome').addEventListener('click', function () {
      closeSidebar();
      navigateTo('chat');
      haptic(6);
    });

    // Hamburger Conversation Sidebar
    if ($('btnSidebarClose')) $('btnSidebarClose').addEventListener('click', closeSidebar);
    if ($('sidebarBackdrop')) $('sidebarBackdrop').addEventListener('click', closeSidebar);
    if ($('btnNewThread')) $('btnNewThread').addEventListener('click', function () { newThread(); });
    if ($('sidebarSearch')) $('sidebarSearch').addEventListener('input', function () {
      S.sidebarSearch = this.value;
      renderThreads();
    });
    if ($('btnArchivedToggle')) $('btnArchivedToggle').addEventListener('click', function () {
      S.showArchived = !S.showArchived;
      S.openMenuThreadId = '';
      renderThreads();
    });

    // Bottom Navigation: Exactly 5 destinations
    document.querySelectorAll('#dock .nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var dest = btn.dataset.dest || 'chat';
        closeSidebar();
        if (dest === 'settings' && S.activeDest === 'settings' && S.settingsTab !== 'menu') {
          selectTab('menu');
        } else {
          navigateTo(dest);
        }
        haptic(8);
      });
    });

    // Dedicated Voice Controls (integrated in Chat)
    if ($('voicePanelClose')) $('voicePanelClose').addEventListener('click', closeVoicePanel);
    document.querySelectorAll('#voiceModeBar .voice-mode-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var nextMode = btn.dataset.voiceMode || 'auto';
        switchVoiceMode(nextMode, false);
        syncVoiceSessionSettings();
      });
    });
    if ($('voiceBigMic')) $('voiceBigMic').addEventListener('click', function () {
      if (S.liveSessionActive && B.voice && B.voice.isSupported()) {
        stopVoiceSession();
      } else {
        $('btnVoice').click();
      }
    });
    if ($('voiceInterrupt')) $('voiceInterrupt').addEventListener('click', function () {
      if (B.voice && B.voice.isSupported() && S.liveSessionActive) B.voice.interrupt('manual_tap');
      if (convCtrl) convCtrl.interrupt(false);
      if (!S.liveSessionActive) stopVoiceSession();
      toast('Interrupted');
    });
    if ($('voiceMuteToggle')) $('voiceMuteToggle').addEventListener('click', function () {
      if (S.liveSessionActive && B.voice && B.voice.isSupported()) {
        S.liveMuted = !S.liveMuted;
        B.voice.setMuted(S.liveMuted);
        if (S.liveMuted) {
          S.listening = false;
          S.speaking = false;
          $('btnVoice').classList.remove('listening', 'speaking');
          updateLiveSpectrum(0);
        }
        syncMuteButton({ muted: S.liveMuted });
        // Native emits authoritative voiceSessionState after mute/unmute; do not fake micActive here.
        if ($('voiceMicBadge')) {
          $('voiceMicBadge').textContent = S.liveMuted ? 'Mic Muted' : 'Mic Off';
          $('voiceMicBadge').className = S.liveMuted ? 'vt-pill offline' : 'vt-pill';
        }
        toast(S.liveMuted ? 'Microphone muted' : 'Microphone unmuted');
        return;
      }
      if (convCtrl) {
        var nextMuted = !convCtrl.getSnapshot().muted;
        convCtrl.setMuted(nextMuted);
        if (nextMuted) {
          S.listening = false;
          updateLiveSpectrum(0);
          $('btnVoice').classList.remove('listening');
          toast('Microphone muted');
        } else {
          toast('Microphone unmuted');
        }
      }
    });
    if ($('voiceRetryBtn')) $('voiceRetryBtn').addEventListener('click', function () {
      var err = S.lastVoiceError;
      hideVoiceErrorBanner();
      if (err && err.source === 'live') {
        beginListening(false);
        return;
      }
      if (convCtrl) {
        S.continuous = true;
        if (B.setContinuous) B.setContinuous(true);
        convCtrl.retry();
      } else {
        beginListening(false);
      }
    });
    if ($('voiceEcoBtn')) $('voiceEcoBtn').addEventListener('click', function () {
      hideVoiceErrorBanner();
      switchVoiceMode('eco', false);
    });
    if ($('voiceOfflineBtn')) $('voiceOfflineBtn').addEventListener('click', function () {
      hideVoiceErrorBanner();
      switchVoiceMode('offline', false);
    });
    if ($('voiceSwitchLangBtn')) $('voiceSwitchLangBtn').addEventListener('click', function () {
      navigateTo('settings', { sub: 'voice' });
    });
    if ($('voiceQuickLang')) $('voiceQuickLang').addEventListener('change', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      S.settings.hearing.preferredLang = this.value || 'auto';
      if ($('hearingLangSel')) $('hearingLangSel').value = S.settings.hearing.preferredLang;
      save();
      if (H) H.syncSettingsToNative(S.settings, S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0);
      syncVoiceSessionSettings();
      hideVoiceErrorBanner();
      toast('Language set: ' + this.value);
    });
    if ($('voiceEndSession')) $('voiceEndSession').addEventListener('click', function () {
      stopVoiceSession();
      toast('Voice session ended');
    });
    if ($('voiceHandsFreeToggle')) $('voiceHandsFreeToggle').addEventListener('click', function () {
      S.settings.voiceLoop = !S.settings.voiceLoop;
      if ($('swVoiceLoop')) $('swVoiceLoop').setAttribute('aria-checked', S.settings.voiceLoop ? 'true' : 'false');
      this.classList.toggle('active', !!S.settings.voiceLoop);
      save();
      toast(S.settings.voiceLoop ? 'Hands-free follow-up on' : 'Hands-free follow-up off');
      haptic(8);
    });
    if ($('voiceSettings2')) $('voiceSettings2').addEventListener('click', function () {
      navigateTo('settings', { sub: 'voice' });
    });

    // Memory Destination Tabs & Search
    if ($('memorySearch')) $('memorySearch').addEventListener('input', function () {
      S.memorySearch = this.value;
      renderMemory();
    });
    document.querySelectorAll('#memTabs .mem-tab').forEach(function (t) {
      t.addEventListener('click', function () {
        var name = t.dataset.mtab || 'facts';
        S.memTab = name;
        document.querySelectorAll('#memTabs .mem-tab').forEach(function (x) { x.classList.toggle('active', x === t); });
        document.querySelectorAll('[data-mpane]').forEach(function (p) { p.classList.toggle('active', p.dataset.mpane === name); });
      });
    });

    // Settings Back & Search & Subpages
    if ($('btnSettingsBack')) $('btnSettingsBack').addEventListener('click', function () { selectTab('menu'); haptic(8); });
    if ($('tabs')) $('tabs').addEventListener('click', function (e) {
      var b = e.target.closest('.tab-btn');
      if (b) selectTab(b.dataset.tab);
    });
    var searchEl = $('settingsSearch');
    if (searchEl) searchEl.addEventListener('input', function () {
      var q = this.value.trim().toLowerCase();
      document.querySelectorAll('#tabs .settings-row').forEach(function (row) {
        row.style.display = !q || row.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none';
      });
      document.querySelectorAll('#tabs .settings-cat-label').forEach(function (lbl) {
        lbl.style.display = q ? 'none' : '';
      });
    });
    if ($('swAutoBrain')) $('swAutoBrain').addEventListener('click', function () {
      var on = this.getAttribute('aria-checked') !== 'true';
      this.setAttribute('aria-checked', on ? 'true' : 'false');
      S.settings.provider = on ? 'auto' : 'gemini';
      if ($('routing')) $('routing').value = S.settings.provider;
      save(); updateBrainChip(null); renderProviders();
      haptic(8);
    });
    document.querySelectorAll('#themeCards .theme-card').forEach(function (card) {
      card.addEventListener('click', function () { setTheme(card.dataset.theme || 'dark'); haptic(8); });
    });
    if ($('fontSizeSlider')) $('fontSizeSlider').addEventListener('input', function () { setFontScale(parseFloat(this.value)); });
    if ($('swAnimations')) $('swAnimations').addEventListener('click', function () { setAnimations(this.getAttribute('aria-checked') !== 'true'); haptic(8); });
    if ($('swBlur')) $('swBlur').addEventListener('click', function () { setBlur(this.getAttribute('aria-checked') !== 'true'); haptic(8); });
    if ($('btnCheckUpdates')) $('btnCheckUpdates').addEventListener('click', function () { toast('EVOXA 10.1 is up to date'); haptic(10); });
    if ($('btnSetMemory')) $('btnSetMemory').addEventListener('click', function () { renderMemory(); });
    if ($('btnSetAssistant')) $('btnSetAssistant').addEventListener('click', function () { renderAssistantPanel(); });
    if ($('btnSetComputerUse')) $('btnSetComputerUse').addEventListener('click', function () { renderComputerUsePanel(); });
    if ($('btnCuOpenA11y')) $('btnCuOpenA11y').addEventListener('click', function () {
      if (B.openCapabilitySettings) B.openCapabilitySettings('accessibility');
      else if (B.whatsappOpenA11y) B.whatsappOpenA11y();
    });
    if ($('btnCuStartProj')) $('btnCuStartProj').addEventListener('click', function () {
      capExec('cu_start_projection', {});
      setTimeout(renderComputerUsePanel, 500);
    });
    if ($('btnCuStopProj')) $('btnCuStopProj').addEventListener('click', function () {
      capExec('cu_stop_projection', {});
      renderComputerUsePanel();
      toast('Screen share stopped');
    });
    if ($('btnCuInspectNow')) $('btnCuInspectNow').addEventListener('click', function () {
      var res = capExec('cu_inspect', { includeScreenshot: false });
      var ins = res && (res.data && res.data.inspection || res.inspection);
      renderComputerUsePanel(ins);
      toast(res && res.ok ? 'Screen inspected' : (res && (res.message || res.error) || 'Enable Accessibility first'), !(res && res.ok));
    });
    if ($('btnCuEmergencyStop')) $('btnCuEmergencyStop').addEventListener('click', function () {
      if (window.EvoxaComputerUse) EvoxaComputerUse.emergencyStop(B, 'Settings Emergency Stop');
      S.stopRequested = true;
      renderComputerUsePanel();
      toast('Emergency Stop triggered');
    });
    [
      ['swCuEnabled', 'cuEnabled', true],
      ['swSkydiveLive', 'skydiveLive', true],
      ['swCuConfirm', 'cuRequireConfirmations', true],
      ['swCuAskSend', 'cuAskBeforeSend', true],
      ['swCuAnnotations', 'cuAnnotations', true],
      ['swCuHud', 'cuHudOverlay', true],
      ['swCuVision', 'cuVisionGrounding', true]
    ].forEach(function (pair) {
      var el = $(pair[0]);
      if (!el) return;
      el.addEventListener('click', function () {
        var cur = S.settings[pair[1]];
        var next = !(cur === undefined ? pair[2] : !!cur);
        S.settings[pair[1]] = next;
        if (pair[1] === 'cuRequireConfirmations') S.settings.confirmExternalActions = next;
        save();
        renderComputerUsePanel();
        haptic(8);
      });
    });
    if ($('cuCaptureSpeedSel')) $('cuCaptureSpeedSel').addEventListener('change', function () {
      S.settings.cuCaptureSpeed = this.value || 'balanced';
      save(); renderComputerUsePanel();
    });
    if ($('cuVerifyWaitSel')) $('cuVerifyWaitSel').addEventListener('change', function () {
      S.settings.cuVerifyWaitMs = parseInt(this.value, 10) || 450;
      save(); renderComputerUsePanel();
    });
    if ($('btnDaSetDefault')) $('btnDaSetDefault').addEventListener('click', function () {
      if (B.assistant) B.assistant.requestRole();
      haptic(8);
    });
    if ($('btnDaSystemSettings')) $('btnDaSystemSettings').addEventListener('click', function () {
      if (B.assistant) B.assistant.openSettings();
    });
    if ($('btnDaPreview')) $('btnDaPreview').addEventListener('click', function () {
      if (!B.assistant || !B.assistant.invokeOverlay('settings_preview', '', false)) {
        toast('Overlay preview requires Android runtime (open assistant.html in WebView/browser).');
      }
      haptic(8);
    });
    if ($('swDaWake')) $('swDaWake').addEventListener('click', function () {
      var on = this.getAttribute('aria-checked') !== 'true';
      S.settings.wake = on;
      if ($('swWake')) $('swWake').setAttribute('aria-checked', on ? 'true' : 'false');
      save();
      var st = B.assistant ? B.assistant.configure({ wakeEnabled: on }) : null;
      renderAssistantPanel(st);
      toast(on ? 'Background Wake Word armed' : 'Background Wake Word off');
      haptic(8);
    });
    if ($('swDaAutoSpeak')) $('swDaAutoSpeak').addEventListener('click', function () {
      var on = this.getAttribute('aria-checked') !== 'true';
      var st = B.assistant ? B.assistant.configure({ autoSpeak: on }) : null;
      renderAssistantPanel(st);
      haptic(8);
    });
    if ($('swDaScreen')) $('swDaScreen').addEventListener('click', function () {
      var on = this.getAttribute('aria-checked') !== 'true';
      var st = B.assistant ? B.assistant.configure({ allowScreen: on }) : null;
      renderAssistantPanel(st);
      haptic(8);
    });
    if ($('swDaCamera')) $('swDaCamera').addEventListener('click', function () {
      var on = this.getAttribute('aria-checked') !== 'true';
      var st = B.assistant ? B.assistant.configure({ allowCamera: on }) : null;
      renderAssistantPanel(st);
      haptic(8);
    });
    if ($('daWakePhrase')) $('daWakePhrase').addEventListener('change', function () {
      var p = this.value.trim() || 'Hey EVOXA';
      var st = B.assistant ? B.assistant.configure({ wakePhrase: p }) : null;
      renderAssistantPanel(st);
      toast('Wake phrase saved');
    });
    B.on('assistantStatus', function (st) {
      if (S.settingsTab === 'assistant') renderAssistantPanel(st);
    });
    if ($('btnSaveRemoteBrowser')) $('btnSaveRemoteBrowser').addEventListener('click', function () {
      var u = ($('intRemoteBrowserUrl') && $('intRemoteBrowserUrl').value || '').trim().replace(/\/+$/, '');
      var tok = ($('intRemoteBrowserToken') && $('intRemoteBrowserToken').value || '').trim();
      if (u && !/^https?:\/\//i.test(u)) {
        toast('Remote browser URL must start with http:// or https://', true);
        return;
      }
      S.settings.remoteBrowserUrl = u;
      S.settings.remoteBrowserToken = tok;
      S.settings.remoteBrowserEnabled = !!u;
      S._remoteBrowserLastHealth = u ? 'Saved (tap Test Health to verify)' : '';
      save();
      renderRemoteBrowserConfig();
      toast(u ? 'Remote Playwright engine configured' : 'Remote engine cleared — using on-device fallback');
    });
    if ($('btnTestRemoteBrowser')) $('btnTestRemoteBrowser').addEventListener('click', async function () {
      var T = window.EvoxaTools;
      var u = ($('intRemoteBrowserUrl') && $('intRemoteBrowserUrl').value || '').trim().replace(/\/+$/, '');
      var tok = ($('intRemoteBrowserToken') && $('intRemoteBrowserToken').value || '').trim();
      var stEl = $('remoteBrowserStatus');
      if (!T || typeof T.testRemoteBrowser !== 'function') return;
      if (stEl) stEl.textContent = 'Testing /health…';
      var res = await T.testRemoteBrowser(u, tok);
      if (res && res.ok) {
        S.settings.remoteBrowserUrl = u;
        S.settings.remoteBrowserToken = tok;
        S.settings.remoteBrowserEnabled = true;
        S._remoteBrowserLastHealth = 'Connected (' + (res.service || 'playwright') + (res.browserReady ? ' · ready' : ' · launching') + ')';
        save();
        renderRemoteBrowserConfig();
        toast('Remote Playwright Browser online');
      } else {
        S._remoteBrowserLastHealth = 'Error: ' + ((res && res.error) || 'Unreachable');
        renderRemoteBrowserConfig();
        toast((res && res.error) || 'Remote health check failed', true);
      }
    });

    var btnStageEl = $('btnStage');
    if (btnStageEl) btnStageEl.addEventListener('click', function () {
      var next = S.layoutMode === 'split' ? 'full' : S.layoutMode === 'full' ? 'float' : 'split';
      setLayout(next, true);
      haptic(8);
    });
    var layoutSelEl = $('layoutSel');
    if (layoutSelEl) layoutSelEl.addEventListener('change', function () {
      setLayout(this.value, true);
      haptic(8);
    });
    if ($('selCancel')) $('selCancel').addEventListener('click', function () { setSelectMode(false); });
    if ($('selCopy')) $('selCopy').addEventListener('click', function () {
      var picked = selectedMessages();
      if (!picked.length) return;
      B.copy(picked.map(function (m) {
        return (m.role === 'user' ? 'YOU: ' : 'EVOXA: ') + (m.content || '');
      }).join('\n\n'));
      toast('Copied ' + picked.length + ' message' + (picked.length === 1 ? '' : 's'));
      setSelectMode(false);
      haptic(8);
    });
    if ($('selDelete')) $('selDelete').addEventListener('click', function () {
      var picked = selectedMessages();
      if (!picked.length) return;
      S.messages = S.messages.filter(function (m) { return !(m.id && S.selected[m.id]); });
      renderHistory();
      save();
      toast('Deleted ' + picked.length + ' message' + (picked.length === 1 ? '' : 's'));
      setSelectMode(false);
      haptic(8);
    });
    $('messages').addEventListener('click', function (e) {
      if (!S.selectMode) return;
      var a = e.target.closest && e.target.closest('a');
      if (a) e.preventDefault();
      if (e.target.closest && e.target.closest('.msg-actions')) return;
      var root = e.target.closest && e.target.closest('.msg');
      if (root && root.dataset.mid) toggleSelected(root.dataset.mid, root);
    });
    var cityIn = $('intWeatherCity');
    if (cityIn) cityIn.addEventListener('change', function () {
      S.settings.integrations = S.settings.integrations || {};
      S.settings.integrations.open_meteo = Object.assign({}, S.settings.integrations.open_meteo, { city: this.value.trim() });
      save();
      toast(this.value.trim() ? ('Default city: ' + this.value.trim()) : 'Default city cleared');
    });
    if ($('btnIntLocation')) $('btnIntLocation').addEventListener('click', function () {
      if (B.getLocation) {
        var r = B.getLocation();
        if (r && r.ok) { toast('Coarse location available'); return; }
        if (r && r.permissionRequired && B.requestLocationPermission) {
          B.requestLocationPermission();
          return;
        }
      }
      toast('Enter a default city above for weather anytime');
    });
    if ($('btnAddMcp')) $('btnAddMcp').addEventListener('click', function () {
      var nm = $('mcpName') ? $('mcpName').value.trim() : '';
      var url = $('mcpUrl') ? $('mcpUrl').value.trim() : '';
      var key = $('mcpKey') ? $('mcpKey').value.trim() : '';
      if (!/^https?:\/\//i.test(url)) { toast('Enter a valid https:// MCP endpoint URL', true); return; }
      S.settings.mcpServers = S.settings.mcpServers || [];
      S.settings.mcpServers.push({
        id: 'mcp_' + Date.now(),
        name: nm || 'Custom MCP',
        url: url,
        key: key,
        enabled: true
      });
      if ($('mcpName')) $('mcpName').value = '';
      if ($('mcpUrl')) $('mcpUrl').value = '';
      if ($('mcpKey')) $('mcpKey').value = '';
      save();
      renderIntegrations();
      toast('HTTP MCP server added');
    });
    var btnToggleCustomEl = $('btnToggleCustomSection');
    if (btnToggleCustomEl) btnToggleCustomEl.addEventListener('click', function () {
      S.customEpOpen = !S.customEpOpen;
      syncCustomSectionUI();
      haptic(6);
    });
    var btnAddCustomEl = $('btnAddCustom');
    if (btnAddCustomEl) btnAddCustomEl.addEventListener('click', function () {
      S.settings.customProviders = S.settings.customProviders || [];
      if (S.settings.customProviders.length >= 5) {
        toast('Up to 5 custom endpoints.', true);
        return;
      }
      var newIdx = S.settings.customProviders.length;
      S.settings.customProviders.push({
        label: 'Custom ' + (newIdx + 1),
        baseUrl: '', key: '', model: '', vision: false
      });
      S.customEpOpen = true;
      if (!S.openCustomEndpoints) S.openCustomEndpoints = {};
      S.openCustomEndpoints[newIdx] = true;
      save();
      renderCustomProviders();
      haptic(8);
      var list = $('customList');
      var first = list && list.querySelectorAll('.ep-name');
      if (first && first.length) first[first.length - 1].focus();
    });
    window.addEventListener('resize', function () {
      if (S.layoutMode === 'float') applyFloatRect(false);
    });

    $('btnVoice').addEventListener('click', voiceButtonTap);
    var longPress = null;
    var longFired = false;
    $('btnVoice').addEventListener('pointerdown', function () {
      longFired = false;
      longPress = setTimeout(function () {
        longFired = true;
        toggleWake();
      }, 560);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (ev) {
      $('btnVoice').addEventListener(ev, function () { clearTimeout(longPress); });
    });
    $('btnVoice').addEventListener('click', function (e) {
      if (longFired) { e.stopImmediatePropagation(); longFired = false; }
    }, true);

    if ($('btnAttach')) $('btnAttach').addEventListener('click', function (e) {
      e.stopPropagation();
      toggleAttachMenu();
    });
    if ($('attachBackdrop')) $('attachBackdrop').addEventListener('click', closeAttachMenu);
    if ($('attOptCamera')) $('attOptCamera').addEventListener('click', function () {
      closeAttachMenu();
      openCamera();
    });
    if ($('attOptPhotos')) $('attOptPhotos').addEventListener('click', function () {
      closeAttachMenu();
      var inp = $('pickPhotoInput');
      if (inp) { inp.value = ''; inp.click(); }
    });
    if ($('attOptFiles')) $('attOptFiles').addEventListener('click', function () {
      closeAttachMenu();
      var inp = $('pickFileInput');
      if (inp) { inp.value = ''; inp.click(); }
    });
    if ($('pickPhotoInput')) $('pickPhotoInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) handlePhotoFile(f);
    });
    if ($('pickFileInput')) $('pickFileInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (f) handleDocFile(f);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && S.attachMenuOpen) closeAttachMenu();
    });
    $('btnMode').addEventListener('click', function () {
      S.mode = (S.mode + 1) % MODES.length;
      $('modeLabel').textContent = MODES[S.mode].label;
      toast(MODES[S.mode].label + ' · ' + MODES[S.mode].hint);
      haptic(10);
    });

    $('btnSend').addEventListener('click', function () {
      if (isGeneratingState()) {
        haptic(14);
        if (window.EvoxaComputerUse) EvoxaComputerUse.emergencyStop(B, 'User tapped Stop button');
        stopVoiceSession();
      } else {
        send($('input').value);
      }
    });
    $('input').addEventListener('input', function (e) { autosize(e.target); });
    $('input').addEventListener('focus', function () {
      closeAttachMenu();
      if (S.atBottom) setTimeout(function () { scrollChat(true); }, 120);
    });
    $('input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) {
        e.preventDefault();
        if (!isGeneratingState()) send($('input').value);
      }
    });

    $('messages').addEventListener('scroll', function () {
      var el = $('messages');
      var dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      S.atBottom = dist < 90;
      if (dist < 90 && isVoicePanelOpen()) S.followBottom = true;
      else if (Date.now() > (S._pinGuardUntil || 0) && dist >= 90) S.followBottom = false;
    });

    // Whenever the messages viewport resizes (voice panel open/close, stage
    // shrink, keyboard, insets, rotation) keep the newest chat visible.
    try {
      var msgEl = $('messages');
      if (msgEl && typeof ResizeObserver === 'function' && !msgEl.dataset.chatResizeObs) {
        msgEl.dataset.chatResizeObs = '1';
        new ResizeObserver(function () {
          if ((S.atBottom || S.followBottom) && S.activeDest === 'chat') scrollChat(true);
        }).observe(msgEl);
      }
    } catch (e) { }
    // While following (voice panel open at the bottom), ANY chat mutation —
    // streaming paint, preview enhancement, persisted voice turn — re-pins
    // instantly. This catches late growth a one-shot pin misses entirely.
    try {
      var mutEl = $('messages');
      if (mutEl && typeof MutationObserver === 'function' && !mutEl.dataset.chatMutObs) {
        mutEl.dataset.chatMutObs = '1';
        var mutScheduled = false;
        new MutationObserver(function () {
          if (mutScheduled) return;
          mutScheduled = true;
          requestAnimationFrame(function () {
            mutScheduled = false;
            if (S.activeDest === 'chat' && (S.followBottom || S.atBottom)) scrollChat(true);
          });
        }).observe(mutEl, { childList: true, subtree: true, characterData: true });
      }
    } catch (e) { }
    window.addEventListener('load', function () {
      if ((S.atBottom || S.followBottom) && S.activeDest === 'chat') scrollChat(true, true);
    });
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(function () {
        if ((S.atBottom || S.followBottom) && S.activeDest === 'chat') scrollChat(true, true);
      });
    }
    window.addEventListener('resize', function () {
      if ((S.atBottom || S.followBottom) && S.activeDest === 'chat') scrollChat(true, true);
    });

    document.addEventListener('click', function (e) {
      var copy = e.target.closest('.code-copy');
      if (copy) {
        var block = copy.closest('.codeblock');
        var code = block && block.querySelector('code');
        if (code) { B.copy(code.textContent); toast('Code copied'); }
      }
    });

    $('suggest').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.action === 'camera') { openCamera(); return; }
      if (b.dataset.prompt) send(b.dataset.prompt);
    });
    $('setupNudge').addEventListener('click', function () { navigateTo('settings', { sub: 'brain' }); });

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
      navigateTo('chat');
      setTimeout(function () {
        S.followUps = 0;
        S.voiceTurn = true;
        beginListening(false);
        toast('Say something — I will show your words');
      }, 220);
    });

    $('routing').addEventListener('change', function (e) {
      S.settings.provider = e.target.value;
      if ($('swAutoBrain')) $('swAutoBrain').setAttribute('aria-checked', S.settings.provider === 'auto' ? 'true' : 'false');
      save(); updateBrainChip(null); renderProviders();
    });
    if ($('routingPolicy')) $('routingPolicy').addEventListener('change', function (e) {
      S.settings.routingPolicy = e.target.value || 'automatic';
      save(); updateBrainChip(null); renderProviders();
      toast('Routing policy: ' + S.settings.routingPolicy.replace(/_/g, ' '));
    });
    if ($('btnLocalUnload')) $('btnLocalUnload').addEventListener('click', function () {
      var u = B.llm ? B.llm.unload() : null;
      if (u && u.catalog) S.localCatalog = u.catalog;
      renderLocalModels();
      updateBrainChip(null);
      toast('Local model unloaded from RAM');
      haptic(8);
    });
    if ($('selPreferredLocal')) $('selPreferredLocal').addEventListener('change', function (e) {
      S.settings.preferredLocalModel = e.target.value || '';
      if (S.settings.preferredLocalModel && B.llm) B.llm.select(S.settings.preferredLocalModel);
      save();
      renderLocalModels();
      updateBrainChip(null);
      toast(S.settings.preferredLocalModel ? 'Preferred local model updated' : 'Preferred local model set to Auto');
    });
    if ($('swAutoLocalFallback')) $('swAutoLocalFallback').addEventListener('click', function () {
      S.settings.autoLocalFallback = !(S.settings.autoLocalFallback !== false);
      this.setAttribute('aria-checked', S.settings.autoLocalFallback ? 'true' : 'false');
      save();
      toast(S.settings.autoLocalFallback ? 'Auto-fallback to local models on cloud limit: ON' : 'Auto-fallback to local models: OFF');
      haptic(8);
    });
    if ($('localContextSel')) $('localContextSel').addEventListener('change', function (e) {
      var val = parseInt(e.target.value, 10) || 0;
      S.settings.localContextLength = val;
      if (B.llm && B.llm.setPerf) B.llm.setPerf(val, S.settings.localThreads || 0);
      save();
      toast(val ? ('Local context limit set to ' + val + ' tokens') : 'Local context set to Dynamic Auto');
    });
    if ($('localThreadsSel')) $('localThreadsSel').addEventListener('change', function (e) {
      var th = parseInt(e.target.value, 10) || 0;
      S.settings.localThreads = th;
      if (B.llm && B.llm.setPerf) B.llm.setPerf(S.settings.localContextLength || 0, th);
      save();
      toast(th ? ('Local inference set to ' + th + ' CPU threads') : 'Local inference threads set to Auto');
    });
    if ($('swAutoPlan')) $('swAutoPlan').addEventListener('click', function () {
      S.settings.autonomousPlanning = !(S.settings.autonomousPlanning !== false);
      this.setAttribute('aria-checked', S.settings.autonomousPlanning ? 'true' : 'false');
      save();
      toast(S.settings.autonomousPlanning ? 'Autonomous task planning on' : 'Autonomous task planning off');
      haptic(8);
    });
    if ($('swConfirmActions')) $('swConfirmActions').addEventListener('click', function () {
      S.settings.confirmExternalActions = !(S.settings.confirmExternalActions !== false);
      this.setAttribute('aria-checked', S.settings.confirmExternalActions ? 'true' : 'false');
      save();
      toast(S.settings.confirmExternalActions ? 'Action confirmation guards on' : 'Action confirmation guards off');
      haptic(8);
    });
    if ($('btnJeToggle')) $('btnJeToggle').addEventListener('click', function () {
      var bodyEl = $('jeBody');
      if (!bodyEl) return;
      bodyEl.hidden = !bodyEl.hidden;
      this.setAttribute('aria-expanded', bodyEl.hidden ? 'false' : 'true');
      this.textContent = bodyEl.hidden ? 'View Plan' : 'Hide Plan';
    });
    if ($('btnJePause')) $('btnJePause').addEventListener('click', function () {
      if (!S.activePlan || !window.EvoxaJarvis) return;
      if (S.activePlan.paused) EvoxaJarvis.resumePlan(S.activePlan.id);
      else EvoxaJarvis.pausePlan(S.activePlan.id);
      renderJarvisExecCard(S.activePlan);
    });
    if ($('btnJeCancel')) $('btnJeCancel').addEventListener('click', function () {
      if (!S.activePlan || !window.EvoxaJarvis) return;
      EvoxaJarvis.cancelPlan(S.activePlan.id);
      S.stopRequested = true;
      renderJarvisExecCard(S.activePlan);
      stopVoiceSession(false, false);
    });
    if ($('btnJeResults')) $('btnJeResults').addEventListener('click', function () {
      if (!S.activePlan || !S.activePlan.steps) return;
      var txt = S.activePlan.steps.map(function (s, idx) {
        return (idx + 1) + '. ' + s.title + ' [' + s.status + ']\n' + (s.output ? String(s.output.directAnswer || JSON.stringify(s.output)).slice(0, 260) : (s.error || 'No output'));
      }).join('\n\n');
      var rawEl = $('jeRawResults');
      if (rawEl) {
        rawEl.hidden = !rawEl.hidden;
        if (!rawEl.hidden) rawEl.textContent = txt;
      }
      B.copy(txt);
      toast('Tool results ready');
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
    function saveAndSyncHearing() {
      save();
      if (H) H.syncSettingsToNative(S.settings, S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0);
      syncVoiceSessionSettings();
      renderHearingDiagnostics();
    }
    if ($('voiceModeSel')) $('voiceModeSel').addEventListener('change', function () {
      switchVoiceMode(this.value || 'auto', false);
      if (H) H.syncSettingsToNative(S.settings, S.settings.routingPolicy === 'local_only' || String(S.settings.provider || '').indexOf('local') === 0);
      syncVoiceSessionSettings();
    });
    if ($('swAutoUseLive')) $('swAutoUseLive').addEventListener('click', function () {
      S.settings.autoUseLive = !(S.settings.autoUseLive !== false);
      this.setAttribute('aria-checked', S.settings.autoUseLive ? 'true' : 'false');
      saveAndSyncHearing();
    });
    if ($('geminiLiveModelSel')) $('geminiLiveModelSel').addEventListener('change', function () {
      S.settings.geminiLiveModel = this.value || '';
      syncVoiceSessionSettings();
      renderLiveModelInfo(S.settings.geminiLiveModel, '');
      saveAndSyncHearing();
    });
    if ($('geminiLiveVoiceSel')) $('geminiLiveVoiceSel').addEventListener('change', function () {
      S.settings.geminiLiveVoice = this.value || 'Aoede';
      saveAndSyncHearing();
    });
    function bindNotifToggle(id, field) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('click', function () {
        if (!S.settings.notificationRead) S.settings.notificationRead = {};
        var on = this.getAttribute('aria-checked') !== 'true';
        S.settings.notificationRead[field] = on;
        this.setAttribute('aria-checked', on ? 'true' : 'false');
        save();
        toast('Notification permission updated');
      });
    }
    bindNotifToggle('swNotifReadEnabled', 'enabled');
    bindNotifToggle('swNotifWa', 'whatsapp');
    bindNotifToggle('swNotifEmail', 'email');
    bindNotifToggle('swNotifSystem', 'system');
    if ($('hearingEngineSel')) $('hearingEngineSel').addEventListener('change', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      S.settings.hearing.engineMode = this.value || 'auto';
      saveAndSyncHearing();
      toast('Recognition engine: ' + this.value.replace('_', '-'));
    });
    if ($('hearingLangSel')) $('hearingLangSel').addEventListener('change', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      S.settings.hearing.preferredLang = this.value || 'auto';
      saveAndSyncHearing();
      toast('Language set: ' + (this.options[this.selectedIndex] ? this.options[this.selectedIndex].text : this.value));
    });
    if ($('hearingScriptSel')) $('hearingScriptSel').addEventListener('change', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      S.settings.hearing.scriptPref = this.value || 'mixed';
      saveAndSyncHearing();
    });
    if ($('hearingPatienceSel')) $('hearingPatienceSel').addEventListener('change', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      S.settings.hearing.patienceMode = this.value || 'balanced';
      saveAndSyncHearing();
    });
    if ($('swHearingCloudFallback')) $('swHearingCloudFallback').addEventListener('click', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      var on = this.getAttribute('aria-checked') !== 'true';
      S.settings.hearing.allowCloudFallback = on;
      this.setAttribute('aria-checked', on ? 'true' : 'false');
      saveAndSyncHearing();
      toast(on ? 'Cloud STT fallback allowed when key present' : 'Cloud STT fallback disabled');
    });
    if ($('hearingVocabInput')) $('hearingVocabInput').addEventListener('change', function () {
      if (!S.settings.hearing) S.settings.hearing = {};
      S.settings.hearing.customVocabText = this.value.trim();
      saveAndSyncHearing();
      toast('Custom hearing vocabulary updated');
    });
    if ($('btnHearingRefresh')) $('btnHearingRefresh').addEventListener('click', function () {
      renderHearingDiagnostics();
      toast('Hearing diagnostics refreshed');
    });
    if ($('btnHearingSample')) $('btnHearingSample').addEventListener('click', function () {
      if ($('hearingDiagBadge')) $('hearingDiagBadge').textContent = 'Recording 1.2s…';
      if (!B.hearing || !B.hearing.runDiagnosticTest()) {
        toast('Microphone sample test requires the Android runtime');
        renderHearingDiagnostics();
      }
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
      updateLayoutControls();
      this.setAttribute('aria-checked', S.settings.avatar3d ? 'true' : 'false');
      save();
      toast(S.settings.avatar3d ? '3D companion on — restart Evoxa to load her' : 'Classic core on — restart Evoxa to apply');
      haptic(8);
    });
    if ($('swMature')) $('swMature').addEventListener('click', function () {
      var want = this.getAttribute('aria-checked') !== 'true';
      if (want) {
        var dob = S.settings.dob || ($('dobInput') ? $('dobInput').value : '');
        if (!(ageFromDob(dob) >= 18)) {
          toast('Add your date of birth below and confirm you are 18+ to enable mature mode.', true);
          return;
        }
        S.settings.dob = dob;
      }
      S.settings.matureMode = want;
      this.setAttribute('aria-checked', want ? 'true' : 'false');
      save();
      haptic(10);
      toast(want ? 'Mature mode on — romantic companion tone enabled.' : 'Mature mode off.');
    });
    if ($('btnDob')) $('btnDob').addEventListener('click', function () {
      var v = $('dobInput') ? $('dobInput').value : '';
      if (!v) { toast('Pick your date of birth first.', true); return; }
      S.settings.dob = v;
      save();
      toast(ageFromDob(v) >= 18
        ? 'Date of birth saved. You can enable mature mode.'
        : 'Saved. Mature mode needs age 18+.');
      haptic(8);
    });
    if ($('btnRelReset')) $('btnRelReset').addEventListener('click', function () {
      S.settings.affinity = 12;
      S.settings.interactions = 0;
      S.settings.firstSeen = Date.now();
      S._moodOverride = '';
      renderRelationship();
      save();
      toast('Relationship reset — a fresh start.');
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
      if ($('voiceEngineLabel')) $('voiceEngineLabel').textContent = S.settings.voice || 'Premium Neural Voice';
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

  function setTheme(name) {
    name = (name === 'light' || name === 'auto') ? name : 'dark';
    S.settings.theme = name;
    var light = name === 'light' || (name === 'auto' && window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    document.body.classList.toggle('theme-light', !!light);
    document.querySelectorAll('#themeCards .theme-card').forEach(function (c) {
      c.classList.toggle('active', c.dataset.theme === name);
    });
    if (B.setSystemBarsLight) B.setSystemBarsLight(!!light);
    renderBrandUI();
    save();
  }

  function setFontScale(v) {
    var sc = Math.max(0.88, Math.min(1.16, Number(v) || 1));
    S.settings.fontScale = sc;
    document.documentElement.style.setProperty('--font-scale', String(sc));
    if ($('fontSizeSlider')) $('fontSizeSlider').value = sc;
    save();
  }

  function setAnimations(on) {
    S.settings.animations = !!on;
    document.body.classList.toggle('no-anim', !on);
    if ($('swAnimations')) $('swAnimations').setAttribute('aria-checked', on ? 'true' : 'false');
    save();
  }

  function setBlur(on) {
    S.settings.blur = !!on;
    document.body.classList.toggle('no-blur', !on);
    if ($('swBlur')) $('swBlur').setAttribute('aria-checked', on ? 'true' : 'false');
    save();
  }

  function setAccent(name) {
    S.settings.accent = name;
    var map = {
      cyan: ['#38bdf8', '56, 189, 248', '#bae6fd'],
      violet: ['#8b5cf6', '139, 92, 246', '#c4b5fd'],
      emerald: ['#34d399', '52, 211, 153', '#a7f3d0'],
      amber: ['#facc15', '250, 204, 21', '#fef08a'],
      orange: ['#fb923c', '251, 146, 60', '#fed7aa'],
      coral: ['#f87171', '248, 113, 113', '#fecaca'],
      rose: ['#f472b6', '244, 114, 182', '#fbcfe8']
    };
    var c = map[name] || map.violet;
    document.documentElement.style.setProperty('--accent', c[0]);
    document.documentElement.style.setProperty('--accent-rgb', c[1]);
    document.documentElement.style.setProperty('--accent-soft', c[2]);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#060711');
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
    var items = [
      { icon: 'bolt', title: 'Brief me', prompt: 'Give me a concise briefing for today: the date and time, my battery and storage, my connection, and one useful suggestion.' },
      { icon: 'img', title: 'Create image', prompt: 'Describe a vivid cosmic sci-fi image concept for me.' },
      { icon: 'web', title: 'Search web', prompt: 'Search the web for the latest AI news today.' },
      { icon: 'mail', title: 'Write email', prompt: 'Help me write a clear, polite professional email.' },
      { icon: 'doc', title: 'Summarize', prompt: 'Summarize the key points clearly and concisely.' },
      { icon: 'plan', title: 'Plan my day', prompt: 'Help me plan my day based on my open tasks and priorities.' },
      { icon: 'eye', title: 'What do you see?', action: 'camera' },
      { icon: 'mem', title: 'Remember me', prompt: 'Remember that I prefer concise answers and call me by my name.' }
    ];
    var icons = {
      bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M13 2L4.5 13.5H11L10 22l8.5-11.5H12z"/></svg>',
      img: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 16l-5-5-4 4-3-3-6 5"/></svg>',
      web: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M20 20l-4.4-4.4"/></svg>',
      mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
      doc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="5" y="4" width="14" height="16" rx="2"/><path d="M9 9h6M9 13h6M9 17h4"/></svg>',
      plan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>',
      eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
      mem: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/></svg>'
    };
    var box = $('suggest');
    box.innerHTML = '';
    items.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = (icons[it.icon] || '') + '<span>' + esc(it.title) + '</span>';
      if (it.prompt) b.dataset.prompt = it.prompt;
      if (it.action) b.dataset.action = it.action;
      box.appendChild(b);
    });
  }

  // ------------------------------------------------------------------- wire

  B.on('ready', function () { refreshDevice(); });
  B.on('speech', handleSpeech);
  B.on('stt', handleStt);
  B.on('hearingState', function (d) {
    if (!d) return;
    if (convCtrl) {
      if (!convCtrl.onHearingState(d)) return;
      syncConvUiState(convCtrl.getSnapshot());
    } else if (hearingCtrl && !hearingCtrl.onHearingState(d)) return;
    if (d.state === 'checking_language') { setState('idle'); setLive('Checking recognition language…'); }
    else if (d.state === 'recovering') { setLive('Recovering recognition…'); }
    else if (d.state === 'initializing_mic') { setState('idle'); setLive('Initializing microphone…'); }
    else if (d.state === 'barge_in_pending') { /* Hold until confirmed */ }
    else if (d.state === 'barge_in_rejected') { setState('speaking'); }
    else if (d.state === 'mic_ready' || d.state === 'listening') {
      S.listening = true;
      $('btnVoice').classList.add('listening');
      setState('listening');
      setLive('Listening…');
      armListenWatch();
    } else if (d.state === 'speech_detected') {
      S.listening = true;
      setState('listening', 'HEARING');
      setLive('User speaking…');
      armListenWatch();
    } else if (d.state === 'transcribing' || d.state === 'processing') {
      setState('thinking', 'PROCESSING SPEECH');
      setLive('Processing speech…');
    } else if (d.state === 'mic_unavailable') {
      S.listening = false;
      $('btnVoice').classList.remove('listening');
      setState('error');
      setLive('Recognition unavailable');
    }
  });
  B.on('hearingQuality', function (d) {
    if (d && d.message) {
      toast(d.message, true);
      if (S.listening) setLive(d.message);
    }
  });
  B.on('hearingDiagDone', function (d) {
    renderHearingDiagnostics(d);
    toast('Microphone sample diagnostics complete');
  });
  B.on('tts', handleTts);
  B.on('wake', handleWake);
  function updateLiveSpectrum(levelNorm) {
    // Never render a fictional waveform: bars move only while mic capture or real audio
    // playback is genuinely active in the UI state.
    var active = !!(S.listening || S.speaking);
    var v = active ? Math.max(0, Math.min(1, Number(levelNorm || 0))) : 0;
    var wf = $('voiceWaveform');
    if (wf) {
      var bars = wf.querySelectorAll('i');
      var n = bars.length;
      for (var i = 0; i < n; i++) {
        var t = n > 1 ? i / (n - 1) : 0.5;
        var env = 0.22 + 0.78 * Math.pow(Math.sin(Math.PI * t), 0.72);
        var texture = 0.86 + 0.28 * Math.abs(Math.sin(i * 1.73) * Math.cos(i * 0.37));
        var jitter = 0.92 + 0.16 * Math.sin(i * 2.394 + Math.sin(i * 0.617) * 2.1);
        var scale = Math.max(0.12, Math.min(1.0, 0.14 + v * (0.38 + 0.62 * env) * texture * jitter));
        bars[i].style.transform = 'scaleY(' + scale.toFixed(3) + ')';
      }
    }
    var mini = $('voiceWave');
    if (mini) {
      var mb = mini.querySelectorAll('i');
      for (var j = 0; j < mb.length; j++) {
        var sc = Math.max(0.18, Math.min(1.0, 0.18 + v * (0.55 + ((j % 3) * 0.15))));
        mb[j].style.transform = 'scaleY(' + sc.toFixed(3) + ')';
      }
    }
  }

  B.on('level', function (d) {
    if (!d) return;
    if (viz && viz.setLevel) viz.setLevel(d.v);
    updateLiveSpectrum(d.v);
  });
  B.on('rms', function (d) {
    if (!d) return;
    if (d.micActive === false && !S.speaking) {
      updateLiveSpectrum(0);
      return;
    }
    var lvl = typeof d.level === 'number' ? d.level : (Number(d.v || 0) / 10);
    if (viz && viz.setLevel) viz.setLevel(lvl);
    updateLiveSpectrum(lvl);
  });
  B.on('voiceModeChanged', function (st) {
    if (st && st.liveModels) applyNativeVoiceStatus(st);
    else {
      syncVoiceModeBadges(st);
      renderVoiceRuntimeMeta(st);
    }
  });
  B.on('voiceFallback', function (st) {
    if (st && st.state) applyNativeVoiceStatus(st);
  });
  function persistLiveVoiceMessage(role, text, meta) {
    var txt = String(text || '').trim();
    if (!txt) return;
    meta = meta || {};
    upsertConversationMessage({
      id: meta.id || ('lv_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)),
      role: role === 'user' ? 'user' : 'assistant',
      content: txt,
      ts: Date.now(),
      provider: meta.provider || '',
      model: meta.model || '',
      state: meta.state || 'Completed'
    });
    renderHistory();
    save();
  }
  function drainPillJournal() {
    if (!B.drainPillJournal) return;
    var entries = [];
    try { entries = B.drainPillJournal() || []; } catch (e) { return; }
    if (!entries.length) return;
    var needsSend = null;
    entries.forEach(function (en, idx) {
      if (!en || !en.content) return;
      var byId = en.id && S.messages.some(function (m) { return m.id === en.id; });
      var byContent = !byId && S.messages.some(function (m) {
        return m.role === en.role && String(m.content || '').trim() === String(en.content).trim()
          && Math.abs((m.ts || 0) - (en.ts || 0)) < 120000;
      });
      var existed = byId || byContent;
      if (!existed) {
        upsertConversationMessage({
          id: en.id || undefined, role: en.role === 'user' ? 'user' : 'assistant',
          content: en.content, ts: en.ts || Date.now(),
          provider: en.provider || '', model: en.model || '', state: en.state || 'Completed'
        });
      }
      if (en.needsReply && en.role === 'user' && idx === entries.length - 1 && !existed) {
        needsSend = en;
      }
    });
    renderHistory();
    save();
    if (needsSend) send(needsSend.content, { voice: true, alreadyAdded: true });
  }
  B.on('voiceSessionState', function (st) {
    applyNativeVoiceStatus(st);
  });
  B.on('voiceLifecycle', function (d) {
    if (!d || !d.interrupted) return;
    var labels = {
      phone_call: { title: 'Voice paused for phone call', msg: 'Audio capture and playback stopped so the call can continue safely.' },
      screen_locked: { title: 'Voice paused · screen locked', msg: 'Voice was stopped when the screen turned off.' },
      audio_route_changed: { title: 'Voice paused · audio route changed', msg: 'Headphones or audio output disconnected, so playback and capture stopped.' },
      headset_disconnected: { title: 'Voice paused · headset unplugged', msg: 'Headset disconnected, so playback and capture stopped.' }
    };
    var lab = labels[d.reason] || { title: 'Voice paused', msg: d.detail || 'Audio was interrupted.' };
    showVoiceErrorBanner({
      title: lab.title,
      message: lab.msg,
      suggestion: 'Tap the mic to start again.',
      category: 'interruption',
      retryable: true,
      fallbackOptions: ['eco', 'offline']
    });
    S.liveSessionActive = false;
    S.liveMuted = false;
    if ($('btnVoice')) $('btnVoice').classList.remove('listening', 'thinking', 'speaking');
    if ($('voiceBigMic')) $('voiceBigMic').classList.remove('listening', 'thinking', 'speaking');
  });
  B.on('liveTranscript', function (d) {
    if (!d || !d.text) return;
    if (!d.final) {
      setLive('“' + d.text + '”');
      if ($('voiceTurnFeed')) $('voiceTurnFeed').hidden = false;
      if ($('voiceTurnUserCard')) $('voiceTurnUserCard').hidden = false;
      if ($('voiceLastUserText')) $('voiceLastUserText').textContent = d.text;
    } else {
      S.liveLastUserText = d.text;
      if ($('voiceTurnFeed')) $('voiceTurnFeed').hidden = false;
      if ($('voiceTurnUserCard')) $('voiceTurnUserCard').hidden = false;
      if ($('voiceLastUserText')) $('voiceLastUserText').textContent = d.text;
      if (S.liveSessionActive) {
        persistLiveVoiceMessage('user', d.text, {
          id: (d.sessionId && d.turnId) ? ('lv_' + d.sessionId + '_' + d.turnId + '_user') : undefined
        });
        setLive('');
      } else {
        setLive('');
        send(d.text, { voice: true });
      }
    }
  });
  B.on('liveAssistantChunk', function (d) {
    if (!d) return;
    // Accumulate by delta within the current turn (turnId change = new turn).
    // Trusting cumulative fullText alone mixes turns when native resets differ.
    if (d.turnId && S.liveAssistantTurnId !== d.turnId) {
      S.liveAssistantTurnId = d.turnId;
      S.liveAssistantBuffer = '';
    }
    if (d.delta) {
      S.liveAssistantBuffer += d.delta;
    } else if (d.fullText && d.fullText.indexOf(S.liveAssistantBuffer) === 0) {
      S.liveAssistantBuffer = d.fullText;
    }
    if ($('voiceTurnFeed')) $('voiceTurnFeed').hidden = false;
    if ($('voiceTurnBotCard')) $('voiceTurnBotCard').hidden = false;
    if ($('voiceLastBotText')) $('voiceLastBotText').textContent = S.liveAssistantBuffer;
  });
  B.on('liveAssistantFinal', function (d) {
    // Authoritative per-turn completion from native (turnComplete/interrupted):
    // persist THIS turn's full reply immediately, exactly once.
    if (!d) return;
    var raw = String(d.text || '');
    var text = S.liveAssistantBuffer || raw;
    if (!S.liveAssistantBuffer && S.liveLastPersistedAssistantText &&
        raw.indexOf(S.liveLastPersistedAssistantText) === 0) {
      text = raw.slice(S.liveLastPersistedAssistantText.length);
    }
    if (raw) S.liveLastPersistedAssistantText = raw;
    S.liveAssistantBuffer = '';
    var clean = sanitizeMessageText(text);
    if (!clean) return;
    persistLiveVoiceMessage('assistant', clean, {
      id: (d.sessionId && d.turnId) ? ('lv_' + d.sessionId + '_' + d.turnId + '_assistant') : undefined,
      provider: 'Gemini Live',
      model: d.runtimeModelId || '',
      state: d.interrupted ? 'Interrupted' : 'Completed'
    });
  });
  B.on('liveToolCall', async function (d) {
    if (!d || !Array.isArray(d.calls)) return;
    for (var i = 0; i < d.calls.length; i++) {
      var c = d.calls[i];
      if (!c || !c.name) continue;
      if ($('voiceTurnFeed')) $('voiceTurnFeed').hidden = false;
      if ($('voiceTaskCard')) $('voiceTaskCard').hidden = false;
      if ($('voiceTaskTitle')) $('voiceTaskTitle').textContent = 'Running: ' + c.name;
      if ($('voiceTaskDetail')) $('voiceTaskDetail').textContent = JSON.stringify(c.args || {});
      var res;
      try {
        // Always enforce confirmation for consequential messaging/calls/deletes in Live mode too
        if (/^(whatsapp_send|sms|dial|forget)$/i.test(c.name)) {
          var ok = await new Promise(function (resolve) {
            var settled = false;
            var finish = function (val) {
              if (settled) return;
              settled = true;
              resolve(!!val);
            };
            openModal('Confirm voice action', c.name + ': ' + JSON.stringify(c.args || {}), 'Confirm & Run', function () {
              finish(true);
            });
            var cancelBtn = $('modalCancel');
            if (cancelBtn) cancelBtn.addEventListener('click', function () { finish(false); }, { once: true });
          });
          if (!ok) {
            res = { ok: false, cancelled: true, message: 'User declined confirmation.' };
            if ($('voiceTaskTitle')) $('voiceTaskTitle').textContent = 'Cancelled: ' + c.name;
            B.voice.sendLiveToolResult(d.sessionId, c.id, c.name, res);
            continue;
          }
        }
        res = await execTool(c.name, c.args || {}, { originalUserQuery: S.liveLastUserText || 'Live voice command' });
      } catch (err) {
        res = { ok: false, error: String((err && err.message) || err) };
      }
      if ($('voiceTaskTitle')) $('voiceTaskTitle').textContent = (res && res.ok === false) ? ('Failed: ' + c.name) : ('Verified: ' + c.name);
      if ($('voiceTaskDetail')) $('voiceTaskDetail').textContent = (res && (res.message || res.error)) ? String(res.message || res.error) : JSON.stringify(res || {});
      if (B.voice && B.voice.isSupported()) B.voice.sendLiveToolResult(d.sessionId, c.id, c.name, res || { ok: false });
    }
  });
  B.on('voiceError', function (d) {
    if (!d) return;
    S.liveSessionActive = false;
    S.listening = false;
    S.speaking = false;
    if ($('btnVoice')) $('btnVoice').classList.remove('listening', 'speaking');
    updateLiveSpectrum(0);
    var title = d.title || 'Voice session error';
    var message = d.message || 'Audio or network issue';
    var suggestion = d.suggestion || '';
    var fallbackOn = !!d.autoFallback;
    if (fallbackOn) {
      title += ' — Auto fallback';
      message += ' Auto switched to ' + (d.fallbackEngine || d.activeEngineLabel || 'Eco') + ' fallback.';
      suggestion = 'Selected mode remains ' + String(d.voiceMode || S.settings.voiceMode || 'auto').toUpperCase() + '. Retry or switch to Offline if needed.';
    }
    showVoiceErrorBanner({
      title: title,
      message: message,
      suggestion: suggestion,
      retryable: d.retryable === true && !fallbackOn,
      category: d.category || d.code || 'unknown',
      fallbackOptions: Array.isArray(d.fallbackOptions) ? d.fallbackOptions : ['eco', 'offline'],
      autoFallback: fallbackOn,
      source: isLiveErrorCategory(d.category || d.code) ? 'live' : 'legacy'
    });
    toast(message, true);
  });
  B.on('voiceNoSpeech', function () {
    if (isNativeLiveSessionActive()) return;
    S.listening = false;
    updateLiveSpectrum(0);
    setLive('Tap to talk');
    setState('idle');
  });
  B.on('toast', function (d) { if (d && d.text) toast(d.text); });
  B.on('contacts', function (d) {
    var r = WA && WA.onContacts(!!(d && d.granted));
    if (r && r.text) waBot(r.text);
    renderWaSettings();
  });
  B.on('location', function (d) {
    toast((d && d.granted) ? 'Coarse location permission granted for weather' : 'Location permission declined — manual city works anytime');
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

  function applyKeyboardInset(px) {
    var h = Math.max(0, Math.round(Number(px) || 0));
    document.documentElement.style.setProperty('--kb-inset', h + 'px');
    document.body.classList.toggle('kb-open', h > 0);
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
    if ((S.atBottom || S.followBottom) && S.activeDest === 'chat') scrollChat(true, true);
  }

  function applySystemInsets(d) {
    if (!d) return;
    var root = document.documentElement.style;
    if (typeof d.top === 'number' && d.top >= 0) {
      root.setProperty('--native-safe-top', Math.round(d.top) + 'px');
    }
    if (typeof d.bottom === 'number' && d.bottom >= 0) {
      root.setProperty('--native-safe-bottom', Math.round(d.bottom) + 'px');
    }
  }

  B.on('insets', applySystemInsets);

  B.on('ime', function (d) {
    applyKeyboardInset(d && d.visible ? d.height : 0);
  });

  B.on('model', function (d) {
    if (!d) return;
    if (Array.isArray(d.models)) S.localCatalog = d;
    if (d.type === 'downloaded' || d.type === 'ready') {
      toast((d.modelId || 'Local model') + ' ready offline!');
    } else if (d.type === 'error' && d.message) {
      toast(d.message, true);
    }
    if (typeof renderLocalModels === 'function') renderLocalModels();
    renderRouting();
    renderProviders();
    updateBrainChip(null);
    setState(hasAnyKey() ? 'idle' : 'offline');
  });

  if (!B.native && window.visualViewport) {
    window.visualViewport.addEventListener('resize', function () {
      var diff = (window.innerHeight || 0) - window.visualViewport.height;
      applyKeyboardInset(diff >= 72 ? diff : 0);
    });
  }

  window.EvoxaUI = {
    back: function () {
      if (S.attachMenuOpen) { closeAttachMenu(); return true; }
      if (!$('camera').hidden) { closeCamera(); return true; }
      if (!$('modal').hidden) { closeModal(); return true; }
      if (S.sidebarOpen) { closeSidebar(); return true; }
      if (!$('onboard').hidden) { return true; }
      if (isVoicePanelOpen()) { closeVoicePanel(); return true; }
      if (S.activeDest === 'settings' && S.settingsTab !== 'menu') { selectTab('menu'); return true; }
      if (S.activeDest !== 'chat') { navigateTo('chat'); return true; }
      return false;
    },
    openVoice: openVoicePanel,
    closeVoice: closeVoicePanel,
    setKeyboardInset: applyKeyboardInset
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

  window.EvoxaOpenTab = function (tab) {
    var t = String(tab || 'chat').trim();
    if (t === 'assistant' || t === 'brain' || t === 'voice' || t === 'memory' || t === 'appearance') {
      navigateTo('settings', { sub: t });
      if (t === 'assistant') renderAssistantPanel();
      if (t === 'memory') renderMemory();
    } else if (t === 'web' || t === 'activity' || t === 'settings' || t === 'chat') {
      navigateTo(t);
    } else if (t === 'models' || t === 'ai' || t === 'ai_models' || t === 'aimodels') {
      navigateTo('models');
    } else {
      navigateTo('chat');
    }
    return true;
  };

  function start() {
    loadStore();
    if (AI.registerCustom) {
      try { AI.registerCustom(S.settings); } catch (e) { }
    }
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
      // Actions removed (4.6.1): native/brain action tags are ignored.
      doAction: function (name) { },
      doActionQueue: function (names) { },
      setAuto: function (on) { },
      orbitBy: function (dx, dy, w, h) { if (viz && viz.orbitBy) viz.orbitBy(Number(dx) || 0, Number(dy) || 0, Number(w) || 320, Number(h) || 300); },
      zoomBy: function (f) { if (viz && viz.zoomBy) viz.zoomBy(Number(f) || 1); },
      resetCamera: function () { if (viz && viz.resetCamera) viz.resetCamera(); },
      setFullBody: function (on) { if (viz && viz.setFullBody) viz.setFullBody(on !== false); },
      setLayout: function (mode) { setLayout(String(mode || 'split')); },
      floatAction: function (name) { }
    };
    setAccent(S.settings.accent || 'violet');
    setTheme(S.settings.theme || 'dark');
    renderBrandUI();
    setFontScale(S.settings.fontScale || 1);
    setAnimations(S.settings.animations !== false);
    setBlur(S.settings.blur !== false);
    setLayout(S.settings.layout || 'split');
    navigateTo('chat');
    bind();
    initWebBrowser();
    bindTouchReactions();
    renderRouting();
    if (typeof renderLocalModels === 'function') renderLocalModels();
    renderProviders();
    renderCustomProviders();
    renderThreads();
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
    function flushStreamingOnExit() {
      if (S.busy && S.activeStreamId) {
        for (var i = S.messages.length - 1; i >= 0; i--) {
          if (S.messages[i] && S.messages[i].id === S.activeStreamId && S.messages[i].state === 'Streaming') {
            S.messages[i].state = 'Interrupted';
            break;
          }
        }
        saveNow();
      }
    }
    window.addEventListener('pagehide', flushStreamingOnExit);
    window.addEventListener('beforeunload', flushStreamingOnExit);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) flushStreamingOnExit();
      syncFloatingButton();
      if (!document.hidden) drainPillJournal();
      if (!document.hidden && S.atBottom && S.activeDest === 'chat') scrollChat(true, true);
      if (!document.hidden && S.continuous && !S.listening && !S.speaking) {
        beginListening(true);
      } else if (!document.hidden && S.settings.wake && !S.busy && !S.speaking && !S.listening) {
        B.wake(true); S.wakeOn = true; setState('wake', 'WAKE WORD'); setLive('Say “Evoxa…”');
      }
    });
    if (S.messages.length) renderHistory();
    drainPillJournal();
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
