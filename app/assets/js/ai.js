/* Evoxa intelligence layer: free-provider routing, streaming, tools, offline fallback. */
(function () {
  'use strict';

  var PROVIDERS = {
    evoxa: {
      label: 'Evoxa Free',
      short: 'Built-in',
      keyUrl: '',
      note: 'Built-in · no key needed',
      defaultModel: 'openai-fast',
      models: ['openai-fast'],
      vision: false,
      keyless: true,
      speed: 0.6
    },
    gemini: {
      label: 'Google Gemini',
      short: 'Gemini',
      keyUrl: 'https://aistudio.google.com/app/apikey',
      note: 'Free tier · 1,500 requests/day',
      defaultModel: 'gemini-2.5-flash',
      models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash', 'gemini-1.5-flash'],
      vision: true,
      speed: 0.8
    },
    groq: {
      label: 'Groq Cloud',
      short: 'Groq',
      keyUrl: 'https://console.groq.com/keys',
      note: 'Free tier · fastest tokens/sec',
      defaultModel: 'openai/gpt-oss-120b',
      models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
      vision: false,
      speed: 1
    },
    xai: {
      label: 'xAI Grok',
      short: 'Grok',
      keyUrl: 'https://console.x.ai',
      note: 'xAI key · paid credits (try free promo credits)',
      defaultModel: 'grok-4.20-0309-non-reasoning',
      models: ['grok-4.20-0309-non-reasoning', 'grok-4.3', 'grok-4.7', 'grok-4.1-fast-non-reasoning'],
      vision: true,
      speed: 0.8
    },
    cerebras: {
      label: 'Cerebras',
      short: 'Cerebras',
      keyUrl: 'https://cloud.cerebras.ai',
      note: 'Free tier · ultra-low latency',
      defaultModel: 'llama-3.3-70b',
      models: ['llama-3.3-70b', 'llama3.1-8b'],
      vision: false,
      speed: 0.95
    },
    openrouter: {
      label: 'OpenRouter',
      short: 'OpenRouter',
      keyUrl: 'https://openrouter.ai/keys',
      note: 'Free models · one key, many brains',
      defaultModel: 'google/gemma-4-31b-it:free',
      models: ['google/gemma-4-31b-it:free',
        'nvidia/nemotron-3.5-super-vl:free',
        'nvidia/nemotron-3-ultra-550b-a55b:free',
        'openrouter/free'],
      vision: true,
      speed: 0.7
    },
    mistral: {
      label: 'Mistral',
      short: 'Mistral',
      keyUrl: 'https://console.mistral.ai/api-keys',
      note: 'Free experiment tier',
      defaultModel: 'mistral-small-latest',
      models: ['mistral-small-latest', 'open-mistral-nemo', 'mistral-large-latest'],
      vision: false,
      speed: 0.75
    }
  };

  var TOOL_HELP = [
    'open_app {"q":"app name"} — launch an installed app',
    'app_action {"type":"incognito|search|alarm|timer|open|ui","app":"Chrome","url":"https://…","query":"…","hour":7,"minute":30,"seconds":600,"package":"com.example","steps":[{"tap":"Menu"},{"tap":"New Incognito tab"}]} — deep action inside another app: incognito browsing, Google search, alarm/timer in the user\'s Clock app, launch a package, or tap/type labels on screen (needs Accessibility)',
    'play_youtube {"query":"song or video name"} — open YouTube and search/play that exact query (USE THIS for "play X on YouTube")',
    'play_spotify {"query":"song/artist"} — search/play on Spotify',
    'open_maps {"query":"place"} — open location in Maps',
    'open_url {"url":"https://…"} — open a link in the browser',
    'dial {"number":"+91…"} — open the dialer with a number',
    'sms {"number":"…","message":"…"} — open SMS composer (never send without user confirmation)',
    'whatsapp_send {"to":"contact name or +number","message":"…","when":"optional e.g. in 10 minutes / tomorrow 9 am"} — send or schedule a WhatsApp message; resolves contacts and asks if ambiguous',
    'whatsapp_contacts {"query":"name or number"} — look up a WhatsApp contact without sending',
    'whatsapp_schedules {} — list scheduled WhatsApp messages',
    'whatsapp_cancel {"to":"contact name"} — cancel their scheduled WhatsApp messages',
    'alarm {"hour":7,"minute":30,"label":"Wake up"} — set a system alarm',
    'timer {"seconds":300,"label":"Tea"} — set a system timer',
    'remind {"seconds":600,"text":"call mom"} — notification reminder',
    'flashlight {"on":true} — torch on/off',
    'volume {"level":60} — media volume 0-100',
    'media {"action":"play|pause|next|prev"} — media control',
    'notify {"title":"…","body":"…"} — post a notification',
    'device_info {} — battery, storage, RAM, network, volume',
    'web_search {"query":"…"} — live web research with sources',
    'weather_get {"location":"city"} — live weather & forecast via Open-Meteo',
    'news_latest {"query":"topic","category":"tech|world|business|science"} — live news headlines with publisher links',
    'web_research {"query":"…"} — research passages with URLs & citations',
    'books_search {"query":"book or author"} — search Open Library & Gutendex books',
    'dictionary_lookup {"word":"…"} — word definition & phonetics',
    'translate_text {"text":"…","to":"spanish"} — quick translation',
    'mcp_call {"tool":"discover_capabilities","arguments":{"need":"…"}} — call HTTP MCP server tools',
    'remember {"fact":"…"} — store a long-term fact about the user',
    'forget {"fact":"…"} — remove a stored fact',
    'note {"text":"…"} — add a note',
    'task {"text":"…"} — add a to-do',
    'copy {"text":"…"} — copy to clipboard',
    'share {"text":"…"} — share text via Android share sheet',
    'vibrate {"ms":30} — haptic pulse',
    'app_list {"filter":"optional text","limit":100} — list installed launchable apps (names + packages)',
    'app_info {"q":"app name"} — open the system App info page for an app (force-stop/cache live there)',
    'nav {"action":"home|back|recents|notifications"} — phone navigation via Accessibility (reports permission_required when Accessibility is off)',
    'browser_open {"url":"example.com"} — open a WEB PAGE in the browser. ONLY when the user explicitly asks to open/browse a site. NEVER use this for image/GIF/video links the user shares to show you — use look_at_image for those instead.',
    'look_at_image {"url":"https://…"} — fetch an image/GIF/video LINK the user shared and attach it so you can actually SEE it (whole GIF for vision models that support it); then describe/reply about what it shows. Use this whenever the user sends/posts a media link for you to look at.',
    'browser_search {"query":"…","engine":"google|youtube|duckduckgo|wikipedia|bing"} — open a web search in the browser',
    'browser_tab {"url":"…"} — open a page in a Custom-Tab-capable browser tab',
    'volume_status {} — media/ring/alarm/notification/call volumes as % and steps',
    'volume_set {"stream":"media|ring|alarm|notification|call","percent":70,"showUi":true} — set a stream volume 0-100',
    'volume_adjust {"stream":"media|ring|alarm|notification|call","direction":"up|down|mute|unmute"} — step or (un)mute a stream; for unmute you may omit stream to undo the last mute, whatever stream it was',
    'brightness_get {} — current brightness % and whether auto-brightness is on',
    'brightness_set {"percent":30} — set brightness 0-100 (needs Modify-system-settings permission; result explains how to grant it)',
    'brightness_auto {"on":false} — toggle auto-brightness (same permission as brightness_set)',
    'brightness_adjust {"direction":"up|down"} — brightness ±10%',
    'power_status {} — battery %, charging/source, health, temperature, battery saver state',
    'lock_screen {} — lock the phone immediately (needs Accessibility)',
    'power_dialog {} — open the system power menu (needs Accessibility)',
    'battery_saver_settings {} — open system battery settings',
    'storage_summary {} — total/used/available storage in GB',
    'files_search {"query":"invoice","category":"document|image|video|audio|pdf|apk|download","limit":15} — search files by name/category via MediaStore; results carry content URIs',
    'files_recent {"limit":10} — most recently modified files',
    'file_open {"uri":"content://…"} — open a file from a search result',
    'screenshot {"analyze":true} — take a screenshot, save to Pictures/Evoxa; with analyze:true a downscaled preview is attached so you can see and describe the screen',
    'clipboard_read {} — read the current clipboard text (foreground only on Android 10+)',
    'clipboard_clear {} — clear the clipboard',
    'capabilities_status {} — which of the above are READY vs NEEDS_PERMISSION right now',
    'cu_inspect {"includeScreenshot":true} — inspect active foreground Android app UI hierarchy (#N elements, package, focused field)',
    'cu_find {"target":"Search bar","editable":true} — find semantic UI element inside the active app',
    'cu_execute {"command":"launch_app|click_element|focus_element|enter_text|submit_search|scroll|go_back","target":"...","text":"...","elementId":1} — execute verified Android UI action via Computer Use engine (respects safety gate & confirmation tokens)',
    'cu_stop {"reason":"user stop"} — immediately halt all computer-use gestures, annotations & screen capture'
  ].join('\n');

  function q(s) { return JSON.stringify(String(s == null ? '' : s)); }

  function normalizeError(status, body) {
    var message = '';
    try {
      var j = JSON.parse(body);
      message = (j.error && (j.error.message || j.error)) || j.message || j.detail || '';
      if (typeof message === 'object') message = JSON.stringify(message);
    } catch (e) {
      message = String(body || '').slice(0, 280);
    }
    if (status === 401 || status === 403) return 'API key was rejected. Check it in Brain settings.' + (message ? ' (' + message.slice(0,160) + ')' : '');
    if (status === 402 || /free limit|free requests|daily limit|quota/i.test(message)) return 'Free limit reached. Wait about a minute, or add your own free key for instant replies.';
    if (status === 429) return 'Free-tier rate limit hit. Retrying another brain…' + (message ? ' (' + message.slice(0,160) + ')' : '');
    if (status === 404) return 'Model not found. Pick a different model in Brain settings.' + (message ? ' (' + message.slice(0,160) + ')' : '');
    if (status === 0) {
      var m = String(message || body || '').trim();
      if (!m || /^no connection/i.test(m)) m = 'Network request failed.';
      return 'No connection to provider: ' + m.slice(0, 180) + '. Check internet/VPN/private DNS and app network access.';
    }
    if (status >= 500) return 'Provider is having a moment (' + status + ').' + (message ? ' ' + message.slice(0,160) : '');
    return 'Request failed (' + status + ')' + (message ? ': ' + message.slice(0,200) : '');
  }

  var providerHealth = {};

  function getHealth(id) {
    return providerHealth[id] || (providerHealth[id] = {
      calls: 0, errors: 0, latencyMs: 0, lastOkAt: 0, cooldownUntil: 0, lastStatus: 0, lastError: '', tokensApprox: 0
    });
  }

  function noteProviderResult(id, ok, status, retryAfter, errMsg, latencyMs, textOut) {
    var h = getHealth(id);
    h.calls++;
    h.lastStatus = status || 0;
    h.latencyMs = latencyMs || 0;
    if (ok) {
      h.lastOkAt = Date.now();
      h.lastError = '';
      h.cooldownUntil = 0;
      h.tokensApprox += Math.ceil(String(textOut || '').length / 4);
    } else {
      h.errors++;
      h.lastError = String(errMsg || '').slice(0, 180);
      if (status === 429 || status === 402 || /rate limit|quota/i.test(h.lastError)) {
        var sec = parseInt(retryAfter, 10);
        if (!sec || sec < 1) sec = 45;
        h.cooldownUntil = Date.now() + Math.min(sec, 600) * 1000;
      }
    }
  }

  function supportsImage(provider, model, visionFlag) {
    if (provider && provider.indexOf('custom') === 0) return !!visionFlag;
    if (provider === 'gemini') return true;
    if (provider === 'groq') return /scout|maverick|vision/i.test(model);
    if (provider === 'openrouter') return /gemini|vision|vl|llama-4|pixtral/i.test(model);
    if (provider === 'xai') return /grok-4|vision/i.test(model);
    return false;
  }

  function normalizeBaseUrl(u) {
    var s = String(u || '').trim().replace(/\/+$/, '');
    s = s.replace(/\/chat\/completions$/, '');
    return /^https?:\/\//i.test(s) ? s : '';
  }

  function customEntries(settings) {
    var list = (settings && Array.isArray(settings.customProviders)) ? settings.customProviders : [];
    var out = [];
    list.slice(0, 5).forEach(function (e, i) {
      if (!e) return;
      var baseUrl = normalizeBaseUrl(e.baseUrl);
      var model = String(e.model || '').trim();
      if (!baseUrl || !model) return;
      out.push({
        id: 'custom' + i,
        label: String(e.label || '').trim() || ('Custom ' + (i + 1)),
        baseUrl: baseUrl,
        key: String(e.key || '').trim(),
        model: model,
        vision: !!e.vision
      });
    });
    return out;
  }

  // Registers user custom endpoints into PROVIDERS so routing/UI labels work.
  function registerCustom(settings) {
    Object.keys(PROVIDERS).forEach(function (id) {
      if (id.indexOf('custom') === 0) delete PROVIDERS[id];
    });
    customEntries(settings).forEach(function (e) {
      PROVIDERS[e.id] = {
        label: e.label,
        short: e.label,
        keyUrl: '',
        note: 'Custom endpoint · ' + e.baseUrl,
        defaultModel: e.model,
        models: [e.model],
        vision: e.vision,
        speed: 0.7,
        custom: true,
        baseUrl: e.baseUrl
      };
    });
  }

  function localSnapshot() {
    try {
      var B = window.EvoxaBridge;
      if (B && B.llm && typeof B.llm.catalog === 'function') return B.llm.catalog() || {};
    } catch (_) {}
    return {};
  }

  function readyLocalModels() {
    var snap = localSnapshot();
    var list = Array.isArray(snap.models) ? snap.models : [];
    return list.filter(function (m) { return m && m.installed && m.state === 'ready'; });
  }

  function resolveLocalConfig(settings, explicitModelId) {
    var snap = localSnapshot();
    var ready = readyLocalModels();
    if (!snap.nativeAvailable || !ready.length) return null;
    var wanted = explicitModelId || (settings && settings.preferredLocalModel) || snap.activeModelId || ready[0].id;
    var match = ready.filter(function (m) { return m.id === wanted; })[0] || ready[0];
    return {
      id: 'local',
      model: match.id,
      modelName: match.name,
      keyless: true,
      local: true,
      supportsTools: !!match.supportsTools,
      supportsVision: !!match.supportsVision
    };
  }

  function providerChain(settings, needsVision, taskType) {
    var keys = settings.keys || {};
    var customs = customEntries(settings);
    var customIds = customs.map(function (c) { return c.id; });
    var policy = settings.routingPolicy || 'automatic';
    var rawSel = String(settings.provider || 'auto');

    // Explicit Local Model selected ("local" or "local:<modelId>") -> ZERO cloud providers!
    if (rawSel === 'local' || rawSel.indexOf('local:') === 0) {
      var explicitLocalId = rawSel.indexOf('local:') === 0 ? rawSel.slice(6) : '';
      var lc = resolveLocalConfig(settings, explicitLocalId);
      return lc ? [lc] : [];
    }

    // Explicit "Local only" routing policy -> strictly on-device, NEVER send data to cloud!
    if (policy === 'local_only') {
      var onlyLocal = resolveLocalConfig(settings, settings.preferredLocalModel || '');
      return onlyLocal ? [onlyLocal] : [];
    }

    var AB = (typeof window !== 'undefined' && window.EvoxaAgentBrains) ? window.EvoxaAgentBrains : null;
    var abIds = AB ? AB.IDS : [];

    var manualSelected = !!(rawSel && rawSel !== 'auto');
    var prefSel = (!manualSelected && policy === 'preferred' && settings.preferredBrain && settings.preferredBrain !== 'auto')
      ? String(settings.preferredBrain) : '';
    var primarySel = manualSelected ? rawSel : prefSel;
    var order;
    if (primarySel) {
      if (manualSelected && (policy === 'manual' || !needsVision)) {
        order = [primarySel];
      } else {
        order = [primarySel].concat(Object.keys(PROVIDERS), abIds, customIds);
      }
    } else if (policy === 'task_based') {
      if (taskType === 'planning' || taskType === 'research' || taskType === 'tools') {
        order = ['gemini', 'openrouter', 'xai', 'groq', 'mistral', 'cerebras'].concat(abIds, customIds, ['evoxa']);
      } else {
        order = ['groq', 'cerebras', 'gemini', 'mistral', 'openrouter', 'xai'].concat(abIds, customIds, ['evoxa']);
      }
    } else {
      order = ['groq', 'gemini', 'xai', 'cerebras', 'openrouter', 'mistral'].concat(abIds, customIds, ['evoxa']);
    }

    var seen = {};
    var out = [];
    order.forEach(function (id) {
      if (seen[id]) return;
      seen[id] = true;
      if (AB && AB.isAgentBrainId(id)) {
        var abSt = AB.getStatus(id, false);
        if (abSt && abSt.enabled && abSt.ready && abSt.status === 'ready') {
          var abCat = AB.CATALOG[id] || {};
          var abModel = String((settings.models && settings.models[id]) || abSt.model || abCat.defaultModel || '').trim();
          out.push({
            id: id,
            agentBrain: true,
            model: abModel,
            modelName: abCat.short || abSt.displayName || id,
            mode: abSt.mode || '',
            keyless: true
          });
        }
        return;
      }
      var custom = null;
      for (var ci = 0; ci < customs.length; ci++) if (customs[ci].id === id) custom = customs[ci];
      var def = PROVIDERS[id];
      if (!custom && !def) return;
      if (custom) {
        if (needsVision && !custom.vision) return;
        out.push({
          id: id, key: custom.key, model: custom.model,
          keyless: !custom.key, baseUrl: custom.baseUrl, vision: custom.vision
        });
        return;
      }
      var key = String(keys[id] || '').trim();
      if (!key && !def.keyless) return;
      var model = String((settings.models && settings.models[id]) || def.defaultModel || '').trim();
      if (needsVision && !supportsImage(id, model)) return;
      out.push({ id: id, key: key, model: model, keyless: !!def.keyless });
    });

    if (!manualSelected && out.length > 1) {
      var now = Date.now();
      if (policy === 'speed_oriented') {
        out.sort(function (a, b) {
          var ha = providerHealth[a.id], hb = providerHealth[b.id];
          var sa = (ha && ha.latencyMs) ? (1000 / Math.max(100, ha.latencyMs)) : ((PROVIDERS[a.id] && PROVIDERS[a.id].speed) || 0.5);
          var sb = (hb && hb.latencyMs) ? (1000 / Math.max(100, hb.latencyMs)) : ((PROVIDERS[b.id] && PROVIDERS[b.id].speed) || 0.5);
          return sb - sa;
        });
      } else if (policy === 'reliability_first') {
        out.sort(function (a, b) {
          var ha = providerHealth[a.id] || {}, hb = providerHealth[b.id] || {};
          var coolA = (ha.cooldownUntil && now < ha.cooldownUntil) ? -10 : 0;
          var coolB = (hb.cooldownUntil && now < hb.cooldownUntil) ? -10 : 0;
          var scoreA = coolA + (ha.lastOkAt ? 2 : 0) - (ha.errors || 0);
          var scoreB = coolB + (hb.lastOkAt ? 2 : 0) - (hb.errors || 0);
          return scoreB - scoreA;
        });
      }
    }

    // Smart local fallback when cloud providers hit limits / quota / offline (unless Cloud Only or Manual strict)
    if (policy !== 'cloud_only' && policy !== 'manual' && settings.autoLocalFallback !== false && !needsVision) {
      var fallbackLocal = resolveLocalConfig(settings, settings.preferredLocalModel || '');
      if (fallbackLocal) {
        fallbackLocal.isFallback = true;
        out.push(fallbackLocal);
      }
    }
    return out;
  }

  function buildContents(messages, image) {
    var contents = [];
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.role === 'system') continue;
      var role = m.role === 'assistant' ? 'model' : 'user';
      var parts = [{ text: String(m.content || '') }];
      if (image && i === messages.length - 1 && m.role === 'user') {
        var match = /^data:([^;]+);base64,(.*)$/.exec(image);
        if (match) {
          parts.push({ inline_data: { mime_type: match[1], data: match[2] } });
        }
      }
      contents.push({ role: role, parts: parts });
    }
    return contents;
  }

  function openAiMessages(system, messages, image) {
    var out = [{ role: 'system', content: system }];
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.role === 'system') continue;
      var isLast = i === messages.length - 1;
      if (image && isLast && m.role === 'user') {
        out.push({
          role: 'user',
          content: [
            { type: 'text', text: String(m.content || '') },
            { type: 'image_url', image_url: { url: image } }
          ]
        });
      } else {
        out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') });
      }
    }
    return out;
  }

  function parseSseLine(line, handler, onDone) {
    if (!line || line.charAt(0) === ':') return;
    var payload = line.indexOf('data:') === 0 ? line.slice(5).trim() : line.trim();
    if (!payload) return;
    if (payload === '[DONE]') { if (onDone) onDone(); return; }
    try { handler(JSON.parse(payload)); } catch (e) { }
  }

  function makeStreamError(message, opts) {
    var e = new Error(message);
    if (opts) {
      if (opts.httpStatus !== undefined) e.httpStatus = opts.httpStatus;
      if (opts.retryAfter !== undefined) e.retryAfter = opts.retryAfter;
      if (opts.streamStatus) e.streamStatus = opts.streamStatus;
      if (opts.partialText) e.partialText = opts.partialText;
      if (opts.provider) e.provider = opts.provider;
      if (opts.model) e.model = opts.model;
    }
    return e;
  }

  function streamGemini(cfg, system, messages, image, settings, onDelta) {
    var body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: buildContents(messages, image),
      generationConfig: {
        temperature: settings.temperature != null ? settings.temperature : 0.75,
        maxOutputTokens: settings.maxTokens || 1600,
        topP: 0.95
      }
    };
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(cfg.model) + ':streamGenerateContent?alt=sse&key=' +
      encodeURIComponent(cfg.key);

    var text = '';
    var sawDone = false;
    var finishReason = '';
    return window.EvoxaBridge.http({
      url: url,
      method: 'POST',
      timeout: 45000,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      onLine: function (line) {
        parseSseLine(line, function (data) {
          if (!data.candidates || !data.candidates[0]) return;
          if (data.candidates[0].finishReason) {
            sawDone = true;
            finishReason = String(data.candidates[0].finishReason);
          }
          var parts = (data.candidates[0].content && data.candidates[0].content.parts) || [];
          for (var i = 0; i < parts.length; i++) {
            if (parts[i].text) { text += parts[i].text; onDelta(parts[i].text); }
          }
        }, function () { sawDone = true; });
      }
    }).then(function (res) {
      if (res.status >= 400 || res.error) {
        var msg = normalizeError(res.status, res.body || res.error);
        var isTimeout = /\b(timeout|timed out)\b/i.test(String(res.error || msg));
        var st = text.trim() ? 'interrupted' : (isTimeout ? 'timed_out' : 'provider_error');
        throw makeStreamError(msg, {
          httpStatus: res.status,
          retryAfter: res.retryAfter,
          streamStatus: st,
          partialText: text,
          provider: 'gemini',
          model: cfg.model
        });
      }
      if (!text && res.body) text = extractGeminiBody(res.body);
      if (!text || !text.trim()) {
        throw makeStreamError('Gemini returned an empty response.', {
          httpStatus: res.status || 200,
          streamStatus: 'empty',
          provider: 'gemini',
          model: cfg.model
        });
      }
      var isTruncated = finishReason === 'MAX_TOKENS' || finishReason === 'SAFETY';
      return {
        text: text,
        provider: 'gemini',
        model: cfg.model,
        streamStatus: isTruncated ? 'interrupted' : 'completed',
        incomplete: isTruncated,
        finishReason: finishReason,
        sawDone: sawDone
      };
    });
  }

  function extractGeminiBody(body) {
    var out = '';
    try {
      var data = JSON.parse(body);
      var list = Array.isArray(data) ? data : [data];
      list.forEach(function (item) {
        var parts = (item.candidates && item.candidates[0] && item.candidates[0].content &&
          item.candidates[0].content.parts) || [];
        parts.forEach(function (p) { if (p.text) out += p.text; });
      });
    } catch (e) { }
    return out;
  }

  function streamOpenAi(cfg, provider, system, messages, image, settings, onDelta) {
    var urls = {
      evoxa: 'https://text.pollinations.ai/openai?referrer=evoxa',
      groq: 'https://api.groq.com/openai/v1/chat/completions',
      xai: 'https://api.x.ai/v1/chat/completions',
      cerebras: 'https://api.cerebras.ai/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
      mistral: 'https://api.mistral.ai/v1/chat/completions'
    };
    if (provider && provider.indexOf('custom') === 0) {
      urls[provider] = normalizeBaseUrl(cfg.baseUrl) + '/chat/completions';
    }
    var headers = {
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
      'User-Agent': 'Evoxa/2.5 (Android)'
    };
    if (cfg.key) headers['Authorization'] = 'Bearer ' + cfg.key;
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = 'https://evoxa.local';
      headers['X-Title'] = 'Evoxa';
    }
    var temp = settings.temperature != null ? settings.temperature : 0.75;
    var body = {
      model: cfg.model,
      messages: openAiMessages(system, messages, image),
      stream: true,
      temperature: temp
    };
    if (provider === 'evoxa') {
      // Pollinations keeps its classic endpoint free and keyless. Replies are
      // capped at 1,500 tokens and sampling settings are ignored.
      body.max_tokens = Math.min(settings.maxTokens || 1500, 1500);
    } else if (provider === 'groq') {
      // GPT-OSS is a reasoning model: give enough completion headroom so
      // hidden reasoning never starves the visible answer, while honoring explicit test/ping caps.
      body.max_completion_tokens = settings._isTest
        ? (settings.maxTokens || 256)
        : Math.max(settings.maxTokens || 2048, 2048);
      body.include_reasoning = false;
      if (/gpt-oss/i.test(cfg.model)) body.reasoning_effort = 'low';
    } else {
      body.max_tokens = settings.maxTokens || 1600;
    }

    var text = '';
    var reasoning = '';
    var sawDone = false;
    var finishReason = '';
    return window.EvoxaBridge.http({
      url: urls[provider],
      method: 'POST',
      timeout: 45000,
      headers: headers,
      body: JSON.stringify(body),
      onLine: function (line) {
        parseSseLine(line, function (data) {
          var ch = data.choices && data.choices[0];
          if (ch && ch.finish_reason) {
            sawDone = true;
            finishReason = String(ch.finish_reason);
          }
          var delta = ch && ch.delta;
          if (delta && delta.reasoning) reasoning += delta.reasoning;
          var piece = delta && (delta.content || '');
          if (piece) { text += piece; onDelta(piece); }
        }, function () { sawDone = true; });
      }
    }).then(function (res) {
      if (res.status >= 400 || res.error) {
        var msg = normalizeError(res.status, res.body || res.error);
        var isTimeout = /\b(timeout|timed out)\b/i.test(String(res.error || msg));
        var st = text.trim() ? 'interrupted' : (isTimeout ? 'timed_out' : 'provider_error');
        throw makeStreamError(msg, {
          httpStatus: res.status,
          retryAfter: res.retryAfter,
          streamStatus: st,
          partialText: text,
          provider: provider,
          model: cfg.model
        });
      }
      if (!text && res.body) {
        try {
          var j = JSON.parse(res.body);
          text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
          if (j.choices && j.choices[0] && j.choices[0].finish_reason) finishReason = String(j.choices[0].finish_reason);
        } catch (e) { }
      }
      if (!text || !text.trim()) {
        if (reasoning) {
          throw makeStreamError('The model spent its whole reply on reasoning. Try again or pick a non-reasoning model.', {
            httpStatus: res.status || 200,
            streamStatus: 'empty',
            provider: provider,
            model: cfg.model
          });
        }
        throw makeStreamError('Provider returned an empty response.', {
          httpStatus: res.status || 200,
          streamStatus: 'empty',
          provider: provider,
          model: cfg.model
        });
      }
      var isTruncated = finishReason === 'length';
      return {
        text: text,
        provider: provider,
        model: cfg.model,
        streamStatus: isTruncated ? 'interrupted' : 'completed',
        incomplete: isTruncated,
        finishReason: finishReason,
        sawDone: sawDone
      };
    });
  }

  function cancelledError(partialText) {
    var e = new Error('cancelled');
    e.cancelled = true;
    e.streamStatus = 'cancelled';
    if (partialText) e.partialText = String(partialText);
    return e;
  }

  function isStopped(opts) {
    return !!(opts && opts.isCancelled && opts.isCancelled());
  }

  async function streamLocal(cfg, system, messages, image, settings, onDelta) {
    if (image) {
      throw makeStreamError('The installed 4-bit GGUF local model cannot read camera/screen images directly because a separate multimodal vision projector is not bundled. Switch to a vision-capable model, or use Share Screen text context.', {
        streamStatus: 'provider_error', provider: 'local', model: cfg.model
      });
    }
    var B = window.EvoxaBridge;
    if (!B || !B.llm || !B.llm.supported()) {
      throw makeStreamError('On-device inference runtime is unavailable.', {
        streamStatus: 'provider_error', provider: 'local', model: cfg.model
      });
    }
    var hist = Array.isArray(messages) ? messages.slice(-8).map(function (m) {
      return { role: m.role, content: String(m.content || '').slice(0, 2200) };
    }) : [];
    var compactSys = String(system || '').slice(0, 2400);
    var out = await B.llm.generateChat({
      modelId: cfg.model,
      system: compactSys,
      messages: hist,
      prompt: '',
      maxTokens: Number(settings && settings.maxTokens) || 640,
      temperature: settings && settings.temperature != null ? Number(settings.temperature) : 0.65
    }, function (chunk) {
      if (chunk && typeof onDelta === 'function') onDelta(chunk, chunk);
    });
    if (!out || !String(out.text || '').trim()) {
      throw makeStreamError('Local model returned an empty response.', {
        streamStatus: 'empty', provider: 'local', model: cfg.model
      });
    }
    return {
      text: String(out.text || ''),
      provider: 'local',
      model: cfg.modelName || cfg.model,
      modelId: cfg.model,
      tokensPerSec: out.tokensPerSec || 0,
      firstTokenMs: out.firstTokenMs || 0,
      streamStatus: 'completed',
      sawDone: true
    };
  }

  async function runProviderOnce(cfg, opts) {
    if (cfg.agentBrain && typeof window !== 'undefined' && window.EvoxaAgentBrains) {
      return await window.EvoxaAgentBrains.streamTurn(cfg, opts);
    }
    if (cfg.id === 'local') {
      return await streamLocal(cfg, opts.system, opts.messages, opts.image, opts.settings, opts.onDelta);
    }
    if (cfg.id === 'gemini') {
      return await streamGemini(cfg, opts.system, opts.messages, opts.image, opts.settings, opts.onDelta);
    }
    return await streamOpenAi(cfg, cfg.id, opts.system, opts.messages, opts.image, opts.settings, opts.onDelta);
  }

  async function streamChat(opts) {
    var settings = opts.settings;
    var AB = (typeof window !== 'undefined' && window.EvoxaAgentBrains) ? window.EvoxaAgentBrains : null;
    if (AB) AB.listStatus(true);
    var chain = providerChain(settings, !!opts.image, opts.taskType);
    if (!chain.length) {
      var rawSel = String(settings.provider || '');
      if (AB && AB.isAgentBrainId(rawSel)) {
        var abSt = AB.getStatus(rawSel, false);
        throw makeStreamError(
          (abSt && (abSt.error || abSt.compatNote)) || (AB.CATALOG[rawSel].label + ' is not configured or ready yet.'),
          { streamStatus: 'provider_error', provider: rawSel }
        );
      }
      var noLocalMsg = (rawSel.indexOf('local') === 0 || settings.routingPolicy === 'local_only')
        ? 'No local model is installed yet. Open Settings -> AI & Models to download one.'
        : (settings.provider === 'auto' ? 'No free brain connected yet.' : 'That provider has no API key configured.');
      throw makeStreamError(noLocalMsg, { streamStatus: 'provider_error' });
    }
    var now = Date.now();
    // In auto routing, move rate-limited cloud providers to the end; keep local fallback after healthy cloud brains
    if ((!settings.provider || settings.provider === 'auto') && settings.routingPolicy !== 'manual' && settings.routingPolicy !== 'local_only') {
      var healthy = [], cooled = [], locals = [];
      chain.forEach(function (c) {
        if (c.id === 'local') { locals.push(c); return; }
        var h = providerHealth[c.id];
        if (h && h.cooldownUntil && now < h.cooldownUntil) cooled.push(c);
        else healthy.push(c);
      });
      chain = healthy.concat(cooled, locals);
    }

    var errors = [];
    var lastErr = null;
    var cloudHitLimit = false;
    for (var i = 0; i < chain.length; i++) {
      if (isStopped(opts)) throw cancelledError();
      var cfg = chain[i];
      if (cfg.id === 'local' && cfg.isFallback && cloudHitLimit && opts.onFallbackNotice) {
        try { opts.onFallbackNotice(cfg); } catch (_) {}
      }
      if (opts.onProvider) opts.onProvider(cfg);
      var t0 = Date.now();
      var emptyRetries = 0;
      while (emptyRetries <= 1) {
        try {
          var out = await runProviderOnce(cfg, opts);
          if (isStopped(opts)) throw cancelledError(out && out.text);
          noteProviderResult(cfg.id, true, 200, null, '', Date.now() - t0, out && out.text);
          if (out && cfg.isFallback && cloudHitLimit) out.recoveredFromCloudLimit = true;
          return out;
        } catch (e) {
          if (isStopped(opts) || e.cancelled) throw cancelledError(e && e.partialText);
          lastErr = e;
          noteProviderResult(cfg.id, false, e.httpStatus || 0, e.retryAfter, e.message, Date.now() - t0, e.partialText || '');
          if (e.httpStatus === 429 || e.httpStatus === 402 || e.httpStatus === 0 || /limit|quota|no connection/i.test(e.message || '')) {
            cloudHitLimit = true;
          }
          if (e.partialText && e.partialText.trim()) {
            throw e;
          }
          if (e.streamStatus === 'empty' && emptyRetries === 0 && !/reasoning/i.test(e.message || '')) {
            emptyRetries++;
            continue;
          }
          errors.push(((PROVIDERS[cfg.id] && PROVIDERS[cfg.id].short) || (cfg.modelName || cfg.id)) + ': ' + e.message);
          if (opts.onStatus) opts.onStatus(e.message);
          break;
        }
      }
    }
    var finalErr = makeStreamError(errors.join(' · ') || 'All brains failed.', {
      streamStatus: (lastErr && lastErr.streamStatus) || 'provider_error',
      httpStatus: lastErr && lastErr.httpStatus,
      provider: lastErr && lastErr.provider,
      model: lastErr && lastErr.model
    });
    throw finalErr;
  }

  // ------------------------------------------------------------------ tools

  var TOOL_RE = /<tool\s+name=["']?([a-z0-9_]+)["']?\s*>([\s\S]*?)<\\?\/tool\s*>/gi;

  var KNOWN_TOOL_NAMES = {
    web_research: 1, web_search: 1, news_latest: 1, weather_get: 1,
    books_search: 1, dictionary_lookup: 1, translate_text: 1, mcp_call: 1,
    open_app: 1, app_action: 1, play_youtube: 1, play_spotify: 1,
    open_maps: 1, open_url: 1, dial: 1, sms: 1,
    whatsapp_send: 1, whatsapp_contacts: 1, whatsapp_schedules: 1, whatsapp_cancel: 1,
    alarm: 1, timer: 1, remind: 1, flashlight: 1,
    volume: 1, volume_set: 1, volume_adjust: 1, media: 1, notify: 1,
    device_info: 1, power_status: 1, storage_summary: 1,
    remember: 1, forget: 1, note: 1, task: 1, copy: 1, share: 1, vibrate: 1,
    screenshot: 1, clipboard_read: 1, capabilities_status: 1,
    cu_inspect: 1, cu_find: 1, cu_execute: 1, cu_stop: 1,
    nav: 1, browser_open: 1, browser_search: 1, browser_tab: 1, look_at_image: 1,
    app_list: 1, app_info: 1, brightness_set: 1, brightness_adjust: 1
  };

  function isKnownToolName(name) {
    var k = String(name || '').toLowerCase().trim();
    if (!k) return false;
    if (KNOWN_TOOL_NAMES[k]) return true;
    if (typeof window !== 'undefined' && window.EvoxaTools && typeof window.EvoxaTools.has === 'function') {
      return !!window.EvoxaTools.has(k);
    }
    return false;
  }

  function extractTools(text) {
    var calls = [];
    var clean = String(text || '').replace(TOOL_RE, function (_, name, raw) {
      var args = {};
      try { args = JSON.parse(raw.trim()); }
      catch (e) {
        try { args = JSON.parse(raw.trim().replace(/,\s*}/g, '}')); } catch (e2) { args = { raw: raw.trim() }; }
      }
      calls.push({ name: name.toLowerCase(), args: args });
      return '';
    });

    // Small 4-bit GGUF models sometimes emit fenced or bare JSON tool calls:
    // ```json\n{"tool":"web_research","args":{"query":"..."}}\n```
    // or {"name":"web_research","arguments":{"query":"..."}}
    clean = clean.replace(/```(?:json|tool|tool_call)?\s*([\s\S]*?)```/gi, function (full, body) {
      try {
        var obj = JSON.parse(String(body || '').trim());
        var nm = obj && (obj.tool || obj.name || (obj['function'] && obj['function'].name));
        if (nm && isKnownToolName(nm)) {
          var ag = obj.args || obj.arguments || obj.parameters || (obj['function'] && obj['function'].arguments) || {};
          if (typeof ag === 'string') { try { ag = JSON.parse(ag); } catch (e) { ag = { raw: ag }; } }
          calls.push({ name: String(nm).toLowerCase(), args: ag || {} });
          return '';
        }
      } catch (e) { }
      return full;
    });

    // Match compact single-object JSON tool calls not already captured by <tool> tags
    if (!calls.length) {
      clean = clean.replace(/\{[^{}]*"(?:tool|name)"\s*:\s*"([a-z0-9_]+)"[^{}]*(?:"(?:args|arguments|parameters)"\s*:\s*\{[^{}]*\}[^{}]*)?\}/gi, function (full, nm) {
        if (!isKnownToolName(nm)) return full;
        try {
          var obj = JSON.parse(full);
          var ag = obj.args || obj.arguments || obj.parameters || {};
          if (typeof ag === 'string') { try { ag = JSON.parse(ag); } catch (e) { ag = { raw: ag }; } }
          calls.push({ name: String(nm).toLowerCase(), args: ag || {} });
          return '';
        } catch (e) { return full; }
      });
    }

    // Strip any dangling/unclosed tool tag that was cut off mid-stream.
    clean = clean.replace(/<tool\s+name=[\s\S]*$/i, '').replace(/\n{3,}/g, '\n\n').trim();
    return { text: clean, calls: calls };
  }

  function buildCompactLocalSystem(opts) {
    opts = opts || {};
    var d = opts.date || new Date();
    var tz = opts.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    var dateStr = d.toLocaleString([], { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz });
    var facts = Array.isArray(opts.facts) && opts.facts.length
      ? opts.facts.slice(-8).map(function (f) { return '- ' + String(f).slice(0, 120); }).join('\n')
      : '- (none)';
    var modeRule = opts.mode === 'brief'
      ? 'Keep answers concise (under 90 words).'
      : 'Be direct, accurate, and conversational.';
    return [
      'You are EVOXA, an intelligent Android AI assistant.',
      'Verified date/time: ' + dateStr + ' (' + tz + '). Never guess dates from old training data.',
      'User facts:\n' + facts,
      'You can call real tools using ONLY:\n<tool name="TOOL_NAME">{"arg":"value"}</tool>',
      'Core tools:',
      '- web_research {"query":"..."} (live search, Google AI Overview & cited pages — use for current events/facts)',
      '- news_latest {"query":"..."} | weather_get {"location":"city"} | translate_text {"text":"...","to":"..."}',
      '- open_app {"q":"app"} | play_youtube {"query":"..."} | open_maps {"query":"..."} | alarm {"hour":7,"minute":30} | timer {"seconds":300}',
      '- flashlight {"on":true} | volume_set {"stream":"media","percent":60} | device_info {} | remember {"fact":"..."} | note {"text":"..."} | task {"text":"..."}',
      'Rules: Never claim you searched the web or ran an action without calling the tool first. Cite dates & URLs from tool results. Action Verification Rule: after a tool call, only say the action happened when the tool result reports success; if it failed, say so with the reason. ' + modeRule
    ].join('\n');
  }

  function compactToolResultsMessage(results, maxChars) {
    var limit = Math.max(500, Number(maxChars) || 1550);
    var lines = ['TOOL RESULTS (real data — summarize accurately and cite sources; do not call the same tool again):'];
    (results || []).forEach(function (r) {
      var res = r && r.result ? r.result : {};
      var slim = { ok: !!res.ok };
      if (res.error) slim.error = String(res.error).slice(0, 140);
      if (res.directAnswer) slim.answer = String(res.directAnswer).slice(0, 500);
      if (res.summary && !slim.answer) slim.summary = String(res.summary).slice(0, 420);
      if (res.verificationStatement) slim.verification = String(res.verificationStatement).slice(0, 180);
      if (res.aiOverview && res.aiOverview.summary) slim.aiOverview = String(res.aiOverview.summary).slice(0, 320);
      if (Array.isArray(res.results)) {
        slim.sources = res.results.slice(0, 3).map(function (x) {
          return {
            title: String(x.title || '').slice(0, 80),
            url: String(x.url || ''),
            snippet: String(x.fullPassage || x.snippet || '').slice(0, 180)
          };
        });
      } else if (!slim.answer && !slim.summary) {
        var raw = JSON.stringify(res).replace(/"imageBase64":"[^"]{80,}"/g, '"imageBase64":"[omitted]"');
        slim.data = raw.slice(0, 350);
      }
      lines.push('- ' + r.name + ': ' + JSON.stringify(slim));
    });
    return lines.join('\n').slice(0, limit);
  }

  async function executeTools(calls, ctx) {
    var AB = (typeof window !== 'undefined' && window.EvoxaAgentBrains) ? window.EvoxaAgentBrains : null;
    var FORBID_RE = /^(?:bash|sh|shell|exec|run_command|terminal|write_file|edit_file|multiedit|patch|apply_patch|delete_file|read_file|list_dir|glob|grep|git|git_commit|git_push|notebookedit)$/i;
    var results = [];
    for (var i = 0; i < calls.length; i++) {
      var c = calls[i];
      var result;
      if ((AB && AB.isForbiddenCodingTool(c.name)) || FORBID_RE.test(String(c.name || '').trim())) {
        result = { ok: false, blocked: true, error: 'Blocked by EVOXA non-coding firewall: coding/shell/filesystem tools are not permitted inside EVOXA.' };
      } else {
        try {
          result = await ctx.tool(c.name, c.args || {});
        } catch (e) {
          result = { ok: false, error: String(e.message || e) };
        }
      }
      results.push({ name: c.name, args: c.args, result: result });
      if (ctx.onTool) ctx.onTool(c.name, c.args, result);
    }
    return results;
  }

  function toolResultsMessage(results) {
    var lines = ['TOOL RESULTS (real output from the device — use it, do not repeat raw JSON unless asked):'];
    results.forEach(function (r) {
      // A screenshot preview travels as a real image on the next round; never
      // paste megabytes of base64 into the conversation text.
      var dumped = JSON.stringify(r.result)
        .replace(/"imageBase64":"[^"]{80,}"/g, '"imageBase64":"[image attached separately]"');
      lines.push('- ' + r.name + ': ' + dumped);
    });
    lines.push('Now answer the user naturally. If the action failed, say so briefly and offer an alternative. Do not emit the same tool call again unless it failed for a fixable reason.');
    return lines.join('\n');
  }

  // ------------------------------------------------------------- web search

  function stripTags(html) {
    return String(html || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  async function webSearch(query, settings, ctx) {
    var qq = String(query || '').trim();
    if (!qq) return { ok: false, error: 'empty query' };
    ctx = ctx || {};
    if (window.EvoxaTemporal) {
      var origQ = String(ctx.originalUserQuery || qq).trim();
      var tv = window.EvoxaTemporal.validateAndNormalizeQuery(origQ, qq);
      if (tv && tv.normalized_query) qq = tv.normalized_query;
    }
    if (window.EvoxaTools && window.EvoxaTools.has('web_research')) {
      var r = await window.EvoxaTools.execute('web_research', {
        query: qq,
        originalQuery: String(ctx.originalUserQuery || qq).trim(),
        bypassCache: !!ctx.bypassCache
      }, { settings: settings || {}, bridge: window.EvoxaBridge, originalUserQuery: String(ctx.originalUserQuery || qq).trim() });
      if (r && r.ok) return r;
    }
    var B = window.EvoxaBridge;

    if (/weather|temperature|forecast|rain/i.test(qq)) {
      var city = qq.replace(/.*?(weather|temperature|forecast|rain)\s*(in|at|for)?\s*/i, '').trim();
      var wurl = 'https://wttr.in/' + encodeURIComponent(city || '') + '?format=3';
      var wr = await B.http({ url: wurl, headers: { 'User-Agent': 'curl/8' } });
      if (wr.status === 200 && wr.body) {
        return { ok: true, source: 'wttr.in', summary: wr.body.trim().slice(0, 300) };
      }
    }

    var ddg = await B.http({
      url: 'https://lite.duckduckgo.com/lite/?q=' + encodeURIComponent(qq),
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36' }
    });
    var results = [];
    if (ddg.status === 200 && ddg.body) {
      var body = ddg.body;
      var linkRe = /<a[^>]+class=['"]result-link['"][^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
      var m;
      while ((m = linkRe.exec(body)) && results.length < 5) {
        var title = stripTags(m[2]);
        if (title) results.push({ title: title, url: m[1], snippet: '' });
      }
      var snipRe = /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/gi;
      var si = 0;
      while ((m = snipRe.exec(body)) && si < results.length) {
        results[si].snippet = stripTags(m[1]).slice(0, 240);
        si++;
      }
    }

    if (!results.length) {
      var bing = await B.http({
        url: 'https://www.bing.com/search?q=' + encodeURIComponent(qq) + '&format=rss',
        headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36' }
      });
      if (bing && bing.status === 200 && bing.body) {
        var bItems = String(bing.body).match(/<item>[\s\S]*?<\/item>/gi) || [];
        bItems.slice(0, 5).forEach(function (it) {
          var tM = /<title>([\s\S]*?)<\/title>/i.exec(it);
          var lM = /<link>([\s\S]*?)<\/link>/i.exec(it);
          var dM = /<description>([\s\S]*?)<\/description>/i.exec(it);
          var bt = stripTags(tM ? tM[1] : '');
          var bu = (lM ? lM[1].trim() : '');
          var bd = stripTags(dM ? dM[1] : '').slice(0, 300);
          if (bt && /^https?:\/\//i.test(bu)) results.push({ title: bt, url: bu, snippet: bd });
        });
      }
    }

    if (!results.length) {
      var wiki = await B.http({
        url: 'https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=' +
          encodeURIComponent(qq) + '&gsrlimit=4&prop=extracts&exintro=1&explaintext=1&format=json'
      });
      if (wiki.status === 200 && wiki.body) {
        try {
          var data = JSON.parse(wiki.body);
          var pages = (data.query && data.query.pages) || {};
          Object.keys(pages).forEach(function (k) {
            var p = pages[k];
            if (p.extract) results.push({ title: p.title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(p.title), snippet: p.extract.slice(0, 300) });
          });
        } catch (e) { }
      }
    }

    if (!results.length) return { ok: false, error: 'Live web search returned no verified results right now. Tell the user clearly that you could not verify this online instead of guessing facts, dates, or credits.' };
    return { ok: true, source: 'web', results: results };
  }

  // ----------------------------------------------------------- offline brain

  function parseDuration(text) {
    var m = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i.exec(text);
    if (!m) return null;
    var n = parseFloat(m[1]);
    var unit = m[2].toLowerCase();
    if (/^s/.test(unit)) return Math.round(n);
    if (/^m/.test(unit)) return Math.round(n * 60);
    if (/^h/.test(unit)) return Math.round(n * 3600);
    return Math.round(n * 86400);
  }

  function parseClock(text) {
    var m = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
    if (!m) return null;
    var h = parseInt(m[1], 10);
    var min = m[2] ? parseInt(m[2], 10) : 0;
    var ap = (m[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    return { hour: h, minute: min };
  }

  function safeMath(expr) {
    var cleaned = String(expr).replace(/[×x]/g, '*').replace(/÷/g, '/').replace(/\^/g, '**')
      .replace(/[,\s]/g, '');
    if (!/^[-+*/().\d%*]+$/.test(cleaned)) return null;
    try {
      var val = Function('"use strict";return (' + cleaned + ')')();
      if (typeof val !== 'number' || !isFinite(val)) return null;
      return Math.round(val * 1e6) / 1e6;
    } catch (e) { return null; }
  }

  async function offlineAnswer(text, ctx) {
    var t = String(text || '').trim();
    var low = t.toLowerCase();
    var B = window.EvoxaBridge;
    var s = ctx.settings || {};
    var name = ctx.userName ? ', ' + ctx.userName : '';

    if (/^(hi|hey|hello|yo|good (morning|evening|afternoon))/i.test(low)) {
      return 'Online, ' + (ctx.userName || 'sir') + '. I am running locally right now — device control, memory and quick maths work without a connection. Connect a free brain in Settings for full reasoning.';
    }
    if (/who are you|what are you|your name/i.test(low)) {
      return 'I am Evoxa — your on-device intelligence layer. I can run fully offline for core tasks, and I can plug into free cloud models when you connect a key.';
    }
    if (/what can you do|help|capabilities/i.test(low)) {
      return 'Even offline I can:\n\n- Control device functions: apps, flashlight, volume, alarms, timers, reminders, media, notifications, sharing.\n- Remember facts, notes and tasks.\n- Do maths, dates and quick lookups from memory.\n\nWith a free API key (Gemini, Groq, Cerebras, OpenRouter or Mistral — or an xAI Grok key) I gain full reasoning, coding, vision and live web search. Add one in **Settings → Brain**.';
    }

    if (/(what.*time|current time|time is it)/i.test(low)) {
      return 'It is **' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '** on ' +
        new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) + '.';
    }
    if (/(what.*date|today.*date|what day)/i.test(low)) {
      return 'Today is **' + new Date().toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }) + '**.';
    }

    if (/remind me/i.test(low)) {
      var secs = parseDuration(low);
      var what = t.replace(/^.*?remind me (to|about|that)?\s*/i, '').replace(/\s+in\s+.*$/i, '').trim();
      if (secs) {
        var r = B.remind(secs, what || 'Reminder');
        ctx.tool('remember', { fact: 'Reminder set: ' + (what || 'Reminder') + ' in ' + Math.round(secs / 60) + ' min' });
        return r.ok ? 'Reminder set' + (what ? ' for **' + what + '**' : '') + ' in ' + Math.round(secs / 60) + ' minutes.' : 'I could not set that reminder.';
      }
      return 'Tell me the delay too — for example, “remind me to stretch in 20 minutes”.';
    }

    if (/timer|countdown/i.test(low)) {
      var ts = parseDuration(low);
      if (ts) {
        var tr = B.timer(ts, 'Evoxa timer');
        return tr.ok ? 'Timer started for **' + Math.round(ts / 60) + ' minutes**.' : 'I could not start the timer.';
      }
      return 'How long should the timer run?';
    }

    if (/alarm|wake me/i.test(low)) {
      var clock = parseClock(low.replace(/.*(at|for)\s+/i, ''));
      if (clock) {
        var ar = B.alarm(clock.hour, clock.minute, 'Evoxa alarm');
        return ar.ok ? 'Alarm set for **' + String(clock.hour).padStart(2, '0') + ':' + String(clock.minute).padStart(2, '0') + '**.' : 'I could not set the alarm.';
      }
      return 'What time should I set the alarm for?';
    }

    // "open youtube and play X" / "play X on youtube"
    var yt = /(?:open\s+youtube\s+(?:and\s+)?(?:play|search|find)\s+(.+))|(?:(?:play|search)\s+(.+?)\s+(?:on|in)\s+youtube)|(?:youtube\s+(?:play|search)\s+(.+))/i.exec(t);
    if (yt) {
      var q = (yt[1] || yt[2] || yt[3] || '').replace(/^(for|me)\s+/i,'').trim();
      if (!q) q = t.replace(/youtube|open|play|search|find|on|in|for|me/gi,' ').replace(/\s+/g,' ').trim();
      var found = await resolveYouTube(q);
      var yr = B.playYouTube(q, found && found.url);
      var label = found && found.title ? '**' + found.title + '**' : '**' + q + '**';
      return yr.ok ? 'Playing ' + label + ' on YouTube.' : 'I could not open YouTube: ' + (yr.error || 'unknown error') + '. Try saying just “play ' + q + ' on YouTube”.';
    }
    var sp = /(?:open\s+spotify\s+(?:and\s+)?(?:play|search|find)\s+(.+))|(?:(?:play|search)\s+(.+?)\s+(?:on|in)\s+spotify)/i.exec(t);
    if (sp) {
      var q2 = (sp[1] || sp[2] || '').replace(/^(for|me)\s+/i,'').trim();
      var sr = B.playSpotify(q2);
      return sr.ok ? 'Opening Spotify for **' + q2 + '**.' : 'I could not open Spotify: ' + (sr.error || 'unknown error');
    }
    var mapm = /(?:navigate to|directions to|open maps? (?:for|to)?|where is|show me)\s+(.+)/i.exec(t);
    if (mapm && /map|navigate|direction|where is/i.test(low)) {
      var q3 = mapm[1].replace(/^(for|me)\s+/i,'').trim();
      var mr = B.openMaps(q3);
      return mr.ok ? 'Opening Maps for **' + q3 + '**.' : 'I could not open Maps.';
    }

    var open = /^(open|launch|start)\s+(.+)$/i.exec(t);
    if (open) {
      var appName = open[2].replace(/\s+(app|please)$/i, '').trim();
      // handle "open youtube and ..." caught above, but also "open X and do Y"
      var andPlay = /(.+?)\s+and\s+(?:play|search(?: for)?|find)\s+(.+)/i.exec(appName);
      if (andPlay) {
        var app2 = andPlay[1].trim();
        var query = andPlay[2].trim();
        if (/youtube/i.test(app2)) { var f2 = await resolveYouTube(query); var r2 = B.playYouTube(query, f2 && f2.url); return r2.ok ? 'Playing **' + (f2 && f2.title ? f2.title : query) + '** on YouTube.' : 'I could not open YouTube: ' + (r2.error || 'unknown error'); }
        if (/spotify/i.test(app2)) { var r3 = B.playSpotify(query); return r3.ok ? 'Opening Spotify for **' + query + '**.' : 'I could not open Spotify.'; }
        var ro = B.openApp(app2);
        return ro.ok ? 'Opened **' + ro.app + '**. I cannot control inside that app yet, but I opened it for “' + query + '”.' : 'I could not find “' + app2 + '”.';
      }
      var res = B.openApp(appName);
      return res.ok ? 'Opening **' + res.app + '**.' : 'I could not find an app called “' + appName + '” on this device.';
    }

    if (/flash\s?light|torch/i.test(low)) {
      var on = !/off|disable|stop/i.test(low);
      var fr = B.torch(on);
      return fr.ok ? 'Flashlight **' + (on ? 'on' : 'off') + '**.' : 'This device did not expose a flashlight.';
    }

    var vol = /volume\s*(?:to\s*)?(\d{1,3})/i.exec(low);
    if (vol) {
      var vr = B.volume(parseInt(vol[1], 10));
      return vr.ok ? 'Volume set to **' + vol[1] + '%**.' : 'I could not change the volume.';
    }

    if (/battery|device info|status|storage|ram/i.test(low)) {
      return ctx.deviceSummary();
    }

    if (/^(remember|note that|keep in mind)/i.test(low)) {
      var fact = t.replace(/^(remember|note that|keep in mind)\s+(that\s+)?/i, '').trim();
      if (fact) {
        ctx.tool('remember', { fact: fact });
        return 'Stored. I will keep that in mind.';
      }
    }
    if (/what do you remember|my memory|what do you know about me/i.test(low)) {
      var facts = (ctx.facts || []);
      if (!facts.length) return 'My memory about you is empty so far. Say “remember that…” and I will start building it.';
      return 'Here is what I have:\n\n' + facts.map(function (f) { return '- ' + f; }).join('\n');
    }
    if (/^(add (a )?note|note:)/i.test(low)) {
      var note = t.replace(/^(add (a )?note:?|note:)\s*/i, '').trim();
      if (note) { ctx.tool('note', { text: note }); return 'Note saved.'; }
    }
    if (/^(add (a )?task|todo:)/i.test(low)) {
      var task = t.replace(/^(add (a )?task:?|todo:)\s*/i, '').trim();
      if (task) { ctx.tool('task', { text: task }); return 'Task added.'; }
    }

    var pct = /(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/i.exec(t);
    if (pct) {
      var pv = (parseFloat(pct[1]) / 100) * parseFloat(pct[2]);
      return '**' + (Math.round(pv * 100) / 100) + '**';
    }
    var math = /^(?:what is|calc(?:ulate)?|compute|solve)?\s*([-+*/().\d\s×x÷^%]+)$/i.exec(t);
    if (math && /[\d]/.test(math[1])) {
      var mv = safeMath(math[1]);
      if (mv !== null) return '**' + mv + '**';
    }

    if (/thank/i.test(low)) return 'Always.';
    if (/joke/i.test(low)) {
      var jokes = [
        'I would tell you a UDP joke, but you might not get it.',
        'There are two hard problems in computing: cache invalidation, naming things, and off-by-one errors.',
        'I asked the vacuum cleaner to improve its attitude. It just sucked.',
        'Why do programmers prefer dark mode? Because light attracts bugs.'
      ];
      return jokes[Math.floor(Math.random() * jokes.length)];
    }

    var hint = ctx.hasKey
      ? 'My cloud brains are unreachable right now, so I am running on my local fallback.'
      : 'I am offline-only right now — no free brain key is connected.';
    return hint + '\n\nI can still handle device actions, memory, timers, alarms, maths, time and notes. For open-ended reasoning, add a free key in **Settings → Brain** (Gemini and Groq Cloud both have generous free tiers; xAI Grok also works with an xAI key).';
  }

  async function resolveYouTube(query) {
    var q = String(query || '').trim();
    if (!q) return null;
    var B = window.EvoxaBridge;
    var UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

    function fromHtml(body) {
      var re = /"videoId":"([A-Za-z0-9_-]{11})"/g;
      var m;
      while ((m = re.exec(body))) {
        var id = m[1];
        if (!id || id.length !== 11) continue;
        var idx = body.indexOf('"videoId":"' + id + '"');
        var chunk = idx >= 0 ? body.slice(idx, idx + 1600) : '';
        var title = '';
        var tm = /"title":\{"runs":\[\{"text":"([^"]+)"/.exec(chunk);
        if (tm) title = tm[1].replace(/\\u0026/g, '&').replace(/\\"/g, '"');
        return { id: id, url: 'https://www.youtube.com/watch?v=' + id + '&autoplay=1', title: title };
      }
      return null;
    }

    // 1) YouTube's own results page — most reliable and needs no API key.
    var ytUrls = [
      'https://m.youtube.com/results?search_query=' + encodeURIComponent(q) + '&hl=en&gl=US',
      'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) + '&hl=en&gl=US&bpctr=9999999999&has_verified=1'
    ];
    for (var i = 0; i < ytUrls.length; i++) {
      try {
        var r = await B.http({ url: ytUrls[i], headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9' } });
        if (r && r.status >= 200 && r.status < 400 && r.body) {
          var hit = fromHtml(String(r.body));
          if (hit) return hit;
        }
      } catch (e) {}
    }

    // 2) Piped public instances (JSON, no key).
    var piped = ['https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://api.piped.private.coffee'];
    for (var p = 0; p < piped.length; p++) {
      try {
        var rp = await B.http({
          url: piped[p] + '/search?q=' + encodeURIComponent(q) + '&filter=videos',
          headers: { 'Accept': 'application/json', 'User-Agent': UA }
        });
        if (rp && rp.status === 200 && rp.body) {
          var j = JSON.parse(rp.body);
          var items = j.items || [];
          for (var k = 0; k < items.length; k++) {
            var u = items[k].url || items[k].videoId || '';
            var idm = u.match(/(?:v=|\/)([A-Za-z0-9_-]{11})/);
            if (idm) return { id: idm[1], url: 'https://www.youtube.com/watch?v=' + idm[1] + '&autoplay=1', title: items[k].title || '' };
          }
        }
      } catch (e) {}
    }

    // 3) Search engine fallback.
    try {
      var rd = await B.http({
        url: 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q + ' site:youtube.com/watch'),
        headers: { 'User-Agent': UA }
      });
      var bd = String((rd && rd.body) || '');
      var md = bd.match(/(?:youtube\.com%2Fwatch%3Fv%3D|youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
      if (md) return { id: md[1], url: 'https://www.youtube.com/watch?v=' + md[1] + '&autoplay=1' };
    } catch (e) {}

    return null;
  }

  // ---------------------------------------------------------------- testing

  async function testProvider(id, settings) {
    if (typeof window !== 'undefined' && window.EvoxaAgentBrains && window.EvoxaAgentBrains.isAgentBrainId(id)) {
      return window.EvoxaAgentBrains.testConnection(id);
    }
    var def = PROVIDERS[id];
    var custom = null;
    if (id.indexOf('custom') === 0) {
      var cs = customEntries(settings).filter(function (c) { return c.id === id; });
      custom = cs[0] || null;
      if (!custom) return { ok: false, error: 'Endpoint not configured.' };
      if (!def) def = { label: custom.label, short: custom.label, defaultModel: custom.model, keyless: !custom.key };
    }
    if (!def) return { ok: false, error: 'Unknown provider.' };
    var key = custom ? custom.key : String((settings.keys && settings.keys[id]) || '').trim();
    if (!key && !def.keyless && !custom) return { ok: false, error: 'Add a key first.' };
    var model = custom ? custom.model
      : (settings.models && settings.models[id]) || def.defaultModel;
    var system = 'Reply with exactly: EVOXA ONLINE';
    var messages = [{ role: 'user', content: 'Ping.' }];
    try {
      var out;
      if (id === 'gemini') {
        out = await streamGemini({ id: id, key: key, model: model }, system, messages, null,
          { temperature: 0, maxTokens: 64 }, function () { });
      } else {
        out = await streamOpenAi({ id: id, key: key, model: model, keyless: !!def.keyless, baseUrl: def.baseUrl || (custom && custom.baseUrl) || '' }, id, system, messages, null,
          { temperature: 0, maxTokens: 256, _isTest: true }, function () { });
      }
      return { ok: true, text: String(out.text || '').slice(0, 80), model: model };
    } catch (e) {
      var msg = String(e && e.message || e);
      if (/no connection/i.test(msg) || /Failed to fetch|NetworkError|socket|timeout/i.test(msg)) {
        msg = 'Cannot reach the provider. Check internet, VPN/private DNS/firewall, and that this app has network access.';
      }
      return { ok: false, error: msg };
    }
  }

  window.EvoxaAI = {
    PROVIDERS: PROVIDERS,
    TOOL_HELP: TOOL_HELP,
    chain: providerChain,
    readyLocalModels: readyLocalModels,
    resolveLocalConfig: resolveLocalConfig,
    registerCustom: registerCustom,
    customEntries: customEntries,
    stream: streamChat,
    extractTools: extractTools,
    buildCompactLocalSystem: buildCompactLocalSystem,
    compactToolResultsMessage: compactToolResultsMessage,
    executeTools: executeTools,
    toolResultsMessage: toolResultsMessage,
    webSearch: webSearch,
    resolveYouTube: resolveYouTube,
    offline: offlineAnswer,
    test: testProvider,
    health: function () { return JSON.parse(JSON.stringify(providerHealth)); },
    parseDuration: parseDuration,
    parseClock: parseClock,
    safeMath: safeMath
  };
})();
