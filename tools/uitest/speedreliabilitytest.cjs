/* EVOXA — Verified actions, no lost speech, precise taps, faster endpointing.
 * Static verification of the native fixes:
 * 1) openApp verifies foreground (retry once, honest failure — never false success)
 * 2) tap-by-text scoring: exact > contains, editable fields heavily penalized
 * 3) speech during playback is buffered (6s ring) and flushed on turn end
 * 4) endpoint silence tuned down (balanced 2400ms -> 1500ms)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PROJ = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(PROJ, rel), 'utf8');

const appControl = read('app/src/ai/evoxa/app/capabilities/AppControlManager.java');
assert(/openVerified\(ctx, aliasPkg/.test(appControl) && /openVerified\(ctx, match\.pkg/.test(appControl), 'All open paths must go through verified launch');
assert(/verifyForeground\(ctx, pkg, 2500L\)/.test(appControl), 'Launch must verify foreground package via accessibility tree');
assert(/did not come to the foreground/.test(appControl), 'Failed verification must report honestly, never false success');
assert(/launchPackage\(ctx, pkg\) && verifyForeground\(ctx, pkg, 1800L\)/.test(appControl), 'Cold-start race must retry once before failing');

const a11y = read('app/src/ai/evoxa/app/EvoxaA11yService.java');
assert(/collectByLabel/.test(a11y), 'Tap matching must score all candidates, not DFS-first');
assert(/score -= 80/.test(a11y) && /node\.isEditable\(\)/.test(a11y), 'Editable fields (search bars) must be heavily deprioritized');
assert(/l\.equals\(want\)\) score = 100/.test(a11y), 'Exact label matches must outrank substring containers');

const pipeline = read('app/src/ai/evoxa/app/voice/AudioProcessingPipeline.java');
assert(/TRAILING_BUFFER_MS = 6000/.test(pipeline), 'Trailing buffer must hold 6s of speech spoken over playback');
assert(/snapshotTrailingAudioLeBytes\(int maxDurationMs\)/.test(pipeline), 'Pipeline must support duration-capped trailing snapshots');

const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/flushBufferedUserSpeechIfAny/.test(mgr), 'Manager must flush buffered during-playback speech on turn end');
assert((mgr.match(/flushBufferedUserSpeechIfAny\(sid\)/g) || []).length >= 2, 'Flush must hook playback-completed and turn-complete');
assert(/userSpeechDuringPlayback = true/.test(mgr), 'Speech during playback must be recorded even when barge gate holds');

const hearing = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
assert(/return 1500L; \/\/ balanced/.test(hearing), 'Balanced endpoint must be responsive (1500ms)');
assert(/return 900L;/.test(hearing), 'Quick endpoint must be 900ms');

console.log('SPEED + RELIABILITY WIRING TESTS PASSED');
