package ai.evoxa.app;

import android.os.Bundle;
import android.service.voice.VoiceInteractionService;
import android.service.voice.VoiceInteractionSession;

import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

/**
 * Lightweight system-bound VoiceInteractionService for EVOXA 9.0.
 * Qualifies EVOXA in Android Default Digital Assistant app selection and
 * triggers EvoxaVoiceInteractionSession independently of MainActivity.
 */
public class EvoxaVoiceInteractionService extends VoiceInteractionService {

    @Override
    public void onReady() {
        super.onReady();
        EvoxaCore.get(this).setVoiceService(this);
    }

    @Override
    public void onShutdown() {
        EvoxaCore core = EvoxaCore.get(this);
        if (core.getVoiceService() == this) {
            core.setVoiceService(null);
        }
        super.onShutdown();
    }

    @Override
    public Set<String> onGetSupportedVoiceActions(Set<String> voiceActions) {
        Set<String> supported = new HashSet<>(super.onGetSupportedVoiceActions(voiceActions));
        if (voiceActions != null) {
            for (String act : voiceActions) {
                if (act != null && (act.contains("ASSIST") || act.contains("TAKE_NOTE") || act.contains("TIMER"))) {
                    supported.add(act);
                }
            }
        }
        return Collections.unmodifiableSet(supported);
    }

    @Override
    public void onLaunchVoiceAssistFromKeyguard() {
        Bundle args = new Bundle();
        args.putString("source", "keyguard_assist");
        args.putBoolean("autoListen", true);
        showSession(args, VoiceInteractionSession.SHOW_WITH_ASSIST);
    }
}
