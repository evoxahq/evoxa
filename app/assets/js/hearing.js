/* EVOXA 9.1 — Unified Hearing Engine (JS Coordinator)
 * Shared across Chat Composer, Dedicated Voice Page, and Android Digital Assistant.
 * Manages audio session tokens, partial/final transcript isolation, multilingual &
 * Hinglish preservation, safe contextual vocabulary rescoring, confidence checks,
 * duplicate prevention, and real WER/CER verification utilities.
 */
(function () {
  'use strict';

  var LANGUAGES = [
    { tag: 'auto', label: 'Auto Multilingual (Indian English + Hindi + Global)', tested: true },
    { tag: 'en-IN', label: 'English (India)', tested: true },
    { tag: 'hi-IN', label: 'Hindi / Hinglish (hi-IN)', tested: true },
    { tag: 'en-US', label: 'English (US)', tested: true },
    { tag: 'en-GB', label: 'English (UK)', tested: true },
    { tag: 'bn-IN', label: 'Bengali (bn-IN)', tested: false },
    { tag: 'ta-IN', label: 'Tamil (ta-IN)', tested: false },
    { tag: 'te-IN', label: 'Telugu (te-IN)', tested: false },
    { tag: 'mr-IN', label: 'Marathi (mr-IN)', tested: false },
    { tag: 'gu-IN', label: 'Gujarati (gu-IN)', tested: false },
    { tag: 'pa-IN', label: 'Punjabi (pa-IN)', tested: false },
    { tag: 'kn-IN', label: 'Kannada (kn-IN)', tested: false },
    { tag: 'ml-IN', label: 'Malayalam (ml-IN)', tested: false },
    { tag: 'ur-IN', label: 'Urdu (ur-IN)', tested: false }
  ];

  var DEFAULT_VOCAB = [
    'EVOXA', 'Gemini', 'Groq', 'OpenRouter', 'Mistral', 'DeepSeek',
    'Qwen', 'Qwen 3.5', 'Gemma 3', 'Gemma 4', 'SmolLM2', 'LiteRT',
    'AI Overview', 'Web Intelligence', 'VoiceInteractionService', 'Android'
  ];

  // Unambiguous domain phonetic normalizations — never rewrites ordinary Hindi/English prose
  var PHONETIC_RULES = [
    { re: /\b(?:hey|ok|hi)\s+(?:evoksa|ivoxa|evoca|eboxa|evox|aboxa)\b/gi, rep: 'Hey EVOXA', label: 'wake-brand' },
    { re: /\b(?:evoksa|ivoxa|evoca|eboxa|evox\s*app)\b/gi, rep: 'EVOXA', label: 'brand' },
    { re: /\bqwen\s+(?:three|3)\s*(?:point|dot)\s*(?:five|5)\b/gi, rep: 'Qwen 3.5', label: 'model-num' },
    { re: /\bqueen\s+3\.5\b/gi, rep: 'Qwen 3.5', label: 'model-name' },
    { re: /\bqwen\s+2\.?5\b/gi, rep: 'Qwen 2.5', label: 'model-num' },
    { re: /\bgemma\s+(?:three|3)\b/gi, rep: 'Gemma 3', label: 'model-num' },
    { re: /\bgemma\s+(?:four|4)\b/gi, rep: 'Gemma 4', label: 'model-num' },
    { re: /\bsmall\s*l\s*m\s*2\b/gi, rep: 'SmolLM2', label: 'model-name' },
    { re: /\bsmollm\s*2\b/gi, rep: 'SmolLM2', label: 'model-name' },
    { re: /\bjemini\b|\bgem\s+in\s+eye\b/gi, rep: 'Gemini', label: 'provider-name' },
    { re: /\bopen\s+router\b/gi, rep: 'OpenRouter', label: 'provider-name' },
    { re: /\bdeep\s+seek\b/gi, rep: 'DeepSeek', label: 'provider-name' },
    { re: /\ba\.?\s*i\.?\s+overview\b|\bair\s+overview\b/gi, rep: 'AI Overview', label: 'feature-name' },
    { re: /\bvoice\s+interaction\s+service\b/gi, rep: 'VoiceInteractionService', label: 'api-term' }
  ];

  // Contextual Hinglish code-switch vocabulary check (preserves wording without machine-translating Hindi)
  var HINGLISH_TOKENS_RE = /\b(aaj|kal|parso|batao|bata|karo|kar\s+do|karna|kya|kaise|kahan|kab|kaun|kitna|kitni|aur|mujhe|mera|meri|mere|humara|hum|tum|aap|mein|main|se|ko|ka|ki|ke|hai|hain|tha|thi|the|ho|hoga|chahiye|dekho|dikhao|sunao|lagao|chalao|bhejo|likha|baje|subah|raat|sham|dopahar|reminder|alarm)\b/gi;

  // Minimal Devanagari -> Romanized Hinglish transliteration map (only applied if user sets scriptPref='hinglish')
  var DEV_MAP = {
    'अ':'a','आ':'aa','इ':'i','ई':'ee','उ':'u','ऊ':'oo','ए':'e','ऐ':'ai','ओ':'o','औ':'au','ऋ':'ri',
    'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'n','च':'ch','छ':'chh','ज':'j','झ':'jh','ञ':'n',
    'ट':'t','ठ':'th','ड':'d','ढ':'dh','ण':'n','त':'t','थ':'th','द':'d','ध':'dh','न':'n',
    'प':'p','फ':'ph','ब':'b','भ':'bh','म':'m','य':'y','र':'r','ल':'l','व':'v','श':'sh','ष':'sh','स':'s','ह':'h',
    'क़':'q','ख़':'kh','ग़':'gh','ज़':'z','ड़':'d','ढ़':'dh','फ़':'f',
    'ा':'a','ि':'i','ी':'ee','ु':'u','ू':'oo','े':'e','ै':'ai','ो':'o','ौ':'au','ं':'n','ः':'h','ँ':'n','्':''
  };

  function toRomanHinglish(str) {
    if (!str || !/[\u0900-\u097F]/.test(str)) return str;
    var out = '';
    for (var i = 0; i < str.length; i++) {
      var ch = str.charAt(i);
      out += (DEV_MAP[ch] !== undefined) ? DEV_MAP[ch] : ch;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function detectHinglishOrLang(text, providerLang) {
    var s = String(text || '');
    var hasDevanagari = /[\u0900-\u097F]/.test(s);
    var hm = s.match(HINGLISH_TOKENS_RE);
    var hinglishHits = hm ? hm.length : 0;
    var hasLatin = /[a-z]/i.test(s);
    if (hasDevanagari && hasLatin) return 'hi-Latn+Deva';
    if (hasDevanagari) return 'hi-IN';
    if (hinglishHits >= 2 && hasLatin) return 'hi-Latn (Hinglish)';
    return providerLang || 'en-IN';
  }

  function scoreAlternative(text, confidence, vocabList) {
    var s = String(text || '').trim();
    if (!s) return -999;
    var base = (typeof confidence === 'number' && confidence >= 0) ? (confidence * 100) : 55;
    var low = s.toLowerCase();
    var allTerms = DEFAULT_VOCAB.concat(Array.isArray(vocabList) ? vocabList : []);
    allTerms.forEach(function (term) {
      var t = String(term || '').trim().toLowerCase();
      if (t && low.indexOf(t) >= 0) base += 6;
    });
    return base;
  }

  /**
   * Normalizes recognition result payload cleanly while keeping originalText intact
   * and never fabricating missing confidence scores or unseen words.
   */
  function normalizeResult(payload, opts) {
    payload = payload || {};
    opts = opts || {};
    var alts = Array.isArray(payload.alternatives) ? payload.alternatives : [];
    var rawText = String(payload.text || (alts[0] && alts[0].text) || '').trim();
    var chosen = rawText;
    var chosenConf = (typeof payload.confidence === 'number' && payload.confidence > 0.01) ? payload.confidence : null;

    if (alts.length > 1) {
      var bestScore = -1e9;
      alts.forEach(function (a, idx) {
        if (!a || !a.text) return;
        var c = (typeof a.confidence === 'number' && a.confidence > 0.01) ? a.confidence : null;
        var sc = scoreAlternative(a.text, c, opts.customVocab) - idx * 1.5;
        if (sc > bestScore) {
          bestScore = sc;
          chosen = String(a.text).trim();
          chosenConf = c;
        }
      });
    }

    var normalized = chosen;
    var corrections = [];
    PHONETIC_RULES.forEach(function (r) {
      var updated = normalized.replace(r.re, function (m) {
        if (m !== r.rep) corrections.push({ rule: r.label, from: m, to: r.rep });
        return r.rep;
      });
      normalized = updated;
    });

    if (opts.scriptPref === 'hinglish' && /[\u0900-\u097F]/.test(normalized)) {
      var rom = toRomanHinglish(normalized);
      if (rom && rom !== normalized) {
        corrections.push({ rule: 'script-romanize', from: normalized, to: rom });
        normalized = rom;
      }
    }

    // Apply explicit user custom terms casing cleanly (exact word boundary case normalization only)
    var userVocab = Array.isArray(opts.customVocab) ? opts.customVocab : [];
    userVocab.forEach(function (v) {
      var tv = String(v || '').trim();
      if (!tv || tv.length < 2) return;
      var esc = tv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var re = new RegExp('\\b' + esc + '\\b', 'gi');
      normalized = normalized.replace(re, tv);
    });

    normalized = normalized.replace(/\s{2,}/g, ' ').trim();
    var detLang = detectHinglishOrLang(normalized, payload.detectedLang || '');
    var lowConf = (chosenConf !== null && chosenConf < 0.34);
    var ambiguous = lowConf && normalized.split(/\s+/).length <= 1;

    return {
      originalText: chosen,
      text: normalized,
      corrections: corrections,
      detectedLang: detLang,
      confidence: chosenConf,
      lowConfidence: lowConf,
      ambiguous: ambiguous,
      provider: payload.provider || 'native',
      latencyMs: payload.latencyMs || 0,
      firstPartialMs: payload.firstPartialMs || -1,
      quality: payload.quality || null
    };
  }

  function levenshtein(aArr, bArr) {
    var m = aArr.length, n = bArr.length;
    var dp = [];
    for (var i = 0; i <= m; i++) {
      dp[i] = new Array(n + 1);
      dp[i][0] = i;
    }
    for (var j = 0; j <= n; j++) dp[0][j] = j;
    for (var r = 1; r <= m; r++) {
      for (var c = 1; c <= n; c++) {
        var cost = aArr[r - 1] === bArr[c - 1] ? 0 : 1;
        dp[r][c] = Math.min(dp[r - 1][c] + 1, dp[r][c - 1] + 1, dp[r - 1][c - 1] + cost);
      }
    }
    return dp[m][n];
  }

  /** Real Word Error Rate (WER) & Character Error Rate (CER) calculator. */
  function computeErrorRates(reference, hypothesis) {
    var norm = function (s) {
      return String(s || '').toLowerCase().replace(/[^\w\s\u0900-\u097F]/g, ' ').replace(/\s+/g, ' ').trim();
    };
    var refClean = norm(reference);
    var hypClean = norm(hypothesis);
    var refWords = refClean ? refClean.split(' ') : [];
    var hypWords = hypClean ? hypClean.split(' ') : [];
    var refChars = refClean.replace(/\s+/g, '').split('');
    var hypChars = hypClean.replace(/\s+/g, '').split('');
    var wordDist = levenshtein(refWords, hypWords);
    var charDist = levenshtein(refChars, hypChars);
    return {
      wer: refWords.length ? +(wordDist / refWords.length).toFixed(4) : 0,
      cer: refChars.length ? +(charDist / refChars.length).toFixed(4) : 0,
      wordEdits: wordDist,
      charEdits: charDist,
      refWords: refWords.length,
      refChars: refChars.length
    };
  }

  var lastFinalHash = '';
  var lastFinalAt = 0;

  function isDuplicateFinal(text) {
    var clean = String(text || '').trim().toLowerCase();
    if (!clean) return true;
    var now = Date.now();
    if (clean === lastFinalHash && (now - lastFinalAt) < 1200) return true;
    lastFinalHash = clean;
    lastFinalAt = now;
    return false;
  }

  function syncSettingsToNative(settings, privacyLocalOnly) {
    var B = window.EvoxaBridge;
    if (!B || !B.hearing || !settings) return null;
    var h = settings.hearing || {};
    var vocab = Array.isArray(h.customVocab) ? h.customVocab : [];
    if (typeof h.customVocabText === 'string' && h.customVocabText.trim()) {
      vocab = h.customVocabText.split(/[\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
    var keys = settings.keys || {};
    return B.hearing.configure({
      engineMode: h.engineMode || 'auto',
      languageMode: (h.preferredLang && h.preferredLang !== 'auto') ? 'explicit' : 'auto',
      preferredLang: h.preferredLang || 'auto',
      scriptPref: h.scriptPref || 'mixed',
      patienceMode: h.patienceMode || 'balanced',
      allowCloudFallback: h.allowCloudFallback !== false,
      privacyLocalOnly: !!privacyLocalOnly,
      groqKey: String(keys.groq || '').trim(),
      whisperUrl: String(h.whisperUrl || '').trim(),
      bargeIn: settings.bargeIn !== false,
      wakePhrase: h.wakePhrase || 'Hey EVOXA',
      vocab: vocab
    });
  }

  /**
   * Unified Controller shared by Chat Composer, Dedicated Voice Page, and Digital Assistant Overlay.
   * Ensures partial and final transcripts stay separate, late session callbacks cannot
   * overwrite newer sessions, and actual microphone state drives UI state transitions.
   */
  function createController(opts) {
    opts = opts || {};
    var activeSid = 0;
    var uiSource = opts.uiSource || 'chat_composer';
    var partialText = '';
    var currentState = 'idle';

    return {
      getState: function () { return currentState; },
      getPartial: function () { return partialText; },
      setUiSource: function (src) { uiSource = src || uiSource; },
      start: function (startOpts) {
        startOpts = startOpts || {};
        if (startOpts.settings) {
          syncSettingsToNative(startOpts.settings, !!startOpts.privacyLocalOnly);
        }
        partialText = '';
        currentState = 'initializing_mic';
        var B = window.EvoxaBridge;
        if (B && B.hearing) B.hearing.start(startOpts.uiSource || uiSource, !!startOpts.wake, !!startOpts.handsFree);
      },
      stop: function (cancel) {
        partialText = '';
        currentState = cancel ? 'interrupted' : 'idle';
        var B = window.EvoxaBridge;
        if (B && B.hearing) B.hearing.stop(!!cancel);
      },
      onHearingState: function (d) {
        if (!d) return false;
        if (d.sessionId && activeSid && d.sessionId < activeSid) return false;
        if (d.sessionId) activeSid = d.sessionId;
        currentState = d.state || currentState;
        return true;
      },
      handleSpeechEvent: function (d, hearingOpts) {
        if (!d) return null;
        if (d.sessionId && activeSid && d.sessionId < activeSid) return { stale: true };
        if (d.sessionId) activeSid = d.sessionId;
        if (!d.final) {
          partialText = String(d.text || '').trim();
          return { final: false, partialText: partialText, detectedLang: d.detectedLang || '' };
        }
        partialText = '';
        var norm = normalizeResult(d, hearingOpts || {});
        if (!norm.text || isDuplicateFinal(norm.text)) return { duplicate: true, final: true, text: '' };
        return Object.assign({ final: true }, norm);
      }
    };
  }

  window.EvoxaHearing = {
    LANGUAGES: LANGUAGES,
    DEFAULT_VOCAB: DEFAULT_VOCAB,
    normalizeResult: normalizeResult,
    toRomanHinglish: toRomanHinglish,
    detectHinglishOrLang: detectHinglishOrLang,
    computeErrorRates: computeErrorRates,
    isDuplicateFinal: isDuplicateFinal,
    syncSettingsToNative: syncSettingsToNative,
    createController: createController
  };
})();
