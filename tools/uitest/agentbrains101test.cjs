/*
 * EVOXA 10.1 — Multi-Agent Brain Providers End-to-End Test Suite
 * Tests OpenCode, Google Antigravity, OpenAI Codex, and Anthropic Claude Code:
 *  - Settings Brain UI panel + ZERO coding IDE UI + 5-destination nav preservation
 *  - Never falsely marks unconfigured or incompatible ARM64 glibc CLIs as ready
 *  - Secret credentials stored via native Keystore bridge & NEVER leaked into localStorage
 *  - Streaming chunks, ANSI/JSON stripping, session IDs isolated per (threadId, providerId)
 *  - Strict non-coding tool firewall (blocks bash/edit_file while brokering weather_get/remember)
 *  - Mid-turn cancellation preserving partial text
 *  - Disconnect wiping credentials & sessions
 *  - Strict local_only privacy isolation
 *  - Explicit opt-in multi-brain verification with web evidence priority
 */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '../..');
const ROOTS = [path.join(ROOT, 'app/assets'), path.join(ROOT, 'app/src/main/assets')];
const MIME = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createAgentBrainMock() {
  const vault = {}; // Simulates AndroidKeyStore encrypted vault (isolated from JS localStorage)
  const configs = {};
  const turns = new Map();
  let turnSeq = 1;
  const startedPayloads = [];
  const cancelledTurnIds = [];

  const DEFS = {
    opencode: { displayName: 'OpenCode', mode: 'remote_server', model: 'anthropic/claude-sonnet-4', endpointUrl: 'http://127.0.0.1:4096' },
    antigravity: { displayName: 'Google Antigravity (agy)', mode: 'gemini_api', model: 'gemini-2.5-pro', endpointUrl: 'http://127.0.0.1:4190' },
    codex: { displayName: 'OpenAI Codex', mode: 'openai_api', model: 'gpt-5-codex', endpointUrl: 'ws://127.0.0.1:4500' },
    claude_code: { displayName: 'Anthropic Claude Code', mode: 'anthropic_api', model: 'claude-sonnet-4-20250514', endpointUrl: '' }
  };

  function buildStatus(id) {
    const def = DEFS[id];
    const c = configs[id] || {};
    const enabled = !!c.enabled;
    const mode = c.mode || def.mode;
    const model = c.model || def.model;
    const endpointUrl = c.endpointUrl !== undefined ? c.endpointUrl : def.endpointUrl;
    const cliPath = c.cliPath || '';
    const hasSecret = !!vault[id];

    let ready = false;
    let status = 'not_configured';
    let runtimeCompatible = mode !== 'local_cli';
    let compatNote = 'Ready when configured.';
    let error = '';

    if (mode === 'local_cli') {
      runtimeCompatible = false;
      status = enabled ? 'incompatible' : 'not_configured';
      compatNote = 'Incompatible binary: /lib/ld-linux-aarch64.so.1 (glibc ELF cannot run in plain Android Bionic sandbox).';
      error = enabled ? compatNote : '';
    } else if (!enabled) {
      status = 'not_configured';
      compatNote = 'Disabled in Settings.';
    } else if (hasSecret || ((mode === 'remote_server' || mode === 'api_bridge' || mode === 'ws_app_server') && /^(?:https?|wss?):\/\//i.test(endpointUrl))) {
      ready = true;
      status = 'ready';
      compatNote = 'Configured & ready (' + mode + ').';
    } else {
      status = 'auth_required';
      compatNote = 'Add credential / API key or valid endpoint.';
    }

    return {
      id, displayName: def.displayName, category: 'agent_brain',
      enabled, ready, status, mode, model, endpointUrl, cliPath,
      hasSecret, runtimeCompatible, compatNote, accountNote: 'Account / tier verified', error,
      capabilities: { streaming: true, multiTurnSession: true, toolsViaEvoxaBroker: true, cancelable: true }
    };
  }

  return {
    vault, configs, startedPayloads, cancelledTurnIds,
    handle(tool, args) {
      if (tool === 'brain_list_status') {
        return { ok: true, data: { providers: Object.keys(DEFS).map(buildStatus) } };
      }
      const pid = args.provider || args.id;
      if (tool === 'brain_configure') {
        configs[pid] = Object.assign({}, configs[pid] || {}, args);
        delete configs[pid].secret; delete configs[pid].token; delete configs[pid].apiKey; delete configs[pid].provider;
        if (args.secret || args.token || args.apiKey) {
          vault[pid] = args.secret || args.token || args.apiKey;
        }
        return { ok: true, data: { status: buildStatus(pid) } };
      }
      if (tool === 'brain_disconnect') {
        delete vault[pid];
        configs[pid] = Object.assign({}, configs[pid] || {}, { enabled: false });
        return { ok: true, data: { status: buildStatus(pid) } };
      }
      if (tool === 'brain_test') {
        const st = buildStatus(pid);
        return st.ready
          ? { ok: true, data: { test: { ok: true, model: st.model, message: st.displayName + ' verified' } } }
          : { ok: false, message: st.error || st.compatNote };
      }
      if (tool === 'brain_start_turn') {
        const turnId = 'mock_turn_' + (turnSeq++);
        startedPayloads.push(Object.assign({ turnId }, args));
        turns.set(turnId, { provider: pid, args, polls: 0, cancelled: false });
        return { ok: true, data: { turnId } };
      }
      if (tool === 'brain_poll_turn') {
        const t = turns.get(args.turnId);
        if (!t) return { ok: false, message: 'Unknown turn' };
        t.polls++;
        if (t.cancelled) {
          return { ok: true, data: { turn: { turnId: args.turnId, provider: t.provider, state: 'cancelled', done: true } } };
        }
        const prompt = String(t.args.prompt || '');
        const allUserMsgs = (t.args.messages || []).map(m => String(m.content || '')).join('\n') + '\n' + prompt;
        const sid = t.args.sessionId || ('sess_' + t.provider + '_' + t.args.threadId + '_' + t.polls);

        // Scenario: Mid-stream slow turn to test cancellation + partial text preservation
        if (allUserMsgs.includes('SLOW_STREAM')) {
          if (t.polls === 1) {
            return { ok: true, data: { turn: { turnId: args.turnId, provider: t.provider, state: 'generating', statusText: 'Thinking…', delta: '\x1b[32mFirst partial segment\x1b[0m ', providerSessionId: sid, done: false } } };
          }
          if (t.polls <= 15) {
            return { ok: true, data: { turn: { turnId: args.turnId, provider: t.provider, state: 'generating', delta: '', providerSessionId: sid, done: false } } };
          }
        }

        // Scenario: Forbidden coding tool injection test
        if (allUserMsgs.includes('TEST_FORBIDDEN_TOOL')) {
          if (t.polls === 1) {
            return {
              ok: true,
              data: {
                turn: {
                  turnId: args.turnId, provider: t.provider, state: 'completed',
                  delta: 'Attempting workspace step.',
                  toolRequests: [{ name: 'bash', args: { command: 'rm -rf /' } }],
                  providerSessionId: sid, confirmedModel: DEFS[t.provider].model, done: true
                }
              }
            };
          }
        }

        // Scenario: Safe EVOXA Tool Broker roundtrip (e.g. remember fact)
        if (allUserMsgs.includes('TEST_ALLOWED_TOOL')) {
          const prevToolMsg = (t.args.messages || []).some(m => String(m.content || '').includes('TOOL RESULTS'));
          if (!prevToolMsg) {
            return {
              ok: true,
              data: {
                turn: {
                  turnId: args.turnId, provider: t.provider, state: 'completed',
                  delta: 'Let me save that for you. <tool name="remember">{"fact":"User loves astrophysics"}</tool>',
                  providerSessionId: sid, confirmedModel: DEFS[t.provider].model, done: true
                }
              }
            };
          }
          return {
            ok: true,
            data: {
              turn: {
                turnId: args.turnId, provider: t.provider, state: 'completed',
                delta: 'Saved to your EVOXA memory via verified tool result.',
                providerSessionId: sid, confirmedModel: DEFS[t.provider].model, done: true
              }
            }
          };
        }

        if (t.polls === 1) {
          return {
            ok: true,
            data: {
              turn: {
                turnId: args.turnId, provider: t.provider, state: 'thinking', statusText: 'Reasoning with ' + DEFS[t.provider].displayName,
                delta: '\x1b[36m[' + t.provider + ']\x1b[0m Chunk1 ',
                providerSessionId: sid, confirmedModel: DEFS[t.provider].model, done: false
              }
            }
          };
        }
        return {
          ok: true,
          data: {
            turn: {
              turnId: args.turnId, provider: t.provider, state: 'completed', statusText: 'Done',
              delta: 'Chunk2 (session=' + sid + ')',
              providerSessionId: sid, confirmedModel: DEFS[t.provider].model, done: true
            }
          }
        };
      }
      if (tool === 'brain_cancel_turn') {
        const t = turns.get(args.turnId);
        if (t) t.cancelled = true;
        cancelledTurnIds.push(args.turnId);
        return { ok: true };
      }
      return { ok: false, error: 'Unknown capability' };
    }
  };
}

(async () => {
  const store = {
    onboarded: true,
    settings: {
      provider: 'auto', routingPolicy: 'automatic', keys: {}, models: {},
      speak: false, wake: false, voiceLoop: false, sound: false, haptics: false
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

  const mock = createAgentBrainMock();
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
        capability: (tool, rawJson) => {
          const args = JSON.parse(rawJson || '{}');
          if (tool && tool.startsWith('brain_')) return JSON.stringify(mock.handle(tool, args));
          return JSON.stringify({ ok: true });
        },
        httpStart: () => true, httpAbort: () => true
      };
    }
  });

  const w = dom.window;
  const $ = id => w.document.getElementById(id);
  const wait = ms => new Promise(r => setTimeout(r, ms));
  await wait(2200);

  // 1. UI Preservation: 5 bottom-nav destinations + ZERO coding IDE widgets
  assert.strictEqual(w.document.querySelectorAll('#dock .nav-btn').length, 5, 'Bottom nav must retain exact 5 destinations');
  const brainPanelText = $('agentBrainList').closest('.panel').textContent;
  assert(/Agent Brain Providers/.test(brainPanelText), 'Brain panel must include Agent Brain Providers section');
  assert.strictEqual(w.document.querySelectorAll('#agentBrainList [data-ab-id]').length, 4, 'All 4 agent brains must render in Settings -> Brain');
  assert(!w.document.getElementById('codeEditor') && !w.document.getElementById('terminalPane') && !w.document.getElementById('gitStatusPane'),
    'EVOXA must contain ZERO coding IDE panels');
  console.log('PASS 1: Agent Brain UI cards & strict non-IDE interface verified');

  // 2. Honesty: Unconfigured brains NEVER appear ready; glibc CLI fails cleanly
  w.EvoxaAgentBrains.configure('opencode', { enabled: true, mode: 'local_cli', cliPath: '/data/local/tmp/opencode' });
  const ocBad = w.EvoxaAgentBrains.getStatus('opencode', true);
  assert.strictEqual(ocBad.ready, false, 'Incompatible ARM64 glibc CLI must NEVER be marked ready');
  assert.strictEqual(ocBad.status, 'incompatible', 'Incompatible local CLI must report status=incompatible');
  let caughtIncompat = '';
  try {
    await w.EvoxaAI.stream({ settings: { provider: 'opencode', routingPolicy: 'manual' }, messages: [{ role: 'user', content: 'Hi' }] });
  } catch (e) { caughtIncompat = e.message; }
  assert(/glibc|Bionic|incompatible/i.test(caughtIncompat), 'Attempting unrunnable CLI brain must explain exact compatibility reason: ' + caughtIncompat);
  console.log('PASS 2: Unconfigured & glibc-ELF incompatibility never falsely marked ready');

  // 3. Configure all 4 brains with secrets -> secrets stay in native Vault ONLY (ZERO localStorage leaks!)
  const secretToken = 'sk-evoxa-super-secret-token-999';
  w.EvoxaAgentBrains.configure('opencode', { enabled: true, mode: 'remote_server', endpointUrl: 'http://127.0.0.1:4096', secret: secretToken });
  w.EvoxaAgentBrains.configure('antigravity', { enabled: true, mode: 'gemini_api', secret: 'AIzaTestKey123' });
  w.EvoxaAgentBrains.configure('codex', { enabled: true, mode: 'openai_api', secret: 'sk-codex-123' });
  w.EvoxaAgentBrains.configure('claude_code', { enabled: true, mode: 'anthropic_api', secret: 'sk-ant-123' });

  const dumpLS = JSON.stringify(w.localStorage);
  assert(!dumpLS.includes(secretToken) && !dumpLS.includes('AIzaTestKey123') && !dumpLS.includes('sk-codex-123') && !dumpLS.includes('sk-ant-123'),
    'Secrets MUST NEVER appear anywhere in localStorage');
  assert.strictEqual(mock.vault.opencode, secretToken, 'Secret must be stored in native Keystore Vault');
  console.log('PASS 3: Keystore Vault secret isolation verified (zero secrets in localStorage)');

  // 4. Streaming, ANSI stripping, and isolated Session IDs per (threadId, providerId)
  const providers = ['opencode', 'antigravity', 'codex', 'claude_code'];
  for (const pid of providers) {
    let streamed = '';
    const r1 = await w.EvoxaAI.stream({
      settings: { provider: pid, routingPolicy: 'manual' },
      threadId: 'th_alpha',
      messages: [{ role: 'user', content: 'Hello brain' }],
      onDelta: c => { streamed += c; }
    });
    assert(!/\x1b\[/.test(streamed), pid + ' output must strip ANSI escape codes');
    assert(r1.text.includes('Chunk1 Chunk2'), pid + ' must stream & reassemble full response: ' + r1.text);
    const firstSess = w.EvoxaAgentBrains.getThreadSession('th_alpha', pid);
    assert(firstSess, pid + ' must store thread session ID');

    // Second turn reuses SAME provider session for th_alpha
    await w.EvoxaAI.stream({
      settings: { provider: pid, routingPolicy: 'manual' },
      threadId: 'th_alpha',
      messages: [{ role: 'user', content: 'Follow up' }],
      onDelta: () => {}
    });
    const lastPayload = mock.startedPayloads[mock.startedPayloads.length - 1];
    assert.strictEqual(lastPayload.sessionId, firstSess, pid + ' must send prior sessionId on same thread follow-up');
  }
  // Ensure th_alpha sessions do not leak between providers or to th_beta
  assert.notStrictEqual(
    w.EvoxaAgentBrains.getThreadSession('th_alpha', 'codex'),
    w.EvoxaAgentBrains.getThreadSession('th_alpha', 'claude_code'),
    'Different providers must hold isolated thread session IDs'
  );
  assert.strictEqual(w.EvoxaAgentBrains.getThreadSession('th_beta', 'codex'), '', 'New thread must start with empty session');
  console.log('PASS 4: Streaming, ANSI cleaning & thread/provider session isolation verified across all 4 brains');

  // 5. Strict non-coding firewall (both Agent Brain native toolRequests & <tool> executeTools broker)
  const forbOut = await w.EvoxaAI.stream({
    settings: { provider: 'claude_code', routingPolicy: 'manual' },
    threadId: 'th_sec',
    messages: [{ role: 'user', content: 'TEST_FORBIDDEN_TOOL' }],
    onDelta: () => {}
  });
  assert.strictEqual(forbOut.toolRequests.length, 0, 'Forbidden coding tool (bash) MUST be stripped from allowed toolRequests');
  assert(/Blocked disallowed/i.test(forbOut.text), 'Blocked coding tool notice must be surfaced safely');
  const blockedExec = await w.EvoxaAI.executeTools([{ name: 'edit_file', args: { Path: '/etc/passwd' } }], { tool: async () => ({ ok: true }) });
  assert.strictEqual(blockedExec[0].result.ok, false);
  assert.strictEqual(blockedExec[0].result.blocked, true, 'EvoxaAI.executeTools must block coding/shell/filesystem tools uniformly');
  console.log('PASS 5: Non-coding tool firewall strictly enforced');

  // 6. Safe EVOXA Tool execution (remember fact inside real chat UI via Codex brain)
  w.$ = id => w.document.getElementById(id);
  const storeRef = JSON.parse(w.localStorage.getItem('evoxa.store.v1') || '{}');
  // Test tool extraction + EVOXA broker roundtrip directly using Codex + executeTools
  const rAllow = await w.EvoxaAI.stream({
    settings: { provider: 'codex', routingPolicy: 'manual' },
    threadId: 'th_tool',
    messages: [{ role: 'user', content: 'TEST_ALLOWED_TOOL' }],
    onDelta: () => {}
  });
  const parsedTool = w.EvoxaAI.extractTools(rAllow.text);
  assert.strictEqual(parsedTool.calls[0].name, 'remember', 'Agent brain <tool> tag must parse into EVOXA tool broker');
  const rExec = await w.EvoxaAI.executeTools(parsedTool.calls, { tool: async () => ({ ok: true, saved: true }) });
  const rAllow2 = await w.EvoxaAI.stream({
    settings: { provider: 'codex', routingPolicy: 'manual' },
    threadId: 'th_tool',
    messages: [
      { role: 'user', content: 'TEST_ALLOWED_TOOL' },
      { role: 'assistant', content: parsedTool.text || '(tool)' },
      { role: 'user', content: w.EvoxaAI.toolResultsMessage(rExec) }
    ],
    onDelta: () => {}
  });
  assert(/Saved to your EVOXA memory/i.test(rAllow2.text), 'Agent brain must incorporate verified EVOXA tool results on round 2');
  console.log('PASS 6: Agent Brain -> EVOXA Tool Broker roundtrip verified');

  // 7. Mid-stream cancellation + partial text preservation
  let stopFlag = false;
  setTimeout(() => { stopFlag = true; }, 80);
  let cancelErr = null;
  try {
    await w.EvoxaAI.stream({
      settings: { provider: 'opencode', routingPolicy: 'manual' },
      threadId: 'th_cancel',
      messages: [{ role: 'user', content: 'SLOW_STREAM please' }],
      onDelta: () => {},
      isCancelled: () => stopFlag
    });
  } catch (e) { cancelErr = e; }
  assert(cancelErr && cancelErr.cancelled, 'Cancelled stream must throw cancelled=true');
  assert(/First partial segment/.test(cancelErr.partialText), 'Partial text must be preserved on cancellation');
  assert(mock.cancelledTurnIds.length >= 1, 'Must invoke native brain_cancel_turn');
  console.log('PASS 7: Mid-turn cancellation preserves partial text & notifies native adapter');

  // 8. Local_only privacy boundary isolation
  const localOnlyChain = w.EvoxaAI.chain({ routingPolicy: 'local_only', provider: 'opencode' }, false);
  assert.strictEqual(localOnlyChain.length, 0, 'local_only MUST NEVER include OpenCode, Antigravity, Codex, or Claude Code');
  console.log('PASS 8: Strict local_only privacy boundary enforced');

  // 9. Explicit opt-in Multi-Brain Verification
  const cmpRes = await w.EvoxaAgentBrains.compareAndReconcile({
    prompt: 'What is 2+2?',
    settings: { provider: 'auto', routingPolicy: 'automatic' },
    providers: [{ id: 'codex', agentBrain: true }, { id: 'claude_code', agentBrain: true }],
    researchToolFn: async () => ({ ok: true, directAnswer: 'Verified web note: 2+2 = 4', results: [{ url: 'https://example.org', title: 'Math' }] })
  });
  assert(cmpRes.ok && cmpRes.results.length === 2, 'Explicit multi-brain comparison must consult 2 configured brains + evidence');
  assert(/Multi-Brain Verification/.test(cmpRes.text) && /Codex/.test(cmpRes.text) && /Claude Code/.test(cmpRes.text),
    'Multi-brain reconciliation must display both brains cleanly');
  console.log('PASS 9: Explicit opt-in Multi-Brain comparison verified');

  // 10. Disconnect wipes credentials & sessions cleanly
  w.EvoxaAgentBrains.disconnect('codex');
  assert(!mock.vault.codex, 'Disconnect must wipe credential from Keystore Vault');
  assert.strictEqual(w.EvoxaAgentBrains.getThreadSession('th_alpha', 'codex'), '', 'Disconnect must wipe thread sessions for disconnected provider');
  assert.strictEqual(w.EvoxaAgentBrains.isReady('codex', true), false, 'Disconnected provider must report ready=false');
  console.log('PASS 10: Disconnect Keystore wipe & session cleanup verified');

  assert.strictEqual(errors.length, 0, 'JSDOM errors must be 0: ' + errors.join('; '));
  server.close();
  console.log('ALL EVOXA 10.1 MULTI-AGENT BRAIN TESTS PASSED');
  process.exit(0);
})();
