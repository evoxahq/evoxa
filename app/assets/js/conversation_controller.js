// EVOXA 9.2 — Centralized Full-Duplex Voice Conversation Controller
// Coordinates turn-taking, 14-state conversation machine, two-stage barge-in,
// adaptive end-of-turn pausing, coordinated cancellation, and Error 12/13 recovery
// across Chat Composer, Voice Page, and Digital Assistant Overlay.

(function () {
  'use strict';

  var STATES = {
    IDLE: 'IDLE',
    INITIALIZING: 'INITIALIZING',
    LISTENING: 'LISTENING',
    SPEECH_DETECTED: 'SPEECH_DETECTED',
    TRANSCRIBING: 'TRANSCRIBING',
    USER_TURN_FINALIZING: 'USER_TURN_FINALIZING',
    THINKING: 'THINKING',
    ASSISTANT_SPEAKING: 'ASSISTANT_SPEAKING',
    BARGE_IN_PENDING: 'BARGE_IN_PENDING',
    BARGE_IN_CONFIRMED: 'BARGE_IN_CONFIRMED',
    RECOVERING: 'RECOVERING',
    INTERRUPTED: 'INTERRUPTED',
    ERROR: 'ERROR',
    CLOSED: 'CLOSED'
  };

  var VALID_STATE_LIST = [
    STATES.IDLE, STATES.INITIALIZING, STATES.LISTENING, STATES.SPEECH_DETECTED,
    STATES.TRANSCRIBING, STATES.USER_TURN_FINALIZING, STATES.THINKING,
    STATES.ASSISTANT_SPEAKING, STATES.BARGE_IN_PENDING, STATES.BARGE_IN_CONFIRMED,
    STATES.RECOVERING, STATES.INTERRUPTED, STATES.ERROR, STATES.CLOSED
  ];

  var VOICE_MODES = ['auto', 'live', 'eco', 'offline'];

  var SESSION_STATES_17 = [
    'IDLE', 'INITIALIZING', 'LISTENING', 'SPEECH_DETECTED', 'TRANSCRIBING',
    'USER_TURN_FINALIZING', 'THINKING', 'ASSISTANT_SPEAKING', 'LISTENING_FOR_FOLLOWUP',
    'BARGE_IN_PENDING', 'BARGE_IN_CONFIRMED', 'INTERRUPTED', 'RECOVERING',
    'WAITING_FOR_PERMISSION', 'OFFLINE', 'ERROR', 'CLOSED'
  ];

  // EVOXA 9.3 Adaptive Turn Completion Engine + Conversation Controller

  // Trailing conjunctions, prepositions, open clauses, Hindi/Hinglish connectors & hesitation markers
  var INCOMPLETE_TRAILING_RE = /(?:,|\u2026|\.\.\.|-|\b(?:and|or|but|so|because|since|although|though|if|unless|when|while|then|about|for|with|without|to|from|in|into|on|upon|at|by|of|between|among|the|a|an|that|which|who|whom|whose|than|like|means|actually|basically|maybe|wait|sorry|explain\s+how|tell\s+me\s+about|focus\s+on|compare|check\s+whether|what\s+is\s+the\s+difference|aur|lekin|par|magar|kyunki|agar|jab|tab|phir|matlab|ya|ki|ke|ka|ko|se|mein|me|pe|wala|hota|hai\s+ki))\s*$/i;
  var INTERRUPTION_OPENER_RE = /^(?:wait|hold\s*on|stop|no|sorry|actually|one\s*sec(?:ond)?|ek\s*minute|ek\s*second|suno|ruko|nahi|excuse\s*me)\b[\s,!.?]*$/i;
  var STANDALONE_COMMAND_RE = /^(?:open|launch|close|play|pause|stop|call|dial|message|send|set|start|check|turn\s+(?:on|off)|enable|disable)\s+\S+/i;
  var TERMINAL_PUNCT_RE = /[.?!\u0964]\s*$/;
  var FILLER_DEDUPE_RE = /^(?:wait|hold|actually|sorry|i|uh|um)$/i;

  function joinUtterances(prev, next) {
    var a = String(prev || '').trim();
    var b = String(next || '').trim();
    if (!a) return b;
    if (!b) return a;
    var aLow = a.toLowerCase();
    var bLow = b.toLowerCase();
    if (bLow.indexOf(aLow) === 0) return b;
    if (aLow.indexOf(bLow) === 0 && bLow.length < aLow.length) return a;
    // Word-level suffix/prefix overlap deduplication while preserving legitimate repeated intensifiers ("very very good")
    var aw = a.split(/\s+/);
    var bw = b.split(/\s+/);
    var maxOverlap = Math.min(4, aw.length, bw.length);
    for (var k = maxOverlap; k >= 2; k--) {
      var tail = aw.slice(aw.length - k).join(' ').toLowerCase();
      var head = bw.slice(0, k).join(' ').toLowerCase();
      if (tail === head) {
        return a + (bw.length > k ? (' ' + bw.slice(k).join(' ')) : '');
      }
    }
    if (aw.length >= 1 && bw.length >= 1) {
      var lastA = aw[aw.length - 1].toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
      var firstB = bw[0].toLowerCase().replace(/[^a-z0-9\u0900-\u097f]/g, '');
      if (lastA && lastA === firstB && FILLER_DEDUPE_RE.test(lastA)) {
        return a + (bw.length > 1 ? (' ' + bw.slice(1).join(' ')) : '');
      }
    }
    return a + ' ' + b;
  }

  function isIncompleteFragment(text) {
    var s = String(text || '').trim();
    if (!s) return false;
    if (INTERRUPTION_OPENER_RE.test(s)) return true;
    var words = s.split(/\s+/);
    if (TERMINAL_PUNCT_RE.test(s) && !/\.\.\.\s*$/.test(s) && words.length > 2) return false;
    if (INCOMPLETE_TRAILING_RE.test(s)) return true;
    return false;
  }

  function evaluateTurnCompletion(text, patienceMode, isPostBarge, ctx) {
    ctx = ctx || {};
    var s = String(text || '').trim();
    if (!s) return { holdMs: 0, decision: 'empty', reason: 'no_text' };
    var mode = patienceMode || 'balanced';
    var words = s.split(/\s+/);
    var wc = words.length;

    if (ctx.partialRecovered && wc >= 2 && !TERMINAL_PUNCT_RE.test(s)) {
      return {
        holdMs: mode === 'long_explanation' ? 2200 : (mode === 'patient' || mode === 'slow' ? 1850 : 1250),
        decision: 'wait_for_completion',
        reason: 'partial_recovered_mid_pause'
      };
    }

    var scale = mode === 'long_explanation' ? 1.65
      : (mode === 'patient' || mode === 'slow') ? 1.45
      : (mode === 'multilingual') ? 1.28
      : (mode === 'noisy') ? 1.15
      : (mode === 'quick' || mode === 'fast') ? 0.65
      : 1.05;

    if (INTERRUPTION_OPENER_RE.test(s) || (isPostBarge && wc <= 2 && !STANDALONE_COMMAND_RE.test(s))) {
      return {
        holdMs: Math.round(1050 * scale),
        decision: 'wait_for_completion',
        reason: 'interruption_opener_wait'
      };
    }

    if (INCOMPLETE_TRAILING_RE.test(s)) {
      return {
        holdMs: Math.round(1200 * scale),
        decision: 'wait_for_completion',
        reason: 'incomplete_syntactic_boundary'
      };
    }

    // Complete sentence with explicit terminal punctuation or standalone quick device action commits immediately
    if (TERMINAL_PUNCT_RE.test(s) && !/\.\.\.\s*$/.test(s)) {
      return { holdMs: 0, decision: 'commit_now', reason: 'terminal_punctuation' };
    }
    if (STANDALONE_COMMAND_RE.test(s) && wc >= 2 && wc <= 5) {
      return { holdMs: 0, decision: 'commit_now', reason: 'complete_device_command' };
    }

    // For longer unpunctuated explanations / breathing pauses, allow brief continuation grace window
    if (mode === 'patient' || mode === 'long_explanation' || mode === 'slow' || mode === 'multilingual') {
      if (wc <= 6 || (ctx.recentPartialDeltaMs != null && ctx.recentPartialDeltaMs < 650)) {
        return {
          holdMs: Math.round(700 * scale),
          decision: 'wait_for_completion',
          reason: 'profile_' + mode + '_pause_cushion'
        };
      }
    } else if (mode === 'balanced' && wc >= 4 && !/^(what|who|when|where|why|how|which|is|are|can|could|would|do|does|did)\b/i.test(s)) {
      return { holdMs: 420, decision: 'wait_for_completion', reason: 'unpunctuated_clause_cushion' };
    }

    return { holdMs: 0, decision: 'commit_now', reason: 'complete_utterance' };
  }

  function computeFinalizeHoldMs(text, patienceMode, isPostBarge, ctx) {
    return evaluateTurnCompletion(text, patienceMode, isPostBarge, ctx).holdMs;
  }

  function describeRecognitionIssue(code, rawReason, langPref) {
    var n = Number(code);
    var reason = String(rawReason || '').trim();
    var pref = String(langPref || 'auto').trim() || 'auto';
    var low = reason.toLowerCase();

    if (n === 12 || /language.*not.*support/i.test(low)) {
      return {
        code: 12,
        title: 'Recognition language unavailable on selected engine',
        message: pref !== 'auto'
          ? ('The active speech engine does not support "' + pref + '" directly. Your language preference was kept without switching to English silently.')
          : 'The active device speech engine rejected automatic multi-language switching.',
        suggestion: 'Choose a supported language or allow Google / Cloud fallback in Voice Settings.',
        canAutoRecover: true,
        requiresLanguageChoice: true,
        recoverableByEngineSwitch: true
      };
    }
    if (n === 13 || /language.*unavail/i.test(low)) {
      return {
        code: 13,
        title: 'Offline language pack not downloaded',
        message: 'This recognition language is supported, but its offline voice pack is not downloaded yet.',
        suggestion: 'Allow Auto / Cloud Speech fallback or download the voice pack in Android Speech Settings.',
        canAutoRecover: true,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: true
      };
    }
    if (n === 8 || /busy/i.test(low)) {
      return {
        code: 8,
        title: 'Microphone session resetting',
        message: 'Speech recognizer was busy cleaning up an earlier session.',
        suggestion: 'Retrying automatically.',
        canAutoRecover: true,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    if (n === 11 || /disconnect/i.test(low)) {
      return {
        code: 11,
        title: 'Speech service reconnecting',
        message: 'The Android speech recognition service disconnected.',
        suggestion: 'Rebinding recognizer cleanly.',
        canAutoRecover: true,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    if (n === 9 || /permission|denied/i.test(low)) {
      return {
        code: 9,
        title: 'Microphone permission needed',
        message: 'EVOXA needs microphone permission before listening.',
        suggestion: 'Tap Allow Microphone Permission or enable Mic access in Android Settings.',
        canAutoRecover: false,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    if (n === 6 || /timeout/i.test(low)) {
      return {
        code: 6,
        title: 'No speech heard',
        message: 'Stopped listening after silence.',
        suggestion: 'Tap the mic and start speaking.',
        canAutoRecover: false,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    if (n === 7 || /no.*match|empty/i.test(low)) {
      return {
        code: 7,
        title: 'Could not catch that clearly',
        message: 'Speech audio was captured, but no clear words matched.',
        suggestion: 'Speak a little closer or tap Retry.',
        canAutoRecover: false,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    if (n === 1 || n === 2 || /network/i.test(low)) {
      return {
        code: n || 2,
        title: 'Network unreachable for cloud speech',
        message: 'Cloud speech recognition could not reach the server.',
        suggestion: 'Check connection or switch to an offline-ready language.',
        canAutoRecover: true,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    if (n === 3 || /audio/i.test(low)) {
      return {
        code: 3,
        title: 'Microphone input interrupted',
        message: 'Another app or audio route briefly held the microphone.',
        suggestion: 'Tap Retry once audio is free.',
        canAutoRecover: true,
        requiresLanguageChoice: false,
        recoverableByEngineSwitch: false
      };
    }
    return {
      code: isNaN(n) ? 0 : n,
      title: 'Voice recognition interrupted',
      message: reason || 'Speech recognition encountered an unexpected condition.',
      suggestion: 'Tap Retry to start a fresh listening turn.',
      canAutoRecover: false,
      requiresLanguageChoice: false,
      recoverableByEngineSwitch: false
    };
  }

  function createConversationController(opts) {
    opts = opts || {};
    var uiSource = opts.uiSource || 'voice_page';
    var state = STATES.IDLE;
    var subState = '';
    var turnGen = 1;
    var activeSessionId = 0;
    var continuousMode = !!opts.continuous;
    var muted = false;
    var handsFree = !!opts.handsFree;
    var wakeStarted = false;
    var partialText = '';
    var pendingTurnText = '';
    var pendingTurnMeta = null;
    var postBargeWindow = false;
    var finalizeTimer = null;
    var finalizeStartedAt = 0;
    var recoveryAttempts = 0;
    var maxRecoveryAttempts = 2;
    var staleCallbackRejects = 0;
    var falseInterruptionCount = 0;
    var missedInterruptionCount = 0;
    var lastBargePendingAt = 0;
    var lastTtsCancelStartedAt = 0;
    var lastTtsStopLatencyMs = -1;
    var lastError = null;
    var lastCompletedAssistantText = '';
    var currentSettings = opts.settings || {};
    var maxFinalizeHoldMs = 4500;
    var lastPartialAtMs = 0;
    var lastSpeechActivityAtMs = 0;
    var finalReceivedAtMs = 0;
    var turnCompletionDecision = 'idle';
    var turnCompletionReason = '';
    var ttsCancelReason = 'none';
    var staleTtsPending = false;

    var hearingCtrl = opts.hearingController || (
      window.EvoxaHearing && window.EvoxaHearing.createController
        ? window.EvoxaHearing.createController({ uiSource: uiSource })
        : null
    );

    function nowMs() { return Date.now(); }

    function clearFinalizeTimer() {
      if (finalizeTimer) {
        clearTimeout(finalizeTimer);
        finalizeTimer = null;
      }
    }

    function getStatusLabel() {
      if (state === STATES.INITIALIZING && subState === 'checking_language') {
        return 'Checking recognition language';
      }
      switch (state) {
        case STATES.IDLE: return 'Ready';
        case STATES.INITIALIZING: return 'Initializing';
        case STATES.LISTENING: return 'Listening';
        case STATES.SPEECH_DETECTED: return 'Speech detected';
        case STATES.TRANSCRIBING: return 'Transcribing';
        case STATES.USER_TURN_FINALIZING: return 'Waiting for user completion';
        case STATES.THINKING: return 'Thinking';
        case STATES.ASSISTANT_SPEAKING: return 'Speaking';
        case STATES.BARGE_IN_PENDING: return 'Possible interruption';
        case STATES.BARGE_IN_CONFIRMED: return 'Interruption confirmed';
        case STATES.RECOVERING: return 'Recovering';
        case STATES.INTERRUPTED: return 'Interrupted';
        case STATES.ERROR: return (lastError && lastError.title) ? lastError.title : 'Recognition unavailable';
        case STATES.CLOSED: return 'Closed';
        default: return 'Ready';
      }
    }

    function emitState() {
      if (typeof opts.onStateChange === 'function') {
        opts.onStateChange(getSnapshot());
      }
    }

    function transition(nextState, nextSubState) {
      if (state === STATES.CLOSED && nextState !== STATES.INITIALIZING && nextState !== STATES.IDLE) {
        return false;
      }
      state = nextState;
      subState = nextSubState || '';
      emitState();
      return true;
    }

    function isStaleSession(sid) {
      if (sid && activeSessionId && sid < activeSessionId) {
        staleCallbackRejects += 1;
        return true;
      }
      if (sid && sid > activeSessionId) activeSessionId = sid;
      return false;
    }

    function rejectIfStale(gen, sid) {
      if (gen !== turnGen) {
        staleCallbackRejects += 1;
        return true;
      }
      return isStaleSession(sid);
    }

    function getSnapshot() {
      return {
        state: state,
        subState: subState,
        label: getStatusLabel(),
        uiSource: uiSource,
        turnGen: turnGen,
        sessionId: activeSessionId,
        continuousMode: continuousMode,
        muted: muted,
        handsFree: handsFree,
        partialText: partialText,
        pendingTurnText: pendingTurnText,
        recoveryAttempts: recoveryAttempts,
        staleCallbackRejects: staleCallbackRejects,
        falseInterruptionCount: falseInterruptionCount,
        missedInterruptionCount: missedInterruptionCount,
        ttsStopLatencyMs: lastTtsStopLatencyMs,
        turnCompletionDecision: turnCompletionDecision,
        turnCompletionReason: turnCompletionReason,
        ttsCancelReason: ttsCancelReason,
        lastPartialAtMs: lastPartialAtMs,
        lastSpeechActivityAtMs: lastSpeechActivityAtMs,
        finalReceivedAtMs: finalReceivedAtMs,
        lastError: lastError
      };
    }

    function commitPendingTurn(reason) {
      clearFinalizeTimer();
      var text = String(pendingTurnText || '').trim();
      var meta = pendingTurnMeta || {};
      pendingTurnText = '';
      pendingTurnMeta = null;
      finalizeStartedAt = 0;
      postBargeWindow = false;
      turnCompletionDecision = 'commit';
      turnCompletionReason = reason || 'final';
      if (!text) return false;
      if (state === STATES.CLOSED || state === STATES.IDLE || state === STATES.INTERRUPTED) return false;
      var gen = ++turnGen;
      transition(STATES.THINKING, reason || 'turn_ready');
      if (typeof opts.onUserTurnReady === 'function') {
        opts.onUserTurnReady(text, Object.assign({}, meta, { turnGen: gen, commitReason: reason || 'final' }));
      }
      return true;
    }

    function startListening(startOpts) {
      startOpts = startOpts || {};
      if (muted && !startOpts.forceUnmute) return false;
      if (startOpts.forceUnmute) muted = false;
      clearFinalizeTimer();
      if (startOpts.settings) currentSettings = startOpts.settings;
      if (typeof startOpts.continuous === 'boolean') continuousMode = startOpts.continuous;
      if (typeof startOpts.handsFree === 'boolean') handsFree = startOpts.handsFree;
      wakeStarted = !!startOpts.wake;
      if (startOpts.uiSource) {
        uiSource = startOpts.uiSource;
        if (hearingCtrl) hearingCtrl.setUiSource(uiSource);
      }
      lastError = null;
      partialText = '';
      if (!startOpts.keepPendingTurn) {
        pendingTurnText = '';
        pendingTurnMeta = null;
      }
      if (!startOpts.preserveRecoveryCount) recoveryAttempts = 0;
      turnGen += 1;
      transition(STATES.INITIALIZING, 'initializing_mic');
      if (hearingCtrl) {
        hearingCtrl.start({
          uiSource: uiSource,
          settings: currentSettings,
          privacyLocalOnly: !!startOpts.privacyLocalOnly,
          wake: wakeStarted,
          handsFree: handsFree
        });
      }
      return true;
    }

    function cancelAssistantResponse(reason) {
      turnGen += 1;
      clearFinalizeTimer();
      ttsCancelReason = reason || 'interrupted';
      staleTtsPending = true;
      lastTtsCancelStartedAt = nowMs();
      if (typeof opts.onCancelAssistant === 'function') {
        opts.onCancelAssistant({
          reason: reason || 'interrupted',
          turnGen: turnGen,
          preserveText: lastCompletedAssistantText
        });
      }
    }

    function handleBargeInConfirmed(payload) {
      if (state !== STATES.ASSISTANT_SPEAKING && state !== STATES.BARGE_IN_PENDING && state !== STATES.THINKING) {
        return false;
      }
      postBargeWindow = true;
      transition(STATES.BARGE_IN_CONFIRMED, 'confirmed');
      cancelAssistantResponse('barge_in');
      partialText = (payload && payload.preRollHint) ? String(payload.preRollHint) : '';
      transition(STATES.LISTENING, 'post_barge_listening');
      return true;
    }

    function interrupt(resumeListening) {
      var resume = !!resumeListening;
      cancelAssistantResponse('manual_interrupt');
      if (hearingCtrl) hearingCtrl.stop(!resume);
      if (resume && !muted) {
        startListening({ continuous: continuousMode, handsFree: handsFree, forceUnmute: true });
      } else {
        transition(STATES.INTERRUPTED, 'manual');
      }
    }

    function stopListeningOnly() {
      clearFinalizeTimer();
      if (pendingTurnText) {
        commitPendingTurn('manual_stop_commit');
        if (hearingCtrl) hearingCtrl.stop(false);
        return;
      }
      turnGen += 1;
      if (hearingCtrl) hearingCtrl.stop(false);
      if (state !== STATES.THINKING && state !== STATES.ASSISTANT_SPEAKING) {
        transition(STATES.IDLE, 'stopped');
      }
    }

    function setMuted(isMuted) {
      muted = !!isMuted;
      if (muted) {
        clearFinalizeTimer();
        pendingTurnText = '';
        pendingTurnMeta = null;
        if (hearingCtrl) hearingCtrl.stop(true);
        if (state === STATES.LISTENING || state === STATES.SPEECH_DETECTED ||
            state === STATES.USER_TURN_FINALIZING || state === STATES.INITIALIZING ||
            state === STATES.TRANSCRIBING) {
          transition(STATES.IDLE, 'muted');
        } else {
          emitState();
        }
      } else {
        emitState();
        if (continuousMode && state === STATES.IDLE) {
          startListening({ continuous: true, handsFree: handsFree });
        }
      }
      return muted;
    }

    function onAssistantThinkingStart(gen) {
      if (gen && gen !== turnGen) {
        staleCallbackRejects += 1;
        return false;
      }
      if (state === STATES.CLOSED || state === STATES.INTERRUPTED) return false;
      staleTtsPending = false;
      transition(STATES.THINKING, 'generating');
      return true;
    }

    function onAssistantTextProgress(text, gen) {
      if (gen && gen !== turnGen) {
        staleCallbackRejects += 1;
        return false;
      }
      lastCompletedAssistantText = String(text || '');
      return true;
    }

    function onAssistantSpeakQueued(gen) {
      if (gen && gen !== turnGen) {
        staleCallbackRejects += 1;
        return false;
      }
      if (state === STATES.CLOSED || state === STATES.INTERRUPTED) return false;
      staleTtsPending = false;
      transition(STATES.ASSISTANT_SPEAKING, 'queued');
      return true;
    }

    function onTtsEvent(d) {
      if (!d) return false;
      var st = String(d.state || '');
      if (st === 'stopped') {
        if (lastTtsCancelStartedAt > 0) {
          lastTtsStopLatencyMs = Math.max(0, nowMs() - lastTtsCancelStartedAt);
          lastTtsCancelStartedAt = 0;
        }
        return true;
      }
      if (st === 'queued') {
        if (state === STATES.CLOSED || state === STATES.INTERRUPTED) {
          staleCallbackRejects += 1;
          if (typeof opts.onForceStopTts === 'function') opts.onForceStopTts();
          return false;
        }
        staleTtsPending = false;
        transition(STATES.ASSISTANT_SPEAKING, 'queued');
        return true;
      }
      if (st === 'start') {
        if ((state !== STATES.ASSISTANT_SPEAKING && state !== STATES.THINKING) && (staleTtsPending || state === STATES.CLOSED || state === STATES.INTERRUPTED || state === STATES.LISTENING || state === STATES.SPEECH_DETECTED || state === STATES.BARGE_IN_CONFIRMED)) {
          // Stale or late TTS start firing while listening/interrupted/closed -> stop immediately
          staleCallbackRejects += 1;
          if (typeof opts.onForceStopTts === 'function') opts.onForceStopTts();
          return false;
        }
        staleTtsPending = false;
        transition(STATES.ASSISTANT_SPEAKING, 'tts_playing');
        return true;
      }
      if (st === 'done' || st === 'error' || st === 'unavailable') {
        if (d.barge) {
          // Stopped due to barge-in; do not revert to IDLE or double-start listening
          return true;
        }
        if (state !== STATES.ASSISTANT_SPEAKING && state !== STATES.THINKING) {
          // Likely already interrupted / barge-in / closed
          if (state === STATES.BARGE_IN_PENDING) {
            falseInterruptionCount += 1;
          } else {
            return false;
          }
        }
        if (continuousMode && !muted && state !== STATES.CLOSED) {
          if (opts.autoContinueOnTtsDone !== false) {
            startListening({ continuous: true, handsFree: handsFree });
          } else {
            transition(STATES.IDLE, 'tts_done_followup_pending');
          }
        } else {
          transition(STATES.IDLE, 'tts_done');
        }
        return true;
      }
      return false;
    }

    function onHearingState(d) {
      if (!d) return false;
      if (isStaleSession(d.sessionId)) return false;
      if (hearingCtrl && !hearingCtrl.onHearingState(d)) {
        staleCallbackRejects += 1;
        return false;
      }
      var hs = String(d.state || '');
      if (hs === 'checking_language') {
        if (state === STATES.INITIALIZING || state === STATES.RECOVERING || state === STATES.IDLE) {
          transition(STATES.INITIALIZING, 'checking_language');
        }
      } else if (hs === 'initializing_mic' || hs === 'mic_ready' || hs === 'requesting_permission') {
        if (state === STATES.IDLE || state === STATES.INITIALIZING || state === STATES.RECOVERING) {
          transition(STATES.INITIALIZING, hs);
        }
      } else if (hs === 'listening') {
        if (state === STATES.INITIALIZING || state === STATES.RECOVERING || state === STATES.BARGE_IN_CONFIRMED ||
            state === STATES.IDLE) {
          transition(STATES.LISTENING, 'active');
        }
      } else if (hs === 'speech_detected') {
        clearFinalizeTimer();
        lastSpeechActivityAtMs = nowMs();
        if (state === STATES.LISTENING || state === STATES.INITIALIZING || state === STATES.USER_TURN_FINALIZING ||
            state === STATES.TRANSCRIBING || state === STATES.BARGE_IN_CONFIRMED) {
          transition(STATES.SPEECH_DETECTED, 'speaking');
        }
      } else if (hs === 'transcribing' || hs === 'processing') {
        if (state === STATES.LISTENING || state === STATES.SPEECH_DETECTED || state === STATES.BARGE_IN_CONFIRMED) {
          transition(STATES.TRANSCRIBING, 'recognizing');
        }
      } else if (hs === 'barge_in_pending') {
        if (state === STATES.ASSISTANT_SPEAKING || state === STATES.THINKING) {
          lastBargePendingAt = nowMs();
          transition(STATES.BARGE_IN_PENDING, 'verifying');
        }
      } else if (hs === 'barge_in_rejected' || (hs === 'assistant_speaking' && state === STATES.BARGE_IN_PENDING)) {
        if (state === STATES.BARGE_IN_PENDING) {
          falseInterruptionCount += 1;
          transition(STATES.ASSISTANT_SPEAKING, 'barge_rejected');
        }
      } else if (hs === 'barge_in_confirmed') {
        handleBargeInConfirmed(d);
      } else if (hs === 'recovering') {
        recoveryAttempts += 1;
        transition(STATES.RECOVERING, 'recovering_engine');
      } else if (hs === 'interrupted') {
        if (state === STATES.LISTENING || state === STATES.SPEECH_DETECTED || state === STATES.INITIALIZING) {
          transition(STATES.INTERRUPTED, 'native_interrupted');
        }
      } else if (hs === 'completed' || hs === 'idle') {
        if ((state === STATES.SPEECH_DETECTED || state === STATES.TRANSCRIBING || state === STATES.LISTENING) &&
            !pendingTurnText && !finalizeTimer) {
          // NOTE: Routine VAD silence / idle NEVER cancels THINKING or ASSISTANT_SPEAKING!
          transition(STATES.IDLE, 'completed');
        }
      }
      return true;
    }

    function onSttEvent(d) {
      if (!d) return null;
      if (d.sessionId && isStaleSession(d.sessionId)) return { stale: true };
      var st = String(d.state || '');

      if (st === 'checking_language') {
        if (state === STATES.INITIALIZING || state === STATES.IDLE || state === STATES.RECOVERING) {
          transition(STATES.INITIALIZING, 'checking_language');
        }
        return { handled: true, state: state };
      }
      if (st === 'recovering') {
        recoveryAttempts += 1;
        transition(STATES.RECOVERING, 'code_' + (d.code || ''));
        return { handled: true, state: state };
      }
      if (st === 'bargein_rejected') {
        if (state === STATES.BARGE_IN_PENDING) {
          falseInterruptionCount += 1;
          transition(STATES.ASSISTANT_SPEAKING, 'barge_rejected');
        }
        return { handled: true, confirmed: false };
      }
      if (st === 'bargein') {
        if (d.confirmed === false) {
          if (d.pending) {
            if (state === STATES.ASSISTANT_SPEAKING || state === STATES.THINKING) {
              lastBargePendingAt = nowMs();
              transition(STATES.BARGE_IN_PENDING, 'verifying');
            }
            return { handled: true, pending: true, confirmed: false };
          }
          if (state === STATES.BARGE_IN_PENDING) {
            falseInterruptionCount += 1;
            transition(STATES.ASSISTANT_SPEAKING, 'barge_rejected');
          }
          return { handled: true, confirmed: false };
        }
        handleBargeInConfirmed(d);
        return { handled: true, confirmed: true };
      }
      if (st === 'listening' || st === 'ready') {
        if (state === STATES.INITIALIZING || state === STATES.RECOVERING || state === STATES.BARGE_IN_CONFIRMED || state === STATES.IDLE) {
          transition(STATES.LISTENING, st);
        }
        return { handled: true, state: state };
      }
      if (st === 'speech') {
        // NOTE: Do NOT cancel THINKING / ASSISTANT_SPEAKING from raw STT speech/VAD event alone!
        clearFinalizeTimer();
        lastSpeechActivityAtMs = nowMs();
        if (state === STATES.LISTENING || state === STATES.INITIALIZING || state === STATES.USER_TURN_FINALIZING) {
          transition(STATES.SPEECH_DETECTED, 'speech');
        }
        return { handled: true, state: state };
      }
      if (st === 'processing') {
        if (state === STATES.LISTENING || state === STATES.SPEECH_DETECTED) {
          transition(STATES.TRANSCRIBING, 'processing');
        }
        return { handled: true, state: state };
      }
      if (st === 'denied') {
        lastError = describeRecognitionIssue(9, d.reason || 'Microphone permission denied', currentSettings && currentSettings.hearing && currentSettings.hearing.preferredLang);
        transition(STATES.ERROR, 'permission_denied');
        return { handled: true, error: lastError };
      }
      if (st === 'muted' || st === 'idle') {
        // CRITICAL EVOXA 9.3 FIX: Previous recognition session's COMPLETED->idle event must NEVER
        // short-circuit an active USER_TURN_FINALIZING hold timer! Let the user finish their thought.
        if (state === STATES.USER_TURN_FINALIZING && finalizeTimer && !d.userStop) {
          return { handled: true, state: state, keptWaiting: true };
        }
        if (pendingTurnText && (!finalizeTimer || d.userStop)) {
          commitPendingTurn('idle_commit');
          return { handled: true, state: state, committedPending: true };
        }
        if (state !== STATES.THINKING && state !== STATES.ASSISTANT_SPEAKING && state !== STATES.BARGE_IN_PENDING && state !== STATES.USER_TURN_FINALIZING && state !== STATES.ERROR && state !== STATES.CLOSED) {
          transition(STATES.IDLE, st);
        }
        return { handled: true, state: state };
      }
      if (st === 'empty') {
        if (state === STATES.USER_TURN_FINALIZING && finalizeTimer) {
          return { handled: true, state: state, keptWaiting: true };
        }
        if (pendingTurnText) {
          commitPendingTurn('empty_followup_commit');
          return { handled: true, state: state, committedPending: true };
        }
        if (state === STATES.THINKING || state === STATES.ASSISTANT_SPEAKING) {
          // Routine no-match does NOT interrupt AI generation
          return { handled: true, ignoredDuringResponse: true };
        }
        lastError = describeRecognitionIssue(7, d.reason || 'No clear speech matched', currentSettings && currentSettings.hearing && currentSettings.hearing.preferredLang);
        transition(STATES.IDLE, 'empty');
        return { handled: true, empty: true, issue: lastError };
      }
      if (st === 'error') {
        if (state === STATES.THINKING || state === STATES.ASSISTANT_SPEAKING) {
          // Recognition error while AI is responding must NOT wipe out AI response; allow recovery/retry
          return { handled: true, ignoredDuringResponse: true };
        }
        var hs = (currentSettings && currentSettings.hearing) || {};
        lastError = describeRecognitionIssue(d.code, d.reason, hs.preferredLang);
        // Bounded JS fallback recovery for non-native / partial cases? Native handles 12/13/8/11 bounded retries;
        // once native emits final error, show calm recovery UI without infinite retry loop.
        transition(STATES.ERROR, 'code_' + (lastError.code || 0));
        return { handled: true, error: lastError };
      }
      if (st === 'done') {
        return { handled: true, state: state };
      }
      return null;
    }

    function onSpeechEvent(d, hearingOpts) {
      if (!d) return null;
      if (d.sessionId && isStaleSession(d.sessionId)) return { stale: true };

      // Ignore accidental echoes while ASSISTANT_SPEAKING unless barge-in was already confirmed
      if (state === STATES.ASSISTANT_SPEAKING || state === STATES.BARGE_IN_PENDING) {
        staleCallbackRejects += 1;
        return { ignoredWhileSpeaking: true };
      }
      if (state === STATES.CLOSED || state === STATES.INTERRUPTED) {
        staleCallbackRejects += 1;
        return { stale: true };
      }

      var res = hearingCtrl
        ? hearingCtrl.handleSpeechEvent(d, hearingOpts || {})
        : { final: !!d.final, text: String(d.text || '').trim(), partialText: String(d.text || '').trim() };

      if (!res || res.stale) {
        if (res && res.stale) staleCallbackRejects += 1;
        return res;
      }

      if (!res.final) {
        var nowP = nowMs();
        lastPartialAtMs = nowP;
        lastSpeechActivityAtMs = nowP;
        partialText = joinUtterances(pendingTurnText, res.partialText || '');
        if (state === STATES.USER_TURN_FINALIZING) {
          clearFinalizeTimer();
          transition(STATES.SPEECH_DETECTED, 'continuation');
        } else if (state === STATES.LISTENING || state === STATES.INITIALIZING) {
          transition(STATES.SPEECH_DETECTED, 'partial');
        }
        if (typeof opts.onPartial === 'function') {
          opts.onPartial(partialText, res);
        }
        return Object.assign({}, res, { combinedPartial: partialText });
      }

      // Final transcript segment received
      partialText = '';
      finalReceivedAtMs = nowMs();
      var recentDelta = lastPartialAtMs > 0 ? (finalReceivedAtMs - lastPartialAtMs) : null;
      if (res.duplicate || !res.text) return res;
      var wordCount = String(res.text || '').trim().split(/\s+/).length;
      var shouldHoldForReview = (uiSource === 'chat_composer' && (res.lowConfidence || res.ambiguous))
        || (uiSource !== 'chat_composer' && res.ambiguous && wordCount <= 1);
      if (shouldHoldForReview) {
        clearFinalizeTimer();
        pendingTurnText = '';
        pendingTurnMeta = null;
        finalizeStartedAt = 0;
        postBargeWindow = false;
        turnCompletionDecision = 'hold_review';
        turnCompletionReason = 'low_confidence';
        transition(STATES.IDLE, 'low_confidence_review');
        return Object.assign({}, res, { committed: false, combinedText: String(res.text || '') });
      }

      var combined = joinUtterances(pendingTurnText, res.text);
      var hs = (currentSettings && currentSettings.hearing) || {};
      var patienceMode = (hearingOpts && hearingOpts.patienceMode) || hs.patienceMode || 'balanced';
      var evalRes = evaluateTurnCompletion(combined, patienceMode, postBargeWindow, {
        recentPartialDeltaMs: recentDelta,
        partialRecovered: !!d.partialRecovered
      });
      var holdMs = evalRes.holdMs;
      turnCompletionDecision = evalRes.decision;
      turnCompletionReason = evalRes.reason;
      var elapsedFinalize = finalizeStartedAt > 0 ? (nowMs() - finalizeStartedAt) : 0;

      if (holdMs > 0 && (elapsedFinalize + holdMs) <= maxFinalizeHoldMs && continuousMode) {
        pendingTurnText = combined;
        pendingTurnMeta = res;
        if (!finalizeStartedAt) finalizeStartedAt = nowMs();
        transition(STATES.USER_TURN_FINALIZING, evalRes.reason);
        var holdGen = turnGen;
        clearFinalizeTimer();
        finalizeTimer = setTimeout(function () {
          if (holdGen !== turnGen) {
            staleCallbackRejects += 1;
            return;
          }
          commitPendingTurn('pause_grace_elapsed');
        }, holdMs);
        // CRITICAL EVOXA 10.2 FIX: Do NOT restart SpeechRecognizer inside USER_TURN_FINALIZING!
        // Immediate teardown/rebind here caused mid-sentence system chimes, 140ms audio blind spots,
        // and continuous restart loops on single-utterance Eco/Standard recognizers.
        // Live PCM mode already streams continuously; pause follow-ups arrive naturally on the open stream
        // or next session without triggering synthetic chime restarts during silence.
        return Object.assign({}, res, { heldForContinuation: true, combinedText: combined, holdMs: holdMs, turnDecision: evalRes });
      }

      pendingTurnText = combined;
      pendingTurnMeta = res;
      commitPendingTurn('final');
      return Object.assign({}, res, { committed: true, combinedText: combined });
    }

    function endSession() {
      clearFinalizeTimer();
      continuousMode = false;
      pendingTurnText = '';
      pendingTurnMeta = null;
      partialText = '';
      turnGen += 1;
      cancelAssistantResponse('session_closed');
      if (hearingCtrl) hearingCtrl.stop(true);
      transition(STATES.CLOSED, 'ended');
    }

    function reopen() {
      if (state === STATES.CLOSED || state === STATES.ERROR || state === STATES.INTERRUPTED) {
        state = STATES.IDLE;
        subState = '';
        emitState();
      }
    }

    function retry() {
      if (recoveryAttempts >= maxRecoveryAttempts) {
        // Reset explicitly when user manually taps Retry
        recoveryAttempts = 0;
      }
      reopen();
      return startListening({ continuous: continuousMode, handsFree: handsFree, forceUnmute: true });
    }

    return {
      STATES: STATES,
      getState: function () { return state; },
      getSnapshot: getSnapshot,
      getStatusLabel: getStatusLabel,
      getTurnGen: function () { return turnGen; },
      isActiveGeneration: function (gen) { return gen === turnGen && state !== STATES.CLOSED && state !== STATES.INTERRUPTED; },
      rejectIfStale: rejectIfStale,
      setUiSource: function (src) { uiSource = src; if (hearingCtrl) hearingCtrl.setUiSource(src); },
      setSettings: function (s) { if (s) currentSettings = s; },
      setContinuous: function (v) { continuousMode = !!v; emitState(); },
      startListening: startListening,
      stopListeningOnly: stopListeningOnly,
      setMuted: setMuted,
      interrupt: interrupt,
      retry: retry,
      endSession: endSession,
      reopen: reopen,
      commitPendingTurn: commitPendingTurn,
      onAssistantThinkingStart: onAssistantThinkingStart,
      onAssistantTextProgress: onAssistantTextProgress,
      onAssistantSpeakQueued: onAssistantSpeakQueued,
      onTtsEvent: onTtsEvent,
      onHearingState: onHearingState,
      onSttEvent: onSttEvent,
      onSpeechEvent: onSpeechEvent,
      handleBargeInConfirmed: handleBargeInConfirmed,
      incrementMissedInterruption: function () { missedInterruptionCount += 1; }
    };
  }

  window.EvoxaConversationController = {
    STATES: STATES,
    VALID_STATE_LIST: VALID_STATE_LIST,
    VOICE_MODES: VOICE_MODES,
    SESSION_STATES_17: SESSION_STATES_17,
    joinUtterances: joinUtterances,
    isIncompleteFragment: isIncompleteFragment,
    evaluateTurnCompletion: evaluateTurnCompletion,
    computeFinalizeHoldMs: computeFinalizeHoldMs,
    describeRecognitionIssue: describeRecognitionIssue,
    create: createConversationController
  };
})();
