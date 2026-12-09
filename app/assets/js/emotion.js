/* Stream-safe emotion and action tags for the live companion.
 *
 * The LLM starts every reply with one of [HAPPY] [THINKING] [SURPRISED]
 * [PLAYFUL] [SERIOUS] and may insert one more mid-reply. It can also request a
 * physical performance with [ACTION:dance], [ACTION:blow_kiss], and so on.
 * Tags must never reach the transcript or the TTS voice; they only choose the
 * avatar expression or animation.
 */
(function () {
  'use strict';

  var TAGS = {
    HAPPY: 'happy',
    THINKING: 'thinking',
    SURPRISED: 'surprised',
    PLAYFUL: 'playful',
    SERIOUS: 'serious'
  };

  // Combined tokenizer so positions and stripping stay consistent.
  var TOKEN = /\[(HAPPY|THINKING|SURPRISED|PLAYFUL|SERIOUS)\]|\[(?:ACTIONS?|ACT|ANIM)[:= ]([A-Za-z][A-Za-z0-9_\- ]{0,31})\]/gi;

  function normalizeAction(name) {
    return String(name || '')
      .toLowerCase()
      .replace(/[\s-]+/g, '_')
      .replace(/[^a-z_]/g, '');
  }

  /**
   * parse(raw) -> { text, emotion, cues, actions }
   *   text    clean text, safe for display and TTS
   *   emotion last tag seen (or '')
   *   cues    [{ at, emotion, tag }] where at is an index into text
   *   actions [{ at, name, tag }] requested performances, in order
   *
   * While a stream is still arriving, a trailing "[HAPP" or "[ACTION:dan" is
   * held back so the user never sees half a tag flash in the transcript.
   */
  function parse(raw) {
    var src = String(raw == null ? '' : raw);
    var clean = '';
    var cues = [];
    var actions = [];
    var emotion = '';
    var last = 0;
    var m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(src))) {
      clean += src.slice(last, m.index);
      if (m[1]) {
        var tag = m[1].toUpperCase();
        var name = TAGS[tag] || '';
        cues.push({ at: clean.length, emotion: name, tag: tag });
        emotion = name;
      } else {
        var an = normalizeAction(m[2]);
        if (an) actions.push({ at: clean.length, name: an, tag: 'ACTION:' + an });
      }
      last = TOKEN.lastIndex;
    }
    clean += src.slice(last);
    // Hold back an unfinished tag at the end of the current stream chunk.
    clean = clean.replace(/\[(?:[A-Za-z_]+|(?:ACTIONS?|ACT|ANIM)?[:= ]?[A-Za-z0-9_\- ]*)$/i, '');
    clean = clean.replace(/^[ \t]+/, '');
    clean = clean.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n');
    return { text: clean, emotion: emotion, cues: cues, actions: actions };
  }

  function strip(raw) {
    return parse(raw).text;
  }

  function tagFor(emotion) {
    var e = String(emotion || '').toLowerCase();
    for (var k in TAGS) if (TAGS[k] === e) return k;
    return '';
  }

  window.EvoxaEmotion = {
    parse: parse,
    strip: strip,
    tagFor: tagFor,
    normalizeAction: normalizeAction,
    emotions: TAGS
  };
})();
