/*
 * EVOXA 10.1 — Unified Agent Brain Providers Layer (Non-Coding Assistant Integration)
 * Connects OpenCode, Google Antigravity (agy), OpenAI Codex, and Anthropic Claude Code
 * strictly as EVOXA intelligence backends via Keystore-backed native capabilities.
 * Zero coding UI, zero GPL code, strict non-coding tool firewall.
 */
(function () {
  'use strict';

  var SESSION_STORAGE_KEY = 'evoxa_agent_brain_sessions_v1';

  var FORBIDDEN_CODING_TOOLS = {
    bash: 1, sh: 1, shell: 1, exec: 1, run_command: 1, terminal: 1,
    write_file: 1, edit_file: 1, multiedit: 1, patch: 1, apply_patch: 1,
    delete_file: 1, read_file: 1, list_dir: 1, glob: 1, grep: 1,
    git: 1, git_commit: 1, git_push: 1, notebookedit: 1
  };

  var CATALOG = {
    opencode: {
      id: 'opencode',
      label: 'OpenCode',
      short: 'OpenCode',
      glyph: 'OC',
      sub: 'OpenCode AI brain (Server HTTP/SSE or CLI)',
      defaultMode: 'remote_server',
      defaultModel: 'anthropic/claude-sonnet-4',
      defaultEndpoint: 'http://127.0.0.1:4096',
      models: ['anthropic/claude-sonnet-4', 'openai/gpt-5', 'google/gemini-2.5-pro'],
      modes: [
        { value: 'remote_server', label: 'OpenCode HTTP/SSE Server (Recommended)' },
        { value: 'local_cli', label: 'Local CLI (Termux/glibc bridge)' }
      ],
      privacy: 'Sends only EVOXA conversation turns to your configured OpenCode server or local binary. Secret password/token stays in Android Keystore.',
      accountHint: 'Supports your connected OpenCode server auth or provider session.'
    },
    antigravity: {
      id: 'antigravity',
      label: 'Google Antigravity (agy)',
      short: 'Antigravity',
      glyph: 'AG',
      sub: 'Gemini / Antigravity reasoning brain',
      defaultMode: 'gemini_api',
      defaultModel: 'gemini-2.5-pro',
      defaultEndpoint: 'http://127.0.0.1:4190',
      models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
      modes: [
        { value: 'gemini_api', label: 'Gemini API Mode (Recommended on Android)' },
        { value: 'api_bridge', label: 'Antigravity HTTP Bridge (Self-hosted)' },
        { value: 'local_cli', label: 'Local CLI (agy)' }
      ],
      privacy: 'Uses your own Gemini API key, HTTP bridge, or local CLI configuration stored in Android Keystore. Never accesses unrelated app data.',
      accountHint: 'Gemini API key free/paid tier or connected agy bridge session.'
    },
    codex: {
      id: 'codex',
      label: 'OpenAI Codex',
      short: 'Codex',
      glyph: 'CX',
      sub: 'Codex app-server WebSocket or OpenAI API brain',
      defaultMode: 'openai_api',
      defaultModel: 'gpt-5-codex',
      defaultEndpoint: 'ws://127.0.0.1:4500',
      models: ['gpt-5-codex', 'gpt-5', 'o4-mini', 'gpt-4.1'],
      modes: [
        { value: 'openai_api', label: 'OpenAI API Mode (Recommended on Android)' },
        { value: 'ws_app_server', label: 'Codex App-Server (WebSocket)' },
        { value: 'local_cli', label: 'Local CLI (codex)' }
      ],
      privacy: 'Uses your own OpenAI credential or remote Codex app-server token stored in Android Keystore. File edits and shell approvals are automatically declined.',
      accountHint: 'Supports ChatGPT/Codex app-server session or OpenAI API key.'
    },
    claude_code: {
      id: 'claude_code',
      label: 'Anthropic Claude Code',
      short: 'Claude Code',
      glyph: 'CC',
      sub: 'Claude Agent SDK gateway or Anthropic Messages brain',
      defaultMode: 'anthropic_api',
      defaultModel: 'claude-sonnet-4-20250514',
      defaultEndpoint: '',
      models: ['claude-sonnet-4-20250514', 'claude-opus-4-1-20250805', 'claude-3-7-sonnet-20250219'],
      modes: [
        { value: 'anthropic_api', label: 'Anthropic API Mode (Recommended on Android)' },
        { value: 'api_bridge', label: 'Claude Agent SDK HTTP Gateway' },
        { value: 'local_cli', label: 'Local CLI (claude)' }
      ],
      privacy: 'Stores Anthropic API key / setup token strictly in Android Keystore. Runs with coding/bash/edit tools disabled inside EVOXA.',
      accountHint: 'Supports Anthropic API key, Claude Pro/Max gateway, or local claude CLI.'
    }
  };

  var IDS = ['opencode', 'antigravity', 'codex', 'claude_code'];
  var cachedStatuses = {};
  var cachedList = null;

  function bridge() {
    return (typeof window !== 'undefined' && window.EvoxaBridge) ? window.EvoxaBridge : null;
  }

  function isAgentBrainId(id) {
    return !!CATALOG[String(id || '')];
  }

  function isForbiddenCodingTool(name) {
    var k = String(name || '').toLowerCase().trim();
    return !!FORBIDDEN_CODING_TOOLS[k];
  }

  function stripAnsiAndFraming(text) {
    var s = String(text == null ? '' : text);
    // Strip ANSI escape sequences and carriage control characters cleanly
    s = s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
         .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
         .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    return s;
  }

  // ---------------- Thread-to-Provider Session Mapping (No Secrets) ----------------

  function loadSessionMap() {
    try {
      if (typeof localStorage === 'undefined') return {};
      var raw = localStorage.getItem(SESSION_STORAGE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveSessionMap(map) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(map || {}));
    } catch (_) { }
  }

  function getThreadSession(threadId, providerId) {
    var tid = String(threadId || 'default');
    var pid = String(providerId || '');
    var map = loadSessionMap();
    return (map[tid] && map[tid][pid]) ? String(map[tid][pid]) : '';
  }

  function setThreadSession(threadId, providerId, sessionId) {
    var tid = String(threadId || 'default');
    var pid = String(providerId || '');
    var sid = String(sessionId || '').trim();
    if (!pid || !sid) return;
    var map = loadSessionMap();
    if (!map[tid] || typeof map[tid] !== 'object') map[tid] = {};
    map[tid][pid] = sid;
    saveSessionMap(map);
  }

  function resetThreadSession(threadId, providerId) {
    var tid = String(threadId || 'default');
    var map = loadSessionMap();
    if (providerId) {
      if (map[tid]) delete map[tid][String(providerId)];
    } else {
      delete map[tid];
    }
    saveSessionMap(map);
  }

  function clearThreadSessions(threadId) {
    resetThreadSession(threadId, null);
  }

  function clearProviderSessions(providerId) {
    var pid = String(providerId || '');
    var map = loadSessionMap();
    Object.keys(map).forEach(function (tid) {
      if (map[tid] && map[tid][pid]) delete map[tid][pid];
    });
    saveSessionMap(map);
  }

  // ---------------- Native Capability Bridge Calls ----------------

  function defaultStatus(id) {
    var c = CATALOG[id] || { id: id, label: id, defaultMode: 'server', defaultModel: '', defaultEndpoint: '' };
    return {
      id: id,
      displayName: c.label,
      category: 'agent_brain',
      enabled: false,
      ready: false,
      status: 'not_configured',
      mode: c.defaultMode,
      model: c.defaultModel,
      endpointUrl: c.defaultEndpoint,
      cliPath: '',
      hasSecret: false,
      runtimeCompatible: false,
      compatNote: 'Not configured yet.',
      accountNote: c.accountHint || '',
      error: '',
      capabilities: {
        streaming: true,
        multiTurnSession: true,
        toolsViaEvoxaBroker: true,
        cancelable: true
      }
    };
  }

  function listStatus(forceRefresh) {
    if (!forceRefresh && cachedList) return cachedList;
    var B = bridge();
    if (B && typeof B.capability === 'function') {
      try {
        var res = B.capability('brain_list_status', {});
        if (res && res.ok && res.data && Array.isArray(res.data.providers)) {
          cachedStatuses = {};
          res.data.providers.forEach(function (st) {
            if (st && st.id) cachedStatuses[st.id] = st;
          });
          cachedList = res.data.providers.slice();
          return cachedList;
        }
      } catch (_) { }
    }
    cachedList = IDS.map(function (id) { return cachedStatuses[id] || defaultStatus(id); });
    return cachedList;
  }

  function getStatus(providerId, forceRefresh) {
    var list = listStatus(!!forceRefresh);
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].id === providerId) return list[i];
    }
    return defaultStatus(providerId);
  }

  function isReady(providerId, forceRefresh) {
    var st = getStatus(providerId, !!forceRefresh);
    return !!(st && st.enabled && st.ready && st.status === 'ready');
  }

  function configure(providerId, cfg) {
    if (!isAgentBrainId(providerId)) return { ok: false, error: 'Unknown agent brain: ' + providerId };
    var B = bridge();
    if (!B || typeof B.capability !== 'function') {
      return { ok: false, error: 'Native Android capability bridge required to store encrypted credentials and inspect runtime.' };
    }
    var payload = Object.assign({}, cfg || {}, { provider: providerId });
    var res = B.capability('brain_configure', payload);
    cachedList = null;
    if (res && res.ok && res.data && res.data.status) {
      cachedStatuses[providerId] = res.data.status;
    } else {
      listStatus(true);
    }
    return res || { ok: false, error: 'Failed to save configuration' };
  }

  function disconnect(providerId) {
    if (!isAgentBrainId(providerId)) return { ok: false, error: 'Unknown agent brain: ' + providerId };
    clearProviderSessions(providerId);
    var B = bridge();
    var res = (B && typeof B.capability === 'function')
      ? B.capability('brain_disconnect', { provider: providerId })
      : { ok: false, error: 'Native bridge unavailable' };
    cachedList = null;
    listStatus(true);
    return res;
  }

  function testConnection(providerId) {
    if (!isAgentBrainId(providerId)) return { ok: false, error: 'Unknown agent brain: ' + providerId };
    var B = bridge();
    if (!B || typeof B.capability !== 'function') {
      return { ok: false, error: 'Native Android capability bridge unavailable.' };
    }
    var res = B.capability('brain_test', { provider: providerId });
    cachedList = null;
    listStatus(true);
    if (res && res.ok && res.data && res.data.test) return res.data.test;
    return { ok: false, error: (res && (res.message || res.error)) || 'Connection test failed.' };
  }

  // ---------------- Async Streaming Execution + EVOXA Tool Filtering ----------------

  function extractLatestPrompt(messages) {
    var arr = Array.isArray(messages) ? messages : [];
    for (var i = arr.length - 1; i >= 0; i--) {
      if (arr[i] && arr[i].role === 'user') return String(arr[i].content || '');
    }
    return '';
  }

  function makeBrainError(msg, opts) {
    var e = new Error(String(msg || 'Agent brain error'));
    opts = opts || {};
    e.streamStatus = opts.streamStatus || 'provider_error';
    e.partialText = opts.partialText || '';
    e.cancelled = !!opts.cancelled;
    e.provider = opts.provider || '';
    e.model = opts.model || '';
    return e;
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function streamTurn(cfg, opts) {
    opts = opts || {};
    var B = bridge();
    if (!B || typeof B.capability !== 'function') {
      throw makeBrainError('Native bridge unavailable for agent brain execution.', { provider: cfg.id });
    }
    var st = getStatus(cfg.id, true);
    if (!st.enabled) {
      throw makeBrainError((CATALOG[cfg.id] ? CATALOG[cfg.id].label : cfg.id) + ' is disabled in Settings.', { provider: cfg.id });
    }
    if (!st.ready) {
      throw makeBrainError(st.error || st.compatNote || (CATALOG[cfg.id].label + ' is not ready yet.'), { provider: cfg.id });
    }

    var threadId = String(opts.threadId || 'default');
    var sessionId = String(opts.sessionId || getThreadSession(threadId, cfg.id) || '');
    var messages = Array.isArray(opts.messages) ? opts.messages : [];
    var prompt = opts.prompt || extractLatestPrompt(messages);

    var startRes = B.capability('brain_start_turn', {
      provider: cfg.id,
      model: cfg.model || st.model || '',
      system: String(opts.system || ''),
      prompt: prompt,
      messages: messages,
      history: messages,
      sessionId: sessionId,
      providerSessionId: sessionId,
      threadId: threadId,
      image: opts.image || '',
      maxTokens: (opts.settings && opts.settings.maxTokens) || 2048,
      temperature: (opts.settings && opts.settings.temperature != null) ? opts.settings.temperature : 0.7
    });

    if (!startRes || !startRes.ok || !startRes.data || !startRes.data.turnId) {
      throw makeBrainError((startRes && (startRes.message || startRes.error)) || 'Failed to start agent brain turn.', {
        provider: cfg.id,
        model: cfg.model || st.model
      });
    }

    var turnId = startRes.data.turnId;
    var accText = '';
    var confirmedModel = cfg.model || st.model || '';
    var confirmedSession = sessionId;
    var collectedTools = [];
    var blockedTools = [];
    var usage = null;
    var lastState = '';
    var pollMs = Math.max(15, Number(opts.pollIntervalMs) || 45);
    var deadline = Date.now() + Math.max(15000, Number(opts.timeoutMs) || 120000);

    while (true) {
      if (opts.isCancelled && opts.isCancelled()) {
        try { B.capability('brain_cancel_turn', { turnId: turnId }); } catch (_) { }
        throw makeBrainError('Cancelled', {
          cancelled: true,
          streamStatus: 'cancelled',
          partialText: accText,
          provider: cfg.id,
          model: confirmedModel
        });
      }
      if (Date.now() > deadline) {
        try { B.capability('brain_cancel_turn', { turnId: turnId }); } catch (_) { }
        throw makeBrainError('Agent brain response timed out.', {
          streamStatus: 'timeout',
          partialText: accText,
          provider: cfg.id,
          model: confirmedModel
        });
      }

      var poll = B.capability('brain_poll_turn', { turnId: turnId });
      if (!poll || !poll.ok || !poll.data || !poll.data.turn) {
        throw makeBrainError((poll && (poll.message || poll.error)) || 'Lost contact with agent brain turn.', {
          partialText: accText,
          provider: cfg.id,
          model: confirmedModel
        });
      }

      var t = poll.data.turn;
      if (t.confirmedModel) confirmedModel = t.confirmedModel;
      if (t.providerSessionId) {
        confirmedSession = t.providerSessionId;
        setThreadSession(threadId, cfg.id, confirmedSession);
      }
      if (t.usage) usage = t.usage;

      if (t.state && t.state !== lastState) {
        lastState = t.state;
        if (opts.onStatus) {
          try { opts.onStatus(t.statusText || t.state, t.state); } catch (_) { }
        }
      }

      if (t.delta) {
        var cleanChunk = stripAnsiAndFraming(t.delta);
        if (cleanChunk) {
          accText += cleanChunk;
          if (opts.onDelta) {
            try { opts.onDelta(cleanChunk); } catch (_) { }
          }
        }
      }

      if (Array.isArray(t.toolRequests) && t.toolRequests.length) {
        t.toolRequests.forEach(function (tr) {
          if (!tr || !tr.name) return;
          var tn = String(tr.name).trim().toLowerCase();
          if (isForbiddenCodingTool(tn)) {
            blockedTools.push(tn);
          } else {
            collectedTools.push({ name: tn, args: tr.args || {} });
          }
        });
      }

      if (t.done) {
        if (t.state === 'cancelled') {
          throw makeBrainError('Cancelled', {
            cancelled: true,
            streamStatus: 'cancelled',
            partialText: accText,
            provider: cfg.id,
            model: confirmedModel
          });
        }
        if (t.state === 'failed' || t.error) {
          var finalSnap = accText || stripAnsiAndFraming(t.fullText || '');
          throw makeBrainError(t.error || 'Agent brain execution failed.', {
            partialText: finalSnap,
            provider: cfg.id,
            model: confirmedModel
          });
        }
        if (!accText && t.fullText) {
          accText = stripAnsiAndFraming(t.fullText);
          if (accText && opts.onDelta) {
            try { opts.onDelta(accText); } catch (_) { }
          }
        }
        break;
      }
      await sleepMs(pollMs);
    }

    if (blockedTools.length) {
      accText += (accText ? '\n\n' : '') + '_Blocked disallowed workspace/shell tool call (' + blockedTools.join(', ') + '). EVOXA assistant permits only verified EVOXA capabilities._';
    }

    return {
      text: accText,
      provider: cfg.id,
      model: confirmedModel,
      sessionId: confirmedSession,
      toolRequests: collectedTools,
      blockedTools: blockedTools,
      usage: usage,
      streamStatus: 'completed',
      sawDone: true
    };
  }

  // ---------------- Explicit Multi-Brain Verification Helper ----------------

  function detectExplicitCompareRequest(text) {
    var s = String(text || '').trim();
    var m = /\b(?:compare(?:\s+answers?)?(?:\s+(?:from|with|across))?\s+(?:two|2|multiple)\s+brains?|cross[- ]?check\s+(?:this\s+)?with\s+another\s+brain|verify\s+(?:across|with)\s+(?:two|multiple)\s+brains?)\b/i.exec(s);
    if (!m) return { requested: false, cleanPrompt: s };
    var cleaned = s.replace(m[0], '').replace(/^[\s:,-]+|[\s:,-]+$/g, '').trim() || s;
    return { requested: true, cleanPrompt: cleaned };
  }

  async function compareAndReconcile(opts) {
    opts = opts || {};
    var AI = (typeof window !== 'undefined' && window.EvoxaAI) ? window.EvoxaAI : null;
    if (!AI || typeof AI.chain !== 'function' || typeof AI.stream !== 'function') {
      throw new Error('EvoxaAI required for multi-brain verification');
    }
    var settings = opts.settings || {};
    var available = AI.chain(Object.assign({}, settings, { provider: 'auto' }), false);
    if (available.length < 2) {
      return {
        ok: false,
        reason: 'Connect at least two ready brains (cloud, local, or agent brain) to run multi-brain comparison.'
      };
    }
    var picks = Array.isArray(opts.providers) && opts.providers.length >= 2
      ? opts.providers.slice(0, 2)
      : available.slice(0, 2);

    var researchEvidence = null;
    if (typeof opts.researchToolFn === 'function') {
      try {
        researchEvidence = await opts.researchToolFn('web_research', { query: opts.prompt });
      } catch (_) { }
    }
    var groundedPrompt = opts.prompt;
    if (researchEvidence && researchEvidence.ok && researchEvidence.directAnswer) {
      groundedPrompt += '\n\n[VERIFIED WEB EVIDENCE FOR RECONCILIATION — prioritize verified sources over memory guesses]:\n' +
        String(researchEvidence.directAnswer).slice(0, 1200);
    }

    var results = [];
    for (var i = 0; i < picks.length; i++) {
      if (opts.isCancelled && opts.isCancelled()) break;
      var c = picks[i];
      try {
        var r = await AI.stream({
          settings: Object.assign({}, settings, { provider: c.id, routingPolicy: 'manual' }),
          system: opts.system || 'Be factual, concise, and cite verified sources when present.',
          messages: [{ role: 'user', content: groundedPrompt }],
          threadId: (opts.threadId || 'cmp') + ':' + c.id,
          onDelta: function () { },
          isCancelled: opts.isCancelled
        });
        results.push({ id: c.id, model: r.model || c.model || c.id, ok: true, text: r.text || '' });
      } catch (e) {
        results.push({ id: c.id, model: c.model || c.id, ok: false, error: (e && e.message) || 'Unavailable' });
      }
    }

    var okRes = results.filter(function (x) { return x.ok; });
    if (!okRes.length) {
      return { ok: false, reason: 'Selected brains could not complete comparison.', results: results };
    }

    var lines = ['### Multi-Brain Verification'];
    if (researchEvidence && researchEvidence.ok && Array.isArray(researchEvidence.results) && researchEvidence.results.length) {
      lines.push('> **Primary Verification Priority:** Verified web/tool evidence was retrieved and takes precedence over model guesses.');
    }
    results.forEach(function (r) {
      var lbl = (CATALOG[r.id] && CATALOG[r.id].label) || (AI.PROVIDERS[r.id] && AI.PROVIDERS[r.id].label) || r.id;
      if (r.ok) {
        lines.push('**' + lbl + '** (`' + r.model + '`)\n' + r.text.trim());
      } else {
        lines.push('**' + lbl + '**: _Unavailable (' + r.error + ')_');
      }
    });
    return {
      ok: true,
      results: results,
      evidence: researchEvidence,
      text: lines.join('\n\n')
    };
  }

  window.EvoxaAgentBrains = {
    IDS: IDS,
    CATALOG: CATALOG,
    FORBIDDEN_CODING_TOOLS: FORBIDDEN_CODING_TOOLS,
    isAgentBrainId: isAgentBrainId,
    isForbiddenCodingTool: isForbiddenCodingTool,
    stripAnsiAndFraming: stripAnsiAndFraming,
    getThreadSession: getThreadSession,
    setThreadSession: setThreadSession,
    resetThreadSession: resetThreadSession,
    clearThreadSessions: clearThreadSessions,
    clearProviderSessions: clearProviderSessions,
    listStatus: listStatus,
    getStatus: getStatus,
    isReady: isReady,
    configure: configure,
    disconnect: disconnect,
    testConnection: testConnection,
    streamTurn: streamTurn,
    detectExplicitCompareRequest: detectExplicitCompareRequest,
    compareAndReconcile: compareAndReconcile
  };
})();
