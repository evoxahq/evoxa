/* EVOXA 8.0 — Streamable HTTP MCP Client (JSON-RPC 2.0) */
(function () {
  'use strict';

  var PROTOCOL_VERSION = '2024-11-05';
  var DEFAULT_TIMEOUT_MS = 12000;
  var sessions = {};
  var inFlight = {};
  var rpcSeq = 1;
  var logs = [];

  function recordLog(entry) {
    logs.push(Object.assign({ ts: Date.now() }, entry));
    if (logs.length > 40) logs = logs.slice(-40);
  }

  function safeUrl(u) {
    var s = String(u || '').trim();
    return /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(s) ? s : '';
  }

  function sanitizeText(s) {
    return String(s == null ? '' : s)
      .replace(/<\s*\/?\s*(tool|system|assistant|developer)\b[^>]*>/gi, '[filtered-tag]')
      .replace(/\r\n/g, '\n')
      .trim();
  }

  function parseRpcBody(raw) {
    var txt = String(raw || '').trim();
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (e) { }
    // Streamable HTTP servers may reply in SSE format: event: message\ndata: {...}
    var lines = txt.split('\n');
    var lastObj = null;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (l.indexOf('data:') === 0) {
        var chunk = l.slice(5).trim();
        if (chunk && chunk !== '[DONE]') {
          try { lastObj = JSON.parse(chunk); } catch (e2) { }
        }
      }
    }
    return lastObj;
  }

  function buildHeaders(server, session) {
    var h = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'User-Agent': 'Evoxa/8.0 (Android)'
    };
    if (session && session.mcpSessionId) h['Mcp-Session-Id'] = session.mcpSessionId;
    var key = String((server && server.key) || '').trim();
    if (key) {
      if (server.authHeader === 'x-api-key') h['x-api-key'] = key;
      else h['Authorization'] = 'Bearer ' + key;
    }
    return h;
  }

  async function rpc(server, method, params, timeoutMs) {
    var B = window.EvoxaBridge;
    if (!B || !B.http) throw new Error('HTTP bridge unavailable');
    var url = safeUrl(server && server.url);
    if (!url) throw new Error('Invalid MCP endpoint URL');
    var sess = sessions[url] || (sessions[url] = {});
    var id = rpcSeq++;
    var payload = JSON.stringify({
      jsonrpc: '2.0',
      id: id,
      method: method,
      params: params || {}
    });
    var res = await B.http({
      url: url,
      method: 'POST',
      headers: buildHeaders(server, sess),
      body: payload,
      timeout: timeoutMs || DEFAULT_TIMEOUT_MS
    });
    if (res && res.mcpSessionId) sess.mcpSessionId = res.mcpSessionId;
    if (!res || res.error) {
      throw new Error((res && res.error) || 'Network error reaching MCP server');
    }
    if (res.status >= 400) {
      throw new Error('MCP HTTP ' + res.status + (res.body ? ': ' + String(res.body).slice(0, 140) : ''));
    }
    var parsed = parseRpcBody(res.body);
    if (!parsed) throw new Error('Invalid JSON-RPC payload from MCP server');
    if (parsed.error) {
      throw new Error(parsed.error.message || ('MCP RPC error ' + (parsed.error.code || '')));
    }
    sess.lastOkAt = Date.now();
    sess.lastError = '';
    return parsed.result;
  }

  async function initialize(server) {
    var url = safeUrl(server && server.url);
    if (!url) return { ok: false, error: 'Invalid MCP endpoint URL' };
    var t0 = Date.now();
    try {
      var initRes = await rpc(server, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'evoxa', version: '8.0' }
      }, 10000);
      var sess = sessions[url] || (sessions[url] = {});
      sess.serverInfo = (initRes && initRes.serverInfo) || { name: server.name || url };
      sess.protocolVersion = (initRes && initRes.protocolVersion) || PROTOCOL_VERSION;
      var listRes = await rpc(server, 'tools/list', {}, 10000);
      var tools = Array.isArray(listRes && listRes.tools) ? listRes.tools : [];
      sess.tools = tools.map(function (t) {
        return {
          name: String(t.name || ''),
          title: sanitizeText(t.title || t.name || ''),
          description: sanitizeText(t.description || '').slice(0, 360),
          inputSchema: t.inputSchema || { type: 'object', properties: {} }
        };
      }).filter(function (t) { return !!t.name; });
      recordLog({ action: 'initialize', server: url, ok: true, tools: sess.tools.length, ms: Date.now() - t0 });
      return {
        ok: true,
        serverInfo: sess.serverInfo,
        protocolVersion: sess.protocolVersion,
        tools: sess.tools
      };
    } catch (e) {
      var err = String((e && e.message) || e);
      var s2 = sessions[url] || (sessions[url] = {});
      s2.lastError = err;
      recordLog({ action: 'initialize', server: url, ok: false, error: err, ms: Date.now() - t0 });
      return { ok: false, error: err };
    }
  }

  function validateArgs(schema, args) {
    if (!schema || typeof schema !== 'object') return { ok: true };
    args = args && typeof args === 'object' ? args : {};
    var req = Array.isArray(schema.required) ? schema.required : [];
    for (var i = 0; i < req.length; i++) {
      var k = req[i];
      if (args[k] === undefined || args[k] === null || String(args[k]).trim() === '') {
        return { ok: false, error: 'Missing required MCP argument: ' + k };
      }
    }
    var props = schema.properties || {};
    var keys = Object.keys(args);
    for (var j = 0; j < keys.length; j++) {
      var key = keys[j];
      var def = props[key];
      if (!def || !def.type) continue;
      var v = args[key];
      if (def.type === 'string' && typeof v !== 'string') {
        return { ok: false, error: 'Argument "' + key + '" must be a string' };
      }
      if ((def.type === 'number' || def.type === 'integer') && typeof v !== 'number') {
        return { ok: false, error: 'Argument "' + key + '" must be a number' };
      }
      if (def.type === 'boolean' && typeof v !== 'boolean') {
        return { ok: false, error: 'Argument "' + key + '" must be a boolean' };
      }
    }
    return { ok: true };
  }

  async function callTool(server, toolName, args, opts) {
    opts = opts || {};
    if (!server || server.enabled === false) {
      return { ok: false, error: 'MCP server is disabled.' };
    }
    var url = safeUrl(server.url);
    if (!url) return { ok: false, error: 'Invalid MCP endpoint URL.' };
    var tName = String(toolName || '').trim();
    if (!tName) return { ok: false, error: 'MCP tool name required.' };

    var sess = sessions[url];
    if (!sess || !sess.tools) {
      var init = await initialize(server);
      if (!init.ok) return { ok: false, error: init.error };
      sess = sessions[url];
    }

    var schemaObj = null;
    for (var i = 0; i < (sess.tools || []).length; i++) {
      if (sess.tools[i].name === tName) { schemaObj = sess.tools[i]; break; }
    }
    if (!schemaObj && (sess.tools || []).length) {
      return { ok: false, error: 'Unknown MCP tool "' + tName + '" on ' + (server.name || url) };
    }
    if (schemaObj && schemaObj.inputSchema) {
      var val = validateArgs(schemaObj.inputSchema, args || {});
      if (!val.ok) return { ok: false, error: val.error };
    }

    var dedupeKey = url + '|' + tName + '|' + JSON.stringify(args || {});
    if (inFlight[dedupeKey]) return await inFlight[dedupeKey];

    var t0 = Date.now();
    var p = (async function () {
      try {
        var res = await rpc(server, 'tools/call', { name: tName, arguments: args || {} }, opts.timeoutMs || DEFAULT_TIMEOUT_MS);
        var parts = Array.isArray(res && res.content) ? res.content : [];
        var textOut = parts.map(function (c) {
          return c && c.text ? sanitizeText(c.text) : (c ? sanitizeText(JSON.stringify(c)) : '');
        }).filter(Boolean).join('\n');
        if (!textOut && res && res.structuredContent) {
          textOut = sanitizeText(JSON.stringify(res.structuredContent));
        }
        var isErr = !!(res && res.isError);
        recordLog({ action: 'call', server: url, tool: tName, ok: !isErr, ms: Date.now() - t0 });
        return {
          ok: !isErr,
          server: server.name || url,
          tool: tName,
          content: textOut.slice(0, 4000),
          isError: isErr
        };
      } catch (e) {
        var msg = String((e && e.message) || e);
        recordLog({ action: 'call', server: url, tool: tName, ok: false, error: msg, ms: Date.now() - t0 });
        return { ok: false, server: server.name || url, tool: tName, error: msg };
      } finally {
        delete inFlight[dedupeKey];
      }
    })();

    inFlight[dedupeKey] = p;
    return await p;
  }

  function getSession(url) {
    return sessions[safeUrl(url)] || null;
  }

  function getLogs() {
    return logs.slice();
  }

  window.EvoxaMCP = {
    initialize: initialize,
    callTool: callTool,
    validateArgs: validateArgs,
    getSession: getSession,
    getLogs: getLogs,
    sanitizeText: sanitizeText
  };
})();
