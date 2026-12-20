package ai.evoxa.app;

import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;
import android.service.voice.VoiceInteractionSessionService;

/**
 * Android-bound VoiceInteractionSessionService that spawns EVOXA's native
 * Digital Assistant session overlay independently of MainActivity.
 */
public class EvoxaVoiceInteractionSessionService extends VoiceInteractionSessionService {

    @Override
    public VoiceInteractionSession onNewSession(Bundle args) {
        return new EvoxaVoiceInteractionSession(this);
    }
}
