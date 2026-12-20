/* EVOXA — Silero VAD instant barge-in + sherpa-onnx Hindi STT wiring.
 * Static verification (native inference itself runs only on device):
 *  - bundled silero_vad.onnx + sherpa Hindi int8 model + tokens present
 *  - sherpa arm64 libs + classes wired into build.sh (javac + dex + -0 .onnx)
 *  - Live manager: Silero first-window trigger -> pause/flush via
 *    flushLiveTurnOutput("silero_barge_in"), partial persist, no RECOVERING
 *  - Hearing engine: sherpa direct-capture branch + runner + diagnostics
 *  - Settings: sherpa engine option exposed
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const PROJ = path.resolve(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(PROJ, rel), 'utf8');
const sizeOf = (rel) => fs.statSync(path.join(PROJ, rel)).size;

// Bundled artifacts
assert(sizeOf('app/src/main/assets/models/silero_vad.onnx') > 1_000_000, 'silero_vad.onnx must be bundled (>1MB)');
assert(sizeOf('app/src/main/assets/sherpa-hi/model.int8.onnx') > 130_000_000, 'sherpa Hindi int8 model must be bundled (>130MB)');
const tokens = read('app/src/main/assets/sherpa-hi/tokens.txt').split('\n').filter(Boolean);
assert(tokens.length >= 250, 'sherpa Hindi tokens must be present (~257)');
assert(fs.existsSync(path.join(PROJ, 'app/jni/arm64-v8a/libsherpa-onnx-jni.so')), 'sherpa JNI lib must be bundled for arm64');
assert(fs.existsSync(path.join(PROJ, 'app/jni/arm64-v8a/libonnxruntime.so')), 'onnxruntime lib must be bundled for arm64');
assert(fs.existsSync(path.join(PROJ, 'tools/sherpa/classes.jar')), 'sherpa classes.jar must be in tools/sherpa');
assert(fs.existsSync(path.join(PROJ, 'tools/sherpa/kotlin-stdlib.jar')), 'kotlin-stdlib must be bundled for sherpa classes');

// Build wiring
const build = read('tools/build.sh');
assert(/-0 \.vrm -0 \.glb -0 \.onnx/.test(build), 'ONNX assets must be stored uncompressed');
assert(/sherpa\/classes\.jar/.test(build), 'build.sh must compile+dex sherpa classes');
assert(/kotlin-stdlib\.jar/.test(build), 'build.sh must dex kotlin-stdlib for sherpa classes');

// Native manager: Silero instant barge, correct ordering, no wipe at playback start
const mgr = read('app/src/ai/evoxa/app/voice/EvoxaVoiceSessionManager.java');
assert(/sileroVad\.init\(appCtx\)/.test(mgr), 'Manager must init Silero VAD at Live mic start');
assert(/sileroVad\.acceptPcm16\(frame\.processedMono/.test(mgr), 'Manager must feed AEC-cleaned PCM to Silero');
assert(/flushLiveTurnOutput\(livePlayGen, "silero_barge_in"\)/.test(mgr), 'Silero trigger must pause/flush AudioTrack immediately');
assert(/emitAssistantFinalLocked\(sid, true\)[\s\S]{0,120}silero_barge_in|silero_barge_in[\s\S]{0,200}emitAssistantFinalLocked\(sid, true\)/.test(mgr), 'Silero barge must persist partial reply as Interrupted');
const pbSeg = mgr.slice(mgr.indexOf('onPlaybackStarted'), mgr.indexOf('onPlaybackLevel'));
assert(!/currentAssistantResponse\.setLength\(0\)/.test(pbSeg), 'Playback start must never wipe transcript builder');
const bargeSeg = mgr.slice(mgr.indexOf('silero_barge_in') - 200, mgr.indexOf('silero_barge_in') + 200);
assert(!/RECOVERING/.test(bargeSeg), 'Instant barge must not route through RECOVERING');
assert(/sileroVadAvailable/.test(mgr) && /sherpaHindiAvailable/.test(mgr), 'Status JSON must expose Silero/sherpa availability');

// Silero engine wrapper uses sherpa Vad API correctly
const silero = read('app/src/ai/evoxa/app/voice/SileroVadEngine.java');
assert(/new Vad\(ctx\.getAssets\(\), cfg\)/.test(silero), 'SileroVadEngine must construct sherpa Vad from assets');
assert(/vad\.acceptWaveform\(window\)/.test(silero) && /vad\.isSpeechDetected\(\)/.test(silero), 'SileroVadEngine must feed 512-sample windows and edge-detect speech');
assert(/setWindowSize\((WINDOW_SAMPLES|512)\)/.test(silero) && /WINDOW_SAMPLES = 512/.test(silero), 'Silero window must be 512 samples (32ms)');

// sherpa Hindi STT wrapper + hearing integration
const stt = read('app/src/ai/evoxa/app/voice/SherpaHindiStt.java');
assert(/new OfflineRecognizer\(ctx\.getAssets\(\), cfg\)/.test(stt), 'SherpaHindiStt must construct OfflineRecognizer from assets');
assert(/getNemo\(\)\.setModel\(MODEL_ASSET\)/.test(stt), 'SherpaHindiStt must configure NeMo CTC model');
assert(/stream\.acceptWaveform\(samples, 16000\)/.test(stt) && /rec\.decode\(stream\)/.test(stt), 'SherpaHindiStt must decode via OfflineStream');
const hearing = read('app/src/ai/evoxa/app/hearing/EvoxaHearingEngine.java');
assert(/useSherpaDirect/.test(hearing) && /runSherpaTranscription/.test(hearing), 'Hearing engine must route direct capture through sherpa');
assert(/sherpaHindiAvailable/.test(hearing), 'Hearing diagnostics must expose sherpa availability');

// Settings UI exposes the sherpa engine
const html = read('app/assets/index.html');
assert(/<option value="sherpa">/.test(html), 'Settings Recognition Engine must offer sherpa-onnx');

console.log('SILERO + SHERPA WIRING TESTS PASSED');
