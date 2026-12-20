package ai.evoxa.app;

import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

/**
 * Android RecognitionService registration required for RoleManager.ROLE_ASSISTANT
 * and listing EVOXA inside Android Settings -> Default digital assistant app.
 * Delegates speech recognition cleanly to the system speech recognizer without
 * storing or forwarding raw audio unrequested.
 */
public class EvoxaRecognitionService extends RecognitionService {

    private SpeechRecognizer delegate;
    private Callback currentCb;

    @Override
    protected void onStartListening(Intent recognizerIntent, final Callback listener) {
        this.currentCb = listener;
        try {
            if (delegate != null) {
                delegate.destroy();
                delegate = null;
            }
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                listener.error(SpeechRecognizer.ERROR_CLIENT);
                return;
            }
            delegate = SpeechRecognizer.createSpeechRecognizer(this);
            delegate.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {
                    try { listener.readyForSpeech(params != null ? params : new Bundle()); } catch (Exception ignored) { }
                }
                @Override public void onBeginningOfSpeech() {
                    try { listener.beginningOfSpeech(); } catch (Exception ignored) { }
                }
                @Override public void onRmsChanged(float rmsdB) {
                    try { listener.rmsChanged(rmsdB); } catch (Exception ignored) { }
                }
                @Override public void onBufferReceived(byte[] buffer) {
                    try { listener.bufferReceived(buffer); } catch (Exception ignored) { }
                }
                @Override public void onEndOfSpeech() {
                    try { listener.endOfSpeech(); } catch (Exception ignored) { }
                }
                @Override public void onError(int error) {
                    try { listener.error(error); } catch (Exception ignored) { }
                }
                @Override public void onResults(Bundle results) {
                    try { listener.results(results != null ? results : new Bundle()); } catch (Exception ignored) { }
                }
                @Override public void onPartialResults(Bundle partialResults) {
                    try { listener.partialResults(partialResults != null ? partialResults : new Bundle()); } catch (Exception ignored) { }
                }
                @Override public void onEvent(int eventType, Bundle params) { }
            });
            Intent forward = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            if (recognizerIntent != null && recognizerIntent.getExtras() != null) {
                forward.putExtras(recognizerIntent.getExtras());
            }
            forward.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            delegate.startListening(forward);
        } catch (Throwable t) {
            try { listener.error(SpeechRecognizer.ERROR_CLIENT); } catch (Exception ignored) { }
        }
    }

    @Override
    protected void onStopListening(Callback listener) {
        if (delegate != null) {
            try { delegate.stopListening(); } catch (Exception ignored) { }
        }
    }

    @Override
    protected void onCancel(Callback listener) {
        if (delegate != null) {
            try { delegate.cancel(); } catch (Exception ignored) { }
        }
        currentCb = null;
    }

    @Override
    public void onDestroy() {
        if (delegate != null) {
            try { delegate.destroy(); } catch (Exception ignored) { }
            delegate = null;
        }
        currentCb = null;
        super.onDestroy();
    }
}
