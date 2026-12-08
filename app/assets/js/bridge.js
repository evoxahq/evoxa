/* Evoxa bridge: native Android <-> web, with a browser fallback so the same
   UI runs as a PWA for development/preview. */
(function () {
  'use strict';

  var Native = window.EvoxaNative || null;
  var listeners = {};
  var pendingHttp = {};
  var webRec = null;
  var webWake = false;
  var webTtsVoice = null;

  function fire(type, data) {
    var list = listeners[type] || [];
    for (var i = 0; i < list.length; i++) {
      try { list[i](data); } catch (e) { console.error('[evoxa]', type, e); }
    }
  }

  function parse(str) {
    if (typeof str !== 'string') return str || {};
    try { return JSON.parse(str); } catch (e) { return {}; }
  }

  function call(name) {
    var args = Array.prototype.slice.call(arguments, 1);
    if (!Native || typeof Native[name] !== 'function') return null;
    try { return Native[name].apply(Native, args); }
    catch (e) { console.warn('[evoxa] native.' + name, e); return null; }
  }

  function uid() {
    return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  var Bridge = {
    native: !!Native,
    platform: Native ? 'android' : 'web',
    on: function (type, fn) {
      (listeners[type] || (listeners[type] = [])).push(fn);
      return function () {
        listeners[type] = (listeners[type] || []).filter(function (f) { return f !== fn; });
      };
    },
    emit: fire,

    _handle: function (type, raw) {
      var data = parse(raw);
      fire(type, data);
    },

    deviceInfo: function () {
      if (Native) return Promise.resolve(parse(call('deviceInfo')));
      return webDeviceInfo();
    },

    speak: function (text) {
      if (Native) { call('speak', String(text || '')); return; }
      webSpeak(text);
    },

    stopSpeak: function () {
      if (Native) { call('stopSpeaking'); return; }
      try { speechSynthesis.cancel(); } catch (e) { }
      fire('tts', { state: 'stopped' });
    },

    configureTts: function (cfg) {
      if (Native) { call('configureTts', JSON.stringify(cfg || {})); return; }
      if (cfg && cfg.voice) {
        var vs = speechSynthesis.getVoices();
        for (var i = 0; i < vs.length; i++) {
          if (vs[i].name === cfg.voice) webTtsVoice = vs[i];
        }
      }
    },

    voices: function () {
      if (Native) {
        var raw = call('voices');
        try { return JSON.parse(raw || '[]'); } catch (e) { return []; }
      }
      return speechSynthesis.getVoices().map(function (v) {
        return { name: v.name, locale: v.lang, quality: 300, network: !v.localService };
      });
    },

    listen: function () {
      if (Native) { call('listen'); return; }
      webListen(false);
    },

    stopListen: function () {
      if (Native) { call('stopListening'); return; }
      webStop();
    },

    voiceStatus: function () {
      if (Native) return parse(call('voiceStatus') || '{}');
      return {
        native: false,
        recognition: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
        mic: true,
        tts: !!window.speechSynthesis,
        speaking: false,
        listening: false,
        wake: false
      };
    },

    requestMic: function () {
      if (Native) return call('requestMic');
      return 'granted';
    },

    wake: function (on) {
      if (Native) { call('wake', !!on); return; }
      if (on) webListen(true); else webStop();
    },

    pauseWake: function () {
      if (Native) { call('pauseWake'); return; }
      webStop();
    },

    setSystemStt: function (on) {
      if (Native) { call('setSystemStt', !!on); return; }
    },

    setContinuous: function (on) {
      if (Native) { call('setContinuous', !!on); return; }
    },

    setBargeIn: function (on) {
      if (Native) { call('setBargeIn', !!on); return; }
    },

    // Tells native whether a reply is being generated, so the barge monitor can
    // also catch the user speaking over the "thinking" phase.
    setBusy: function (on) {
      if (Native) { call('setBusy', !!on); return; }
    },

    voiceLog: function () {
      if (Native) return String(call('voiceLog') || '');
      return '';
    },

    openApp: function (q) {
      if (Native) return parse(call('openApp', String(q || '')));
      return { ok: false, error: 'App launch needs the Android build' };
    },

    // Deep in-app actions: incognito, Google search, alarms, UI steps.
    appAction: function (payload) {
      if (Native) return parse(call('appAction', JSON.stringify(payload || {})));
      return { ok: false, error: 'Deep app actions need the Android build' };
    },

    commandBar: function (on) {
      if (Native) { call('commandBar', !!on); return; }
    },

    commandBarStatus: function () {
      if (Native) return parse(call('commandBarStatus') || '{}');
      return { ok: true, on: false };
    },

    playYouTube: function (q, videoUrl) {
      if (Native) {
        // Native @JavascriptInterface methods do not support overloads. Use the
        // dedicated 1-arg JSON method when we have a resolved watch URL.
        if (videoUrl) return parse(call('playYouTubeAt', JSON.stringify({ query: String(q || ''), url: String(videoUrl || '') })));
        return parse(call('playYouTube', String(q || '')));
      }
      var url = videoUrl || ('https://www.youtube.com/results?search_query=' + encodeURIComponent(q || ''));
      try { window.open(url, '_blank', 'noopener'); return { ok: true, mode: 'web' }; }
      catch (e) { return { ok: false, error: String(e) }; }
    },

    playSpotify: function (q) {
      if (Native) return parse(call('playSpotify', String(q || '')));
      try { window.open('https://open.spotify.com/search/' + encodeURIComponent(q || ''), '_blank', 'noopener'); return { ok: true, mode: 'web' }; }
      catch (e) { return { ok: false, error: String(e) }; }
    },

    openMaps: function (q) {
      if (Native) return parse(call('openMaps', String(q || '')));
      try { window.open('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q || ''), '_blank', 'noopener'); return { ok: true, mode: 'web' }; }
      catch (e) { return { ok: false, error: String(e) }; }
    },

    openUrl: function (url) {
      if (Native) return parse(call('openUrl', String(url || '')));
      try { window.open(url, '_blank', 'noopener'); return { ok: true }; }
      catch (e) { return { ok: false }; }
    },

    dial: function (n) {
      if (Native) return parse(call('dial', String(n || '')));
      window.location.href = 'tel:' + n; return { ok: true };
    },

    sms: function (n, body) {
      if (Native) return parse(call('sms', String(n || ''), String(body || '')));
      window.location.href = 'sms:' + n + '?body=' + encodeURIComponent(body || '');
      return { ok: true };
    },

    // ------------------------------------------------------------ WhatsApp
    whatsappContacts: function (query) {
      if (Native) return parse(call('whatsappContacts', String(query || '')));
      return { ok: false, error: 'native' };
    },

    requestContacts: function () {
      if (Native) { call('requestContacts'); return; }
    },

    whatsappSend: function (payload) {
      if (Native) return parse(call('whatsappSend', JSON.stringify(payload || {})));
      return { ok: false, error: 'native' };
    },

    whatsappSchedule: function (payload) {
      if (Native) return parse(call('whatsappSchedule', JSON.stringify(payload || {})));
      return { ok: false, error: 'native' };
    },

    whatsappSchedules: function () {
      if (Native) return parse(call('whatsappSchedules') || '{}');
      return { ok: true, schedules: [] };
    },

    whatsappCancel: function (id) {
      if (Native) return parse(call('whatsappCancel', String(id || '')));
      return { ok: false };
    },

    whatsappCancelAll: function () {
      if (Native) return parse(call('whatsappCancelAll'));
      return { ok: true, cancelled: 0 };
    },

    whatsappStatus: function () {
      if (Native) return parse(call('whatsappStatus') || '{}');
      return { ok: false };
    },

    whatsappDiagnostics: function () {
      if (Native) return parse(call('whatsappDiagnostics') || '{}');
      return { ok: false };
    },

    whatsappClearDiagnostics: function () {
      if (Native) call('whatsappClearDiagnostics');
    },

    whatsappOpenOverlaySettings: function () {
      if (Native) call('whatsappOpenOverlaySettings');
    },

    whatsappSetCountry: function (code) {
      if (Native) { call('whatsappSetCountry', String(code || '')); return; }
    },

    whatsappOpenAlarmSettings: function () {
      if (Native) call('whatsappOpenAlarmSettings');
    },

    whatsappOpenNotificationSettings: function () {
      if (Native) call('whatsappOpenNotificationSettings');
    },

    whatsappOpenFullScreenSettings: function () {
      if (Native) call('whatsappOpenFullScreenSettings');
    },

    whatsappOpenBatterySettings: function () {
      if (Native) call('whatsappOpenBatterySettings');
    },

    whatsappOpenA11y: function () {
      if (Native) call('whatsappOpenA11y');
      else fire('toast', { text: 'Accessibility auto-send needs the Android build' });
    },

    alarm: function (h, m, label) {
      if (Native) return parse(call('setAlarm', h | 0, m | 0, String(label || 'Evoxa')));
      return { ok: false, error: 'Alarms need the Android build' };
    },

    timer: function (sec, label) {
      if (Native) return parse(call('setTimer', sec | 0, String(label || 'Evoxa timer')));
      return { ok: false, error: 'Timers need the Android build' };
    },

    remind: function (sec, text) {
      if (Native) return parse(call('remind', sec | 0, String(text || 'Reminder')));
      return { ok: false, error: 'Reminders need the Android build' };
    },

    torch: function (on) {
      if (Native) return parse(call('torch', !!on));
      return { ok: false, error: 'Flashlight needs the Android build' };
    },

    volume: function (pct) {
      if (Native) return parse(call('volume', pct | 0));
      return { ok: false, error: 'Volume control needs the Android build' };
    },

    media: function (action) {
      if (Native) return parse(call('media', String(action || 'play')));
      return { ok: false };
    },

    vibrate: function (ms) {
      if (Native) { call('vibrate', ms | 0); return; }
      try { if (navigator.vibrate) navigator.vibrate(ms | 0); } catch (e) { }
    },

    notify: function (title, body) {
      if (Native) return parse(call('notifyUser', String(title || 'Evoxa'), String(body || '')));
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification(title || 'Evoxa', { body: body || '' });
        }
        return { ok: true };
      } catch (e) { return { ok: false }; }
    },

    copy: function (text) {
      if (Native) return parse(call('copyText', String(text || '')));
      try { navigator.clipboard.writeText(text || ''); return { ok: true }; }
      catch (e) { return { ok: false }; }
    },

    paste: function () {
      if (Native) return parse(call('readClipboard'));
      return { ok: false, text: '' };
    },

    share: function (text) {
      if (Native) return parse(call('shareText', String(text || '')));
      try { navigator.share && navigator.share({ text: text }); return { ok: true }; }
      catch (e) { return { ok: false }; }
    },

    settings: function (which) {
      if (Native) return parse(call('openSettings', String(which || '')));
      return { ok: false };
    },

    apps: function () {
      if (Native) {
        try { return JSON.parse(call('apps') || '[]'); } catch (e) { return []; }
      }
      return [];
    },

    toast: function (msg) {
      if (Native) { call('toast', String(msg || '')); return; }
      fire('toast', { text: String(msg || '') });
    },

    keepAwake: function (on) {
      if (Native) call('keepAwake', !!on);
    },

    http: function (opts) {
      if (Native) return nativeHttp(opts);
      return webHttp(opts);
    },

    httpAbort: function (id) {
      if (Native) { call('httpAbort', id); return; }
      var h = pendingHttp[id];
      if (h && h.ctrl) h.ctrl.abort();
    },

    // Aborts every in-flight request, including the streaming brain call.
    cancelHttp: function () {
      Object.keys(pendingHttp).forEach(function (id) {
        var h = pendingHttp[id];
        if (!h) return;
        try {
          if (h.abort) h.abort();
          else if (h.ctrl) h.ctrl.abort();
        } catch (e) { }
      });
    }
  };

  window.EvoxaBridge = Bridge;

  window.EvoxaNativeEvent = function (type, raw) {
    Bridge._handle(type, raw);
  };

  // ------------------------------------------------------------ native http

  function nativeHttp(opts) {
    return new Promise(function (resolve) {
      var id = uid();
      var state = { status: 0, body: '', error: null, id: id };
      var buffer = '';
      var aborted = false;

      var offLine = Bridge.on('httpLine', function (d) {
        if (d.id !== id) return;
        if (opts.onLine) {
          buffer += d.line + '\n';
          opts.onLine(d.line);
        } else {
          buffer += d.line + '\n';
        }
      });
      var offBody = Bridge.on('httpBody', function (d) {
        if (d.id !== id) return;
        state.status = d.status;
        state.body = d.body || '';
      });
      var offDone = Bridge.on('httpDone', function (d) {
        if (d.id !== id) return;
        if (d.error) state.error = d.error;
        if (d.status) state.status = d.status;
        if (!state.body) state.body = buffer;
        cleanup();
        resolve(state);
      });

      function cleanup() {
        offLine(); offBody(); offDone();
        delete pendingHttp[id];
      }

      pendingHttp[id] = {
        abort: function () { aborted = true; call('httpAbort', id); cleanup(); resolve(state); }
      };

      var headers = opts.headers || {};
      var body = opts.body || null;
      if (body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      var res = call('httpStart', id, opts.url, opts.method || (body ? 'POST' : 'GET'),
        JSON.stringify(headers), body);
      if (res === null) {
        cleanup();
        resolve({ status: 0, body: '', error: 'Native HTTP unavailable' });
      }
      if (opts.timeout) {
        setTimeout(function () {
          if (pendingHttp[id] && !aborted) pendingHttp[id].abort();
        }, opts.timeout);
      }
    });
  }

  // -------------------------------------------------------------- web http

  function webHttp(opts) {
    var id = uid();
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    pendingHttp[id] = { ctrl: ctrl };
    var headers = opts.headers || {};
    var body = opts.body || null;
    if (body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

    return fetch(opts.url, {
      method: opts.method || (body ? 'POST' : 'GET'),
      headers: headers,
      body: body,
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      var ct = res.headers.get('content-type') || '';
      if (opts.onLine && ct.indexOf('event-stream') >= 0 && res.body) {
        var reader = res.body.getReader();
        var dec = new TextDecoder();
        var buf = '';
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              delete pendingHttp[id];
              return { status: res.status, body: '', error: null };
            }
            buf += dec.decode(r.value, { stream: true });
            var lines = buf.split('\n');
            buf = lines.pop();
            for (var i = 0; i < lines.length; i++) opts.onLine(lines[i]);
            return pump();
          });
        }
        return pump();
      }
      return res.text().then(function (text) {
        delete pendingHttp[id];
        if (opts.onLine && text) opts.onLine(text);
        return { status: res.status, body: text, error: null };
      });
    }).catch(function (e) {
      delete pendingHttp[id];
      return { status: 0, body: '', error: String(e && e.message || e) };
    });
  }

  // ------------------------------------------------------------- web speech

  function webSpeak(text) {
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(String(text || ''));
      u.rate = 0.98; u.pitch = 0.95;
      if (webTtsVoice) u.voice = webTtsVoice;
      u.onstart = function () { fire('tts', { state: 'start' }); };
      u.onend = function () { fire('tts', { state: 'done' }); };
      u.onerror = function () { fire('tts', { state: 'error' }); };
      speechSynthesis.speak(u);
    } catch (e) { fire('tts', { state: 'unavailable' }); }
  }

  function webListen(wake) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { fire('stt', { state: 'unavailable' }); return; }
    webStop(true);
    webWake = !!wake;
    webRec = new SR();
    webRec.lang = 'en-US';
    webRec.interimResults = true;
    webRec.continuous = wake;
    webRec.maxAlternatives = 1;

    webRec.onstart = function () { fire('stt', { state: wake ? 'wake' : 'listening' }); };
    webRec.onresult = function (ev) {
      var text = '';
      for (var i = ev.resultIndex; i < ev.results.length; i++) {
        text += ev.results[i][0].transcript;
      }
      text = text.trim();
      if (!text) return;
      if (wake) {
        if (/evoxa|evoksa|avoxa/i.test(text)) {
          var cmd = text.replace(/^.*?(evoxa|evoksa|avoxa)/i, '').replace(/^[\s,.!?]+/, '');
          webStop();
          fire('wake', { command: cmd, heard: text });
        }
        return;
      }
      var final = ev.results[ev.results.length - 1].isFinal;
      fire('speech', { text: text, final: final });
    };
    webRec.onerror = function (e) {
      var map = {
        'not-allowed': 9, 'service-not-allowed': 9, 'audio-capture': 3,
        'no-speech': 6, 'network': 1, 'aborted': 5, 'language-not-supported': 13
      };
      fire('stt', { state: 'error', code: map[e.error] || 5, wake: wake });
      if (!wake) webStop(true);
    };
    webRec.onend = function () {
      if (wake && webWake) {
        setTimeout(function () { if (webWake) webListen(true); }, 350);
      } else {
        fire('stt', { state: 'idle' });
      }
    };
    try { webRec.start(); } catch (e) { fire('stt', { state: 'error', code: 'start' }); }
  }

  function webStop(silent) {
    webWake = false;
    if (webRec) {
      try {
        webRec.onend = null;
        webRec.onerror = null;
        webRec.onresult = null;
        webRec.stop();
      } catch (e) { }
      webRec = null;
    }
    if (!silent) fire('stt', { state: 'idle' });
  }

  function webDeviceInfo() {
    var info = {
      model: (navigator.userAgent.match(/\(([^)]+)\)/) || [])[1] || 'Browser',
      android: 'web preview',
      sdk: 0,
      battery: 0,
      charging: false,
      ramFree: 0,
      ramTotal: navigator.deviceMemory ? navigator.deviceMemory * 1024 : 0,
      storageFree: 0,
      storageTotal: 0,
      network: navigator.onLine ? 'online' : 'offline',
      volume: 50,
      screen: screen.width + 'x' + screen.height,
      locale: navigator.language,
      tts: 'speechSynthesis' in window,
      speech: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
      time: Date.now(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      tzOffset: -new Date().getTimezoneOffset()
    };
    if (navigator.getBattery) {
      return navigator.getBattery().then(function (b) {
        info.battery = Math.round(b.level * 100);
        info.charging = b.charging;
        return info;
      }).catch(function () { return info; });
    }
    return Promise.resolve(info);
  }

  if (!Native) {
    try {
      speechSynthesis.onvoiceschanged = function () { };
    } catch (e) { }
  }
})();
