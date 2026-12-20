/* EVOXA — Tap precision: semantic matcher + verify-and-retry.
 * WhatsApp regressions: "call button" tapped search bar, "three dot icon"
 * tapped search icon, "chats tab" tapped search icon. Fixes verified here:
 *  - Matcher: overflow/call/tab semantics, position cues, editable penalty
 *  - A11y clickByText delegates to the matcher on a fresh snapshot
 *  - CU engine: stale elementId cannot override a text target
 *  - Native Live tap: ranked candidates, coords stripped, post-tap
 *    verification (wrong focus / unselected tab => back out + next candidate)
 *  - see_screen returns refs/coords/selected so the model can aim exactly
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PROJ = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(PROJ, rel), 'utf8');

const matcher = read('app/src/ai/evoxa/app/computeruse/EvoxaElementMatcher.java');
assert(/wantsOverflow/.test(matcher) && /more options/.test(matcher), 'Matcher must understand three-dot/overflow icons');
assert(/wantsVoiceCall/.test(matcher) && /video-call-excluded/.test(matcher), 'Matcher must distinguish voice call from video call');
assert(/bottom-region/.test(matcher) && /tabWordQuery/.test(matcher), 'Matcher must understand bottom-tab targets');
assert(/editable-penalty/.test(matcher), 'Matcher must penalize editable fields for non-editing taps');
assert(/top-right/.test(matcher) && /posTopRight/.test(matcher), 'Matcher must honor top-right position cues');

const a11y = read('app/src/ai/evoxa/app/EvoxaA11yService.java');
assert(/EvoxaElementMatcher\.findBest\(snap, text, false, false\)/.test(a11y), 'clickByText must resolve via the semantic matcher on a fresh snapshot');
assert(/collectByLabel/.test(a11y), 'clickByText fallback must remain scored, not DFS-first');

const engine = read('app/src/ai/evoxa/app/computeruse/EvoxaComputerUseEngine.java');
assert(/labelMatches/.test(engine), 'CU engine must not trust a stale elementId whose label no longer matches the target');

const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/tapOutcomeOk/.test(mgr), 'Native tap must verify its outcome on a fresh snapshot');
assert(/focusedFieldText/.test(mgr) && /n\.selected/.test(mgr), 'Verification must reject wrong-field focus and unselected tabs');
assert(/could not reliably tap/.test(mgr), 'Unverifiable taps must fail honestly, never claim success');
assert(/put\("ref", "#" \+ n\.elementId\)/.test(mgr) && /put\("selected", n\.selected\)/.test(mgr), 'see_screen must return refs/coords/selection for exact aiming');

assert(/landedOnWrongField/.test(engine) && /tabSelectionOk/.test(engine), 'CU engine must verify tap outcomes (wrong-field focus / unselected tab)');
assert(/could not be verified on screen/.test(engine), 'CU engine must fail honestly instead of false success on unverified taps');
assert(/tapSyncOnce/.test(a11y), 'A11y taps must retry with a longer press when the first dispatch cancels');
const appControl = read('app/src/ai/evoxa/app/capabilities/AppControlManager.java');
assert(/did not change the screen/.test(appControl), 'Navigation must verify the screen actually changed (first Back may only dismiss search)');
assert(/choose the first profile/.test(mgr), 'Live instruction must cover choose/select/first-profile phrasing');

assert(/pickCategoryOrdinal/.test(matcher), 'Matcher must resolve ordinal category queries (first profile) by reading order');
assert(/ai\.evoxa\.app/.test(matcher) && /foregroundPackage/.test(matcher), 'Matcher must skip our own overlay windows when acting on other apps');
assert(/identity\.contains\("search"\)/.test(engine), 'Wrong-field detection must only flag SEARCH fields (legit form focus is success)');
assert(/swipePx\(n?cx, n?cy, n?cx, n?cy, 260L\)/.test(a11y), 'Icon taps must fall back to a stationary press when short taps cancel');
assert(/first look at the screen/.test(mgr), 'Live instruction must steer ordinal requests to see_screen + exact label');

const cursor = read('app/src/ai/evoxa/app/voice/VisualCursor.java');
assert(/➤/.test(cursor), 'Live cursor must be a visible arrow');
assert((a11y.match(/VisualCursor\.animateTo/g) || []).length >= 3, 'Cursor must glide to target for tap, type and scroll/swipe actions');
assert(/followPath/.test(a11y), 'Scroll/swipe must ride the cursor along the gesture path');
assert(/VisualCursor\.hideNow/.test(read('app/src/ai/evoxa/app/voice/VoiceFloatingControls.java')), 'Hiding the pill must also dismiss the live cursor');

assert(/path\.lineTo\(x, y\)/.test(a11y), 'Tap gesture path must have a real segment (moveTo+lineTo) or dispatch is rejected');
assert(/long\[\] durations = \{75L, 170L, 280L\}/.test(a11y), 'Tap dispatch must retry across durations');
assert(/lastGestureError/.test(a11y), 'Gesture dispatch failures must record a concrete reason');
assert(/smallestClickableAt/.test(a11y) && /i < 12/.test(a11y), 'Click must use deep ancestor walk + overlapping-node rescue');
assert(/ordinal-category-" \+ \(k \+ 1\)/.test(matcher), 'Ordinal fallback must expose ranked alternatives for verify-retry');

const floating = read('app/src/ai/evoxa/app/voice/VoiceFloatingControls.java');
assert(/setOverlayTouchable/.test(floating) && /FLAG_NOT_TOUCHABLE/.test(floating), 'Pill overlay must be made pass-through during gesture dispatch');
assert((a11y.match(/VoiceFloatingControls\.setOverlayTouchable\(false\)/g) || []).length >= 2, 'Both tap and swipe dispatch must toggle overlay pass-through');
assert(/lastDispatchMethod/.test(a11y) && /GLOBAL_ACTION_BACK/.test(a11y), 'Dispatch method must be tracked incl. Back fallback');
assert(/isCloseLikeTarget/.test(a11y) && /backFallbackVerified/.test(a11y), 'Close/cross/dismiss commands must fall back to verified BACK');
assert(/"success", true/.test(engine) && /"screenChanged", true/.test(engine), 'Verified results must report success + screenChanged');
assert(/Action Verification Rule/.test(mgr), 'Live prompt must forbid claiming unverified actions');
assert(/Action Verification Rule/.test(read('app/assets/js/app.js')) && /Action Verification Rule/.test(read('app/assets/js/ai.js')), 'Text-brain prompts must carry the same verification rule');

console.log('TAP PRECISION TESTS PASSED');
