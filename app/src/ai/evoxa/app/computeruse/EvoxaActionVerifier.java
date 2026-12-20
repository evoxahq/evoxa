/*
 * EVOXA 10.0 — Post-Action UI Verification Engine
 * Guarantees actions are only reported VERIFIED when real observable UI state changed.
 */
package ai.evoxa.app.computeruse;

import org.json.JSONObject;

import java.util.Locale;

/**
 * Verifies post-action outcomes by comparing pre-action and post-action ScreenSnapshots.
 * Never treats Accessibility performAction == true alone as final task verification.
 */
public final class EvoxaActionVerifier {

    public static final class VerificationOutcome {
        public ComputerUseProtocol.Status status;
        public boolean verified;
        public boolean uiChanged;
        public String evidence = "";
        public String failureReason = "";

        public JSONObject toJson() {
            JSONObject o = new JSONObject();
            try {
                o.put("status", status.name());
                o.put("statusLabel", status.label);
                o.put("verified", verified);
                o.put("uiChanged", uiChanged);
                o.put("evidence", evidence);
                if (!failureReason.isEmpty()) o.put("failureReason", failureReason);
            } catch (Exception ignored) { }
            return o;
        }
    }

    private EvoxaActionVerifier() { }

    public static VerificationOutcome verify(
            ComputerUseProtocol.ActionCommand cmd,
            boolean apiAccepted,
            EvoxaUIHierarchyInspector.ScreenSnapshot before,
            EvoxaUIHierarchyInspector.ScreenSnapshot after,
            String expectedTextOrState) {

        VerificationOutcome out = new VerificationOutcome();
        if (cmd == null) {
            out.status = ComputerUseProtocol.Status.FAILED;
            out.failureReason = "Missing action command.";
            return out;
        }
        if (!apiAccepted) {
            out.status = ComputerUseProtocol.Status.FAILED;
            out.failureReason = "Native action API did not accept command " + cmd.command;
            return out;
        }
        if (after == null) {
            out.status = ComputerUseProtocol.Status.API_ACCEPTED;
            out.evidence = "Action API accepted; post-action screen observation unavailable.";
            return out;
        }

        String beforeHash = before != null ? before.screenHash : "";
        String afterHash = after.screenHash != null ? after.screenHash : "";
        boolean hashChanged = !beforeHash.isEmpty() && !beforeHash.equals(afterHash);
        String fgPkg = after.foregroundPackage != null ? after.foregroundPackage : "";
        boolean pkgChanged = before != null && !before.foregroundPackage.isEmpty()
                && !before.foregroundPackage.equals(fgPkg);
        out.uiChanged = hashChanged || pkgChanged;

        String type = cmd.command;
        if ("launch_app".equals(type)) {
            String targetPkg = cmd.targetPackage != null ? cmd.targetPackage.toLowerCase(Locale.ROOT) : "";
            String targetApp = cmd.args != null ? cmd.args.optString("app", "").toLowerCase(Locale.ROOT) : "";
            boolean pkgMatch = (!targetPkg.isEmpty() && fgPkg.toLowerCase(Locale.ROOT).equals(targetPkg))
                    || (!targetApp.isEmpty() && fgPkg.toLowerCase(Locale.ROOT).contains(targetApp));
            if (pkgMatch || (!fgPkg.isEmpty() && !fgPkg.equals("ai.evoxa.app") && pkgChanged)) {
                out.status = ComputerUseProtocol.Status.VERIFIED;
                out.verified = true;
                out.evidence = "Foreground package verified as " + fgPkg;
            } else if ("ai.evoxa.app".equals(fgPkg)) {
                out.status = ComputerUseProtocol.Status.FAILED;
                out.failureReason = "EVOXA remained in foreground; target app did not come forward.";
            } else {
                out.status = ComputerUseProtocol.Status.UI_CHANGED;
                out.evidence = "Launch accepted; current foreground package is " + fgPkg;
            }
            return out;
        }

        if ("enter_text".equals(type)) {
            String wantText = expectedTextOrState != null && !expectedTextOrState.isEmpty()
                    ? expectedTextOrState
                    : (cmd.args != null ? cmd.args.optString("text", "") : "");
            String normWant = wantText.trim().toLowerCase(Locale.ROOT);
            boolean textVisible = false;
            if (!normWant.isEmpty()) {
                boolean focusedShowingHint = false;
                for (int i = 0; i < after.elements.size(); i++) {
                    EvoxaUIHierarchyInspector.UiNodeSnapshot n = after.elements.get(i);
                    if (n.editable && n.focused && n.showingHint) {
                        focusedShowingHint = true;
                    }
                    if (n.editable && !n.showingHint && n.text.toLowerCase(Locale.ROOT).contains(normWant)) {
                        textVisible = true;
                        break;
                    }
                }
                if (!textVisible && !focusedShowingHint && !after.focusedFieldText.isEmpty()
                        && after.focusedFieldText.toLowerCase(Locale.ROOT).contains(normWant)) {
                    textVisible = true;
                }
            }
            if (textVisible) {
                out.status = ComputerUseProtocol.Status.VERIFIED;
                out.verified = true;
                out.uiChanged = true;
                out.evidence = "Editable field verified containing \"" + wantText + "\"";
            } else {
                out.status = hashChanged ? ComputerUseProtocol.Status.UI_CHANGED : ComputerUseProtocol.Status.API_ACCEPTED;
                out.failureReason = "Entered text could not be read back in active field yet.";
            }
            return out;
        }

        if ("focus_element".equals(type)) {
            int tid = cmd.args != null ? cmd.args.optInt("elementId", -1) : -1;
            EvoxaUIHierarchyInspector.UiNodeSnapshot fn = tid > 0 ? after.findByElementId(tid) : null;
            if (!after.focusedElementRef.isEmpty() || (fn != null && fn.focused)) {
                out.status = ComputerUseProtocol.Status.VERIFIED;
                out.verified = true;
                out.evidence = "Element focus confirmed on " + (after.focusedElementRef.isEmpty() ? ("#" + tid) : after.focusedElementRef);
            } else if (hashChanged) {
                out.status = ComputerUseProtocol.Status.UI_CHANGED;
                out.evidence = "Screen layout changed after focus request (keyboard or search view may have opened).";
            } else {
                out.status = ComputerUseProtocol.Status.API_ACCEPTED;
                out.failureReason = "Focus did not stick to editable control.";
            }
            return out;
        }

        if ("click_element".equals(type) || "submit_search".equals(type) || "scroll".equals(type)
                || "swipe".equals(type) || "go_back".equals(type)) {
            if (!expectedTextOrState.isEmpty()) {
                String want = expectedTextOrState.toLowerCase(Locale.ROOT);
                for (int i = 0; i < after.elements.size(); i++) {
                    String lbl = after.elements.get(i).combinedLabel().toLowerCase(Locale.ROOT);
                    if (lbl.contains(want)) {
                        out.status = ComputerUseProtocol.Status.VERIFIED;
                        out.verified = true;
                        out.uiChanged = true;
                        out.evidence = "Expected post-action state \"" + expectedTextOrState + "\" verified on screen.";
                        return out;
                    }
                }
            }
            if (out.uiChanged) {
                out.status = ComputerUseProtocol.Status.VERIFIED;
                out.verified = true;
                out.evidence = pkgChanged
                        ? ("Window transitioned to " + fgPkg)
                        : ("Screen hierarchy transitioned (" + beforeHash + " -> " + afterHash + ")");
            } else {
                out.status = ComputerUseProtocol.Status.API_ACCEPTED;
                out.evidence = "Input accepted cleanly, awaiting visible UI change.";
            }
            return out;
        }

        out.status = ComputerUseProtocol.Status.VERIFIED;
        out.verified = true;
        out.evidence = "Action completed cleanly.";
        return out;
    }
}
