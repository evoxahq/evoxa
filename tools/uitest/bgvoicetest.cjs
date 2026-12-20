/* EVOXA — Background voice session + floating controls wiring:
 * - Active voice session is preserved (not ended) on pause/destroy under the
 *   microphone foreground service.
 * - Floating pill (TYPE_APPLICATION_OVERLAY) shows Interrupt / Mute / End.
 * - End requires confirmation; confirming ends the session and removes the
 *   floating element (and stops the background-voice service).
 * - Floating hides when the app returns to foreground or the session ends.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PROJ = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(PROJ, rel), 'utf8');

const floating = read('app/src/ai/evoxa/app/voice/VoiceFloatingControls.java');
assert(/TYPE_APPLICATION_OVERLAY/.test(floating), 'Floating controls must use the overlay window type');
assert(/canDrawOverlays/.test(floating), 'Floating controls must check overlay permission');
assert(/"Interrupt"/.test(floating), 'Floating pill must have an Interrupt button');
assert(/"Mute"/.test(floating) && /"Unmute"/.test(floating), 'Floating pill must toggle Mute/Unmute');
assert(/"End"/.test(floating), 'Floating pill must have an End button');
assert(/requestManualInterrupt\("floating_interrupt"\)/.test(floating), 'Interrupt must use the manager manual-interrupt API');
assert(/\.setMuted\(nowMuted\)/.test(floating), 'Mute button must call manager setMuted');
assert(/setTitle\("End voice session\?"\)/.test(floating), 'End must ask for confirmation first');
assert(/endSession\("floating_end"\)/.test(floating), 'Confirmed End must end the session');
assert(/ACTION_BG_VOICE_STOP/.test(floating), 'Confirmed End must stop the background voice service');
assert(/getActiveSessionId\(\) <= 0L/.test(floating), 'Floating must auto-hide when the session ends');
assert(/removeView\(root\)/.test(floating), 'Hide must remove the floating view from the window manager');

const service = read('app/src/ai/evoxa/app/EvoxaService.java');
assert(/ACTION_BG_VOICE_START/.test(service) && /ACTION_BG_VOICE_STOP/.test(service), 'Service must expose bg-voice start/stop actions');
assert(/VoiceFloatingControls\.show\(this\)/.test(service), 'Service must show floating controls on bg-voice start');
assert(/VoiceFloatingControls\.hide\(this\)/.test(service), 'Service must hide floating controls on bg-voice stop/destroy');
assert(/sBgVoice \|\| sBgWakeArmed|\(wakeNotification \|\| sBgVoice/.test(service), 'Microphone FGS type must include the bg-voice case');
assert(/setMainVisible\(boolean visible\) \{[\s\S]*?VoiceFloatingControls\.hide/.test(service), 'Returning to foreground must hide floating controls');

const main = read('app/src/ai/evoxa/app/MainActivity.java');
assert(/preserveVoiceSessionForBackground\(\)/.test(main), 'MainActivity must preserve active sessions in background');
const pauseSeg = main.slice(main.indexOf('protected void onPause()'), main.indexOf('super.onPause()'));
assert(/preserveVoiceSessionForBackground\(\)/.test(pauseSeg), 'onPause must preserve before deciding teardown');
assert(pauseSeg.indexOf('preserveVoiceSessionForBackground()') < pauseSeg.indexOf('endSession("activity_backgrounded")'),
  'onPause must not end the session before the preserve check');
assert(/if \(!preserved\) \{\s*EvoxaCore\.get\(this\)\.voiceSession\(\)\.endSession\("activity_backgrounded"\)/.test(pauseSeg),
  'onPause must only end the session when nothing was preserved');
const destroySeg = main.slice(main.indexOf('protected void onDestroy()'), main.indexOf('super.onDestroy()'));
assert(/preserveVoiceSessionForBackground\(\)/.test(destroySeg), 'onDestroy must preserve an active session too');
assert(/ACTION_BG_VOICE_START/.test(main), 'Preserve must start the bg-voice foreground service');

const manifest = read('app/AndroidManifest.xml');
assert(/SYSTEM_ALERT_WINDOW/.test(manifest), 'Manifest must declare overlay permission for floating controls');
assert(/foregroundServiceType="[^"]*microphone/.test(manifest), 'Service must declare microphone FGS type for background capture');

assert(/"Keyboard"/.test(floating), 'Floating pill must have a Keyboard button');
assert(/deliverExternalCommandFromFloating/.test(floating), 'Keyboard send must deliver text without opening the app');
assert(/startSession\("(floating_controls|chat_composer)", true\)/.test(floating), 'Start/Voice pill buttons must start listening from the pill');
assert(/setPermanentEnabled\(appCtx, false\)/.test(floating), 'End must remove the pill (permanent off) after confirmation');
assert(/isMainVisible\(\)/.test(floating), 'Floating show must defer while the app is in the foreground');
assert(/lastState|diagnostics\(\)/.test(floating), 'Floating controls must record diagnostics for show failures');
assert(/setMainVisible\(boolean visible\) \{[\s\S]*?else if \(sBgVoice\) \{[\s\S]*?VoiceFloatingControls\.show/.test(service), 'Leaving the app with a preserved session must show the pill');
assert(/startBackgroundVoiceService\(\)/.test(main) && /VoiceFloatingControls\.show\(this\)/.test(main), 'Preserve must start the FGS and show the pill directly');
const bridgeSeg = main.slice(main.indexOf('voiceStartSession(String uiSource'));
assert(/startBackgroundVoiceService\(\)/.test(bridgeSeg.slice(0, 900)), 'Voice session start must start the mic FGS while still in foreground');
const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/floatingControls/.test(mgr), 'Session status must expose floating-controls diagnostics');

assert(/id="btnFloating"/.test(read('app/assets/index.html')), 'Header must have the floating-pill toggle button');
assert(/PERMANENT|isPermanentEnabled|KEY_ENABLED/.test(floating), 'Floating controls must support permanent mode');
assert(/setPermanentEnabled/.test(floating), 'Permanent mode must be persistable + startable from the header toggle');
assert(/ACTION_FLOATING_START/.test(service) && /ACTION_FLOATING_STOP/.test(service), 'Service must expose floating start/stop actions');
assert(/SPECIAL_USE/.test(service), 'Idle permanent pill must use specialUse FGS type');
assert(/specialUse/.test(manifest), 'Manifest must declare specialUse FGS type');
assert(/toggleFloatingPill/.test(main) && /floatingPillEnabled/.test(main), 'Native bridge must toggle/query permanent pill');
assert(/btnFloating/.test(read('app/assets/js/app.js')), 'JS must wire the header floating toggle');
assert(/deliverExternalCommandFromFloating/.test(main), 'MainActivity must deliver floating-pill text into the live chat');
assert(/KEY_PENDING_TEXT/.test(main), 'MainActivity must consume text queued from the pill when UI was dead');
assert(/isMainVisible\(\) && !isPermanentEnabled/.test(floating), 'Permanent pill must show even over the foreground app');

assert(/stopWithTask="false"/.test(manifest), 'Service must survive task removal (Recents clear)');
assert(/FloatingRestoreReceiver/.test(manifest), 'Manifest must declare the watchdog restore receiver');
assert(/onTaskRemoved/.test(service) && /scheduleWatchdog/.test(service), 'Service must arm the watchdog when cleared from Recents');
assert(/scheduleWatchdog/.test(floating), 'Floating controls must schedule the restore watchdog');
assert(/promoteBackgroundVoiceFgs\(\)/.test(mgr), 'Session start must promote the FGS to microphone type (bg mic otherwise muted)');
assert(/demoteBackgroundVoiceFgs\(\)/.test(mgr), 'Session end must demote the FGS type');
assert(/ACTION_BG_VOICE_START/.test(mgr) && /ACTION_BG_VOICE_STOP/.test(mgr), 'Manager must signal bg-voice FGS start/stop');

assert(/isPermanentEnabled\(this\) \|\| EvoxaService\.isBackgroundVoiceActive/.test(main), 'Legacy stop paths must never stopService while permanent pill/bg voice needs it');
assert(/ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/.test(main), 'Enabling permanent pill must request battery-optimization exemption');
assert(/!wakeNotification && !sBgVoice && !sFloatingPermanent/.test(service), 'Wake-disarm must never self-stop the service while permanent pill lives');
assert(/onTaskRemoved[\s\S]*?scheduleWatchdog\(this, 3000L\)/.test(service), 'Recents removal must arm immediate watchdog restore');
assert(/scheduleWatchdog\(Context ctx, long delayMs, int requestCode\)/.test(floating), 'Watchdog must support staggered multi-alarm restore');

assert(/ACTION_REQUEST_SCHEDULE_EXACT_ALARM/.test(main), 'Enabling permanent pill must request exact-alarm permission (watchdog reliability)');
assert(/onTaskRemoved[\s\S]*?startForegroundService\(restart\)/.test(service), 'Task removal must immediately re-assert the FGS while process is alive');
assert(/watchdog-retry|VoiceFloatingControls\.show\(ctx\)/.test(read('app/src/ai/evoxa/app/voice/FloatingRestoreReceiver.java')), 'Watchdog receiver must show the pill directly and retry fast when FGS start is blocked');
assert(/floatingControls/.test(read('app/assets/js/app.js')), 'Voice status UI must surface floating-pill diagnostics');

assert(/K_CFG_JSON/.test(mgr) && (mgr.match(/geminiApiKey = cfg\.optString\("geminiApiKey"/g) || []).length >= 2, 'Manager must persist and restore the full voice cfg (keys included) across process death');
assert(/putString\(K_CFG_JSON, mergedCfg\.toString\(\)\)/.test(mgr), 'Manager configure must save the merged cfg snapshot');
const hearingSrc = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
assert(/evoxa_hearing_cfg/.test(hearingSrc) && /persistHearingCfg\(cfg\)/.test(hearingSrc), 'Hearing engine must persist its cfg snapshot');
assert(/configure\(new JSONObject\(saved\)\)/.test(hearingSrc), 'Hearing engine must restore cfg on construct');
assert(/startSession\("chat_composer", true\)/.test(floating), 'Pill voice start must use the same chat_composer pipeline as the composer');

console.log('BACKGROUND VOICE + FLOATING CONTROLS TESTS PASSED');
