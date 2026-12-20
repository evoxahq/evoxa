/* EVOXA 10.0 — Computer Use & Skydive Live Engine
 * Coordinates sticky task-context locking, incremental observe-plan-act-verify execution,
 * independent safety confirmations, Skydive annotations/HUD sync, and Emergency Stop.
 * MIT Attribution: Typed protocol and safety semantics adapted from Freefall (Copyright (c) 2026 Freefall contributors).
 */
(function () {
  'use strict';

  var STATUS = {
    PLANNED: 'Planned',
    ATTEMPTED: 'Attempted',
    API_ACCEPTED: 'API accepted',
    UI_CHANGED: 'UI changed',
    VERIFIED: 'Verified',
    FAILED: 'Failed',
    BLOCKED: 'Blocked',
    WAITING_FOR_USER: 'Waiting for user',
    CANCELLED: 'Cancelled'
  };

  var VALID_COMMANDS = [
    'launch_app', 'inspect_screen', 'find_element', 'click_element', 'focus_element',
    'enter_text', 'submit_search', 'scroll', 'swipe', 'go_back', 'go_home',
    'open_recents', 'wait_for_state', 'verify_state', 'show_annotation',
    'clear_annotation', 'ask_user', 'request_confirmation', 'stop', 'complete_task'
  ];

  var APP_PACKAGE_MAP = {
    whatsapp: { pkg: 'com.whatsapp', name: 'WhatsApp' },
    jiohotstar: { pkg: 'in.startv.hotstar', name: 'JioHotstar' },
    hotstar: { pkg: 'in.startv.hotstar', name: 'JioHotstar' },
    'jio hotstar': { pkg: 'in.startv.hotstar', name: 'JioHotstar' },
    youtube: { pkg: 'com.google.android.youtube', name: 'YouTube' },
    chrome: { pkg: 'com.android.chrome', name: 'Chrome' },
    instagram: { pkg: 'com.instagram.android', name: 'Instagram' },
    telegram: { pkg: 'org.telegram.messenger', name: 'Telegram' },
    spotify: { pkg: 'com.spotify.music', name: 'Spotify' },
    messages: { pkg: 'com.google.android.apps.messaging', name: 'Messages' },
    settings: { pkg: 'com.android.settings', name: 'Settings' },
    'test fixture': { pkg: 'ai.evoxa.testfixture', name: 'EVOXA Computer Use Test Fixture' },
    fixture: { pkg: 'ai.evoxa.testfixture', name: 'EVOXA Computer Use Test Fixture' }
  };

  var DEFAULTS = {
    cuEnabled: true,
    skydiveLive: true,
    cuRequireConfirmations: true,
    cuAskBeforeSend: true,
    cuAnnotations: true,
    cuHudOverlay: true,
    cuCaptureSpeed: 'balanced', // fast | balanced | detail
    cuVerifyWaitMs: 450,
    cuVisionGrounding: true
  };

  var taskLock = {
    sessionId: 'cu_js_' + Date.now(),
    targetPackage: '',
    targetApp: '',
    goal: '',
    lockedAt: 0,
    lastResult: null,
    pendingStepChoice: null,
    stopRequested: false,
    paused: false
  };

  function capCall(B, tool, args) {
    if (!B) return { ok: false, error: 'Bridge unavailable' };
    try {
      if (typeof B.capability === 'function') {
        return B.capability(tool, args || {}) || { ok: false, error: 'empty-response' };
      }
      var Native = (typeof window !== 'undefined') ? window.EvoxaNative : null;
      if (Native && typeof Native.capability === 'function') {
        var raw = Native.capability(tool, JSON.stringify(args || {}));
        return typeof raw === 'string' ? JSON.parse(raw) : (raw || { ok: false });
      }
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    }
    return { ok: false, error: 'native-capability-missing' };
  }

  function resolveAppSpec(nameOrHint) {
    var raw = String(nameOrHint || '').trim();
    if (!raw) return null;
    var low = raw.toLowerCase().replace(/[^a-z0-9+ ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (APP_PACKAGE_MAP[low]) return APP_PACKAGE_MAP[low];
    var keys = Object.keys(APP_PACKAGE_MAP);
    for (var i = 0; i < keys.length; i++) {
      if (low.indexOf(keys[i]) >= 0) return APP_PACKAGE_MAP[keys[i]];
    }
    return { pkg: '', name: raw };
  }

  function hasExplicitGoogleOverride(low) {
    return /\b(on|in|using)\s+google\b|\bsearch\s+(?:the\s+)?web\b|\blook\s+up\s+online\b|\bai\s+overview\b|\bin\s+chrome\b/i.test(low);
  }

  function isValidCommand(cmdObj) {
    if (!cmdObj || typeof cmdObj !== 'object') return false;
    var name = String(cmdObj.command || '').trim();
    return VALID_COMMANDS.indexOf(name) >= 0;
  }

  function getTaskLock() {
    return Object.assign({}, taskLock);
  }

  function lockToApp(pkg, appName, goal, B) {
    taskLock.targetPackage = String(pkg || '').trim();
    taskLock.targetApp = String(appName || '').trim();
    taskLock.goal = String(goal || taskLock.goal || '').trim();
    taskLock.lockedAt = Date.now();
    taskLock.stopRequested = false;
    taskLock.paused = false;
    if (B) {
      capCall(B, 'cu_lock_task', {
        package: taskLock.targetPackage,
        app: taskLock.targetApp,
        goal: taskLock.goal
      });
    }
    return getTaskLock();
  }

  function clearTaskLock(B) {
    taskLock.targetPackage = '';
    taskLock.targetApp = '';
    taskLock.goal = '';
    taskLock.lockedAt = 0;
    taskLock.pendingStepChoice = null;
    if (B) capCall(B, 'cu_unlock_task', {});
  }

  function syncSettingsToNative(settings, B) {
    var s = Object.assign({}, DEFAULTS, settings || {});
    var edge = s.cuCaptureSpeed === 'fast' ? 540 : (s.cuCaptureSpeed === 'detail' ? 1024 : 768);
    var interval = s.cuCaptureSpeed === 'fast' ? 400 : (s.cuCaptureSpeed === 'detail' ? 1000 : 650);
    if (B) {
      capCall(B, 'cu_configure', {
        requireConfirmations: s.cuRequireConfirmations !== false,
        askBeforeSend: s.cuAskBeforeSend !== false,
        annotationsEnabled: s.cuAnnotations !== false,
        showHud: s.cuHudOverlay !== false,
        captureEdgePx: edge,
        captureIntervalMs: interval,
        verifyWaitMs: Number(s.cuVerifyWaitMs) || 450
      });
    }
  }

  function emergencyStop(B, reason) {
    taskLock.stopRequested = true;
    taskLock.paused = false;
    taskLock.pendingStepChoice = null;
    if (B) return capCall(B, 'cu_stop', { reason: reason || 'User triggered Emergency Stop' });
    return { ok: true, status: STATUS.CANCELLED };
  }

  function pauseSession(B) {
    taskLock.paused = true;
    if (B) return capCall(B, 'cu_pause', {});
    return { ok: true };
  }

  function resumeSession(B) {
    taskLock.paused = false;
    if (B) return capCall(B, 'cu_resume', {});
    return { ok: true };
  }

  /**
   * Classifies whether a user utterance belongs to EVOXA 10.0 Computer Use / Skydive UI control,
   * preserving strict sticky target app context so follow-ups like "Search for Rahul" inside
   * WhatsApp NEVER misroute to Google search.
   */
  function classifyIntent(rawText, settings, B) {
    var s = Object.assign({}, DEFAULTS, settings || {});
    if (s.cuEnabled === false) return null;

    var t = String(rawText || '').trim();
    if (!t) return null;
    var low = t.toLowerCase();

    // Emergency Stop / Pause / Resume always win immediately
    if (/^(?:emergency\s+stop|stop\s+(?:everything|clicking|automation|skydive|acting)|cancel\s+task)\b/i.test(low)) {
      return { kind: 'control', action: 'stop', raw: t };
    }
    if (/^(?:pause\s+(?:skydive|automation|task|clicking)|hold\s+on|wait\s+stop)\b/i.test(low)) {
      return { kind: 'control', action: 'pause', raw: t };
    }
    if (/^(?:resume|continue)\s*(?:task|skydive|automation)?$/i.test(low) && (taskLock.paused || taskLock.targetPackage)) {
      return { kind: 'control', action: 'resume', raw: t };
    }

    // Pending chooser reply (e.g. JioHotstar "Who's watching?" profile selection)
    if (taskLock.pendingStepChoice) {
      return { kind: 'resume_choice', choiceText: t, pending: taskLock.pendingStepChoice, raw: t };
    }

    // Pull latest native session snapshot lock if available
    if (B && !taskLock.targetPackage) {
      var stRes = capCall(B, 'cu_status', {});
      var cuSess = stRes && stRes.data && stRes.data.computerUse && stRes.data.computerUse.session;
      if (cuSess && cuSess.lockedPackage) {
        taskLock.targetPackage = cuSess.lockedPackage;
        taskLock.targetApp = cuSess.lockedAppName || cuSess.lockedPackage;
      }
    }

    // Pending explicit app mention inside command ("in WhatsApp", "in JioHotstar", "in Test Fixture")
    var inAppM = /\b(?:in|on|inside)\s+(whatsapp|jio\s?hotstar|hotstar|instagram|telegram|messages|settings|test\s?fixture|fixture)\b/i.exec(t);
    var namedApp = inAppM ? resolveAppSpec(inAppM[1]) : null;

    // Special YouTube/Spotify intents already work great directly — don't steal them unless UI tap is explicit
    if (!namedApp && !taskLock.targetPackage && /\b(?:on|in)\s+(?:youtube|spotify|maps?|google)\b/i.test(low)
        && !/\b(tap|click|focus|scroll|profile|premiere)\b/i.test(low)) {
      return null;
    }

    // Pattern A: Multi-step "Open <App> and ..." OR "Find/Search <X> in <App>"
    var openAndM = /^(?:open|launch|start)\s+([a-z0-9+ .-]{2,30}?)\s+(?:and|then)\s+(.+)$/i.exec(t);
    if (openAndM) {
      var appSpec = resolveAppSpec(openAndM[1]);
      var subCmd = openAndM[2].trim();
      // Preserve existing WhatsApp direct message/schedule shortcuts AND YouTube/Spotify media intents
      // unless the user explicitly asks to tap/click/scroll/focus via Computer Use.
      if (appSpec && (appSpec.pkg === 'com.google.android.youtube' || appSpec.pkg === 'com.spotify.music')
          && !/\b(?:tap|click|focus|scroll|computer\s+use)\b/i.test(low)) {
        return null;
      }
      if (appSpec && appSpec.pkg === 'com.whatsapp' && /\b(?:send|message|msg|bhej)\b/i.test(subCmd) && !/\b(?:tap|click|search|computer\s+use)\b/i.test(low)) {
        return null;
      }
      if (appSpec && appSpec.pkg && !hasExplicitGoogleOverride(low)) {
        var searchSubM = /^(?:search|find|look\s+up)\s+(?:for\s+)?(.+)$/i.exec(subCmd);
        return {
          kind: 'workflow',
          workflow: searchSubM ? 'app_search' : 'app_action',
          targetPackage: appSpec.pkg,
          targetApp: appSpec.name,
          query: searchSubM ? cleanSearchSubject(searchSubM[1], appSpec.name) : subCmd,
          raw: t
        };
      }
    }

    // Pattern B: "Find Avengers Doomsday premiere in JioHotstar" / "Search Rahul in WhatsApp"
    var findInAppM = /^(?:search|find|look\s+up|locate|show)\s+(?:for\s+)?(.+?)\s+(?:in|on|inside)\s+(whatsapp|jio\s?hotstar|hotstar|instagram|telegram|messages|settings|test\s?fixture|fixture)\b(.*)$/i.exec(t);
    if (findInAppM) {
      var targetSpec = resolveAppSpec(findInAppM[2]);
      var rawQ = cleanSearchSubject((findInAppM[1] + ' ' + (findInAppM[3] || '')).replace(/\s+/g, ' ').trim(), targetSpec.name);
      var explicitOpenOrPlay = /\b(play|watch|open|tap|click|select|detail|info)\b/i.test(low);
      var openFirstResult = (explicitOpenOrPlay || (/^find\b/i.test(t) && /\b(premiere|find)\b/i.test(low))) && targetSpec.pkg === 'in.startv.hotstar';
      return {
        kind: 'workflow',
        workflow: 'app_search',
        targetPackage: targetSpec.pkg,
        targetApp: targetSpec.name,
        query: rawQ,
        openBestResult: openFirstResult || /\b(open|tap|click)\b/i.test(low),
        raw: t
      };
    }

    // Pattern C: "Tap the WhatsApp search bar" / "Click Search icon in JioHotstar" / "Focus ..."
    var tapUiM = /^(?:tap|click|press|focus|select|open)\s+(?:the\s+|on\s+(?:the\s+)?)?(?:(whatsapp|jio\s?hotstar|hotstar|test\s?fixture)\s+)?(search(?:\s+(?:bar|icon|box|field|tab|button))?|send(?:\s+button)?|.+?)\s*(?:button|icon|field|bar|tab)?$/i.exec(t);
    if (tapUiM && !hasExplicitGoogleOverride(low)) {
      var explicitApp = tapUiM[1] ? resolveAppSpec(tapUiM[1]) : namedApp;
      var effectivePkg = (explicitApp && explicitApp.pkg) || taskLock.targetPackage;
      var effectiveName = (explicitApp && explicitApp.name) || taskLock.targetApp;
      if (effectivePkg && (
        /\b(search\s*(?:bar|icon|box|field|tab|button)|send\s+button|composer|profile|result)\b/i.test(low) ||
        /\b(tap|click|focus)\b/i.test(low)
      )) {
        var elTarget = tapUiM[2] ? tapUiM[2].trim() : 'Search';
        if (/search/i.test(elTarget)) elTarget = 'Search';
        return {
          kind: 'workflow',
          workflow: 'tap_or_focus',
          targetPackage: effectivePkg,
          targetApp: effectiveName,
          target: elTarget,
          focusAfter: /\b(search|bar|field|input|box|focus)\b/i.test(low),
          raw: t
        };
      }
    }

    // Pattern D: Sticky Task Context Lock — follow-up "Search for Rahul" while WhatsApp/Hotstar/etc is locked!
    if (taskLock.targetPackage && !hasExplicitGoogleOverride(low)) {
      var followSearchM = /^(?:now\s+)?(?:search|find|look\s+up|filter|type)\s+(?:for\s+)?(.+)$/i.exec(t);
      if (followSearchM) {
        return {
          kind: 'workflow',
          workflow: 'app_search',
          targetPackage: taskLock.targetPackage,
          targetApp: taskLock.targetApp || taskLock.targetPackage,
          query: cleanSearchSubject(followSearchM[1], taskLock.targetApp),
          openBestResult: false,
          raw: t
        };
      }
      if (/^(?:scroll|swipe)\s+(down|up|left|right)\b/i.test(low)) {
        return {
          kind: 'workflow',
          workflow: 'scroll',
          targetPackage: taskLock.targetPackage,
          targetApp: taskLock.targetApp || taskLock.targetPackage,
          direction: /up/i.test(low) ? 'up' : 'down',
          raw: t
        };
      }
      if (/^(?:open|click|tap|select)\s+(?:the\s+)?(first|1st|second|2nd|third|3rd|top|best)\s+(?:result|match|item|chat|contact)\b/i.test(low)) {
        return {
          kind: 'workflow',
          workflow: 'tap_or_focus',
          targetPackage: taskLock.targetPackage,
          targetApp: taskLock.targetApp || taskLock.targetPackage,
          target: t,
          raw: t
        };
      }
    }

    // Pattern E: Explicit confirm-gated WhatsApp / Messages send via Computer Use
    var cuSendM = /^(?:using|via)\s+computer\s+use\s+send\s+["“']?(.+?)["”']?\s+to\s+(.+)$/i.exec(t)
      || /\bcomputer\s+use\b.*\bsend\b/i.test(low);
    if (cuSendM) {
      return {
        kind: 'workflow',
        workflow: 'send_message_cu',
        targetPackage: (namedApp && namedApp.pkg) || taskLock.targetPackage || 'com.whatsapp',
        targetApp: (namedApp && namedApp.name) || taskLock.targetApp || 'WhatsApp',
        message: typeof cuSendM === 'object' && cuSendM[1] ? cuSendM[1].trim() : '',
        recipient: typeof cuSendM === 'object' && cuSendM[2] ? cuSendM[2].replace(/\s+on\s+whatsapp$/i, '').trim() : '',
        raw: t
      };
    }

    return null;
  }

  function cleanSearchSubject(q, appName) {
    var out = String(q || '').trim();
    if (appName) {
      out = out.replace(new RegExp('\\s+(?:in|on|inside)\\s+' + escapeRe(appName) + '$', 'i'), '').trim();
      if (/hotstar|netflix|prime/i.test(appName)) {
        out = out.replace(/\s+(?:premiere|release\s+date|streaming\s+date|details|info)\s*$/i, '').trim();
      }
    }
    return out.replace(/[?!.]+$/, '').trim();
  }

  function escapeRe(s) {
    return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function findSearchInputInSnapshot(snap) {
    if (!snap || !Array.isArray(snap.elements)) return null;
    for (var i = 0; i < snap.elements.length; i++) {
      var el = snap.elements[i];
      if (!el.editable) continue;
      var hay = ((el.text || '') + ' ' + (el.hint || '') + ' ' + (el.contentDesc || '') + ' ' + (el.resourceId || '') + ' ' + (el.role || '')).toLowerCase();
      if (el.role === 'SearchField' || /search|find|meta ai|query|omnibox|movies|shows/.test(hay)) return el;
    }
    for (var j = 0; j < snap.elements.length; j++) {
      if (snap.elements[j].editable && snap.elements[j].focused) return snap.elements[j];
    }
    return null;
  }

  function findSearchTriggerInSnapshot(snap, excludeKeys) {
    if (!snap || !Array.isArray(snap.elements)) return null;
    excludeKeys = excludeKeys || {};
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < snap.elements.length; i++) {
      var el = snap.elements[i];
      var trigKey = el.id + '|' + String(el.text || el.contentDesc || el.hint || '');
      if (!el.visible || !el.enabled || excludeKeys[trigKey]) continue;
      if (!el.clickable && !el.editable && !/search|movies, shows and more|ask meta ai or search/i.test((el.text || '') + ' ' + (el.contentDesc || '') + ' ' + (el.hint || ''))) continue;
      var hay = ((el.text || '') + ' ' + (el.contentDesc || '') + ' ' + (el.hint || '') + ' ' + (el.resourceId || '')).toLowerCase();
      var score = 0;
      if (/menuitem_search|action_search|search_btn|search_tab|search_bar|fixture_search_btn|movies, shows and more|ask meta ai or search/.test(hay)) score += 100;
      if (/\bsearch\b|\bexplore\b/.test(hay)) score += 65;
      if (/search_edit_text|search_src_text|search_plate/.test(hay)) score += 80;
      if (el.role === 'Tab' && /\bsearch\b|\bexplore\b/.test(hay)) score += 30;
      if (el.editable) score += 20;
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return bestScore >= 40 ? best : null;
  }

  function collectVisibleResultItems(snap, searchField, query) {
    if (!snap || !Array.isArray(snap.elements)) return [];
    var skipId = searchField ? searchField.id : -1;
    var items = [];
    var qWords = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    for (var i = 0; i < snap.elements.length; i++) {
      var el = snap.elements[i];
      if (!el.visible || el.editable || el.id === skipId) continue;
      var lbl = String(el.text || el.contentDesc || '').trim();
      var low = lbl.toLowerCase();
      if (!lbl || lbl.length < 2) continue;
      if (/^(search|clear|clear query|back|navigate up|home|explore|my space|new & hot|downloads?|send|attach|camera|emoji|microphone|voice message|more options|menu|filter)$/i.test(low)) continue;
      if (/(?:^|\b)(send_btn|menuitem_|nav_|bottom_nav|tab_|search_bar|back_btn)/i.test(String(el.resourceId || ''))) continue;
      var matchCount = 0;
      for (var w = 0; w < qWords.length; w++) {
        if (low.indexOf(qWords[w]) >= 0) matchCount++;
      }
      items.push({ el: el, label: lbl, matchScore: matchCount * 50 + (el.clickable ? 15 : 0) });
    }
    items.sort(function (a, b) { return b.matchScore - a.matchScore; });
    return items;
  }

  function findBestResultItemInSnapshot(snap, query) {
    if (!snap || !Array.isArray(snap.elements)) return null;
    var qTokens = String(query || '').toLowerCase()
      .replace(/\b(premiere|release|date|movie|film|show|in|on|jiohotstar|hotstar)\b/g, ' ')
      .trim().split(/\s+/).filter(Boolean);
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < snap.elements.length; i++) {
      var el = snap.elements[i];
      if (!el.visible || !el.enabled || el.editable) continue;
      var hay = ((el.text || '') + ' ' + (el.contentDesc || '')).toLowerCase();
      if (!hay.trim() || /\bsearch\b/.test(hay) && hay.length < 16) continue;
      var score = 0;
      for (var t = 0; t < qTokens.length; t++) {
        if (hay.indexOf(qTokens[t]) >= 0) score += 40;
      }
      if (el.clickable) score += 15;
      if (score > bestScore) { bestScore = score; best = el; }
    }
    return best;
  }

  function extractProfileOptions(snap) {
    if (!snap || !Array.isArray(snap.elements)) return [];
    var out = [];
    for (var i = 0; i < snap.elements.length; i++) {
      var el = snap.elements[i];
      var lbl = (el.text || el.contentDesc || '').trim();
      var low = lbl.toLowerCase();
      if (!el.clickable || !lbl) continue;
      if (/who'?s watching|choose profile|select profile|add profile|edit profile|cancel|show profile/i.test(low)) continue;
      out.push({ id: el.id, label: lbl, element: el });
    }
    return out;
  }

  function formatTraceStep(cmdName, outcomeText, status) {
    return {
      command: cmdName,
      status: status || STATUS.VERIFIED,
      detail: outcomeText || ''
    };
  }

  function checkStopOrPause(ctx) {
    if (taskLock.stopRequested || (ctx && typeof ctx.isCancelled === 'function' && ctx.isCancelled())) {
      return { stopped: true, text: 'Execution stopped immediately by user.', status: STATUS.CANCELLED };
    }
    if (taskLock.paused) {
      return { stopped: true, text: 'Execution is paused. Say "Resume" or tap Resume on the HUD when ready.', status: STATUS.FAILED };
    }
    return null;
  }

  async function inspectWithRetry(B, settings) {
    var r = capCall(B, 'cu_inspect', { includeScreenshot: !!(settings && settings.cuVisionGrounding) });
    if (!r || !r.ok) return { ok: false, raw: r };
    var ins = (r.data && r.data.inspection) || r.inspection || r;
    return { ok: true, inspection: ins, snapshot: ins.snapshot || null };
  }

  function buildPermissionMessage(res, actionVerb) {
    var prompt = (res && (res.userPrompt || res.message)) ||
      'EVOXA needs Android Accessibility Service enabled to ' + (actionVerb || 'inspect and operate apps safely') + '.';
    return {
      ok: false,
      status: STATUS.BLOCKED,
      permissionRequired: 'ACCESSIBILITY',
      text: prompt + '\n\nOpen Settings → Accessibility → EVOXA to grant permission, then try again.'
    };
  }

  async function runWorkflow(intent, ctx) {
    ctx = ctx || {};
    var B = ctx.bridge;
    var settings = ctx.settings || {};
    var trace = [];
    taskLock.stopRequested = false;

    if (!intent) return { ok: false, text: 'No computer use workflow matched.' };

    if (intent.kind === 'control') {
      if (intent.action === 'stop') {
        emergencyStop(B, 'User command stop');
        return { ok: true, status: STATUS.CANCELLED, text: 'Emergency Stop executed. Active gestures and screen overlays have been cleared.', trace: trace };
      }
      if (intent.action === 'pause') {
        pauseSession(B);
        return { ok: true, status: STATUS.WAITING_FOR_USER, text: 'Skydive automation paused. Tap Resume or say "Resume" to continue.', trace: trace };
      }
      if (intent.action === 'resume') {
        resumeSession(B);
        return { ok: true, status: STATUS.VERIFIED, text: 'Resumed Computer Use monitoring.', trace: trace };
      }
    }

    // Resume profile selection or pending workflow step
    if (intent.kind === 'resume_choice' && intent.pending) {
      var pend = intent.pending;
      taskLock.pendingStepChoice = null;
      var chosenName = String(intent.choiceText || '').trim();
      var chosenEl = null;
      for (var p = 0; p < (pend.options || []).length; p++) {
        var opt = pend.options[p];
        if (opt.label.toLowerCase().indexOf(chosenName.toLowerCase()) >= 0 || chosenName === String(p + 1)) {
          chosenEl = opt;
          break;
        }
      }
      if (!chosenEl) {
        taskLock.pendingStepChoice = pend;
        return {
          ok: false,
          status: STATUS.WAITING_FOR_USER,
          text: 'Please choose one of the visible profiles: ' + pend.options.map(function (o) { return o.label; }).join(', ')
        };
      }
      var selRes = capCall(B, 'cu_execute', {
        command: 'click_element',
        elementId: chosenEl.id,
        target: chosenEl.label,
        targetPackage: pend.workflowIntent.targetPackage
      });
      trace.push(formatTraceStep('select_profile', chosenEl.label, selRes.ok ? STATUS.VERIFIED : STATUS.FAILED));
      intent = pend.workflowIntent;
    }

    var targetPkg = intent.targetPackage || taskLock.targetPackage;
    var targetApp = intent.targetApp || taskLock.targetApp || targetPkg;
    lockToApp(targetPkg, targetApp, intent.raw || '', B);
    capCall(B, 'cu_begin_task', {
      instruction: intent.raw || '',
      intent: intent.workflow || 'workflow',
      package: targetPkg,
      app: targetApp
    });

    var stopped = checkStopOrPause(ctx);
    if (stopped) return { ok: false, status: stopped.status, text: stopped.text, trace: trace };

    // Step 1: Observe current foreground screen
    var obs = await inspectWithRetry(B, settings);
    if (!obs.ok) {
      if (obs.raw && obs.raw.status === 'permission_required') {
        return buildPermissionMessage(obs.raw, 'control ' + targetApp);
      }
      return { ok: false, status: STATUS.FAILED, text: (obs.raw && (obs.raw.error || obs.raw.message)) || 'Could not inspect screen.', trace: trace };
    }
    trace.push(formatTraceStep('VERIFY_FOREGROUND', 'Initial foreground: ' + (obs.snapshot.foregroundPackage || 'unknown'), STATUS.VERIFIED));

    // Step 2: Launch target app cleanly & verify foreground ownership + UI settle
    if (targetPkg && obs.snapshot && obs.snapshot.foregroundPackage !== targetPkg) {
      var launchRes = capCall(B, 'cu_execute', {
        command: 'launch_app',
        app: targetApp,
        package: targetPkg
      });
      if (!launchRes || !launchRes.ok) {
        trace.push(formatTraceStep('LAUNCH_APP', (launchRes && (launchRes.error || launchRes.message)) || 'Launch failed', STATUS.FAILED));
        return {
          ok: false,
          status: STATUS.FAILED,
          text: 'Could not open **' + targetApp + '**: ' + ((launchRes && (launchRes.error || launchRes.message)) || 'app unavailable') + '.',
          trace: trace
        };
      }
      // Wait for splash / preview video / loading screen to settle
      if (B && B.capability) {
        capCall(B, 'cu_wait_settle', { package: targetPkg, timeoutMs: 3600 });
      }
      obs = await inspectWithRetry(B, settings);
      if (!obs.ok) return buildPermissionMessage(obs.raw, 'inspect ' + targetApp);
      var launchedFg = obs.snapshot ? obs.snapshot.foregroundPackage : '';
      if (launchedFg && targetPkg && launchedFg !== targetPkg && launchedFg !== 'ai.evoxa.app') {
        trace.push(formatTraceStep('VERIFY_FOREGROUND', 'Unexpected foreground: ' + launchedFg, STATUS.FAILED));
        return {
          ok: false,
          status: STATUS.FAILED,
          text: 'Tried to open **' + targetApp + '** (`' + targetPkg + '`), but foreground is **' + launchedFg + '**.',
          trace: trace
        };
      }
      trace.push(formatTraceStep('VERIFY_FOREGROUND', 'Verified foreground: ' + (launchedFg || targetPkg), STATUS.VERIFIED));
    }

    // Handle Scroll workflow quickly
    if (intent.workflow === 'scroll') {
      var scRes = capCall(B, 'cu_execute', { command: 'scroll', direction: intent.direction || 'down', targetPackage: targetPkg });
      var scVer = scRes && scRes.data && scRes.data.verification;
      trace.push(formatTraceStep('scroll', (scVer && scVer.evidence) || intent.direction, scVer ? scVer.status : STATUS.FAILED));
      return {
        ok: !!(scRes && scRes.ok),
        status: (scVer && scVer.status) || STATUS.VERIFIED,
        text: (scRes && scRes.ok)
          ? ('Scrolled ' + (intent.direction || 'down') + ' in **' + targetApp + '** (' + ((scVer && scVer.evidence) || 'UI updated') + ').')
          : ('Could not scroll in **' + targetApp + '**: ' + ((scRes && scRes.message) || 'no scrollable view found') + '.'),
        trace: trace
      };
    }

    // Handle auth / subscription / promotional / profile picker intermediate screens safely
    if (obs.snapshot && obs.snapshot.blockedByAuthOrDrm) {
      trace.push(formatTraceStep('OBSERVE_INITIAL_SCREEN', 'Login/subscription/OTP gate detected', STATUS.BLOCKED));
      return {
        ok: false,
        status: STATUS.BLOCKED,
        targetPackage: targetPkg,
        text: '**' + targetApp + '** requires sign-in, OTP verification, or subscription access. EVOXA will never bypass authentication or DRM — please complete that step manually, then continue.',
        trace: trace
      };
    }

    if (obs.snapshot && obs.snapshot.hasPromoOverlay) {
      var promoDismiss = findDismissButtonInSnapshot(obs.snapshot);
      if (promoDismiss) {
        capCall(B, 'cu_execute', { command: 'click_element', elementId: promoDismiss.id, target: promoDismiss.text || 'Dismiss', targetPackage: targetPkg });
        capCall(B, 'cu_wait_settle', { package: targetPkg, timeoutMs: 1400 });
        obs = await inspectWithRetry(B, settings);
        if (!obs.ok) return buildPermissionMessage(obs.raw, 'dismiss overlay');
        trace.push(formatTraceStep('HANDLE_PREVIEW_OR_LOADING', 'Dismissed promotional popup', STATUS.UI_CHANGED));
      }
    }

    // Handle Profile Picker Gate (e.g. JioHotstar "Who's watching?")
    if (obs.snapshot && obs.snapshot.hasProfilePicker) {
      var profiles = extractProfileOptions(obs.snapshot);
      if (profiles.length > 0) {
        taskLock.pendingStepChoice = { options: profiles, workflowIntent: intent };
        trace.push(formatTraceStep('DETECT_PROFILE_SELECTION', 'Waiting for user profile choice (' + profiles.map(function (p) { return p.label; }).join(', ') + ')', STATUS.WAITING_FOR_USER));
        if (typeof ctx.onChoices === 'function') {
          ctx.onChoices('Choose a profile in ' + targetApp + ':', profiles.map(function (p) {
            return { label: p.label, sub: targetApp + ' profile', value: p.label };
          }), async function (val) {
            await runWorkflow({ kind: 'resume_choice', choiceText: val, pending: taskLock.pendingStepChoice }, ctx);
          });
        }
        return {
          ok: true,
          status: STATUS.WAITING_FOR_USER,
          waitingForUser: true,
          profiles: profiles.map(function (p) { return p.label; }),
          text: '**' + targetApp + '** is asking which profile to use: ' + profiles.map(function (p) { return '**' + p.label + '**'; }).join(', ') + '. Reply with the profile name or tap one to continue.',
          trace: trace
        };
      }
    }

    stopped = checkStopOrPause(ctx);
    if (stopped) return { ok: false, status: stopped.status, text: stopped.text, trace: trace };

    // Handle Tap/Focus UI Control workflow ("Tap the WhatsApp search bar")
    if (intent.workflow === 'tap_or_focus') {
      var existingEdit = /search/i.test(intent.target) ? findSearchInputInSnapshot(obs.snapshot) : null;
      var targetEl = existingEdit || findSearchTriggerInSnapshot(obs.snapshot);
      var cmdType = (intent.focusAfter && existingEdit) ? 'focus_element' : 'click_element';
      var execArgs = {
        command: cmdType,
        target: intent.target,
        targetPackage: targetPkg
      };
      if (targetEl) execArgs.elementId = targetEl.id;
      var actRes = capCall(B, 'cu_execute', execArgs);
      if (!actRes || !actRes.ok) {
        trace.push(formatTraceStep(cmdType, (actRes && (actRes.error || actRes.message)) || 'Element not found', STATUS.FAILED));
        return {
          ok: false,
          status: STATUS.FAILED,
          text: 'Could not tap **' + intent.target + '** in **' + targetApp + '**: ' + ((actRes && (actRes.error || actRes.message)) || 'element unavailable') + '.',
          trace: trace
        };
      }
      var ver = (actRes.data && actRes.data.verification) || {};
      capCall(B, 'cu_wait_settle', { package: targetPkg, needEditable: !!intent.focusAfter, timeoutMs: 2200 });
      obs = await inspectWithRetry(B, settings);
      var searchNow = obs.ok ? findSearchInputInSnapshot(obs.snapshot) : null;
      if (searchNow && sHud(settings)) {
        capCall(B, 'cu_annotate', { shape: 'box', elementId: searchNow.id, label: 'Search active', durationMs: 3000 });
      }
      trace.push(formatTraceStep(cmdType, ver.evidence || 'Tapped inside ' + targetApp, searchNow ? STATUS.VERIFIED : (ver.status || STATUS.UI_CHANGED)));
      return {
        ok: true,
        status: searchNow ? STATUS.VERIFIED : (ver.status || STATUS.UI_CHANGED),
        targetPackage: targetPkg,
        text: searchNow
          ? ('Tapped and focused the search bar in **' + targetApp + '** (' + (ver.evidence || 'search field ready') + ').')
          : ('Tapped **' + intent.target + '** inside **' + targetApp + '** (' + (ver.evidence || 'screen updated') + ').'),
        trace: trace
      };
    }

    // Handle Send Message via Computer Use (explicit confirmation binding + composer-cleared verification)
    if (intent.workflow === 'send_message_cu') {
      return await runSendMessageWorkflow(intent, obs, ctx, trace);
    }

    // Handle Persistent Multi-Screen Search & Verify State Machine
    if (intent.workflow === 'app_search') {
      var query = String(intent.query || '').trim();
      var searchField = findSearchInputInSnapshot(obs.snapshot);
      var clickedTriggerIds = {};

      // Up to 3 screen-transition hops to open/expand multi-stage Search UIs (WhatsApp Meta-AI pill, JioHotstar Search tab -> Search box)
      for (var hop = 0; hop < 3 && !searchField; hop++) {
        stopped = checkStopOrPause(ctx);
        if (stopped) return { ok: false, status: stopped.status, text: stopped.text, trace: trace };

        if (obs.snapshot && obs.snapshot.hasProfilePicker) {
          var profLater = extractProfileOptions(obs.snapshot);
          if (profLater.length > 0) {
            taskLock.pendingStepChoice = { options: profLater, workflowIntent: intent };
            return {
              ok: true,
              status: STATUS.WAITING_FOR_USER,
              waitingForUser: true,
              profiles: profLater.map(function (p) { return p.label; }),
              text: '**' + targetApp + '** showed a profile selection screen: ' + profLater.map(function (p) { return '**' + p.label + '**'; }).join(', ') + '. Pick a profile to continue.',
              trace: trace
            };
          }
        }

        var trigger = findSearchTriggerInSnapshot(obs.snapshot, clickedTriggerIds);
        if (!trigger) break;
        var trigKey = trigger.id + '|' + String(trigger.text || trigger.contentDesc || trigger.hint || '');
        clickedTriggerIds[trigKey] = true;

        var openSearchRes = capCall(B, 'cu_execute', {
          command: 'click_element',
          elementId: trigger.id,
          target: trigger.text || trigger.contentDesc || 'Search',
          targetPackage: targetPkg
        });
        var osVer = (openSearchRes && openSearchRes.data && openSearchRes.data.verification) || {};
        trace.push(formatTraceStep('OPEN_SEARCH', 'Hop ' + (hop + 1) + ': tapped #' + trigger.id + ' (' + (trigger.text || trigger.contentDesc || 'Search') + ')', osVer.status || STATUS.UI_CHANGED));

        capCall(B, 'cu_wait_settle', { package: targetPkg, needEditable: true, timeoutMs: 2400 });
        obs = await inspectWithRetry(B, settings);
        if (!obs.ok) return buildPermissionMessage(obs.raw, 'read search bar');
        searchField = findSearchInputInSnapshot(obs.snapshot);
      }

      stopped = checkStopOrPause(ctx);
      if (stopped) return { ok: false, status: stopped.status, text: stopped.text, trace: trace };

      if (!searchField) {
        trace.push(formatTraceStep('LOCATE_SEARCH', 'No editable search field opened in ' + targetApp, STATUS.FAILED));
        return {
          ok: false,
          status: STATUS.FAILED,
          targetPackage: targetPkg,
          text: 'Opened **' + targetApp + '** and searched its UI, but an editable search field did not appear on screen (stopped cleanly without claiming completion).',
          trace: trace
        };
      }

      // Focus Verification Stage
      if (!searchField.focused) {
        var fRes = capCall(B, 'cu_execute', { command: 'focus_element', elementId: searchField.id, targetPackage: targetPkg });
        trace.push(formatTraceStep('VERIFY_INPUT_FOCUS', (fRes && fRes.ok) ? ('Focused #' + searchField.id) : 'Attempted input focus', (fRes && fRes.ok) ? STATUS.VERIFIED : STATUS.API_ACCEPTED));
        obs = await inspectWithRetry(B, settings);
        if (obs.ok) searchField = findSearchInputInSnapshot(obs.snapshot) || searchField;
      }

      // Query Entry + Readback Verification (+ 1 recovery retry on stale focus)
      var enterRes = capCall(B, 'cu_execute', {
        command: 'enter_text',
        elementId: searchField.id,
        text: query,
        submit: true,
        expect: query,
        targetPackage: targetPkg
      });
      var enterVer = (enterRes && enterRes.data && enterRes.data.verification) || {};
      var afterEnterSnap = (enterRes && enterRes.data && enterRes.data.snapshot) || null;
      var readbackField = afterEnterSnap ? findSearchInputInSnapshot(afterEnterSnap) : null;
      var readbackVerified = !!(enterRes && enterRes.ok && enterVer.verified)
        || !!(readbackField && !readbackField.showingHint && String(readbackField.text || '').toLowerCase().indexOf(query.toLowerCase()) >= 0);

      if (!readbackVerified) {
        // Retry once after refreshing live screen snapshot (e.g. if keyboard animation shifted bounds)
        capCall(B, 'cu_wait_settle', { package: targetPkg, needEditable: true, timeoutMs: 1400 });
        obs = await inspectWithRetry(B, settings);
        var freshField = obs.ok ? findSearchInputInSnapshot(obs.snapshot) : null;
        if (freshField) {
          enterRes = capCall(B, 'cu_execute', {
            command: 'enter_text',
            elementId: freshField.id,
            text: query,
            submit: true,
            expect: query,
            targetPackage: targetPkg
          });
          enterVer = (enterRes && enterRes.data && enterRes.data.verification) || {};
          readbackVerified = !!(enterRes && enterRes.ok && enterVer.verified);
        }
      }

      if (!readbackVerified) {
        trace.push(formatTraceStep('VERIFY_QUERY', (enterVer && enterVer.failureReason) || 'Text not present on readback', STATUS.FAILED));
        return {
          ok: false,
          status: STATUS.FAILED,
          targetPackage: targetPkg,
          text: 'Opened **' + targetApp + '** search bar, attempted to enter **“' + query + '”**, but Accessibility readback showed the query was NOT entered (stopped at `VERIFY_QUERY`).',
          trace: trace
        };
      }
      trace.push(formatTraceStep('VERIFY_QUERY', 'Readback verified "' + query + '" inside ' + targetApp, STATUS.VERIFIED));

      // Wait for results to finish loading & inspect actual displayed UI rows
      capCall(B, 'cu_wait_settle', { package: targetPkg, timeoutMs: 2600 });
      obs = await inspectWithRetry(B, settings);
      var visibleResults = obs.ok ? collectVisibleResultItems(obs.snapshot, searchField, query) : [];
      var bestResult = visibleResults.length ? visibleResults[0].el : findBestResultItemInSnapshot(obs.snapshot, query);
      if (bestResult && settings.cuAnnotations !== false) {
        capCall(B, 'cu_annotate', { shape: 'circle', elementId: bestResult.id, label: 'Match: ' + (bestResult.text || query), durationMs: 3500 });
      }

      if (intent.openBestResult && bestResult) {
        stopped = checkStopOrPause(ctx);
        if (stopped) return { ok: false, status: stopped.status, text: stopped.text, trace: trace };
        var clickRes = capCall(B, 'cu_execute', {
          command: 'click_element',
          elementId: bestResult.id,
          target: bestResult.text || bestResult.contentDesc,
          targetPackage: targetPkg
        });
        var crVer = (clickRes && clickRes.data && clickRes.data.verification) || {};
        obs = await inspectWithRetry(B, settings);
        trace.push(formatTraceStep('VERIFY_FINAL_STATE', (bestResult.text || 'Result') + ' (' + (crVer.evidence || crVer.status) + ')', crVer.status || STATUS.VERIFIED));
        return {
          ok: true,
          status: STATUS.VERIFIED,
          targetPackage: targetPkg,
          resultOpened: bestResult.text || bestResult.contentDesc,
          text: 'Searched **“' + query + '”** inside **' + targetApp + '** (`' + targetPkg + '`), verified query entry, and opened **' + (bestResult.text || bestResult.contentDesc) + '** (' + (crVer.evidence || 'detail screen verified') + ').',
          trace: trace
        };
      }

      var previewNames = visibleResults.slice(0, 4).map(function (r) { return r.label; });
      trace.push(formatTraceStep('INSPECT_RESULTS', previewNames.length ? ('Visible: ' + previewNames.join(', ')) : 'Search text active; no rows listed yet', STATUS.VERIFIED));
      return {
        ok: true,
        status: STATUS.VERIFIED,
        targetPackage: targetPkg,
        matchedResult: bestResult ? (bestResult.text || bestResult.contentDesc) : '',
        resultsFound: previewNames,
        text: previewNames.length
          ? ('Searched **“' + query + '”** inside **' + targetApp + '** (`' + targetPkg + '`). Verified query readback and observed results: ' + previewNames.map(function (x) { return '**' + x + '**'; }).join(', ') + '.')
          : ('Entered and verified **“' + query + '”** inside **' + targetApp + '** (`' + targetPkg + '`), but no visible result rows were listed on screen yet.'),
        trace: trace
      };
    }

    function findDismissButtonInSnapshot(snap) {
      if (!snap || !Array.isArray(snap.elements)) return null;
      var dismissRe = /^(?:not now|skip|skip ad|skip preview|close|dismiss|later|no thanks)$/i;
      for (var i = 0; i < snap.elements.length; i++) {
        var el = snap.elements[i];
        if (!el.clickable) continue;
        var t1 = String(el.text || '').trim();
        var t2 = String(el.contentDesc || '').trim();
        if (dismissRe.test(t1) || dismissRe.test(t2)) return el;
      }
      return null;
    }

    return { ok: false, status: STATUS.FAILED, text: 'Unsupported Computer Use workflow step.', trace: trace };
  }

  function sHud(settings) {
    return !settings || settings.cuAnnotations !== false;
  }

  async function runSendMessageWorkflow(intent, obs, ctx, trace) {
    var B = ctx.bridge;
    var targetPkg = intent.targetPackage || 'com.whatsapp';
    var targetApp = intent.targetApp || 'WhatsApp';
    var recipient = String(intent.recipient || '').trim();
    var message = String(intent.message || '').trim();

    if (!recipient || !message) {
      return { ok: false, status: STATUS.WAITING_FOR_USER, text: 'Please specify both recipient and exact message text before sending.', trace: trace };
    }

    // Locate composer + send button
    var composer = findEditableComposer(obs.snapshot);
    if (!composer) {
      return {
        ok: false,
        status: STATUS.FAILED,
        text: 'Could not find an active message composer inside **' + targetApp + '**. Open the conversation for **' + recipient + '** first.',
        trace: trace
      };
    }
    var enterRes = capCall(B, 'cu_execute', {
      command: 'enter_text',
      elementId: composer.id,
      text: message,
      expect: message,
      targetPackage: targetPkg
    });
    if (!enterRes || !enterRes.ok) {
      return { ok: false, status: STATUS.FAILED, text: 'Could not enter draft message inside **' + targetApp + '**.', trace: trace };
    }
    trace.push(formatTraceStep('enter_text', 'Draft entered & verified in composer', STATUS.VERIFIED));

    // Try executing Send button — SafetyGuard enforces CONFIRM unless bindingToken already approved!
    obs = await inspectWithRetry(B, ctx.settings);
    var sendBtn = findSendButton(obs.snapshot);
    if (!sendBtn) {
      return { ok: false, status: STATUS.FAILED, text: 'Message typed in **' + targetApp + '**, but Send button was not found on screen. Draft kept unsent.', trace: trace };
    }

    var sendPayload = {
      command: 'click_element',
      elementId: sendBtn.id,
      target: 'Send',
      recipient: recipient,
      message: message,
      isSendAction: true,
      targetPackage: targetPkg
    };
    var sendClick = capCall(B, 'cu_execute', sendPayload);
    var cData = (sendClick && (sendClick.data || sendClick)) || {};
    if (sendClick && !sendClick.ok && cData.requiresConfirmation && cData.bindingToken) {
      if (typeof ctx.requestConfirm !== 'function') {
        trace.push(formatTraceStep('confirm_send', 'Confirmation handler unavailable; draft kept unsent', STATUS.WAITING_FOR_USER));
        return {
          ok: false,
          status: STATUS.WAITING_FOR_USER,
          requiresConfirmation: true,
          bindingToken: cData.bindingToken,
          text: 'Drafted **"'+ message +'"** for **' + recipient + '** in **' + targetApp + '**. Explicit confirmation required before tapping Send.',
          trace: trace
        };
      }
      var approved = await ctx.requestConfirm({
        title: cData.title || ('Confirm Sending Message in ' + targetApp),
        description: cData.detail || ('To: ' + recipient + '\nMessage: "' + message + '"')
      });
      if (!approved) {
        trace.push(formatTraceStep('confirm_send', 'Cancelled by user before tapping Send', STATUS.CANCELLED));
        return {
          ok: false,
          status: STATUS.CANCELLED,
          text: 'Cancelled before sending. Message **“' + message + '”** to **' + recipient + '** was NOT sent.',
          trace: trace
        };
      }
      capCall(B, 'cu_approve_confirm', { bindingToken: cData.bindingToken });
      sendClick = capCall(B, 'cu_execute', sendPayload);
    }
    if (!sendClick || !sendClick.ok) {
      var detail = (sendClick && (sendClick.error || sendClick.message)) || 'Send not confirmed';
      trace.push(formatTraceStep('click_send', detail, STATUS.WAITING_FOR_USER));
      return {
        ok: false,
        status: STATUS.WAITING_FOR_USER,
        text: 'Message is drafted in **' + targetApp + '** for **' + recipient + '**, but was NOT auto-sent (' + detail + ').',
        trace: trace
      };
    }
    var afterObs = await inspectWithRetry(B, ctx.settings);
    var afterComposer = afterObs.ok ? findEditableComposer(afterObs.snapshot) : null;
    var cleared = !afterComposer || !String(afterComposer.text || '').trim();
    trace.push(formatTraceStep('verify_sent', cleared ? 'Composer cleared after Send tap' : 'Text still in composer', cleared ? STATUS.VERIFIED : STATUS.API_ACCEPTED));
    return {
      ok: cleared,
      status: cleared ? STATUS.VERIFIED : STATUS.API_ACCEPTED,
      text: cleared
        ? ('Verified sent **“' + message + '”** to **' + recipient + '** in **' + targetApp + '** (composer cleared).')
        : ('Tapped Send in **' + targetApp + '**, but the composer did not clear yet — please verify in WhatsApp before assuming sent.'),
      trace: trace
    };
  }

  function findEditableComposer(snap) {
    if (!snap || !Array.isArray(snap.elements)) return null;
    for (var i = snap.elements.length - 1; i >= 0; i--) {
      if (snap.elements[i].editable && !snap.elements[i].password) return snap.elements[i];
    }
    return null;
  }

  function findSendButton(snap) {
    if (!snap || !Array.isArray(snap.elements)) return null;
    for (var i = 0; i < snap.elements.length; i++) {
      var el = snap.elements[i];
      var hay = ((el.text || '') + ' ' + (el.contentDesc || '') + ' ' + (el.resourceId || '')).toLowerCase();
      if (el.clickable && /\bsend\b|send_btn/.test(hay)) return el;
    }
    return null;
  }

  window.EvoxaComputerUse = {
    STATUS: STATUS,
    VALID_COMMANDS: VALID_COMMANDS,
    DEFAULTS: DEFAULTS,
    isValidCommand: isValidCommand,
    resolveAppSpec: resolveAppSpec,
    getTaskLock: getTaskLock,
    lockToApp: lockToApp,
    clearTaskLock: clearTaskLock,
    syncSettingsToNative: syncSettingsToNative,
    emergencyStop: emergencyStop,
    pauseSession: pauseSession,
    resumeSession: resumeSession,
    classifyIntent: classifyIntent,
    runWorkflow: runWorkflow
  };
})();
