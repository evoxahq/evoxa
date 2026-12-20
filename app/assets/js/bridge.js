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

    toggleFloatingPill: function (on) {
      if (Native && typeof Native.toggleFloatingPill === 'function') {
        return String(call('toggleFloatingPill', !!on) || 'off');
      }
      return 'off';
    },

    floatingPillEnabled: function () {
      if (Native && typeof Native.floatingPillEnabled === 'function') {
        return call('floatingPillEnabled') === true || call('floatingPillEnabled') === 'true';
      }
      return false;
    },

    drainPillJournal: function () {
      if (Native && typeof Native.drainPillJournal === 'function') {
        try { return JSON.parse(call('drainPillJournal') || '[]'); } catch (e) { return []; }
      }
      return [];
    },

    requestOverlayPermission: function () {
      if (Native && typeof Native.requestOverlayPermission === 'function') call('requestOverlayPermission');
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

    // Native system capabilities (3.3): apps, browser, volume, brightness,
    // power, files, screenshot, clipboard — one router on the native side.
    capability: function (tool, args) {
      if (Native) return parse(call('capability', String(tool || ''), JSON.stringify(args || {})));
      return { ok: false, status: 'failure', error: 'System capabilities need the Android app', message: 'System capabilities need the Android app.' };
    },

    capabilityStatus: function () {
      if (Native) return parse(call('capabilityStatus') || '{}');
      return { ok: false, status: 'failure', error: 'System capabilities need the Android app' };
    },

    openCapabilitySettings: function (name) {
      if (Native) return parse(call('openCapabilitySettings', String(name || '')));
      return { ok: false, error: 'System capabilities need the Android app' };
    },

    requestMediaFiles: function () {
      if (Native) return parse(call('requestMediaFiles') || '{}');
      return { ok: false, error: 'System capabilities need the Android app' };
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

    setSystemBarsLight: function (light) {
      if (Native) call('setSystemBarsLight', !!light);
    },

    getLocation: function () {
      if (Native) return parse(call('getCoarseLocation') || '{}');
      return { ok: false, error: 'Location bridge unavailable' };
    },

    requestLocationPermission: function () {
      if (Native) call('requestLocationPermission');
      else fire('location', { granted: false });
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
    },

    // EVOXA 8.4: Native Dual-Session Browser (Manual WebView + Isolated AI Inspection)
    browser: {
      nativeSupported: function () {
        return !!(Native && typeof Native.browserCreateTab === 'function');
      },
      aiSupported: function () {
        return !!(Native && typeof Native.browserInspect === 'function');
      },
      setViewport: function (rect, visible) {
        rect = rect || {};
        if (Native && typeof Native.browserSetViewport === 'function') {
          call('browserSetViewport',
            Math.round(rect.left || 0), Math.round(rect.top || 0),
            Math.round(rect.width || 0), Math.round(rect.height || 0), !!visible);
        }
      },
      createTab: function (tabId, initialUrl) {
        if (Native && typeof Native.browserCreateTab === 'function') {
          call('browserCreateTab', String(tabId || 't1'), String(initialUrl || ''));
          return true;
        }
        return false;
      },
      navigate: function (tabId, url) {
        if (Native && typeof Native.browserNavigate === 'function') {
          call('browserNavigate', String(tabId || 't1'), String(url || ''));
          return true;
        }
        return false;
      },
      closeTab: function (tabId) {
        if (Native && typeof Native.browserCloseTab === 'function') call('browserCloseTab', String(tabId || ''));
      },
      back: function (tabId) {
        if (Native && typeof Native.browserBack === 'function') call('browserBack', String(tabId || ''));
      },
      forward: function (tabId) {
        if (Native && typeof Native.browserForward === 'function') call('browserForward', String(tabId || ''));
      },
      reload: function (tabId) {
        if (Native && typeof Native.browserReload === 'function') call('browserReload', String(tabId || ''));
      },
      stop: function (tabId) {
        if (Native && typeof Native.browserStop === 'function') call('browserStop', String(tabId || ''));
      },
      setDesktop: function (tabId, on) {
        if (Native && typeof Native.browserSetDesktop === 'function') call('browserSetDesktop', String(tabId || ''), !!on);
      },
      clearData: function () {
        if (Native && typeof Native.browserClearData === 'function') call('browserClearData');
      },
      abortInspect: function (reqId) {
        if (Native && typeof Native.browserAiAbort === 'function') call('browserAiAbort', String(reqId || ''));
      },
      inspect: function (url, opts) {
        opts = opts || {};
        if (!(Native && typeof Native.browserInspect === 'function')) {
          return Promise.resolve({ ok: false, fallbackRequired: true, error: 'Isolated WebView requires Android build' });
        }
        return new Promise(function (resolve) {
          var reqId = uid();
          var done = false;
          var timer = null;
          var off = Bridge.on('browserAi', function (d) {
            if (!d || d.id !== reqId || done) return;
            done = true;
            if (timer) clearTimeout(timer);
            off();
            resolve(d);
          });
          var tMs = opts.timeout || 10000;
          timer = setTimeout(function () {
            if (done) return;
            done = true;
            off();
            call('browserAiAbort', reqId);
            resolve({ ok: false, url: url, error: 'Browser inspection timed out' });
          }, tMs + 600);
          var r = call('browserInspect', reqId, String(url || ''), !!opts.isGoogleSearch, tMs);
          if (r === null) {
            done = true;
            clearTimeout(timer);
            off();
            resolve({ ok: false, fallbackRequired: true, error: 'Native browser bridge unavailable' });
          }
        });
      }
    },

    // EVOXA 8.5: Native Multi-Model Local Intelligence (llama.cpp GGUF)
    llm: {
      supported: function () {
        return !!(Native && typeof Native.llmCatalog === 'function');
      },
      catalog: function () {
        if (Native && typeof Native.llmStatus === 'function') {
          var parsed = parse(call('llmStatus'));
          if (parsed && typeof parsed === 'object') return parsed;
        }
        return { nativeAvailable: false, engine: 'none', models: [], device: null };
      },
      download: function (modelId, acceptLicense) {
        if (Native && typeof Native.llmDownloadModel === 'function') {
          call('llmDownloadModel', String(modelId || ''), !!acceptLicense);
          return true;
        }
        return false;
      },
      pause: function (modelId) {
        if (Native && typeof Native.llmPauseModel === 'function') call('llmPauseModel', String(modelId || ''));
      },
      cancelDownload: function (modelId, deletePart) {
        if (Native && typeof Native.llmCancelModel === 'function') call('llmCancelModel', String(modelId || ''), !!deletePart);
      },
      remove: function (modelId) {
        if (Native && typeof Native.llmDeleteModel === 'function') call('llmDeleteModel', String(modelId || ''));
      },
      select: function (modelId) {
        if (Native && typeof Native.llmSelectModel === 'function') call('llmSelectModel', String(modelId || ''));
      },
      load: function (modelId) {
        if (Native && typeof Native.llmLoadModel === 'function') call('llmLoadModel', String(modelId || ''));
      },
      unload: function () {
        if (Native && typeof Native.llmUnloadModel === 'function') call('llmUnloadModel');
      },
      setPerf: function (ctxLen, threads) {
        if (Native && typeof Native.llmSetPerf === 'function') call('llmSetPerf', Number(ctxLen) || 0, Number(threads) || 0);
      },
      stop: function () {
        if (Native && typeof Native.llmStop === 'function') call('llmStop');
      },
      generateChat: function (opts, onToken) {
        opts = opts || {};
        if (!(Native && typeof Native.llmGenerateChat === 'function')) {
          return Promise.reject(new Error('On-device local inference requires the Android APK runtime.'));
        }
        return new Promise(function (resolve, reject) {
          var id = uid();
          var settled = false;
          var fullText = '';
          var off = Bridge.on('llm', function (d) {
            if (!d || d.id !== id || settled) return;
            if (d.type === 'token') {
              var tk = String(d.text || '');
              fullText += tk;
              if (typeof onToken === 'function') onToken(tk);
            } else if (d.type === 'done') {
              settled = true;
              off();
              resolve({
                text: String(d.text || fullText),
                tokens: d.tokens || 0,
                firstTokenMs: d.firstTokenMs || 0,
                totalMs: d.totalMs || 0,
                tokensPerSec: d.tokensPerSec || 0,
                modelId: d.modelId || opts.modelId || ''
              });
            } else if (d.type === 'error') {
              settled = true;
              off();
              var err = new Error(d.message || 'Local inference failed');
              err.code = d.code || 'native';
              if (d.code === 'cancelled') err.cancelled = true;
              err.partialText = fullText;
              reject(err);
            }
          });
          var req = JSON.stringify({
            id: id,
            modelId: String(opts.modelId || ''),
            system: String(opts.system || ''),
            messages: JSON.stringify(Array.isArray(opts.messages) ? opts.messages : []),
            prompt: String(opts.prompt || ''),
            maxTokens: Number(opts.maxTokens) || 512,
            temperature: opts.temperature != null ? Number(opts.temperature) : 0.7
          });
          var res = parse(call('llmGenerateChat', req));
          if (!res || !res.ok) {
            settled = true;
            off();
            reject(new Error((res && res.error) || 'Failed to start local generation'));
          }
        });
      }
    },

    // EVOXA 9.0 Native Digital Assistant + Overlay Bridge
    assistant: {
      isOverlay: function () {
        return !!(Native && typeof Native.isAssistantOverlay === 'function' && call('isAssistantOverlay'));
      },
      status: function () {
        if (Native && typeof Native.assistantStatus === 'function') {
          var parsed = parse(call('assistantStatus'));
          if (parsed && typeof parsed === 'object') return parsed;
        }
        return {
          isDefaultAssistant: false,
          roleAvailable: false,
          currentDefaultLabel: 'Web Preview',
          voiceInteractionServiceBound: false,
          sessionActive: false,
          micGranted: false,
          cameraGranted: false,
          screenContextSupported: false,
          screenAssistReady: false,
          wakeEnabled: false,
          wakePhrase: 'Hey EVOXA',
          autoSpeak: true,
          allowScreen: true,
          allowCamera: true,
          batteryOptimizationIgnored: false,
          hotwordLimitationNote: 'Native Digital Assistant role selection requires the Android APK runtime.'
        };
      },
      configure: function (opts) {
        if (Native && typeof Native.assistantConfigure === 'function') {
          return parse(call('assistantConfigure', JSON.stringify(opts || {}))) || this.status();
        }
        return this.status();
      },
      requestRole: function () {
        if (Native && typeof Native.assistantRequestRole === 'function') {
          return !!call('assistantRequestRole');
        }
        return false;
      },
      openSettings: function () {
        if (Native && typeof Native.assistantOpenSettings === 'function') {
          return !!call('assistantOpenSettings');
        }
        return false;
      },
      invokeOverlay: function (source, prompt, autoListen) {
        if (Native && typeof Native.assistantInvokeOverlay === 'function') {
          call('assistantInvokeOverlay', String(source || 'preview'), String(prompt || ''), autoListen !== false);
          return true;
        }
        return false;
      },
      batterySettings: function () {
        if (Native && typeof Native.assistantBatterySettings === 'function') {
          return !!call('assistantBatterySettings');
        }
        return false;
      },
      screenContext: function () {
        if (Native && typeof Native.assistantScreenContext === 'function') {
          return parse(call('assistantScreenContext')) || { allowed: false };
        }
        return { allowed: false, error: 'Screen context requires an active Android Assistant session.' };
      },
      requestScreen: function () {
        if (Native && typeof Native.requestScreenSnapshot === 'function') {
          call('requestScreenSnapshot');
          return true;
        }
        return false;
      },
      requestCamera: function () {
        if (Native && typeof Native.requestCameraCapture === 'function') {
          call('requestCameraCapture');
          return true;
        }
        return false;
      },
      consumeMedia: function () {
        if (Native && typeof Native.consumeCameraPhoto === 'function') {
          var raw = call('consumeCameraPhoto');
          if (!raw) return null;
          return { ok: true, kind: 'camera', imageBase64: raw };
        }
        return null;
      },
      dismiss: function (keepWork) {
        if (Native && typeof Native.dismiss === 'function') {
          call('dismiss', !!keepWork);
          return true;
        }
        return false;
      },
      setExpanded: function (expanded) {
        if (Native && typeof Native.setExpanded === 'function') {
          call('setExpanded', !!expanded);
          return true;
        }
        return false;
      },
      openFullApp: function (tab) {
        if (Native && typeof Native.openFullApp === 'function') {
          call('openFullApp', String(tab || 'chat'));
          return true;
        }
        return false;
      }
    },

    // EVOXA 9.1 Unified Hearing Engine bridge
    hearing: {
      configure: function (opts) {
        if (Native && typeof Native.hearingConfigure === 'function') {
          return parse(call('hearingConfigure', JSON.stringify(opts || {}))) || null;
        }
        return null;
      },
      start: function (uiSource, wake, handsFree) {
        if (Native && typeof Native.hearingStart === 'function') {
          call('hearingStart', String(uiSource || 'chat_composer'), !!wake, !!handsFree);
          return true;
        }
        if (Native && typeof Native.listen === 'function') {
          if (wake) call('wake', true);
          else call('listen');
          return true;
        }
        webListen(!!wake);
        return true;
      },
      stop: function (cancel) {
        if (Native && typeof Native.hearingStop === 'function') {
          call('hearingStop', !!cancel);
          return true;
        }
        if (Native && typeof Native.stopListening === 'function') {
          call('stopListening');
          return true;
        }
        webStop(false);
        return true;
      },
      diagnostics: function () {
        if (Native && typeof Native.hearingDiagnostics === 'function') {
          return parse(call('hearingDiagnostics')) || {};
        }
        return {
          micPermission: true,
          speechServiceAvailable: !!(window.SpeechRecognition || window.webkitSpeechRecognition),
          onDeviceSpeechAvailable: false,
          engineMode: 'web_preview',
          selectedProvider: 'Web Speech API',
          languageMode: 'auto',
          preferredLang: navigator.language || 'en-IN',
          audio: {
            sampleRateHz: 16000,
            channelCount: 1,
            encoding: 'PCM_16BIT',
            fullDuplexSupported: false,
            vadState: 'SILENCE'
          }
        };
      },
      runDiagnosticTest: function () {
        if (Native && typeof Native.hearingRunDiagnosticTest === 'function') {
          call('hearingRunDiagnosticTest');
          return true;
        }
        return false;
      }
    },

    // EVOXA 10.2 Centralized Continuous Voice Session & Dual-Brain Manager
    voice: {
      configure: function (opts) {
        if (Native && typeof Native.voiceSessionConfigure === 'function') {
          return parse(call('voiceSessionConfigure', JSON.stringify(opts || {}))) || null;
        }
        return null;
      },
      models: function () {
        if (Native && typeof Native.voiceModels === 'function') {
          return parse(call('voiceModels')) || null;
        }
        return null;
      },
      switchMode: function (mode, startImmediately) {
        if (Native && typeof Native.voiceSwitchMode === 'function') {
          return parse(call('voiceSwitchMode', String(mode || 'auto'), !!startImmediately)) || null;
        }
        fire('voiceModeChanged', { voiceMode: String(mode || 'auto'), state: 'IDLE' });
        return { voiceMode: String(mode || 'auto'), state: 'IDLE' };
      },
      startSession: function (uiSource, continuousFollowUp) {
        if (Native && typeof Native.voiceStartSession === 'function') {
          return parse(call('voiceStartSession', String(uiSource || 'voice_page'), !!continuousFollowUp)) || null;
        }
        return null;
      },
      stopSession: function (reason) {
        if (Native && typeof Native.voiceStopSession === 'function') {
          call('voiceStopSession', String(reason || 'user_stop'));
          return true;
        }
        return false;
      },
      interrupt: function (reason) {
        if (Native && typeof Native.voiceInterrupt === 'function') {
          call('voiceInterrupt', String(reason || 'manual_interrupt'));
          return true;
        }
        return false;
      },
      setMuted: function (muted) {
        if (Native && typeof Native.voiceSetMuted === 'function') {
          call('voiceSetMuted', !!muted);
          return true;
        }
        return false;
      },
      sendText: function (text) {
        if (Native && typeof Native.voiceSendText === 'function') {
          call('voiceSendText', String(text || ''));
          return true;
        }
        return false;
      },
      sendLiveToolResult: function (sessionId, callId, name, resultObj) {
        if (Native && typeof Native.voiceLiveToolResult === 'function') {
          var payload = typeof resultObj === 'string' ? resultObj : JSON.stringify(resultObj || {});
          call('voiceLiveToolResult', Number(sessionId || 0), String(callId || ''), String(name || ''), payload);
          return true;
        }
        return false;
      },
      stopAudio: function () {
        if (Native && typeof Native.voiceAudioStop === 'function') {
          call('voiceAudioStop');
          return true;
        }
        return false;
      },
      isSupported: function () {
        return !!(Native && typeof Native.voiceStartSession === 'function');
      }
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
        if (d.retryAfter) state.retryAfter = d.retryAfter;
        if (d.mcpSessionId) state.mcpSessionId = d.mcpSessionId;
        state.body = d.body || '';
      });
      var offDone = Bridge.on('httpDone', function (d) {
        if (d.id !== id) return;
        if (d.error) state.error = d.error;
        if (d.status) state.status = d.status;
        if (d.retryAfter && !state.retryAfter) state.retryAfter = d.retryAfter;
        if (d.mcpSessionId && !state.mcpSessionId) state.mcpSessionId = d.mcpSessionId;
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

    var timer = opts.timeout && ctrl
      ? setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, opts.timeout)
      : null;

    return fetch(opts.url, {
      method: opts.method || (body ? 'POST' : 'GET'),
      headers: headers,
      body: body,
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      var ra = res.headers && res.headers.get ? res.headers.get('retry-after') : null;
      var sid = res.headers && res.headers.get ? res.headers.get('mcp-session-id') : null;
      var ct = res.headers.get('content-type') || '';
      if (opts.onLine && ct.indexOf('event-stream') >= 0 && res.body) {
        var reader = res.body.getReader();
        var dec = new TextDecoder();
        var buf = '';
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) {
              if (timer) clearTimeout(timer);
              delete pendingHttp[id];
              return { status: res.status, body: '', retryAfter: ra, mcpSessionId: sid, error: null };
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
        if (timer) clearTimeout(timer);
        delete pendingHttp[id];
        if (opts.onLine && text) opts.onLine(text);
        return { status: res.status, body: text, retryAfter: ra, mcpSessionId: sid, error: null };
      });
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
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

  var webWakeFailures = 0;
  var webWakeTimer = null;
  function webListen(wake) {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { fire('stt', { state: 'unavailable' }); return; }
    webStop(true);
    if (!wake) webWakeFailures = 0;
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
          webWakeFailures = 0;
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
      var normalSilence = e && (e.error === 'no-speech' || e.error === 'aborted');
      if (wake && !normalSilence) webWakeFailures++;
      fire('stt', { state: 'error', code: map[e.error] || 5, wake: wake });
      if (!wake) webStop(true);
    };
    webRec.onend = function () {
      if (wake && webWake) {
        if (webWakeFailures >= 5) {
          webWakeFailures = 0;
          webWake = false;
          fire('stt', { state: 'error', code: 9, wake: true, reason: 'wake_stopped_repeated_errors' });
          return;
        }
        var delay = 350 + (webWakeFailures > 0 ? Math.min(30000, 800 * Math.pow(2, webWakeFailures - 1)) : 0);
        if (webWakeTimer) clearTimeout(webWakeTimer);
        webWakeTimer = setTimeout(function () { webWakeTimer = null; if (webWake) webListen(true); }, delay);
      } else {
        fire('stt', { state: 'idle' });
      }
    };
    try { webRec.start(); } catch (e) { fire('stt', { state: 'error', code: 'start' }); }
  }

  function webStop(silent) {
    webWake = false;
    if (webWakeTimer) { clearTimeout(webWakeTimer); webWakeTimer = null; }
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
