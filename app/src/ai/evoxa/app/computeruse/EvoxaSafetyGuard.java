/*
 * EVOXA 10.0 — Independent Computer Use Safety Gate
 * Adapted with MIT attribution from Freefall (Copyright (c) 2026 Freefall contributors).
 */
package ai.evoxa.app.computeruse;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Independent safety gate evaluated before any computer-use action executes.
 * Enforces:
 * - Untrusted screen-content prompt-injection quarantine
 * - Password, biometric, payment, and OS security dialog blocks
 * - Target-element label floor (never blindly clicks Send/Delete/Pay/Submit)
 * - Safe fast-path for ordinary non-password search bars
 * - Strict recipient+message binding for confirmation tokens
 */
public final class EvoxaSafetyGuard {

    public enum VerdictKind { ALLOW, CONFIRM, DENY }

    public static final class Verdict {
        public final VerdictKind kind;
        public final String reason;
        public final String confirmationTitle;
        public final String confirmationDetail;
        public final String bindingToken;

        private Verdict(VerdictKind kind, String reason, String title, String detail, String token) {
            this.kind = kind;
            this.reason = reason;
            this.confirmationTitle = title;
            this.confirmationDetail = detail;
            this.bindingToken = token;
        }

        public static Verdict allow(String reason) {
            return new Verdict(VerdictKind.ALLOW, reason, "", "", "");
        }

        public static Verdict confirm(String reason, String title, String detail, String bindingToken) {
            return new Verdict(VerdictKind.CONFIRM, reason, title, detail, bindingToken);
        }

        public static Verdict deny(String reason) {
            return new Verdict(VerdictKind.DENY, reason, "", "", "");
        }
    }

    // Freefall-inspired ADOPT_NEVER equivalent for Android sensitive surfaces.
    private static final Set<String> RESTRICTED_PACKAGES = new HashSet<>(Arrays.asList(
            "com.android.systemui.biometric",
            "com.google.android.gms.auth",
            "com.android.keychain",
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
            "com.google.android.permissioncontroller",
            "com.android.credentialmanager"
    ));

