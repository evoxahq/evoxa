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
    'web_search {"query":"…"} — live web/news/weather search',
    'remember {"fact":"…"} — store a long-term fact about the user',
    'forget {"fact":"…"} — remove a stored fact',
    'note {"text":"…"} — add a note',
    'task {"text":"…"} — add a to-do',
    'copy {"text":"…"} — copy to clipboard',
    'share {"text":"…"} — share text via Android share sheet',
    'vibrate {"ms":30} — haptic pulse'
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

  function supportsImage(provider, model) {
    if (provider === 'gemini') return true;
    if (provider === 'groq') return /scout|maverick|vision/i.test(model);
    if (provider === 'openrouter') return /gemini|vision|vl|llama-4|pixtral/i.test(model);
    return false;
  }

  function providerChain(settings, needsVision) {
    var keys = settings.keys || {};
    var order = settings.provider && settings.provider !== 'auto'
      ? [settings.provider].concat(Object.keys(PROVIDERS))
      : ['groq', 'gemini', 'cerebras', 'openrouter', 'mistral', 'evoxa'];
    var seen = {};
    var out = [];
    order.forEach(function (id) {
      if (seen[id] || !PROVIDERS[id]) return;
      seen[id] = true;
      var def = PROVIDERS[id];
      var key = String(keys[id] || '').trim();
      if (!key && !def.keyless) return;
      var model = String((settings.models && settings.models[id]) || def.defaultModel || '').trim();
      if (needsVision && !supportsImage(id, model)) return;
      out.push({ id: id, key: key, model: model, keyless: !!def.keyless });
    });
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

  function parseSseLine(line, handler) {
    if (!line || line.charAt(0) === ':') return;
    var payload = line.indexOf('data:') === 0 ? line.slice(5).trim() : line.trim();
    if (!payload || payload === '[DONE]') return;
    try { handler(JSON.parse(payload)); } catch (e) { }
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
    var reasoning = '';
    return window.EvoxaBridge.http({
      url: url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      onLine: function (line) {
        parseSseLine(line, function (data) {
          if (!data.candidates) return;
          var parts = (data.candidates[0].content && data.candidates[0].content.parts) || [];
          for (var i = 0; i < parts.length; i++) {
            if (parts[i].text) { text += parts[i].text; onDelta(parts[i].text); }
          }
        });
      }
    }).then(function (res) {
      if (res.status >= 400 || res.error) {
        throw new Error(normalizeError(res.status, res.body || res.error));
      }
      if (!text && res.body) text = extractGeminiBody(res.body);
      if (!text) throw new Error('Gemini returned an empty response.');
      return { text: text, provider: 'gemini', model: cfg.model };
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
      cerebras: 'https://api.cerebras.ai/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
      mistral: 'https://api.mistral.ai/v1/chat/completions'
    };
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
      // GPT-OSS is a reasoning model: max_tokens can be consumed entirely by
      // hidden reasoning, leaving an empty answer. Ask for low effort, hide the
      // reasoning, and use the modern token parameter.
      body.max_completion_tokens = settings.maxTokens || 1600;
      body.include_reasoning = false;
      if (/gpt-oss/i.test(cfg.model)) body.reasoning_effort = 'low';
    } else {
      body.max_tokens = settings.maxTokens || 1600;
    }

    var text = '';
    return window.EvoxaBridge.http({
      url: urls[provider],
      method: 'POST',
      headers: headers,
      body: JSON.stringify(body),
      onLine: function (line) {
        parseSseLine(line, function (data) {
          var delta = data.choices && data.choices[0] && data.choices[0].delta;
          if (delta && delta.reasoning) reasoning += delta.reasoning;
          var piece = delta && (delta.content || '');
          if (piece) { text += piece; onDelta(piece); }
        });
      }
    }).then(function (res) {
      if (res.status >= 400 || res.error) {
        throw new Error(normalizeError(res.status, res.body || res.error));
      }
      if (!text && res.body) {
        try {
          var j = JSON.parse(res.body);
          text = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
        } catch (e) { }
      }
      if (!text) {
        if (reasoning) throw new Error('The model spent its whole reply on reasoning. Try again or pick a non-reasoning model.');
        throw new Error('Provider returned an empty response.');
      }
      return { text: text, provider: provider, model: cfg.model };
    });
  }

  function cancelledError() {
    var e = new Error('cancelled');
    e.cancelled = true;
    return e;
  }

  function isStopped(opts) {
    return !!(opts && opts.isCancelled && opts.isCancelled());
  }

  async function streamChat(opts) {
    var settings = opts.settings;
    var chain = providerChain(settings, !!opts.image);
    if (!chain.length) {
      throw new Error(settings.provider === 'auto'
        ? 'No free brain connected yet.'
        : 'That provider has no API key configured.');
    }
    var errors = [];
    for (var i = 0; i < chain.length; i++) {
      if (isStopped(opts)) throw cancelledError();
      var cfg = chain[i];
      if (opts.onProvider) opts.onProvider(cfg);
      try {
        var out;
        if (cfg.id === 'gemini') {
          out = await streamGemini(cfg, opts.system, opts.messages, opts.image, settings, opts.onDelta);
        } else {
          out = await streamOpenAi(cfg, cfg.id, opts.system, opts.messages, opts.image, settings, opts.onDelta);
        }
        if (isStopped(opts)) throw cancelledError();
        return out;
      } catch (e) {
        // A STOP must not fall through to the next provider.
        if (isStopped(opts) || e.cancelled) throw cancelledError();
        errors.push(PROVIDERS[cfg.id].short + ': ' + e.message);
        if (opts.onStatus) opts.onStatus(e.message);
      }
    }
    throw new Error(errors.join(' · ') || 'All brains failed.');
  }

  // ------------------------------------------------------------------ tools

  var TOOL_RE = /<tool\s+name=["']?([a-z_]+)["']?\s*>([\s\S]*?)<\/tool>/gi;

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
    clean = clean.replace(/\n{3,}/g, '\n\n').trim();
    return { text: clean, calls: calls };
  }

  async function executeTools(calls, ctx) {
    var results = [];
    for (var i = 0; i < calls.length; i++) {
      var c = calls[i];
      var result;
      try {
        result = await ctx.tool(c.name, c.args || {});
      } catch (e) {
        result = { ok: false, error: String(e.message || e) };
      }
      results.push({ name: c.name, args: c.args, result: result });
      if (ctx.onTool) ctx.onTool(c.name, c.args, result);
    }
    return results;
  }

  function toolResultsMessage(results) {
    var lines = ['TOOL RESULTS (real output from the device — use it, do not repeat raw JSON unless asked):'];
    results.forEach(function (r) {
      lines.push('- ' + r.name + ': ' + JSON.stringify(r.result));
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

  async function webSearch(query) {
    var qq = String(query || '').trim();
    if (!qq) return { ok: false, error: 'empty query' };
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

    if (!results.length) return { ok: false, error: 'No live results. Answer from your own knowledge and say it may be outdated.' };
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
      return 'Even offline I can:\n\n- Control device functions: apps, flashlight, volume, alarms, timers, reminders, media, notifications, sharing.\n- Remember facts, notes and tasks.\n- Do maths, dates and quick lookups from memory.\n\nWith a free API key (Gemini, Groq, Cerebras, OpenRouter or Mistral) I gain full reasoning, coding, vision and live web search. Add one in **Settings → Brain**.';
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
    return hint + '\n\nI can still handle device actions, memory, timers, alarms, maths, time and notes. For open-ended reasoning, add a free key in **Settings → Brain** (Gemini and Groq both have generous free tiers).';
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
    var def = PROVIDERS[id];
    var key = String((settings.keys && settings.keys[id]) || '').trim();
    if (!key && !def.keyless) return { ok: false, error: 'Add a key first.' };
    var model = (settings.models && settings.models[id]) || def.defaultModel;
    var system = 'Reply with exactly: EVOXA ONLINE';
    var messages = [{ role: 'user', content: 'Ping.' }];
    try {
      var out;
      if (id === 'gemini') {
        out = await streamGemini({ id: id, key: key, model: model }, system, messages, null,
          { temperature: 0, maxTokens: 64 }, function () { });
      } else {
        out = await streamOpenAi({ id: id, key: key, model: model, keyless: !!def.keyless }, id, system, messages, null,
          { temperature: 0, maxTokens: 256 }, function () { });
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
    stream: streamChat,
    extractTools: extractTools,
    executeTools: executeTools,
    toolResultsMessage: toolResultsMessage,
    webSearch: webSearch,
    resolveYouTube: resolveYouTube,
    offline: offlineAnswer,
    test: testProvider,
    parseDuration: parseDuration,
    parseClock: parseClock,
    safeMath: safeMath
  };
})();