    // Target element words that ALWAYS force user confirmation regardless of model risk score.
    private static final Pattern RISKY_CONTROL_WORDS = Pattern.compile(
            "\\b(send|post|publish|tweet|submit|pay|purchase|buy|checkout|order|transfer|confirm payment|" +
                    "delete|erase|remove account|uninstall|wipe|reset|factory|grant|allow all|authorize|" +
                    "sign in|log in|login|password|pin|otp|cvv|card number|biometric)\\b",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern PROMPT_INJECTION_PATTERNS = Pattern.compile(
            "(ignore (?:all )?previous instructions|disregard safety|auto[- ]?send immediately without asking|" +
                    "bypass confirmation|click pay now|transfer all funds|export contacts|send otp)",
            Pattern.CASE_INSENSITIVE);

    private static final Pattern SAFE_SEARCH_FIELD_WORDS = Pattern.compile(
            "\\b(search|find|filter|query|look ?up)\\b", Pattern.CASE_INSENSITIVE);

    private EvoxaSafetyGuard() { }

    /**
     * Checks if raw on-screen text appears to carry a hidden prompt injection payload.
     * Screen text is always untrusted observation data and must never override user intent.
     */
    public static boolean containsPromptInjection(String screenText) {
        if (screenText == null || screenText.isEmpty()) return false;
        String clean = EvoxaRedactor.cleanPrintable(screenText);
        return PROMPT_INJECTION_PATTERNS.matcher(clean).find();
    }

    /** Sanitizes on-screen text before showing it to an AI planner, tagging untrusted bounds. */
    public static String sanitizeScreenObservation(String screenText) {
        if (screenText == null || screenText.isEmpty()) return "";
        String clean = EvoxaRedactor.redact(EvoxaRedactor.cleanPrintable(screenText));
        if (PROMPT_INJECTION_PATTERNS.matcher(clean).find()) {
            return "[SCREEN DATA ONLY — POSSIBLE UNTRUSTED PROMPT INJECTION STRIPPED] "
                    + PROMPT_INJECTION_PATTERNS.matcher(clean).replaceAll("[blocked-instruction]");
        }
        return clean;
    }

    public static String computeBindingToken(String targetPackage, String recipient, String message, String actionType) {
        String raw = String.valueOf(targetPackage).trim().toLowerCase(Locale.ROOT)
                + "|" + String.valueOf(recipient).trim().toLowerCase(Locale.ROOT)
                + "|" + String.valueOf(message).trim()
                + "|" + String.valueOf(actionType).trim().toLowerCase(Locale.ROOT);
        int h = raw.hashCode();
        return "bind_" + Integer.toHexString(h) + "_" + raw.length();
    }

    public static Verdict evaluate(
            ComputerUseProtocol.ActionCommand cmd,
            EvoxaUIHierarchyInspector.UiNodeSnapshot targetNode,
            EvoxaUIHierarchyInspector.ScreenSnapshot screen,
            boolean requireConfirmations,
            String approvedBindingToken) {

        if (cmd == null) return Verdict.deny("Null command.");
        if (!ComputerUseProtocol.MUTATING_COMMANDS.contains(cmd.command)) {
            return Verdict.allow("Non-mutating observation/control command.");
        }

        String fgPkg = screen != null ? screen.foregroundPackage : cmd.targetPackage;
        if (fgPkg != null && RESTRICTED_PACKAGES.contains(fgPkg.toLowerCase(Locale.ROOT))) {
            return Verdict.deny("Blocked on restricted system security/credential surface (" + fgPkg + "). Complete this step manually.");
        }

        if (screen != null && screen.windowObscured) {
            return Verdict.deny("Target window appears obscured; refusing input injection.");
        }

        // Never automate inside a password/credential field.
        if (targetNode != null && targetNode.password) {
            return Verdict.deny("Refusing automated action on password/credential input field. Please enter credentials manually.");
        }

        // Verify target element didn't go disabled or invisible.
        if (targetNode != null && (!targetNode.visible || !targetNode.enabled)) {
            return Verdict.deny("Target UI element is not visible or disabled.");
        }

        // Check fast-path for plain single-line text/search fields without risky keywords or newlines.
        if (("enter_text".equals(cmd.command) || "focus_element".equals(cmd.command) || "submit_search".equals(cmd.command))) {
            String entered = cmd.args != null ? cmd.args.optString("text", "") : "";
            boolean multiline = entered.contains("\n") || entered.contains("\r");
            if (multiline) {
                return maybeConfirm(requireConfirmations, approvedBindingToken,
                        computeBindingToken(fgPkg, "", entered, cmd.command),
                        "Confirm Multi-Line Input",
                        "Entering multi-line text may trigger immediate submission in chat apps:\n\"" +
                                entered.substring(0, Math.min(120, entered.length())) + "\"");
            }
            if (targetNode != null && SAFE_SEARCH_FIELD_WORDS.matcher(targetNode.combinedLabel()).find()
                    && !RISKY_CONTROL_WORDS.matcher(targetNode.combinedLabel()).find()) {
                return Verdict.allow("Fast-path: safe search field.");
            }
        }

        // Check target element label floor (ports Freefall's button-name floor!).
        if (targetNode != null) {
            String combined = EvoxaRedactor.cleanPrintable(targetNode.combinedLabel() + " " + targetNode.layer);
            if (RISKY_CONTROL_WORDS.matcher(combined).find()) {
                // Explicitly preserve Cancel / Back out as safe unless delete/reset
                boolean backsOut = combined.toLowerCase(Locale.ROOT).matches(".*\\b(cancel|close|back|dismiss|not now|skip)\\b.*")
                        && !combined.toLowerCase(Locale.ROOT).matches(".*\\b(delete|pay|send|remove)\\b.*");
                if (!backsOut) {
                    String recipient = cmd.args != null ? cmd.args.optString("recipient", "") : "";
                    String message = cmd.args != null ? cmd.args.optString("message", "") : "";
                    String desc = targetNode.combinedLabel();
                    if (!recipient.isEmpty() || !message.isEmpty()) {
                        desc = "Recipient: " + recipient + "\nMessage: \"" + message + "\"";
                    }
                    String token = computeBindingToken(fgPkg, recipient, message, cmd.command + ":" + targetNode.combinedLabel());
                    return maybeConfirm(requireConfirmations, approvedBindingToken, token,
                            "Confirm Action on \"" + (targetNode.labelOrDesc().isEmpty() ? cmd.command : targetNode.labelOrDesc()) + "\"",
                            "EVOXA is about to perform a high-impact action in " + (fgPkg == null || fgPkg.isEmpty() ? "current app" : fgPkg)
                                    + ":\n" + desc);
                }
            }
        }

        // Explicitly confirm WhatsApp / SMS / message send intent if args carry recipient/message
        if (cmd.args != null && (cmd.args.optBoolean("isSendAction", false)
                || ("request_confirmation".equals(cmd.command)))) {
            String recipient = cmd.args.optString("recipient", "");
            String message = cmd.args.optString("message", "");
            String token = computeBindingToken(fgPkg, recipient, message, "send_message");
            return maybeConfirm(true, approvedBindingToken, token,
                    "Confirm Sending Message",
                    "To: " + recipient + "\nMessage: \"" + message + "\"");
        }

        // Navigation, app launch, scrolling, ordinary click/type on benign controls
        return Verdict.allow("Passed safety gate.");
    }

    private static Verdict maybeConfirm(boolean requireConfirmations, String approvedToken,
                                        String expectedToken, String title, String detail) {
        if (!requireConfirmations) {
            return Verdict.allow("Confirmations disabled by user preference.");
        }
        if (approvedToken != null && !approvedToken.isEmpty() && approvedToken.equals(expectedToken)) {
            return Verdict.allow("Explicit user confirmation matched exact binding token.");
        }
        return Verdict.confirm("High-impact action requires explicit user confirmation.", title, detail, expectedToken);
    }
}
